import json
import os
import re
from urllib.parse import parse_qs, urlparse
import httpx
import yaml

from crawlers.base_crawler import BaseCrawler
from crawlers.weibo.web.utils import extract_post_id, normalize_input_url, parse_post_detail


path = os.path.abspath(os.path.dirname(__file__))
with open(f"{path}/config.yaml", "r", encoding="utf-8") as file:
    config = yaml.safe_load(file)


class WeiboWebCrawler:

    async def get_weibo_headers(self):
        wb_config = config["TokenManager"]["weibo"]
        kwargs = {
            "headers": {
                "accept-language": wb_config["headers"]["accept-language"],
                "origin": wb_config["headers"]["origin"],
                "referer": wb_config["headers"]["referer"],
                "user-agent": wb_config["headers"]["user-agent"],
                "cookie": wb_config["headers"].get("cookie") or "",
            },
            "proxies": {
                "http://": wb_config["proxies"]["http"],
                "https://": wb_config["proxies"]["https"],
            },
        }
        return kwargs

    @staticmethod
    def _extract_video_oid(url: str) -> str:
        parsed = urlparse(url)
        fid = (parse_qs(parsed.query or "").get("fid") or [""])[0]
        if fid and ":" in fid:
            return fid
        m = re.search(r"/show/(\d+:[a-zA-Z0-9]+)", url)
        return m.group(1) if m else ""

    async def _fetch_h5_video(self, oid: str, source_url: str, proxies: dict | None) -> dict | None:
        api_url = f"https://h5.video.weibo.com/api/component?page=/show/{oid}"
        headers = {
            "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15",
            "Referer": f"https://h5.video.weibo.com/show/{oid}",
            "Origin": "https://h5.video.weibo.com",
            "Content-Type": "application/x-www-form-urlencoded",
        }
        async with httpx.AsyncClient(timeout=12.0, proxies=proxies) as client:
            resp = await client.post(
                api_url,
                headers=headers,
                data={"data": json.dumps({"Component_Play_Playinfo": {"oid": oid}})},
            )
        if resp.status_code != 200:
            return None
        play_info = ((resp.json() or {}).get("data") or {}).get("Component_Play_Playinfo") or {}
        urls_map = play_info.get("urls") or {}
        # 按清晰度优先排列
        video_urls = [u if str(u).startswith("http") else f"https:{u}" for u in urls_map.values() if u]
        if not video_urls:
            return None
        cover = play_info.get("cover_image") or ""
        if cover and not str(cover).startswith("http"):
            cover = f"https:{cover}"
        title = play_info.get("title") or play_info.get("text") or oid
        author_name = play_info.get("author") or ""
        avatar = play_info.get("avatar") or ""
        if avatar and not str(avatar).startswith("http"):
            avatar = f"https:{avatar}"
        return {
            "platform": "weibo",
            "type": "video",
            "post_id": oid,
            "title": title,
            "desc": title,
            "author": {"nickname": author_name, "avatar": avatar} if author_name else {},
            "cover": cover,
            "images": [],
            "video_urls": video_urls,
            "resolved_url": source_url,
            "source_url": source_url,
            "state_payload": play_info,
        }

    async def fetch_one_post(self, url: str) -> dict:
        normalized_url = normalize_input_url(url)
        kwargs = await self.get_weibo_headers()
        proxies = {k: v for k, v in (kwargs.get("proxies") or {}).items() if v} or None

        oid = self._extract_video_oid(normalized_url)
        if oid:
            h5_data = await self._fetch_h5_video(oid, normalized_url, proxies)
            if h5_data:
                return h5_data

        base_crawler = BaseCrawler(proxies=kwargs["proxies"], crawler_headers=kwargs["headers"])
        async with base_crawler as crawler:
            response = await crawler.fetch_response(normalized_url)

        resolved_url = str(response.url)
        # 若被网页端重定向至访客验证，尝试用 post_id 走移动端公开详情接口
        if "passport.weibo.com/visitor" in resolved_url:
            post_id = extract_post_id(normalized_url) or extract_post_id(resolved_url)
            if post_id and ":" in post_id:
                h5_data = await self._fetch_h5_video(post_id, normalized_url, proxies)
                if h5_data:
                    return h5_data
        page_html = response.text
        return parse_post_detail(page_html, resolved_url)

    async def resolve_url(self, url: str) -> str:
        normalized_url = normalize_input_url(url)
        kwargs = await self.get_weibo_headers()
        base_crawler = BaseCrawler(proxies=kwargs["proxies"], crawler_headers=kwargs["headers"])

        async with base_crawler as crawler:
            response = await crawler.fetch_response(normalized_url)

        return str(response.url)
