"""TikTok 网页直抓与带会话 Cookie 媒体缓存辅助模块

背景：
- TikTok 旧版移动端 feed 接口 (api22-normal-c-alisg.tiktokv.com) 与未带最新浏览器指纹的 Web API 均已返回空包；
- 而直接请求 TikTok 分享链/视频页 HTML（跟随 301 重定向）可稳定拿到 `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">` 中的完整作品结构（无水印 playAddr、多档 bitrateInfo、图集 imagePost、作者、BGM、统计）；
- 同时 TikTok 新版 CDN (`v16-webapp-prime.us.tiktok.com` 等) 强校验同次页面下发的 `tt_chain_token` / `ttwid` Cookie，国内客户端与无 Cookie 请求会 403。
- 因此本模块在解析阶段缓存 `aweme_id -> (play_url, cookies)`（TTL 90 分钟），并将返回给前端的播放/下载直链改写为走本服务的代理地址，由阿里云转发至海外节点带 Cookie 流式拉取。
"""
import json
import os
import re
import time
from typing import Dict, Optional, Tuple
from urllib.parse import quote

import httpx

REHYDRATION_RE = re.compile(
    r'<script[^>]+id=["\']__UNIVERSAL_DATA_FOR_REHYDRATION__["\'][^>]*>(.*?)</script>',
    re.S,
)

BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/126.0.0.0 Safari/537.36"
)

# 内存缓存：aweme_id -> {"play_url": str, "wm_url": str, "cookies": dict, "ts": float}
_SESSION_CACHE: Dict[str, dict] = {}
CACHE_TTL_SECONDS = 5400  # 90 分钟


def _clean_cache() -> None:
    now = time.time()
    expired = [k for k, v in _SESSION_CACHE.items() if now - v.get("ts", 0) > CACHE_TTL_SECONDS]
    for k in expired:
        _SESSION_CACHE.pop(k, None)


def get_cached_tiktok_session(aweme_id: str) -> Optional[dict]:
    _clean_cache()
    return _SESSION_CACHE.get(str(aweme_id))


def get_public_base_url() -> str:
    return (os.getenv("PUBLIC_BASE_URL") or "https://wtf.dsx-family.site").strip().rstrip("/")


def build_proxy_video_url(raw_url: str, aweme_id: str = "") -> str:
    base = get_public_base_url()
    q = f"url={quote(raw_url, safe='')}"
    if aweme_id:
        q += f"&tt_id={quote(str(aweme_id), safe='')}"
    return f"{base}/api/video/download_video?{q}"


def build_proxy_image_url(raw_url: str) -> str:
    if not raw_url:
        return ""
    base = get_public_base_url()
    return f"{base}/api/video/download_image?url={quote(raw_url, safe='')}"


def _pick_best_video_urls(video_obj: dict) -> Tuple[str, str]:
    """返回 (nwm_hq_url, wm_url)"""
    play_addr = video_obj.get("playAddr") or ""
    download_addr = video_obj.get("downloadAddr") or play_addr

    best_hq = ""
    bitrates = video_obj.get("bitrateInfo") or []
    if isinstance(bitrates, list) and bitrates:
        # bitrateInfo 默认按画质/码率排序，优先挑 v16/v19 CDN 节点（避开 www.tiktok.com/aweme/v1/play 超时地址）
        for br in bitrates:
            url_list = (br.get("PlayAddr") or {}).get("UrlList") or []
            for candidate in url_list:
                if candidate and "tiktok.com/aweme/v1/play" not in candidate:
                    best_hq = candidate
                    break
            if best_hq:
                break

    nwm = best_hq or play_addr or download_addr
    return nwm, (download_addr or nwm)


