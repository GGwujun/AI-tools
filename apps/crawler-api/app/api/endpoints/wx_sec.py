# 微信内容安全（小程序审核要求）：msgSecCheck 文本检测 + mediaCheckAsync 图片异步检测
#   POST /wx/login   {code} -> code2session 换 openid，签发 HMAC 凭据 token（前端后续带 X-Auth-Token）
#   GET  /wx/push    消息推送握手：sha1(token,timestamp,nonce) 验签通过回 echostr
#   POST /wx/push    明文模式 JSON 事件推送：wxa_media_check 回调，risky 时删源图 + 衍生产物
# 供 tools.py 在既有端点内强制调用（防前端绕过）：
#   ensure_text_ok(request, text)         文本检测，risky -> 400 统一话术
#   register_media_check(request, names)  图片上传后登记 mediaCheckAsync
#   wait_media_ok(names)                  处理前等待检测结果（默认 8s 超时放行）
#   register_outputs(names, data)         登记衍生产物，违规回调时随源图一起删
# 设计约束：
#   - 微信接口故障一律 fail-open（放行 + warning 日志），不因检测通道抖动瘫痪工具
#   - WX_SEC_STRICT=0（灰度默认）：无凭据请求放行不检测，兼容线上旧版本；
#     新版过审且覆盖率高后切 1：无凭据直接 401，防剥 header 绕过
#   - 违规提示只说「内容含违规信息」，绝不透出微信返回的 detail/label（审核要求）
#   - 线上单进程 uvicorn，进程内缓存/登记表足够；重启丢失 = 全部按无检测结果放行
import asyncio
import base64
import hashlib
import json
import hmac
import logging
import os
import re
import threading
import time
from collections import defaultdict, deque

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

logger = logging.getLogger('wx_sec')
router = APIRouter()

# 微信服务端接口
STABLE_TOKEN_URL = 'https://api.weixin.qq.com/cgi-bin/stable_token'
CODE2SESSION_URL = 'https://api.weixin.qq.com/sns/jscode2session'
MSG_SEC_URL = 'https://api.weixin.qq.com/wxa/msg_sec_check'
MEDIA_CHECK_URL = 'https://api.weixin.qq.com/wxa/media_check_async'

TOKEN_TTL = 7 * 24 * 3600        # 签名凭据有效期（与前端 session 一致）
STABLE_TOKEN_TTL = 7000          # access_token 缓存上限（官方 7200s，留余量）
MSG_CHUNK = 2000                 # msgSecCheck 单次约 2500 字上限，字幕最长 2400 字需分片
TEXT_CACHE_TTL = 600             # 相同文本 10 分钟内复用结论，省调用配额
SCENE = 1                        # 1=资料场景
MEDIA_TTL = 2 * 60 * 60 + 600    # 图片登记记录与产物 TTL（2 小时）对齐
LOGIN_RATE = 20                  # 登录限频：次 / 分钟 / IP
LOGIN_WINDOW = 60

# 违规统一话术：审核明确要求「仅提示用户所发布内容含违规信息」，不得说明原因
VIOLATION_MSG = '内容含违规信息，请修改后重试'
NO_AUTH_MSG = '登录已过期，请重启小程序后再试'

# 与 tools.py 的 TOOLS_DIR 一致（避免循环 import 各自定义一份）
TOOLS_DIR = os.path.join('download', 'tools')


class WxApiError(Exception):
    """微信接口调用失败（网络/errcode 非 0），调用方按 fail-open 处理。"""


# ---------------------------------------------------------------------------
# 签名凭据：密钥从 WX_APPSECRET 派生（不新增机密），客户端只持签名串
# ---------------------------------------------------------------------------

def _hmac_key() -> bytes:
    secret = os.getenv('WX_APPSECRET', '')
    return hashlib.sha256((secret + '|jiu9-sec-v1').encode()).digest()


def issue_token(openid: str) -> str:
    ts = str(int(time.time()))
    sig = hmac.new(_hmac_key(), f'{openid}\n{ts}'.encode(), hashlib.sha256).hexdigest()[:32]
    openid_b64 = base64.urlsafe_b64encode(openid.encode()).decode()
    return f'v1.{openid_b64}.{ts}.{sig}'


def parse_token(token: str):
    """校验凭据，通过返回 openid，任何不合法返回 None。"""
    if not token:
        return None
    parts = token.split('.')
    if len(parts) != 4 or parts[0] != 'v1':
        return None
    _, openid_b64, ts, sig = parts
    try:
        openid = base64.urlsafe_b64decode(openid_b64.encode()).decode('utf-8')
        issued = int(ts)
    except (ValueError, UnicodeDecodeError):
        return None
    if not openid or abs(time.time() - issued) > TOKEN_TTL:
        return None
    expect = hmac.new(_hmac_key(), f'{openid}\n{ts}'.encode(), hashlib.sha256).hexdigest()[:32]
    if not hmac.compare_digest(expect, sig):
        return None
    return openid


def get_openid(request: Request):
    """从 X-Auth-Token 头解析 openid（小程序每次启动静默登录换取）。"""
    return parse_token(request.headers.get('x-auth-token', ''))


# ---------------------------------------------------------------------------
# 微信 API 封装
# ---------------------------------------------------------------------------

_token_lock = asyncio.Lock()
_access_token = {'value': '', 'expires': 0.0}


def _configured() -> bool:
    return bool(os.getenv('WX_APPID', '') and os.getenv('WX_APPSECRET', ''))


def _strict() -> bool:
    return os.getenv('WX_SEC_STRICT', '0') == '1'


