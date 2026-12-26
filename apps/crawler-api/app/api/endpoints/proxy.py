from urllib.parse import urlparse, parse_qs
import httpx
from fastapi import APIRouter, Request, Query, HTTPException
from fastapi.responses import StreamingResponse, Response
from app.api.overseas import should_route_media_overseas, forward_media_stream, get_overseas_base, build_overseas_headers, get_overseas_verify
from crawlers.tiktok.web.html_extractor import get_cached_tiktok_session, BROWSER_UA

router = APIRouter()

DEFAULT_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
}


def _apply_platform_headers(url: str, headers: dict):
    """为有防盗链校验的平台补充 Referer/Origin（如 B 站 bilivideo.com / hdslb.com，抖音 douyinvod.com）。"""
    host = (urlparse(url).hostname or "").lower()
    if host.endswith("bilivideo.com") or host.endswith("hdslb.com"):
        headers["Referer"] = "https://www.bilibili.com/"
        headers["Origin"] = "https://www.bilibili.com"
    elif host.endswith("douyinvod.com") or host.endswith("snssdk.com"):
        headers["Referer"] = "https://www.douyin.com/"
    elif host.endswith("xhscdn.com") or host.endswith("xiaohongshu.com"):
        headers["Referer"] = "https://www.xiaohongshu.com/"


def _unwrap_self_proxy(url: str, tt_id: str = ""):
    """兼容前端二次包裹：若 url 本身已是 /api/video/download_* 代理地址，解包出原始 url 与 tt_id。"""
    try:
        parsed = urlparse(url)
        if parsed.path in ("/api/video/download_video", "/api/video/download_image"):
            qs = parse_qs(parsed.query)
            inner_url = (qs.get("url") or [""])[0]
            inner_tt = (qs.get("tt_id") or [""])[0]
            if inner_url:
                return inner_url, (tt_id or inner_tt)
    except Exception:
        pass
    return url, tt_id


@router.get(
    "/video_size",
    summary="获取远程视频文件大小/Get remote video file size"
)
async def get_video_size(
    request: Request,
    url: str = Query(
        example="https://example.com/video.mp4",
        description="远程视频的URL地址/Remote video URL"
    ),
    tt_id: str = Query(default="", description="TikTok 作品 ID，用于匹配会话 Cookie")
):
    """
    # [中文]
    ### 用途:
    - 通过 HEAD 请求获取远程视频文件的 Content-Length（文件大小）。
    - 用于小程序在下载前预知文件大小，展示下载进度。
    ### 参数:
    - url: 远程视频的URL地址。
    ### 返回:
    - JSON: { "content_length": "文件大小(字节)" }

    # [English]
    ### Purpose:
    - Get the Content-Length (file size) of a remote video file via HEAD request.
    - Used by the mini program to know the file size before downloading.
    ### Parameters:
    - url: The remote video URL.
    ### Returns:
    - JSON: { "content_length": "file size in bytes" }
    """
    if not url:
        raise HTTPException(status_code=400, detail={"error": "无效的请求，缺少url参数"})

    url, tt_id = _unwrap_self_proxy(url, tt_id)

    try:
        if should_route_media_overseas(url, request):
            base = get_overseas_base()
            params = {"url": url}
            if tt_id:
                params["tt_id"] = tt_id
            async with httpx.AsyncClient(timeout=15.0, verify=get_overseas_verify()) as client:
                r = await client.get(f"{base}/api/video/video_size", params=params, headers=build_overseas_headers())
                r.raise_for_status()
                return r.json()

        req_headers = dict(DEFAULT_HEADERS)
        _apply_platform_headers(url, req_headers)
        if request.headers.get("range"):
            req_headers["Range"] = request.headers["range"]
        req_cookies = None
        if tt_id:
            sess = get_cached_tiktok_session(tt_id)
            if sess and sess.get("cookies"):
                req_cookies = sess["cookies"]
                req_headers["User-Agent"] = BROWSER_UA
                req_headers["Referer"] = "https://www.tiktok.com/"

        async with httpx.AsyncClient(cookies=req_cookies) as client:
            head_response = await client.head(url, headers=req_headers, timeout=10.0, follow_redirects=True)
            head_response.raise_for_status()

        content_length = head_response.headers.get('Content-Length')
        if content_length is None:
            raise HTTPException(status_code=404, detail={"error": "无法获取视频大小"})

        return {"content_length": content_length}

    except httpx.HTTPStatusError as e:
        raise HTTPException(status_code=e.response.status_code, detail={"error": f"远程请求失败: {str(e)}"})
    except Exception as e:
        raise HTTPException(status_code=500, detail={"error": f"请求失败: {str(e)}"})


