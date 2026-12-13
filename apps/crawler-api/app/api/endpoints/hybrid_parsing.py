import asyncio

from fastapi import APIRouter, Body, Query, Request, HTTPException  # 导入FastAPI组件

from app.api.models.APIResponseModel import ResponseModel, ErrorResponseModel  # 导入响应模型

# 爬虫/Crawler
from crawlers.hybrid.hybrid_crawler import HybridCrawler  # 导入混合爬虫
from app.api.overseas import should_route_parse_overseas, forward_hybrid_parse

HybridCrawler = HybridCrawler()  # 实例化混合爬虫

router = APIRouter()


@router.get("/video_data", response_model=ResponseModel, tags=["Hybrid-API"],
            summary="混合解析单条内容接口/Hybrid parsing single content endpoint")
async def hybrid_parsing_single_video(request: Request,
                                      url: str = Query(example="https://v.douyin.com/L4FJNR3/"),
                                      minimal: bool = Query(default=False)):
    """
    # [中文]

    
    ### 用途:
    - 该接口用于解析抖音/TikTok/小红书/快手/B站/微博单条内容的数据。
    ### 参数:
    - `url`: 视频链接、分享链接、分享文本。
    ### 返回:
    - `data`: 视频数据。

    # [English]
    ### Purpose:
    - This endpoint is used to parse data of a single Douyin/TikTok/Xiaohongshu/Kuaishou/Bilibili/Weibo post.
    ### Parameters:
    - `url`: Video link, share link, or share text.
    ### Returns:
    - `data`: Video data.

    # [Example]
    url = "https://v.douyin.com/L4FJNR3/"
    """
    try:
        # 海外平台（TikTok / YouTube）自动路由到海外中转节点（如 204.152.221.172）
        if should_route_parse_overseas(url, request):
            data = await forward_hybrid_parse(url=url, minimal=minimal)
        else:
            # 解析视频/Parse video
            data = await HybridCrawler.hybrid_parsing_single_video(url=url, minimal=minimal)
        # 返回数据/Return data
        return ResponseModel(code=200,
                             router=request.url.path,
                             data=data)
    except Exception as e:
        status_code = 400
        detail = ErrorResponseModel(code=status_code,
                                    router=request.url.path,
                                    params=dict(request.query_params),
                                    )
        raise HTTPException(status_code=status_code, detail=detail.dict())


@router.get("/user_posts", response_model=ResponseModel, tags=["Hybrid-API"],
            summary="博主主页批量拉取作品（支持抖音 / TikTok）")
async def hybrid_user_posts(
    request: Request,
    url: str = Query(..., description="博主主页链接或分享口令"),
    count: int = Query(default=20, ge=1, le=30),
):
    """复用现有爬虫拉取博主近期作品并计算平均赞与爆款标记。"""
    try:
        raw_url = str(url or "").strip()
        items = []
        author_info = {"nickname": "", "avatar": ""}
        if "douyin" in raw_url:
            sec_uid = await HybridCrawler.DouyinWebCrawler.get_sec_user_id(raw_url)
            res = await HybridCrawler.DouyinWebCrawler.fetch_user_post_videos(sec_uid, 0, count)
            aweme_list = res.get("aweme_list") or []
            for a in aweme_list[:count]:
                st = a.get("statistics") or {}
                au = a.get("author") or {}
                if not author_info["nickname"]:
                    author_info["nickname"] = au.get("nickname") or ""
                    author_info["avatar"] = ((au.get("avatar_thumb") or {}).get("url_list") or [""])[0]
                aweme_id = a.get("aweme_id") or ""
                cover = (((a.get("video") or {}).get("cover") or {}).get("url_list") or [""])[0]
                items.append({
                    "aweme_id": aweme_id,
                    "platform": "douyin",
                    "desc": a.get("desc") or "无标题作品",
                    "cover": cover,
                    "share_url": f"https://www.douyin.com/video/{aweme_id}" if aweme_id else "",
                    "digg_count": int(st.get("digg_count") or 0),
                    "comment_count": int(st.get("comment_count") or 0),
                    "create_time": a.get("create_time") or 0,
                })
        elif "tiktok" in raw_url:
            sec_uid = await HybridCrawler.TikTokWebCrawler.get_sec_user_id(raw_url)
            res = await HybridCrawler.TikTokWebCrawler.fetch_user_post(sec_uid, 0, count)
            aweme_list = res.get("itemList") or res.get("aweme_list") or []
            for a in aweme_list[:count]:
                st = a.get("stats") or a.get("statistics") or {}
                au = a.get("author") or {}
                if not author_info["nickname"]:
                    author_info["nickname"] = au.get("nickname") or au.get("uniqueId") or ""
                    author_info["avatar"] = au.get("avatarThumb") or ""
                aweme_id = str(a.get("id") or a.get("aweme_id") or "")
                uid = au.get("uniqueId") or ""
                items.append({
                    "aweme_id": aweme_id,
                    "platform": "tiktok",
                    "desc": a.get("desc") or "TikTok Post",
                    "cover": (a.get("video") or {}).get("cover") or "",
                    "share_url": f"https://www.tiktok.com/@{uid}/video/{aweme_id}" if (uid and aweme_id) else "",
                    "digg_count": int(st.get("diggCount") or st.get("digg_count") or 0),
                    "comment_count": int(st.get("commentCount") or st.get("comment_count") or 0),
                    "create_time": a.get("createTime") or a.get("create_time") or 0,
                })
        else:
            raise ValueError("主页批扒暂仅支持抖音 / TikTok 博主主页链接")

        avg_digg = int(sum(x["digg_count"] for x in items) / len(items)) if items else 0
        hot_threshold = max(100, avg_digg * 2)
        for x in items:
            x["is_hot"] = x["digg_count"] >= hot_threshold

        return ResponseModel(
            code=200,
            router=request.url.path,
            data={"author": author_info, "avg_digg": avg_digg, "count": len(items), "items": items},
        )
    except Exception as e:
        raise HTTPException(
            status_code=400,
            detail=ErrorResponseModel(
                code=400,
                router=request.url.path,
                params={"url": url, "error": str(e)[:120]},
            ).dict(),
        )