async def _get_access_token() -> str:
    if not _configured():
        raise WxApiError('WX_APPID/WX_APPSECRET 未配置')
    now = time.time()
    if _access_token['value'] and now < _access_token['expires']:
        return _access_token['value']
    async with _token_lock:
        if _access_token['value'] and time.time() < _access_token['expires']:
            return _access_token['value']
        try:
            async with httpx.AsyncClient(timeout=10) as client:
                resp = await client.post(STABLE_TOKEN_URL, json={
                    'grant_type': 'client_credential',
                    'appid': os.getenv('WX_APPID', ''),
                    'secret': os.getenv('WX_APPSECRET', ''),
                })
                data = resp.json()
        except (httpx.HTTPError, ValueError) as e:
            raise WxApiError(f'stable_token 请求失败: {e}')
        token = data.get('access_token', '')
        if not token:
            # 40001 密钥错误等：不缓存失败结果，下次重试
            raise WxApiError(f"stable_token errcode={data.get('errcode')}")
        _access_token['value'] = token
        _access_token['expires'] = time.time() + min(int(data.get('expires_in', 7200)) - 300, STABLE_TOKEN_TTL)
        return token


async def _code2session(code: str) -> dict:
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.get(CODE2SESSION_URL, params={
                'appid': os.getenv('WX_APPID', ''),
                'secret': os.getenv('WX_APPSECRET', ''),
                'js_code': code,
                'grant_type': 'authorization_code',
            })
            data = resp.json()
    except (httpx.HTTPError, ValueError) as e:
        raise WxApiError(f'code2session 请求失败: {e}')
    if data.get('errcode') not in (None, 0) or not data.get('openid'):
        raise WxApiError(f"code2session errcode={data.get('errcode')} {data.get('errmsg', '')}")
    return data


# 相同文本的检测结论缓存：sha1(openid|content) -> (过期时间, 'pass'|'risky')
_text_cache: dict = {}


async def _msg_sec_check(openid: str, content: str) -> str:
    """文本检测，返回 'pass' | 'risky' | 'error'（error 由调用方 fail-open）。"""
    key = hashlib.sha1(f'{openid}|{content}'.encode()).hexdigest()
    hit = _text_cache.get(key)
    if hit and hit[0] > time.time():
        return hit[1]

    verdict = 'pass'
    try:
        token = await _get_access_token()
        chunks = [content[i:i + MSG_CHUNK] for i in range(0, len(content), MSG_CHUNK)]
        async with httpx.AsyncClient(timeout=10) as client:
            for chunk in chunks:
                resp = await client.post(MSG_SEC_URL, params={'access_token': token}, json={
                    'content': chunk,
                    'version': 2,
                    'scene': SCENE,
                    'openid': openid,
                })
                data = resp.json()
                if data.get('errcode') not in (None, 0):
                    raise WxApiError(f"msgSecCheck errcode={data.get('errcode')}")
                suggest = (data.get('result') or {}).get('suggest', 'pass')
                if suggest in ('risky', 'delete'):
                    verdict = 'risky'
                    break
                # 'review' 是人工复审语义，个人主体无人复审，放行
    except (WxApiError, httpx.HTTPError, ValueError) as e:
        logger.warning('msg_sec_check fail-open: %s', e)
        return 'error'

    if len(_text_cache) > 1000:
        _text_cache.clear()
    _text_cache[key] = (time.time() + TEXT_CACHE_TTL, verdict)
    return verdict


async def _media_check_async(openid: str, media_url: str) -> str:
    """图片异步检测，成功返回 trace_id，失败抛 WxApiError。"""
    token = await _get_access_token()
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.post(MEDIA_CHECK_URL, params={'access_token': token}, json={
                'media_url': media_url,
                'media_type': 2,      # 2=图片
                'version': 2,
                'scene': SCENE,
                'openid': openid,
            })
            data = resp.json()
    except (httpx.HTTPError, ValueError) as e:
        raise WxApiError(f'mediaCheckAsync 请求失败: {e}')
    trace_id = data.get('trace_id', '')
    if data.get('errcode') not in (None, 0) or not trace_id:
        raise WxApiError(f"mediaCheckAsync errcode={data.get('errcode')}")
    return str(trace_id)


# ---------------------------------------------------------------------------
# 图片检测登记表：trace_id -> 记录；文件名反查同一记录
# ---------------------------------------------------------------------------

_media_lock = threading.Lock()
_media: dict = {}          # trace_id -> {'names': [...], 'status': ..., 'outputs': [...], 'ts': ...}
_media_by_name: dict = {}  # 源图文件名 -> trace_id（status: pending/pass/risky/skip/error）


def _purge_media_locked(now: float) -> None:
    expired = [tid for tid, rec in _media.items() if now - rec['ts'] > MEDIA_TTL]
    for tid in expired:
        rec = _media.pop(tid, None)
        if rec:
            for name in rec['names']:
                if _media_by_name.get(name) == tid:
                    _media_by_name.pop(name, None)


def _put_record(name: str, status: str, trace_id: str = '') -> None:
    tid = trace_id or f'local_{name}'
    with _media_lock:
        _media[tid] = {'names': [name], 'status': status, 'outputs': [], 'ts': time.time()}
        _media_by_name[name] = tid


def _record_by_name(name: str):
    tid = _media_by_name.get(name)
    if not tid:
        return None
    with _media_lock:
        return _media.get(tid)


def _quiet_remove(path: str) -> None:
    try:
        os.remove(path)
    except OSError:
        pass


