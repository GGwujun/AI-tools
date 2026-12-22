# 轻量埋点：小程序匿名行为事件
#   POST /track         {event, tool?, platform?, ok?}  -> NDJSON 追加到 download/track.ndjson
#   GET  /track/summary -> 聚合（总量 + 近 7 天按日），60s 内存缓存
# 设计约束：无用户标识（不收 openid）、字段白名单、每 IP 120 次/分钟滑动窗口限频、
# 文件超 10MB 轮转一份（track.ndjson.1），防止无限增长。
# 注意：线上经宝塔 nginx 反代，request.client.host 恒为 127.0.0.1，
# 取 IP 必须先看 X-Real-IP / X-Forwarded-For，否则限频会退化成全站共享上限。
import json
import os
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

router = APIRouter()

TRACK_FILE = os.path.join('download', 'track.ndjson')
TRACK_FILE_OLD = TRACK_FILE + '.1'
ROTATE_BYTES = 10 * 1024 * 1024
TZ8 = timezone(timedelta(hours=8))

ALLOWED_EVENTS = {
    'parse_ok', 'parse_fail',          # 视频解析成功/失败（home/batch/video 共用 parse-runner）
    'tool_use', 'tool_fail',           # ffmpeg/本地小工具成功/失败
    'save_ok', 'save_fail',            # 保存视频/图片/海报到相册成功/失败
    'page_view', 'page_stay',          # 全页面访问与停留时长
    'action_click',                    # 结果页按钮与工具内子功能/Tab 点击
    'tool_search',                     # 工具箱搜索词与命中条数
    'unsupported_url',                 # 用户粘贴不支持的平台链接（仅记域名）
    'feature_wish',                    # 用户提交的功能需求愿望
    'result_copy_link', 'result_favorite',  # 结果页复制直链与收藏
    'schedule_add', 'subscribe_renew', # 日程提醒订阅与额度续攒
    'big_video_compress', 'radar_batch_save', 'id_watermark_batch', 'exam_photo_preset',
    'ad_watch',                        # 激励视频观看与拉取情况
    'share_invite',                    # 邀请/分享裂变行为
    'daily_view',                      # 今日数据子页面浏览
    'draft_done',                      # 一键出稿完成（AI 已下架，事件保留）
    'ai_tool_use',                     # AI 文案工具族生成成功（AI 已下架，事件保留）
    'sec_blocked',                     # 内容安全检测拦截（msgSecCheck/mediaCheckAsync）
    'js_error',                        # 前端全局错误（onError/onUnhandledRejection/页面404）
}
MAX_STRING_LEN = 64
MSG_MAX_LEN = 200                      # js_error 的 msg 字段（错误信息/堆栈截断）
RATE_LIMIT = 120         # 次
RATE_WINDOW = 60         # 秒
SUMMARY_TTL = 60         # 秒

# 进程内存限频：ip -> 时间戳队列（单进程 uvicorn 足够，重启清零无妨）
_rate: dict = defaultdict(deque)
_rate_lock = threading.Lock()

_summary_cache = {'at': 0.0, 'data': None}


class TrackEvent(BaseModel):
    event: str = Field(max_length=32)
    tool: str = ''
    platform: str = ''
    action: str = Field(default='', max_length=64)    # 子功能/按钮/搜索词/域名
    reason: str = Field(default='', max_length=32)    # fail 短码
    route: str = ''                                   # 解析线路名
    msg: str = ''
    did: str = Field(default='', max_length=32)       # 匿名随机设备 ID
    sid: str = Field(default='', max_length=24)       # 会话 ID
    scene: str = Field(default='', max_length=24)     # 启动来源场景
    ver: str = Field(default='', max_length=16)       # 小程序版本号
    is_new: bool = False                              # 首日新用户标记
    stay_sec: int = 0                                 # 页面停留秒数
    count: int = -1                                   # 命中数/批量数（-1 表示未传）
    env: str = Field(default='release', max_length=16)  # develop / trial / release
    is_test: bool = False
    ok: bool = True


