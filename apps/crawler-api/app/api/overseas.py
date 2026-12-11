"""海外节点智能分流助手（v2.0）

当国内服务器（阿里云）配置了 OVERSEAS_BASE_URL（如海外节点 204.152.221.172 的同源 crawler-api）：
- 遇到 TikTok / YouTube 等海外平台链接时，自动将解析请求转发给海外节点；
- 遇到海外 CDN 媒体链接时，通过海外节点流式透传（StreamingResponse），不落盘不占内存；
- 通过 X-Internal-Token 鉴权，并带 X-Overseas-Hop 防回环。
"""
import os
from urllib.parse import urlparse
from typing import Optional

import httpx
from fastapi import Request
from fastapi.responses import StreamingResponse

OVERSEAS_PARSE_HOSTS = (
    "tiktok.com",
    "tiktokv.com",
    "youtube.com",
    "youtu.be",
)

OVERSEAS_MEDIA_HOSTS = (
    "tiktok.com",
    "tiktokcdn.com",
    "tiktokcdn-us.com",
    "tiktokcdn-eu.com",
    "tiktokv.com",
    "muscdn.com",
    "byteoversea.com",
    "ibytedtos.com",
    "googlevideo.com",
    "ytimg.com",
)


def get_overseas_base() -> str:
    return (os.getenv("OVERSEAS_BASE_URL") or "").strip().rstrip("/")


def get_overseas_token() -> str:
    return (os.getenv("OVERSEAS_TOKEN") or "").strip()


def get_overseas_verify() -> bool:
    if os.getenv("OVERSEAS_TLS_INSECURE", "").strip() in ("1", "true", "yes"):
        return False
    base = get_overseas_base()
    if not base.startswith("https://"):
        return True
    host = (urlparse(base).hostname or "").strip()
    # 纯 IP 的自签 HTTPS 中转节点跳过域名证书校验（仍受 TLS 加密保护防 DPI 阻断）
    return not all(part.isdigit() for part in host.split(".")) if host else True


def _host_matches(url: str, suffixes: tuple) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower()
    except Exception:
        return False
    if not host:
        return False
    return any(host == s or host.endswith("." + s) for s in suffixes)


def should_route_parse_overseas(url: str, request: Optional[Request] = None) -> bool:
    if not get_overseas_base():
        return False
    if request and request.headers.get("X-Overseas-Hop") == "1":
        return False
    return _host_matches(url, OVERSEAS_PARSE_HOSTS)


def should_route_media_overseas(url: str, request: Optional[Request] = None) -> bool:
    if not get_overseas_base():
        return False
    if request and request.headers.get("X-Overseas-Hop") == "1":
        return False
    return _host_matches(url, OVERSEAS_MEDIA_HOSTS)


def build_overseas_headers() -> dict:
    headers = {"X-Overseas-Hop": "1"}
    token = get_overseas_token()
    if token:
        headers["X-Internal-Token"] = token
    return headers


async def forward_hybrid_parse(url: str, minimal: bool) -> dict:
    base = get_overseas_base()
    target = f"{base}/api/hybrid/video_data"
    async with httpx.AsyncClient(timeout=30.0, verify=get_overseas_verify()) as client:
        resp = await client.get(
            target,
            params={"url": url, "minimal": str(minimal).lower()},
            headers=build_overseas_headers(),
        )
        resp.raise_for_status()
        payload = resp.json()
        return payload.get("data", payload)


async def forward_media_stream(
    endpoint_path: str,
    media_url: str,
    default_mime: str = "application/octet-stream",
    extra_params: Optional[dict] = None,
) -> StreamingResponse:
    """将海外节点返回的媒体流边读边透传给客户端，避免占用宿主机内存。"""
    base = get_overseas_base()
    target = f"{base}{endpoint_path}"
    params = {"url": media_url}
    if extra_params:
        for k, v in extra_params.items():
            if v:
                params[k] = v
    client = httpx.AsyncClient(
        timeout=httpx.Timeout(connect=15.0, read=120.0, write=30.0, pool=15.0),
        verify=get_overseas_verify(),
    )
    req = client.build_request("GET", target, params=params, headers=build_overseas_headers())
    resp = await client.send(req, stream=True)
    if resp.status_code >= 400:
        await resp.aclose()
        await client.aclose()
        resp.raise_for_status()

    content_type = resp.headers.get("Content-Type", default_mime)
    out_headers = {}
    if resp.headers.get("Content-Length"):
        out_headers["Content-Length"] = resp.headers["Content-Length"]
    if resp.headers.get("Content-Disposition"):
        out_headers["Content-Disposition"] = resp.headers["Content-Disposition"]

    async def iterator():
        try:
            async for chunk in resp.aiter_bytes(chunk_size=65536):
                yield chunk
        finally:
            await resp.aclose()
            await client.aclose()

    return StreamingResponse(iterator(), media_type=content_type, headers=out_headers)