async def register_media_check(request: Request, names: list) -> None:
    """图片上传落盘后登记微信异步检测；结果经消息推送回调更新。"""
    with _media_lock:
        _purge_media_locked(time.time())

    openid = get_openid(request)
    base = os.getenv('PUBLIC_BASE_URL', '').rstrip('/')
    if not openid:
        if _strict():
            raise HTTPException(status_code=401, detail=NO_AUTH_MSG)
        for name in names:      # 灰度期旧版本无凭据：跳过检测
            _put_record(name, 'skip')
        return
    if not _configured() or not base:
        for name in names:      # 本地开发未配置微信凭据/公网地址：跳过检测
            _put_record(name, 'skip')
        return

    for name in names:
        try:
            trace_id = await _media_check_async(openid, f'{base}/api/tools/file/{name}')
            _put_record(name, 'pending', trace_id)
        except WxApiError as e:
            logger.warning('media_check fail-open: %s %s', name, e)
            _put_record(name, 'error')


async def wait_media_ok(names: list, timeout: float = 8.0) -> None:
    """处理前等待异步检测结果：risky -> 400；pending 轮询至超时后放行
    （回调晚到仍会删源图 + 衍生产物，最终一致；外泄窗口不超过文件 2 小时 TTL）。"""
    deadline = time.time() + timeout
    while True:
        statuses = []
        for name in names:
            rec = _record_by_name(name)
            statuses.append(rec['status'] if rec else 'skip')
        if 'risky' in statuses:
            raise HTTPException(status_code=400, detail=VIOLATION_MSG)
        if all(s in ('pass', 'skip', 'error') for s in statuses):
            return
        if time.time() >= deadline:
            logger.warning('media_check pending timeout, fail-open: %s', names)
            return
        await asyncio.sleep(0.8)


def register_outputs(names: list, data) -> None:
    """把处理产物挂回源图记录（filename 单文件 / filenames 图集），违规回调时一并删除。"""
    outputs = []
    if isinstance(data, dict):
        if data.get('filename'):
            outputs.append(str(data['filename']))
        for f in (data.get('filenames') or []):
            outputs.append(str(f))
    if not outputs:
        return
    for name in names:
        rec = _record_by_name(name)
        if rec:
            with _media_lock:
                rec['outputs'].extend(outputs)


# ---------------------------------------------------------------------------
# 供 tools.py 调用的文本检测统一入口
# ---------------------------------------------------------------------------

async def ensure_text_ok(request: Request, text: str) -> None:
    """用户提交文本统一检测：risky -> 400 统一话术；微信故障放行（fail-open）。"""
    if not text or not text.strip():
        return
    if not _configured():
        return      # 未配置凭据：本地开发直接放行
    openid = get_openid(request)
    if not openid:
        if _strict():
            raise HTTPException(status_code=401, detail=NO_AUTH_MSG)
        return      # 灰度期旧版本无凭据，放行
    if await _msg_sec_check(openid, text) == 'risky':
        raise HTTPException(status_code=400, detail=VIOLATION_MSG)


# ---------------------------------------------------------------------------
# HTTP 端点
# ---------------------------------------------------------------------------

_login_rate: dict = defaultdict(deque)
_login_rate_lock = threading.Lock()


def _client_ip(request: Request) -> str:
    """nginx 反代场景取真实 IP：X-Real-IP > XFF 首段 > 连接对端（与 track.py 一致）。"""
    real_ip = request.headers.get('x-real-ip', '').strip()
    if real_ip:
        return real_ip
    xff = request.headers.get('x-forwarded-for', '')
    first = xff.split(',')[0].strip() if xff else ''
    if first:
        return first
    return request.client.host if request.client else 'unknown'


def _allow_login(ip: str) -> bool:
    now = time.time()
    with _login_rate_lock:
        if len(_login_rate) > 4096:
            for k in list(_login_rate.keys()):
                q0 = _login_rate[k]
                if not q0 or now - q0[0] > LOGIN_WINDOW:
                    _login_rate.pop(k, None)
        q = _login_rate[ip]
        while q and now - q[0] > LOGIN_WINDOW:
            q.popleft()
        if len(q) >= LOGIN_RATE:
            return False
        q.append(now)
        return True


class LoginBody(BaseModel):
    code: str = Field(min_length=1, max_length=128)


@router.post('/login', summary='微信登录：code 换 openid + 签发凭据 token')
async def wx_login(body: LoginBody, request: Request):
    if not _allow_login(_client_ip(request)):
        return {'code': 429, 'message': '操作过于频繁，请稍后再试'}
    if not _configured():
        return {'code': 503, 'message': '服务未配置'}
    try:
        data = await _code2session(body.code.strip())
    except WxApiError as e:
        # code 已用过/无效或微信侧故障：前端都会走本地兜底，下次启动自动重试
        logger.warning('wx_login fail: %s', e)
        return {'code': 502, 'message': '登录失败，请重试'}
    openid = data['openid']
    return {'code': 200, 'data': {
        'user': {'openid': openid, 'nickname': '微信用户', 'source': 'wx'},
        'session': {'token': issue_token(openid),
                    'expiresAt': int((time.time() + TOKEN_TTL) * 1000)},
    }}


def _push_sig_ok(request: Request) -> bool:
    token = os.getenv('WX_PUSH_TOKEN', '')
    if not token:
        return False
    signature = request.query_params.get('signature', '')
    timestamp = request.query_params.get('timestamp', '')
    nonce = request.query_params.get('nonce', '')
    expect = hashlib.sha1(''.join(sorted([token, timestamp, nonce])).encode()).hexdigest()
    return hmac.compare_digest(expect, signature)


