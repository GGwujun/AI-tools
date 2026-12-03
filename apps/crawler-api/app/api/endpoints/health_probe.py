# 解析链路健康探针（端到端，不是只 ping 端口）
#   GET /api/health/parse -> 用固定样本 URL 真实走一遍 hybrid 解析，返回成败/耗时/失败原因
#
# 为什么单独做：2026-11-29 抖音 Cookie 过期 + x-secsdk 签名失效，解析全 400，
# /health 仍然 200，挂了 4 天才被发现。端口健康 ≠ 解析可用。
#
# 告警：同一平台连续失败 PROBE_ALERT_THRESHOLD 次（默认 3）后 POST 到 ALERT_WEBHOOK，
# 冷却 PROBE_ALERT_COOLDOWN 秒（默认 1800）内不重复告警；成功一次即清零。
#   企业微信机器人: https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxx
#   Server酱:      https://sctapi.ftqq.com/<SendKey>.send
#   其他:           POST {"text": "..."} 的通用 webhook
#
# 安全：默认样本 URL 是抖音公开视频，接口会真的发起解析请求，必须防滥用——
#   - 配置 PROBE_TOKEN 后要求请求头 X-Probe-Token 匹配；
#   - 未配置时只接受本机直连（无 X-Real-IP / 非 loopback），公网访问一律 403；
#   - 同一进程两次探测间隔不足 PROBE_MIN_INTERVAL 秒时直接返回上次结果。
import asyncio
import json
import logging
import os
import time
from datetime import datetime, timedelta, timezone

import httpx
from fastapi import APIRouter, HTTPException, Request

from app.api.endpoints.hybrid_parsing import HybridCrawler

logger = logging.getLogger('health_probe')
router = APIRouter()

TZ8 = timezone(timedelta(hours=8))

# 默认样本：公开抖音视频（按 aweme_id 构造完整 URL）。样本失效时用 PARSE_PROBE_URLS 覆盖。
DEFAULT_PROBE_URLS = {
    'douyin': 'https://www.douyin.com/video/7713391320615136101',
}
PROBE_TIMEOUT = 30.0          # 单平台探测超时（秒）
PROBE_MIN_INTERVAL = 20       # 两次真实探测的最小间隔（防公网频繁触发）
ALERT_THRESHOLD = 3           # 连续失败多少次告警
ALERT_COOLDOWN = 1800         # 告警冷却（秒）

_state = {
    'last_run_at': 0.0,
    'last_data': None,
    'fails': {},              # platform -> 连续失败次数
    'last_alert_at': {},      # platform -> 上次告警时间戳
}
_lock = asyncio.Lock()


def _probe_urls() -> dict:
    raw = os.getenv('PARSE_PROBE_URLS', '').strip()
    if not raw:
        return dict(DEFAULT_PROBE_URLS)
    try:
        value = json.loads(raw)
    except json.JSONDecodeError:
        logger.warning('PARSE_PROBE_URLS 不是合法 JSON，回退默认样本')
        return dict(DEFAULT_PROBE_URLS)
    return value if isinstance(value, dict) and value else dict(DEFAULT_PROBE_URLS)


def _client_ip(request: Request) -> str:
    real_ip = request.headers.get('x-real-ip', '').strip()
    if real_ip:
        return real_ip
    xff = request.headers.get('x-forwarded-for', '')
    return xff.split(',')[0].strip() if xff else ''


def _authorized(request: Request) -> bool:
    expected = os.getenv('PROBE_TOKEN', '').strip()
    if expected:
        return request.headers.get('x-probe-token', '') == expected
    # 未配置 token：只允许本机直连（cron curl 127.0.0.1），公网经 nginx 会带 X-Real-IP
    ip = _client_ip(request)
    direct = request.client.host if request.client else ''
    return (not ip or ip in ('127.0.0.1', '::1')) and direct in ('127.0.0.1', '::1', '')