def _client_ip(request: Request) -> str:
    """nginx 反代场景取真实 IP：X-Real-IP > XFF 首段 > 连接对端。"""
    real_ip = request.headers.get('x-real-ip', '').strip()
    if real_ip:
        return real_ip
    xff = request.headers.get('x-forwarded-for', '')
    first = xff.split(',')[0].strip() if xff else ''
    if first:
        return first
    return request.client.host if request.client else 'unknown'


def _allow(ip: str) -> bool:
    now = time.time()
    with _rate_lock:
        # 防 IP 表被伪造头撑爆：超限时清掉已过期的空桶
        if len(_rate) > 4096:
            for k in list(_rate.keys()):
                q0 = _rate[k]
                if not q0 or now - q0[0] > RATE_WINDOW:
                    _rate.pop(k, None)
        q = _rate[ip]
        while q and now - q[0] > RATE_WINDOW:
            q.popleft()
        if len(q) >= RATE_LIMIT:
            return False
        q.append(now)
        return True


def _append(record: dict) -> None:
    os.makedirs(os.path.dirname(TRACK_FILE), exist_ok=True)
    try:
        if os.path.isfile(TRACK_FILE) and os.path.getsize(TRACK_FILE) > ROTATE_BYTES:
            os.replace(TRACK_FILE, TRACK_FILE_OLD)   # 只保留一代
    except OSError:
        pass
    with open(TRACK_FILE, 'a', encoding='utf-8') as f:
        f.write(json.dumps(record, ensure_ascii=False) + '\n')


@router.post('')
async def track_event(body: TrackEvent, request: Request):
    if body.event not in ALLOWED_EVENTS:
        return {'code': 400, 'message': f'unknown event: {body.event}'}

    if not _allow(_client_ip(request)):
        return {'code': 429, 'message': 'too many events'}

    record = {
        'ts': datetime.now(TZ8).isoformat(timespec='seconds'),
        'event': body.event,
        'tool': body.tool[:MAX_STRING_LEN] if body.tool else '',
        'platform': body.platform[:MAX_STRING_LEN] if body.platform else '',
        'ok': body.ok,
    }
    if body.did:
        record['did'] = body.did[:32]
    if body.sid:
        record['sid'] = body.sid[:24]
    if body.scene:
        record['scene'] = body.scene[:24]
    if body.ver:
        record['ver'] = body.ver[:16]
    if body.is_new:
        record['is_new'] = True
    if body.action:
        record['action'] = body.action[:MAX_STRING_LEN]
    if body.stay_sec > 0:
        record['stay_sec'] = min(body.stay_sec, 86400)
    if body.count >= 0:
        record['count'] = min(body.count, 100000)
    if body.env and body.env != 'release':
        record['env'] = body.env[:16]
    if body.is_test:
        record['is_test'] = True
    if body.reason:
        record['reason'] = body.reason[:MAX_STRING_LEN]
    if body.route:
        record['route'] = body.route[:MAX_STRING_LEN]
    if body.msg:
        record['msg'] = body.msg[:MSG_MAX_LEN]

    try:
        _append(record)
    except OSError:
        # 磁盘/权限问题不阻塞业务响应
        return {'code': 500, 'message': 'write failed'}

    return {'code': 200}