async def fetch_tiktok_from_html(url: str) -> dict:
    """跟随重定向抓取 TikTok 网页并归一化为 HybridCrawler 兼容结构。"""
    headers = {
        "User-Agent": BROWSER_UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Referer": "https://www.tiktok.com/",
    }
    async with httpx.AsyncClient(follow_redirects=True, timeout=20.0, headers=headers) as client:
        resp = await client.get(url)
        resp.raise_for_status()
        html = resp.text
        cookies = dict(client.cookies)

    match = REHYDRATION_RE.search(html)
    if not match:
        raise ValueError("TikTok HTML missing __UNIVERSAL_DATA_FOR_REHYDRATION__")

    payload = json.loads(match.group(1))
    scope = payload.get("__DEFAULT_SCOPE__") or {}
    detail = scope.get("webapp.video-detail") or {}
    item = (detail.get("itemInfo") or {}).get("itemStruct") or {}
    if not item:
        status_code = detail.get("statusCode")
        raise ValueError(f"TikTok itemStruct empty (statusCode={status_code})")

    aweme_id = str(item.get("id") or "")
    author_raw = item.get("author") or {}
    stats_raw = item.get("stats") or {}
    music_raw = item.get("music") or {}
    video_raw = item.get("video") or {}
    image_post = item.get("imagePost") or {}

    is_image = bool(image_post and image_post.get("images"))
    nwm_raw, wm_raw = _pick_best_video_urls(video_raw)

    if aweme_id and (nwm_raw or wm_raw):
        _clean_cache()
        _SESSION_CACHE[aweme_id] = {
            "play_url": nwm_raw,
            "wm_url": wm_raw,
            "cookies": cookies,
            "ts": time.time(),
        }

    # 封面与头像同样走本服务图片代理，确保国内小程序 <image> 可直接渲染
    raw_cover = (
        video_raw.get("originCover")
        or video_raw.get("cover")
        or video_raw.get("dynamicCover")
        or ""
    )
    proxied_cover = build_proxy_image_url(raw_cover) if raw_cover else ""

    raw_avatar = author_raw.get("avatarLarger") or author_raw.get("avatarMedium") or author_raw.get("avatarThumb") or ""
    proxied_avatar = build_proxy_image_url(raw_avatar) if raw_avatar else ""

    # 标签提取
    text_extra = []
    for ch in (item.get("textExtra") or []):
        tag_name = ch.get("hashtagName")
        if tag_name:
            text_extra.append({"hashtag_name": tag_name})

    images_out = []
    if is_image:
        for img in (image_post.get("images") or []):
            u_list = (img.get("imageURL") or {}).get("urlList") or []
            if u_list:
                images_out.append(build_proxy_image_url(u_list[0]))

    proxied_nwm = build_proxy_video_url(nwm_raw, aweme_id) if nwm_raw else ""
    proxied_wm = build_proxy_video_url(wm_raw, aweme_id) if wm_raw else proxied_nwm

    raw_music = music_raw.get("playUrl") or ""
    proxied_music = build_proxy_video_url(raw_music, aweme_id) if raw_music else ""

    return {
        "type": "image" if is_image else "video",
        "aweme_id": aweme_id,
        "aweme_type": 150 if is_image else 0,
        "desc": item.get("desc") or "",
        "create_time": int(item.get("createTime") or 0) or None,
        "author": {
            "nickname": author_raw.get("nickname") or author_raw.get("uniqueId") or "",
            "unique_id": author_raw.get("uniqueId") or "",
            "avatar": proxied_avatar,
        },
        "music": {
            "title": music_raw.get("title") or "",
            "author": music_raw.get("authorName") or "",
            "play_url": {"url_list": [proxied_music] if proxied_music else []},
            "playUrl": proxied_music,
        },
        "statistics": {
            "digg_count": stats_raw.get("diggCount"),
            "comment_count": stats_raw.get("commentCount"),
            "collect_count": int(stats_raw.get("collectCount") or 0),
            "share_count": stats_raw.get("shareCount"),
            "play_count": stats_raw.get("playCount"),
            "view_count": stats_raw.get("playCount"),
        },
        "cover": proxied_cover,
        "text_extra": text_extra,
        "video_urls": [proxied_nwm] if proxied_nwm else [],
        "wm_video_url": proxied_wm,
        "images": images_out,
    }