def _classify(exc: Exception) -> str:
    msg = f'{type(exc).__name__}: {exc}'
    low = msg.lower()
    if '403' in msg or any(k in low for k in ('uifid', 'argus', 'secdk', 'cookie', 'signature', '登录', '鉴权')):
        return 'platform_blocked'
    if 'timeout' in low:
        return 'timeout'
    if any(k in low for k in ('connect', 'network', 'resolve', 'ssl')):
        return 'network'
    return 'parse_error'


async def _probe_one(platform: str, url: str) -> dict:
    started = time.perf_counter()
    try:
        data = await asyncio.wait_for(
            HybridCrawler.hybrid_parsing_single_video(url=url, minimal=False),
            timeout=PROBE_TIMEOUT,
        )
        ok = isinstance(data, dict) and bool(data.get('aweme_id') or data.get('desc') or data.get('video'))
        return {
            'platform': platform,
            'ok': ok,
            'latency_ms': int((time.perf_counter() - started) * 1000),
            'reason': '' if ok else 'empty_result',
        }
    except Exception as exc:  # noqa: BLE001 - 探针需要记录任何失败
        return {
            'platform': platform,
            'ok': False,
            'latency_ms': int((time.perf_counter() - started) * 1000),
            'reason': _classify(exc),
            'error': str(exc)[:200],
        }


async def _send_alert(text: str) -> bool:
    url = os.getenv('ALERT_WEBHOOK', '').strip()
    if not url:
        logger.warning('探针告警未发送（ALERT_WEBHOOK 未配置）: %s', text)
        return False
    try:
        async with httpx.AsyncClient(timeout=5) as client:
            if 'qyapi.weixin.qq.com' in url:
                response = await client.post(url, json={'msgtype': 'text', 'text': {'content': text}})
            elif 'sctapi.ftqq.com' in url:
                response = await client.post(url, data={'title': 'jiu9 解析探针告警', 'desp': text})
            else:
                response = await client.post(url, json={'text': text})
        return response.status_code < 300
    except Exception as exc:  # noqa: BLE001
        logger.warning('探针告警发送失败: %s', exc)
        return False


async def _apply_alert(results: list) -> list:
    """更新连续失败计数，跨阈值时告警；返回本次触发告警的平台列表。"""
    alerted = []
    now = time.time()
    for item in results:
        platform = item['platform']
        if item['ok']:
            _state['fails'][platform] = 0
            continue

        fails = _state['fails'].get(platform, 0) + 1
        _state['fails'][platform] = fails
        if fails < ALERT_THRESHOLD:
            continue
        if now - _state['last_alert_at'].get(platform, 0) < ALERT_COOLDOWN:
            continue
        _state['last_alert_at'][platform] = now
        text = (
            f'【解析探针告警】{platform} 连续 {fails} 次解析失败\n'
            f'原因：{item.get("reason") or "unknown"}\n'
            f'详情：{item.get("error") or "无"}\n'
            f'时间：{datetime.now(TZ8).isoformat(timespec="seconds")}\n'
            f'请检查 Cookie / 上游签名（详见部署手册）'
        )
        if await _send_alert(text):
            alerted.append(platform)
    return alerted


@router.get('/parse')
async def health_parse(request: Request):
    if not _authorized(request):
        raise HTTPException(status_code=403, detail='forbidden')

    async with _lock:
        now = time.time()
        if _state['last_data'] is not None and now - _state['last_run_at'] < PROBE_MIN_INTERVAL:
            return {'code': 200, 'data': _state['last_data'], 'cached': True}

        urls = _probe_urls()
        results = await asyncio.gather(*[_probe_one(p, u) for p, u in urls.items()])
        alerted = await _apply_alert(list(results))

        data = {
            'ok': all(item['ok'] for item in results),
            'checked_at': datetime.now(TZ8).isoformat(timespec='seconds'),
            'results': list(results),
            'alerted': alerted,
        }
        _state['last_run_at'] = now
        _state['last_data'] = data
        if not data['ok']:
            logger.warning('解析探针失败: %s', [(r['platform'], r['reason']) for r in results if not r['ok']])
        return {'code': 200, 'data': data, 'cached': False}