@router.get('/push', summary='微信消息推送握手（小程序后台「消息推送」配置本 URL）')
async def wx_push_handshake(request: Request):
    if not _push_sig_ok(request):
        raise HTTPException(status_code=403, detail='invalid signature')
    return PlainTextResponse(request.query_params.get('echostr', ''))


def _parse_push_xml(raw: bytes) -> dict:
    """明文模式按 JSON 优先；数据格式配成 XML 时做最小兜底解析。"""
    text = raw.decode('utf-8', 'ignore')

    def pick(tag: str) -> str:
        m = re.search(rf'<{tag}>(?:<!\[CDATA\[(.*?)\]\]>|(.*?))</{tag}>', text)
        return (m.group(1) or m.group(2) or '') if m else ''

    return {'Event': pick('Event'),
            'trace_id': pick('trace_id'),
            'result': {'suggest': pick('suggest')}}


@router.post('/push', summary='微信消息推送：mediaCheckAsync 检测结果回调')
async def wx_push_event(request: Request):
    if not _push_sig_ok(request):
        raise HTTPException(status_code=403, detail='invalid signature')
    raw = await request.body()
    try:
        body = json.loads(raw)
    except ValueError:
        body = _parse_push_xml(raw)

    if body.get('Event') == 'wxa_media_check':
        _handle_media_push(body)
    return PlainTextResponse('success')


def _handle_media_push(body: dict) -> None:
    trace_id = str(body.get('trace_id') or '')
    result = body.get('result') if isinstance(body.get('result'), dict) else {}
    suggest = str(result.get('suggest') or '')
    with _media_lock:
        rec = _media.get(trace_id)
        if rec is None:
            return
        rec['status'] = 'risky' if suggest in ('risky', 'delete') else 'pass'
        doomed = list(rec['names']) + list(rec['outputs'])
    if rec['status'] == 'risky':
        for name in doomed:
            _quiet_remove(os.path.join(TOOLS_DIR, name))
        logger.info('media_check risky: trace_id=%s removed %d file(s)', trace_id, len(doomed))


# ---------------------------------------------------------------------------
# 一次性订阅消息收集与下发（油价调整 / 每日早报 / 节日祝福）
# ---------------------------------------------------------------------------

SUBSCRIBE_SEND_URL = 'https://api.weixin.qq.com/cgi-bin/message/subscribe/send'
SUBSCRIBE_FILE = os.path.join('download', 'wx_subscribes.json')
SCHEDULES_FILE = os.path.join('download', 'wx_schedules.json')
USER_PREFS_FILE = os.path.join('download', 'wx_user_prefs.json')
SCHEDULE_TEMPLATE_ID = 'J_9t6tkb5vR38s78qwABdTYm4YXMLhhIR7zX6GHEWKc'
ALLOWED_SUBSCRIBE_TEMPLATES = {
    'yW76UF3lj9geE30fP44PwIlNEmQ0xQwafYusuuJ9pmo': 'oil',
    'tyeXXfnhxIY0N5KZqpFjbH4nFk_pKD-NxCz1N2gj23k': 'brief',
    'N0iDipyVyo7cbpLv52QoUnb9o1juexje0J2wLVVSf40': 'festival',
    SCHEDULE_TEMPLATE_ID: 'schedule',
}
_sub_lock = threading.Lock()


def _load_subscribes() -> dict:
    if not os.path.isfile(SUBSCRIBE_FILE):
        return {}
    try:
        with open(SUBSCRIBE_FILE, 'r', encoding='utf-8') as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_subscribes(data: dict) -> None:
    os.makedirs(os.path.dirname(SUBSCRIBE_FILE), exist_ok=True)
    tmp = SUBSCRIBE_FILE + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, SUBSCRIBE_FILE)


class SubscribeRequest(BaseModel):
    template_id: str = Field(max_length=128)
    scene: str = Field(default='', max_length=32)
    prov: str = Field(default='', max_length=16)


class ScheduleItemRequest(BaseModel):
    kind: str = Field(max_length=24)               # countdown | mortgage
    title: str = Field(max_length=32)
    note: str = Field(default='', max_length=40)
    target_date: str = Field(default='', max_length=16)  # YYYY-MM-DD (countdown)
    repay_day: int = Field(default=0, ge=0, le=28)       # 1~28 (mortgage)
    remind_before_days: int = Field(default=1, ge=0, le=7)
    page: str = Field(default='pages/fun/countdown/countdown', max_length=128)


class SubscribeSendRequest(BaseModel):
    template_id: str = Field(max_length=128)
    page: str = Field(default='pages/home/home', max_length=128)
    data: dict


@router.post('/subscribe', summary='记录用户一次性订阅授权（+1 次下发额度）')
async def record_subscribe(body: SubscribeRequest, request: Request):
    if body.template_id not in ALLOWED_SUBSCRIBE_TEMPLATES:
        raise HTTPException(status_code=400, detail='未知的订阅模板 ID')
    token = request.headers.get('x-auth-token', '').strip()
    openid = parse_token(token)
    if not openid:
        raise HTTPException(status_code=401, detail=NO_AUTH_MSG)

    with _sub_lock:
        store = _load_subscribes()
        tpl_bucket = store.setdefault(body.template_id, {})
        tpl_bucket[openid] = int(tpl_bucket.get(openid, 0)) + 1
        _save_subscribes(store)
        remaining = tpl_bucket[openid]
        if body.prov:
            prefs = _load_json_file(USER_PREFS_FILE, {})
            prefs.setdefault(openid, {})['prov'] = body.prov[:16]
            _save_json_file(USER_PREFS_FILE, prefs)

    return {'code': 200, 'data': {'template_id': body.template_id, 'remaining': remaining}}