@router.get('/summary')
async def track_summary(include_test: bool = False):
    """聚合：事件总量 + 近 7 天按日。默认只统计 release 正式环境且排除测试记录。"""
    now = time.time()
    if not include_test and _summary_cache['data'] is not None and now - _summary_cache['at'] < SUMMARY_TTL:
        return {'code': 200, 'data': _summary_cache['data']}

    total: dict = defaultdict(int)
    by_day: dict = defaultdict(lambda: defaultdict(int))
    # 近 7 天解析成功率：按平台/线路拆开，失败再按 reason 归因
    parse_by_platform: dict = defaultdict(lambda: {'ok': 0, 'fail': 0, 'reasons': defaultdict(int)})
    parse_by_route: dict = defaultdict(lambda: {'ok': 0, 'fail': 0})
    tool_stats: dict = defaultdict(lambda: {'ok': 0, 'fail': 0, 'reasons': defaultdict(int)})
    save_stats: dict = {'ok': 0, 'fail': 0, 'reasons': defaultdict(int)}
    page_views: dict = defaultdict(int)
    recent_errors: list = []
    days_ago_limit = (datetime.now(TZ8) - timedelta(days=7)).date()

    def _feed(path):
        if not os.path.isfile(path):
            return 0
        with open(path, encoding='utf-8') as f:
            for i, line in enumerate(f):
                if i >= 100000:
                    break
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue
                event = rec.get('event', '')
                if not event:
                    continue
                if not include_test and (rec.get('is_test') or rec.get('env') in ('develop', 'trial')):
                    continue
                total[event] += 1
                day = str(rec.get('ts', ''))[:10]
                if not (day and day >= str(days_ago_limit)):
                    continue
                by_day[day][event] += 1

                if rec.get('msg') and (rec.get('ok') is False or event in ('js_error', 'tool_fail', 'save_fail', 'parse_fail')):
                    recent_errors.append({
                        'ts': rec.get('ts', ''),
                        'event': event,
                        'tool': rec.get('tool', ''),
                        'platform': rec.get('platform', ''),
                        'reason': rec.get('reason', ''),
                        'msg': rec.get('msg', ''),
                    })
                    if len(recent_errors) > 30:
                        recent_errors.pop(0)

                if event in ('parse_ok', 'parse_fail'):
                    platform = rec.get('platform') or 'unknown'
                    route = rec.get('route') or 'unknown'
                    if event == 'parse_ok':
                        parse_by_platform[platform]['ok'] += 1
                        parse_by_route[route]['ok'] += 1
                    else:
                        parse_by_platform[platform]['fail'] += 1
                        parse_by_platform[platform]['reasons'][rec.get('reason') or 'unknown'] += 1
                        parse_by_route[route]['fail'] += 1
                elif event in ('tool_use', 'tool_fail'):
                    tname = rec.get('tool') or 'unknown'
                    if event == 'tool_use':
                        tool_stats[tname]['ok'] += 1
                    else:
                        tool_stats[tname]['fail'] += 1
                        tool_stats[tname]['reasons'][rec.get('reason') or 'unknown'] += 1
                elif event in ('save_ok', 'save_fail'):
                    if event == 'save_ok':
                        save_stats['ok'] += 1
                    else:
                        save_stats['fail'] += 1
                        save_stats['reasons'][rec.get('reason') or 'unknown'] += 1
                elif event == 'page_view':
                    pname = rec.get('tool') or 'unknown'
                    page_views[pname] += 1

    _feed(TRACK_FILE)
    _feed(TRACK_FILE_OLD)

    def _with_rate(entry: dict) -> dict:
        ok, fail = entry['ok'], entry['fail']
        out = {'ok': ok, 'fail': fail, 'fail_rate': round(fail / (ok + fail), 3) if ok + fail else None}
        if 'reasons' in entry:
            out['reasons'] = dict(entry['reasons'])
        return out

    data = {
        'total': dict(total),
        'by_day': {d: dict(v) for d, v in by_day.items()},
        'window_days': 7,
        'parse_by_platform': {k: _with_rate(v) for k, v in parse_by_platform.items()},
        'parse_by_route': {k: _with_rate(v) for k, v in parse_by_route.items()},
        'tool_stats': {k: _with_rate(v) for k, v in tool_stats.items()},
        'save_stats': _with_rate(save_stats),
        'page_views': dict(page_views),
        'recent_errors': recent_errors[-20:],
    }
    _summary_cache['at'] = now
    _summary_cache['data'] = data
    return {'code': 200, 'data': data}