@router.get(
    "/download_image",
    summary="代理下载远程图片/Proxy download remote image"
)
async def download_image(
    request: Request,
    url: str = Query(
        example="https://example.com/image.jpg",
        description="远程图片的URL地址/Remote image URL"
    )
):
    """
    # [中文]
    ### 用途:
    - 代理下载远程图片，绕过跨域限制和防盗链。
    - 用于小程序展示和保存远程图片。
    ### 参数:
    - url: 远程图片的URL地址。
    ### 返回:
    - 返回图片文件流响应 (image/jpeg)。

    # [English]
    ### Purpose:
    - Proxy download remote images, bypassing CORS and hotlink protection.
    - Used by the mini program to display and save remote images.
    ### Parameters:
    - url: The remote image URL.
    ### Returns:
    - Image file streaming response (image/jpeg).
    """
    if not url:
        raise HTTPException(status_code=400, detail={"error": "无效的请求，缺少url参数"})

    url, _ = _unwrap_self_proxy(url)

    try:
        if should_route_media_overseas(url, request):
            return await forward_media_stream("/api/video/download_image", url, default_mime="image/jpeg")

        img_headers = dict(DEFAULT_HEADERS)
        _apply_platform_headers(url, img_headers)
        async with httpx.AsyncClient() as client:
            response = await client.get(url, headers=img_headers, timeout=30.0, follow_redirects=True)
            response.raise_for_status()

        content_type = response.headers.get('Content-Type', 'image/jpeg')
        content_length = response.headers.get('Content-Length')

        headers = {'Content-Type': content_type}
        if content_length:
            headers['Content-Length'] = content_length

        return Response(content=response.content, headers=headers)

    except httpx.HTTPStatusError as e:
        raise HTTPException(status_code=e.response.status_code, detail={"error": f"远程请求失败: {str(e)}"})
    except Exception as e:
        raise HTTPException(status_code=500, detail={"error": f"请求失败: {str(e)}"})


@router.get(
    "/download_video",
    summary="流式代理下载远程视频/音轨（支持海外节点分流透传）"
)
async def download_video(
    request: Request,
    url: str = Query(
        example="https://example.com/video.mp4",
        description="远程视频或音频直链"
    ),
    tt_id: str = Query(default="", description="TikTok 作品 ID，用于匹配会话 Cookie"),
    dl: int = Query(default=0, description="置 1 时强制下发 Content-Disposition: attachment 供手机浏览器一键下载")
):
    if not url:
        raise HTTPException(status_code=400, detail={"error": "无效的请求，缺少url参数"})

    url, tt_id = _unwrap_self_proxy(url, tt_id)

    try:
        if should_route_media_overseas(url, request):
            return await forward_media_stream(
                "/api/video/download_video",
                url,
                default_mime="video/mp4",
                extra_params={"tt_id": tt_id} if tt_id else None,
            )

        req_headers = dict(DEFAULT_HEADERS)
        _apply_platform_headers(url, req_headers)
        if request.headers.get("range"):
            req_headers["Range"] = request.headers["range"]
        req_cookies = None
        if tt_id:
            sess = get_cached_tiktok_session(tt_id)
            if sess and sess.get("cookies"):
                req_cookies = sess["cookies"]
                req_headers["User-Agent"] = BROWSER_UA
                req_headers["Referer"] = "https://www.tiktok.com/"

        client = httpx.AsyncClient(
            cookies=req_cookies,
            timeout=httpx.Timeout(connect=15.0, read=300.0, write=60.0, pool=15.0),
            follow_redirects=True,
        )
        req = client.build_request("GET", url, headers=req_headers)
        resp = await client.send(req, stream=True)
        if resp.status_code >= 400:
            await resp.aclose()
            await client.aclose()
            resp.raise_for_status()

        content_type = resp.headers.get("Content-Type", "video/mp4")
        out_headers = {
            "X-Accel-Buffering": "no",
            "Cache-Control": "no-store",
        }
        if dl == 1:
            out_headers["Content-Disposition"] = 'attachment; filename="jiu9_video.mp4"'
        for h in ("Content-Length", "Content-Range", "Accept-Ranges"):
            if resp.headers.get(h):
                out_headers[h] = resp.headers[h]

        async def iterator():
            try:
                async for chunk in resp.aiter_bytes(chunk_size=262144):
                    yield chunk
            finally:
                await resp.aclose()
                await client.aclose()

        return StreamingResponse(iterator(), status_code=resp.status_code, media_type=content_type, headers=out_headers)

    except httpx.HTTPStatusError as e:
        raise HTTPException(status_code=e.response.status_code, detail={"error": f"远程视频拉取失败: {str(e)}"})
    except Exception as e:
        raise HTTPException(status_code=500, detail={"error": f"视频代理失败: {str(e)}"})