def _load_json_file(path: str, default):
    if not os.path.isfile(path):
        return default
    try:
        with open(path, 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default


def _save_json_file(path: str, data) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, path)


@router.post('/schedule', summary='登记倒数日或房贷还款日提醒（配合日程提醒模板定时推送）')
async def upsert_schedule(body: ScheduleItemRequest, request: Request):
    token = request.headers.get('x-auth-token', '').strip()
    openid = parse_token(token)
    if not openid:
        raise HTTPException(status_code=401, detail=NO_AUTH_MSG)
    if body.kind not in ('countdown', 'mortgage'):
        raise HTTPException(status_code=400, detail='不支持的提醒类型')

    item_id = f"{body.kind}:{body.title.strip()[:20]}"
    with _sub_lock:
        all_sched = _load_json_file(SCHEDULES_FILE, {})
        user_list = [x for x in (all_sched.get(openid) or []) if x.get('id') != item_id]
        user_list.append({
            'id': item_id,
            'kind': body.kind,
            'title': body.title.strip()[:20],
            'note': body.note.strip()[:20],
            'target_date': body.target_date.strip()[:10],
            'repay_day': body.repay_day,
            'remind_before_days': body.remind_before_days,
            'page': body.page or 'pages/home/home',
        })
        all_sched[openid] = user_list[-20:]
        _save_json_file(SCHEDULES_FILE, all_sched)
    return {'code': 200, 'data': {'id': item_id, 'count': len(all_sched[openid])}}


@router.get('/subscribe/stats', summary='查看各订阅模板当前待推送人数与总额度')
async def subscribe_stats():
    with _sub_lock:
        store = _load_subscribes()
    by_template = {}
    for tpl_id, scene in ALLOWED_SUBSCRIBE_TEMPLATES.items():
        bucket = store.get(tpl_id) or {}
        active = {k: v for k, v in bucket.items() if int(v) > 0}
        by_template[tpl_id] = {
            'scene': scene,
            'users': len(active),
            'quota': sum(int(v) for v in active.values()),
        }
    return {'code': 200, 'data': by_template}


@router.post('/subscribe/send', summary='向已授权订阅用户批量下发一次服务通知（需 X-Admin-Token）')
async def send_subscribe_batch(body: SubscribeSendRequest, request: Request):
    admin_secret = os.getenv('WX_PUSH_ADMIN_TOKEN') or os.getenv('OVERSEAS_TOKEN') or ''
    req_secret = request.headers.get('x-admin-token', '').strip()
    if not admin_secret or not hmac.compare_digest(req_secret, admin_secret):
        raise HTTPException(status_code=403, detail='未授权的推送请求')
    if body.template_id not in ALLOWED_SUBSCRIBE_TEMPLATES:
        raise HTTPException(status_code=400, detail='未知的订阅模板 ID')

    access_token = await _get_access_token()
    with _sub_lock:
        store = _load_subscribes()
        bucket = store.get(body.template_id) or {}
        targets = [oid for oid, cnt in bucket.items() if int(cnt) > 0]

    sent = 0
    failed = 0
    async with httpx.AsyncClient(timeout=15) as client:
        for oid in targets:
            try:
                resp = await client.post(
                    SUBSCRIBE_SEND_URL,
                    params={'access_token': access_token},
                    json={
                        'touser': oid,
                        'template_id': body.template_id,
                        'page': body.page,
                        'data': body.data,
                        'miniprogram_state': 'formal',
                    },
                )
                res_json = resp.json()
                if res_json.get('errcode') == 0:
                    sent += 1
                    with _sub_lock:
                        store = _load_subscribes()
                        cur = int((store.get(body.template_id) or {}).get(oid, 0))
                        if cur > 1:
                            store[body.template_id][oid] = cur - 1
                        elif body.template_id in store:
                            store[body.template_id].pop(oid, None)
                        _save_subscribes(store)
                else:
                    failed += 1
                    # 43101 用户拒绝接受消息时清掉本地额度，避免反复失败
                    if res_json.get('errcode') == 43101:
                        with _sub_lock:
                            store = _load_subscribes()
                            if body.template_id in store:
                                store[body.template_id].pop(oid, None)
                                _save_subscribes(store)
            except Exception:
                failed += 1

    return {'code': 200, 'data': {'sent': sent, 'failed': failed, 'targets': len(targets)}}


# ---------------------------------------------------------------------------
# 全自动定时订阅唤醒引擎（08:00 早报 / 18:00 油价前夜 / 09:00 节日，幂等防重发）
# ---------------------------------------------------------------------------

PUSH_LOG_FILE = os.path.join('download', 'wx_push_log.json')
SCENE_TO_TEMPLATE = {v: k for k, v in ALLOWED_SUBSCRIBE_TEMPLATES.items()}
FIXED_FESTIVALS = {
    '01-01': '元旦快乐',
    '02-14': '情人节快乐',
    '05-01': '五一劳动节快乐',
    '10-01': '国庆节快乐',
    '12-25': '圣诞节快乐',
}


def _load_push_log() -> dict:
    if not os.path.isfile(PUSH_LOG_FILE):
        return {'sent_keys': [], 'history': []}
    try:
        with open(PUSH_LOG_FILE, 'r', encoding='utf-8') as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {'sent_keys': [], 'history': []}
    except Exception:
        return {'sent_keys': [], 'history': []}


def _save_push_log(data: dict) -> None:
    os.makedirs(os.path.dirname(PUSH_LOG_FILE), exist_ok=True)
    data['sent_keys'] = (data.get('sent_keys') or [])[-120:]
    data['history'] = (data.get('history') or [])[-40:]
    tmp = PUSH_LOG_FILE + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, PUSH_LOG_FILE)


async def _dispatch_subscribe_internal(template_id: str, page: str, data: dict) -> dict:
    with _sub_lock:
        store = _load_subscribes()
        bucket = store.get(template_id) or {}
        targets = [oid for oid, cnt in bucket.items() if int(cnt) > 0]
    if not targets:
        return {'sent': 0, 'failed': 0, 'targets': 0}

    access_token = await _get_access_token()
    sent, failed = 0, 0
    async with httpx.AsyncClient(timeout=15) as client:
        for oid in targets:
            try:
                resp = await client.post(
                    SUBSCRIBE_SEND_URL,
                    params={'access_token': access_token},
                    json={
                        'touser': oid,
                        'template_id': template_id,
                        'page': page,
                        'data': data,
                        'miniprogram_state': 'formal',
                    },
                )
                res_json = resp.json()
                if res_json.get('errcode') == 0:
                    sent += 1
                    with _sub_lock:
                        store = _load_subscribes()
                        cur = int((store.get(template_id) or {}).get(oid, 0))
                        if cur > 1:
                            store[template_id][oid] = cur - 1
                        elif template_id in store:
                            store[template_id].pop(oid, None)
                        _save_subscribes(store)
                else:
                    failed += 1
                    logger.warning('subscribe_send fail tpl=%s oid=%s errcode=%s errmsg=%s',
                                   template_id[:8], oid[:8], res_json.get('errcode'), res_json.get('errmsg'))
                    if res_json.get('errcode') == 43101:
                        with _sub_lock:
                            store = _load_subscribes()
                            if template_id in store:
                                store[template_id].pop(oid, None)
                                _save_subscribes(store)
            except Exception:
                failed += 1
    return {'sent': sent, 'failed': failed, 'targets': len(targets)}


async def _run_auto_push_tick():
    from datetime import datetime, timedelta, timezone
    tz8 = timezone(timedelta(hours=8))
    now = datetime.now(tz8)
    today = now.strftime('%Y-%m-%d')
    md = now.strftime('%m-%d')
    hh = now.hour

    log_data = _load_push_log()
    sent_keys = set(log_data.get('sent_keys') or [])

    async def _try_push(scene: str, page: str, payload: dict):
        key = f'{today}:{scene}'
        if key in sent_keys:
            return
        tpl_id = SCENE_TO_TEMPLATE.get(scene)
        if not tpl_id:
            return
        res = await _dispatch_subscribe_internal(tpl_id, page, payload)
        if res['targets'] > 0:
            log_data.setdefault('sent_keys', []).append(key)
            log_data.setdefault('history', []).append({
                'ts': now.isoformat(timespec='seconds'),
                'scene': scene,
                **res,
            })
            _save_push_log(log_data)
            logger.info('auto_push scene=%s targets=%d sent=%d failed=%d', scene, res['targets'], res['sent'], res['failed'])

    # 1. 每日早报 08:00~08:59（日报提醒模板：time1 / thing2 / thing3 / thing19）
    if hh == 8:
        await _try_push('brief', 'pages/daily/brief/brief', {
            'time1': {'value': now.strftime('%Y年%m月%d日 %H:%M')},
            'thing2': {'value': '今日油价金价与精选早报已更新'},
            'thing3': {'value': '点击查看今日金价油价与精选资讯'},
            'thing19': {'value': '每日早报'},
        })

    # 2. 公历重要节日 & 个人日程提醒（倒数日/房贷还款日） 09:00~09:59
    if hh == 9:
        if md in FIXED_FESTIVALS:
            fest_name = FIXED_FESTIVALS[md].replace('快乐', '') or FIXED_FESTIVALS[md]
            await _try_push('festival', 'pages/fun/countdown/countdown', {
                'thing1': {'value': fest_name[:20]},
                'time2': {'value': now.strftime('%Y年%m月%d日')},
                'thing3': {'value': f'{FIXED_FESTIVALS[md]}，祝您万事顺意'[:20]},
            })
        # 扫描用户登记的倒数日与房贷每月还款日，使用日程提醒模板精准单发
        try:
            await _run_personal_schedule_push(now, today, log_data, sent_keys)
        except Exception as e:
            logger.warning('personal_schedule_push error: %s', e)

    # 3. 油价调价前夜 18:00~18:59（油价调整模板：按用户所在省份精准推送 92# 油价）
    if hh == 18:
        try:
            async with httpx.AsyncClient(timeout=8) as c:
                r = await c.get('http://127.0.0.1:8091/api/daily/oil')
                oil_data = (r.json() or {}).get('data') or {}
                next_adj = str(oil_data.get('next_adj') or '')
                tomorrow = (now + timedelta(days=1)).strftime('%Y-%m-%d')
                if tomorrow in next_adj or today in next_adj:
                    provs = oil_data.get('provinces') or []
                    prov_map = {p.get('prov'): p.get('p92') for p in provs if isinstance(p, dict) and p.get('prov') and p.get('p92')}
                    p92_vals = list(prov_map.values())
                    avg92 = round(sum(p92_vals) / len(p92_vals), 2) if p92_vals else 8.00
                    adj_date_str = next_adj[:10] if len(next_adj) >= 10 else tomorrow
                    try:
                        adj_dt = datetime.strptime(adj_date_str, '%Y-%m-%d').strftime('%Y年%m月%d日')
                    except Exception:
                        adj_dt = now.strftime('%Y年%m月%d日')
                    await _dispatch_oil_by_province(today, adj_dt, prov_map, avg92, now, log_data, sent_keys)
        except Exception:
            pass


async def _send_single_subscribe(client: httpx.AsyncClient, access_token: str, oid: str, tpl_id: str, page: str, data: dict) -> bool:
    try:
        resp = await client.post(
            SUBSCRIBE_SEND_URL,
            params={'access_token': access_token},
            json={'touser': oid, 'template_id': tpl_id, 'page': page, 'data': data, 'miniprogram_state': 'formal'},
        )
        res_json = resp.json()
        if res_json.get('errcode') == 0:
            with _sub_lock:
                store = _load_subscribes()
                cur = int((store.get(tpl_id) or {}).get(oid, 0))
                if cur > 1:
                    store[tpl_id][oid] = cur - 1
                elif tpl_id in store:
                    store[tpl_id].pop(oid, None)
                _save_subscribes(store)
            return True
        logger.warning('subscribe_send fail tpl=%s oid=%s errcode=%s errmsg=%s',
                       tpl_id[:8], oid[:8], res_json.get('errcode'), res_json.get('errmsg'))
        if res_json.get('errcode') == 43101:
            with _sub_lock:
                store = _load_subscribes()
                if tpl_id in store:
                    store[tpl_id].pop(oid, None)
                    _save_subscribes(store)
    except Exception:
        pass
    return False


async def _run_personal_schedule_push(now, today: str, log_data: dict, sent_keys: set):
    from datetime import timedelta
    with _sub_lock:
        store = _load_subscribes()
        quota_map = dict(store.get(SCHEDULE_TEMPLATE_ID) or {})
        all_sched = _load_json_file(SCHEDULES_FILE, {})
    if not quota_map or not all_sched:
        return
    tomorrow_dt = now + timedelta(days=1)
    access_token = None
    sent_cnt, fail_cnt = 0, 0
    async with httpx.AsyncClient(timeout=15) as client:
        for oid, items in all_sched.items():
            if int(quota_map.get(oid, 0)) <= 0:
                continue
            for item in (items or []):
                sid = item.get('id') or ''
                dedup_key = f'{today}:sched:{oid[:8]}:{sid}'
                if dedup_key in sent_keys:
                    continue
                hit = False
                target_dt_str = today
                if item.get('kind') == 'mortgage':
                    repay_day = int(item.get('repay_day') or 0)
                    if repay_day > 0 and tomorrow_dt.day == repay_day:
                        hit = True
                        target_dt_str = tomorrow_dt.strftime('%Y年%m月%d日')
                elif item.get('kind') == 'countdown':
                    tdate = str(item.get('target_date') or '')
                    before = int(item.get('remind_before_days') or 0)
                    expect_day = (now + timedelta(days=before)).strftime('%Y-%m-%d')
                    if tdate and (tdate == expect_day or tdate == today):
                        hit = True
                        target_dt_str = f"{tdate[:4]}年{tdate[5:7]}月{tdate[8:10]}日" if len(tdate) == 10 else today
                if not hit:
                    continue
                if not access_token:
                    access_token = await _get_access_token()
                payload = {
                    'thing1': {'value': (item.get('title') or '日程提醒')[:20]},
                    'time3': {'value': now.strftime('%Y年%m月%d日 %H:%M')},
                    'thing5': {'value': (item.get('note') or '点击进入小程序查看详情')[:20]},
                    'time15': {'value': f'{target_dt_str} 09:00'},
                    'time17': {'value': f'{target_dt_str} 23:59'},
                }
                ok = await _send_single_subscribe(client, access_token, oid, SCHEDULE_TEMPLATE_ID, item.get('page') or 'pages/home/home', payload)
                if ok:
                    sent_cnt += 1
                    sent_keys.add(dedup_key)
                    log_data.setdefault('sent_keys', []).append(dedup_key)
                else:
                    fail_cnt += 1
    if sent_cnt or fail_cnt:
        log_data.setdefault('history', []).append({
            'ts': now.isoformat(timespec='seconds'),
            'scene': 'schedule',
            'targets': sent_cnt + fail_cnt,
            'sent': sent_cnt,
            'failed': fail_cnt,
        })
        _save_push_log(log_data)


async def _dispatch_oil_by_province(today: str, adj_dt: str, prov_map: dict, avg92: float, now, log_data: dict, sent_keys: set):
    key = f'{today}:oil'
    if key in sent_keys:
        return
    tpl_id = SCENE_TO_TEMPLATE['oil']
    with _sub_lock:
        store = _load_subscribes()
        bucket = dict(store.get(tpl_id) or {})
        prefs = _load_json_file(USER_PREFS_FILE, {})
    targets = [oid for oid, cnt in bucket.items() if int(cnt) > 0]
    if not targets:
        return
    access_token = await _get_access_token()
    sent, failed = 0, 0
    async with httpx.AsyncClient(timeout=15) as client:
        for oid in targets:
            prov = (prefs.get(oid) or {}).get('prov') or ''
            p92 = prov_map.get(prov) or avg92
            tip_text = f'{prov}油价明晚将调，点此查省价' if prov else '新一轮调价窗口将启，点此查省价'
            ok = await _send_single_subscribe(client, access_token, oid, tpl_id, 'pages/daily/oil/oil', {
                'amount2': {'value': '0.00元'},
                'date3': {'value': adj_dt},
                'thing4': {'value': tip_text[:20]},
                'thing5': {'value': f'{prov}92#汽油'[:20] if prov else '92#汽油'},
                'amount6': {'value': f'{float(p92):.2f}元'},
            })
            if ok:
                sent += 1
            else:
                failed += 1
    log_data.setdefault('sent_keys', []).append(key)
    log_data.setdefault('history', []).append({
        'ts': now.isoformat(timespec='seconds'),
        'scene': 'oil',
        'targets': len(targets),
        'sent': sent,
        'failed': failed,
    })
    _save_push_log(log_data)


RADAR_WATCH_FILE = os.path.join(DOWNLOAD_DIR, 'radar_watches.json')


class RadarWatchBody(BaseModel):
    profile_url: str = Field(min_length=5, max_length=500)
    nickname: str = Field(default='对标博主', max_length=40)
    sec_uid: str = Field(default='', max_length=128)
    last_aweme_id: str = Field(default='', max_length=64)
    avg_digg: int = Field(default=0, ge=0)


@router.post('/radar_watch', summary='v1.14.0 登记对标博主爆款自动监控（微信主动推送）')
async def register_radar_watch(body: RadarWatchBody, request: Request):
    openid = get_openid(request)
    if not openid:
        raise HTTPException(status_code=401, detail='请先登录小程序后再开启监控')
    with _sub_lock:
        watches = _load_json_file(RADAR_WATCH_FILE, {})
        bucket = list(watches.get(openid) or [])
        bucket = [x for x in bucket if x.get('profile_url') != body.profile_url]
        bucket.insert(0, {
            'profile_url': body.profile_url,
            'nickname': body.nickname or '对标博主',
            'sec_uid': body.sec_uid,
            'last_aweme_id': body.last_aweme_id,
            'avg_digg': int(body.avg_digg or 0),
            'updated_at': int(time.time()),
        })
        watches[openid] = bucket[:5]
        _save_json_file(RADAR_WATCH_FILE, watches)
    return {'code': 200, 'data': {'count': len(watches[openid])}}


async def _dispatch_radar_monitors():
    """每 6 小时自动巡检用户监控的抖音对标博主，有新爆款则通过 17406 主动微信召回。"""
    from crawlers.hybrid.hybrid_crawler import HybridCrawler
    tz8 = timezone(timedelta(hours=8))
    now = datetime.now(tz8)
    slot = f"{now.strftime('%Y-%m-%d')}:radar:{now.hour // 6}"
    log_data = _load_push_log()
    sent_keys = set(log_data.get('sent_keys') or [])
    if slot in sent_keys:
        return
    with _sub_lock:
        watches = _load_json_file(RADAR_WATCH_FILE, {})
        store = _load_subscribes()
        quota_map = dict(store.get(SCHEDULE_TEMPLATE_ID) or {})
    if not watches:
        return

    crawler = HybridCrawler()
    access_token = ''
    sent, failed = 0, 0
    changed = False
    async with httpx.AsyncClient(timeout=15) as client:
        for oid, items in list(watches.items()):
            if int(quota_map.get(oid, 0)) <= 0:
                continue
            for item in (items or []):
                sec_uid = item.get('sec_uid') or ''
                if not sec_uid:
                    continue
                try:
                    res = await crawler.DouyinWebCrawler.fetch_user_post_videos(sec_uid, 0, 6)
                    awemes = (res or {}).get('aweme_list') or []
                    if not awemes:
                        continue
                    newest = awemes[0]
                    newest_id = str(newest.get('aweme_id') or '')
                    if not newest_id or newest_id == str(item.get('last_aweme_id') or ''):
                        continue
                    digg = int(((newest.get('statistics') or {}).get('digg_count')) or 0)
                    avg_d = max(100, int(item.get('avg_digg') or 0))
                    is_hot = digg >= avg_d * 2
                    item['last_aweme_id'] = newest_id
                    changed = True
                    if not access_token:
                        access_token = await _get_access_token()
                    nick = (item.get('nickname') or '对标博主')[:10]
                    title_txt = f"{nick}{'出新爆款了' if is_hot else '更新了新作品'}"
                    note_txt = f"当前赞 {digg}，点击一键拆解台词分镜"
                    ok = await _send_single_subscribe(
                        client, access_token, oid, SCHEDULE_TEMPLATE_ID,
                        'pages/creator/radar/radar',
                        {
                            'thing1': {'value': title_txt[:20]},
                            'time3': {'value': now.strftime('%Y年%m月%d日 %H:%M')},
                            'thing5': {'value': note_txt[:20]},
                            'time15': {'value': now.strftime('%Y年%m月%d日 %H:%M')},
                            'time17': {'value': now.strftime('%Y年%m月%d日 23:59')},
                        },
                    )
                    if ok:
                        sent += 1
                    else:
                        failed += 1
                except Exception as e:
                    logger.warning('radar_monitor check err %s: %s', sec_uid[:12], e)
    if changed:
        with _sub_lock:
            _save_json_file(RADAR_WATCH_FILE, watches)
    if sent or failed:
        log_data.setdefault('sent_keys', []).append(slot)
        log_data.setdefault('history', []).append({
            'ts': now.isoformat(timespec='seconds'),
            'scene': 'radar_monitor',
            'targets': sent + failed,
            'sent': sent,
            'failed': failed,
        })
        _save_push_log(log_data)


async def auto_subscribe_scheduler_loop():
    """后台轻量化定时调度协程（每 15 分钟检查一次，无外部依赖）。"""
    await asyncio.sleep(30)
    while True:
        try:
            if _configured():
                await _run_auto_push_tick()
                await _dispatch_radar_monitors()
        except Exception as e:
            logger.warning('auto_subscribe_scheduler error: %s', e)
        await asyncio.sleep(900)


@router.get('/subscribe/logs', summary='查看自动订阅推送历史日志')
async def subscribe_push_logs():
    data = _load_push_log()
    return {'code': 200, 'data': (data.get('history') or [])[-20:]}
