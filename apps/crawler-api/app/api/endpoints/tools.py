import asyncio
import glob
import hashlib
import json
import os
import re
import secrets
import shutil
import time
from typing import Optional

import aiofiles
import httpx
from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from crawlers.hybrid.hybrid_crawler import HybridCrawler
from app.api.endpoints import wx_sec

router = APIRouter()
HybridCrawler = HybridCrawler()

# ---------------------------------------------------------------------------
# 配置
# ---------------------------------------------------------------------------

# 产物目录（与 config.yaml 的 Download_Path 同级的子目录）
TOOLS_DIR = os.path.join('download', 'tools')

DEFAULT_UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
              '(KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36')

# CDN 直链特征（与 download.py 保持一致）：命中则跳过解析直接下载
CDN_PATTERNS = [
    'douyinvod.com', 'bilivideo.com', 'kwimgs.com', 'yximgs.com',
    'douyinpic.com', 'xhscdn.com', 'tiktokcdn.com', 'ppxvod.com',
    'ixigua.com', 'huoshanvod.com', 'vlabvod.com', '365yg.com',
    'sinaimg.cn', 'weibocdn.com', 'alicdn.com', 'bdstatic.com',
    'bcebos.com', 'izuiyou.com', 'smtcdns.com', 'cibntv.net',
    'qpic.cn', 'qnssl.com', 'myqcloud.com', 'wtf.dsx-family.site',
]

# 资源限制
MAX_SOURCE_BYTES = 300 * 1024 * 1024      # 源视频/图片最大 300MB
MAX_ASSESS_SECONDS = 600                  # 裁剪/转文字最长 10 分钟
ASR_MAX_SECONDS = 600                     # ASR 最长 10 分钟音频
ASR_MAX_WAV_BYTES = 60 * 1024 * 1024      # 上传给智谱的 wav 上限
FILE_TTL_SECONDS = 2 * 60 * 60            # 产物保留 2 小时
MAX_DIR_BYTES = 2 * 1024 * 1024 * 1024    # 产物目录总量 2GB，超出拒绝新任务
FFMPEG_TIMEOUT = 600

# ffmpeg 是 CPU 密集型，同时最多跑 2 个任务
_semaphore = asyncio.Semaphore(2)

# 智谱 ASR（OpenAI 兼容的 transcriptions 端点，旧端点 audio/asr 做降级）
ZHIPU_ASR_URL = 'https://open.bigmodel.cn/api/paas/v4/audio/transcriptions'
ZHIPU_ASR_FALLBACK_URL = 'https://open.bigmodel.cn/api/paas/v4/audio/asr'
ASR_MODEL = 'glm-asr'

# 文字水印的中文字体（Docker 里装 fonts-noto-cjk，本地 Windows 开发用微软雅黑）
FONT_CANDIDATES = [
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
    '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
    'C:/Windows/Fonts/msyh.ttc',
    'C:/Windows/Fonts/simhei.ttf',
]

# 水印位置 → drawtext 的 x/y 表达式（边距 24）
WATERMARK_POSITIONS = {
    'tl': ('24', '24'),
    't': ('(w-text_w)/2', '24'),
    'tr': ('w-text_w-24', '24'),
    'l': ('24', '(h-text_h)/2'),
    'c': ('(w-text_w)/2', '(h-text_h)/2'),
    'r': ('w-text_w-24', '(h-text_h)/2'),
    'bl': ('24', 'h-text_h-24'),
    'b': ('(w-text_w)/2', 'h-text_h-24'),
    'br': ('w-text_w-24', 'h-text_h-24'),
}
WATERMARK_SIZES = {'small': 42, 'medium': 56, 'large': 72}

FFMPEG_BASE = ['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error']

FILENAME_PATTERN = re.compile(r'^[a-z0-9_]{6,48}\.[a-z0-9]{2,5}$')


# ---------------------------------------------------------------------------
# 工具函数
# ---------------------------------------------------------------------------

def _out_path(prefix: str, ext: str, index: int = None) -> str:
    token = secrets.token_hex(12)
    name = f'{prefix}_{token}_{index}.{ext}' if index is not None else f'{prefix}_{token}.{ext}'
    return os.path.join(TOOLS_DIR, name)


def _to_float(value, default=None):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _clamp(value, lo, hi):
    return max(lo, min(hi, value))


def _cleanup_outputs() -> int:
    """删除过期产物，返回目录当前总字节数。"""
    now = time.time()
    total = 0
    try:
        entries = os.listdir(TOOLS_DIR)
    except OSError:
        return 0

    for name in entries:
        path = os.path.join(TOOLS_DIR, name)
        try:
            st = os.stat(path)
            if now - st.st_mtime > FILE_TTL_SECONDS:
                os.remove(path)
                continue
            total += st.st_size
        except OSError:
            continue
    return total


async def _resolve_direct_url(url: str, direct: bool = False):
    """分享链接 → 媒体直链。自动从分享口令中抠出 URL；CDN 直链直接放行；图集取第一张图。"""
    m = re.search(r'https?://[^\s"\'<>，。；;!！]+', str(url or '').strip(), re.IGNORECASE)
    if m:
        url = m.group(0)
    # 若前端传入了自建代理 URL，解包出真实 CDN 直链
    try:
        from urllib.parse import urlparse, parse_qs
        parsed = urlparse(url)
        if parsed.path in ('/api/video/download_video', '/api/video/download_image'):
            inner = (parse_qs(parsed.query).get('url') or [''])[0]
            if inner:
                url = inner
                direct = True
    except Exception:
        pass

    if direct or any(pattern in url for pattern in CDN_PATTERNS):
        headers = {'User-Agent': DEFAULT_UA, 'Referer': url}
        if 'bilivideo.com' in url or 'hdslb.com' in url:
            headers['Referer'] = 'https://www.bilibili.com/'
            headers['Origin'] = 'https://www.bilibili.com'
        return url, headers

    try:
        data = await HybridCrawler.hybrid_parsing_single_video(url=url, minimal=True)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f'链接解析失败: {e}')

    data_type = data.get('type')
    platform = data.get('platform')
    direct = ''

    if data_type == 'video':
        video = data.get('video_data') or {}
        direct = (video.get('nwm_video_url_HQ') or video.get('nwm_video_url')
                  or video.get('wm_video_url_HQ') or video.get('wm_video_url') or '')
    elif data_type == 'image':
        images = (data.get('image_data') or {}).get('no_watermark_image_list') or []
        direct = images[0] if images else ''

    if not direct:
        raise HTTPException(status_code=400, detail='解析不到可用的媒体直链')

    headers = await HybridCrawler.get_platform_headers(platform)
    real_headers = headers.get('headers') if isinstance(headers, dict) and headers.get('headers') else None
    if not real_headers:
        real_headers = {'User-Agent': DEFAULT_UA, 'Referer': direct}
    return direct, real_headers


async def _download_source(url: str, headers: dict, dest: str) -> int:
    """流式下载源文件到 dest，返回字节数。"""
    timeout = httpx.Timeout(30, connect=15, read=120, write=120, pool=30)
    written = 0
    async with httpx.AsyncClient(follow_redirects=True, timeout=timeout) as client:
        try:
            async with client.stream('GET', url, headers=headers) as resp:
                resp.raise_for_status()
                declared = resp.headers.get('content-length')
                if declared and int(declared) > MAX_SOURCE_BYTES:
                    raise HTTPException(status_code=413, detail='源文件过大（超过 300MB）')

                async with aiofiles.open(dest, 'wb') as f:
                    async for chunk in resp.aiter_bytes():
                        written += len(chunk)
                        if written > MAX_SOURCE_BYTES:
                            raise HTTPException(status_code=413, detail='源文件过大（超过 300MB）')
                        await f.write(chunk)
        except httpx.HTTPStatusError as e:
            raise HTTPException(status_code=502, detail=f'源文件下载失败（HTTP {e.response.status_code}）')
        except httpx.HTTPError as e:
            raise HTTPException(status_code=502, detail=f'源文件下载失败: {e}')
    return written


async def _run_ffmpeg(args: list, timeout: int = FFMPEG_TIMEOUT):
    proc = await asyncio.create_subprocess_exec(
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        _, stderr = await asyncio.wait_for(proc.communicate(), timeout)
    except asyncio.TimeoutError:
        proc.kill()
        try:
            await proc.wait()  # 等 kill 生效，回收子进程
        except Exception:
            pass
        raise HTTPException(status_code=504, detail='处理超时，请稍后重试')
    if proc.returncode != 0:
        detail = stderr.decode('utf-8', 'ignore')[-300:].replace('\n', ' ') or f'exit {proc.returncode}'
        raise HTTPException(status_code=500, detail=f'处理失败: {detail}')


async def _probe(path: str) -> dict:
    """ffprobe 读取时长/尺寸信息。"""
    proc = await asyncio.create_subprocess_exec(
        'ffprobe', '-v', 'error',
        '-show_entries', 'format=duration:stream=codec_type,width,height',
        '-of', 'json', path,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    stdout, _ = await asyncio.wait_for(proc.communicate(), 60)
    if proc.returncode != 0:
        raise HTTPException(status_code=400, detail='文件无法识别（可能源链接已失效）')

    try:
        info = json.loads(stdout.decode('utf-8', 'ignore'))
    except ValueError:
        raise HTTPException(status_code=500, detail='文件信息解析失败')

    duration = _to_float((info.get('format') or {}).get('duration')) or 0.0
    width = height = 0
    has_video = has_audio = False
    for stream in info.get('streams') or []:
        codec_type = stream.get('codec_type')
        if codec_type == 'video' and not has_video:
            has_video = True
            width = int(stream.get('width') or 0)
            height = int(stream.get('height') or 0)
        elif codec_type == 'audio':
            has_audio = True

    return {
        'duration': duration, 'width': width, 'height': height,
        'has_video': has_video, 'has_audio': has_audio,
    }


def _file_result(prefix: str, path: str, extra: dict = None) -> dict:
    name = os.path.basename(path)
    result = {
        'output_type': 'file',
        'url': f'/api/tools/file/{name}',
        'filename': name,
        'size': os.path.getsize(path),
    }
    if extra:
        result.update(extra)
    return result


def _quiet_remove(path: str):
    try:
        if path and os.path.exists(path):
            os.remove(path)
    except OSError:
        pass


def _escape_drawtext(text: str) -> str:
    for ch, rep in (('\\', '\\\\'), (':', '\\:'), ("'", "\\'"),
                    (',', '\\,'), ('[', '\\['), (']', '\\]'), (';', '\\;')):
        text = text.replace(ch, rep)
    return text


def _find_font() -> str:
    for path in FONT_CANDIDATES:
        if path and os.path.exists(path):
            return path
    raise HTTPException(status_code=500, detail='服务器缺少中文字体，无法添加文字水印')


# ---------------------------------------------------------------------------
# 工具实现（输入：已下载的源文件路径 + 用户参数 + probe 结果）
# ---------------------------------------------------------------------------

async def tool_extract_audio(src: str, params: dict, meta: dict) -> dict:
    if not meta['has_audio']:
        raise HTTPException(status_code=400, detail='这个视频没有音轨，无法提取音频')
    duration = meta['duration'] or 0.0
    start = _clamp(_to_float(params.get('start'), 0.0), 0.0, max(duration - 0.5, 0.0)) if duration else 0.0
    raw_end = params.get('end')
    end = _clamp(_to_float(raw_end, duration), 0.0, duration) if (raw_end is not None and duration) else duration
    fade = bool(params.get('fade', False))

    fmt = 'm4a' if str(params.get('format') or '').lower() == 'm4a' else 'mp3'
    out = _out_path('audio', fmt)
    cmd = FFMPEG_BASE + ['-i', src]
    if start > 0 or (end and duration and end < duration - 0.2):
        if end <= start + 0.5:
            raise HTTPException(status_code=400, detail='音频截取时长至少需要 1 秒')
        cmd += ['-ss', f'{start:.2f}', '-to', f'{end:.2f}']
    af_parts = []
    seg_dur = (end - start) if (end and end > start) else duration
    if fade and seg_dur >= 4.0:
        fade_out_start = max(0.0, seg_dur - 2.0)
        af_parts.append(f'afade=t=in:st=0:d=2,afade=t=out:st={fade_out_start:.2f}:d=2')
    if af_parts:
        cmd += ['-af', ','.join(af_parts)]
    if fmt == 'm4a':
        cmd += ['-vn', '-c:a', 'aac', '-b:a', '192k', out]
    else:
        cmd += ['-vn', '-c:a', 'libmp3lame', '-b:a', '192k', out]
    await _run_ffmpeg(cmd)
    return _file_result('audio', out, {'duration': round(seg_dur if seg_dur else duration, 1), 'format': fmt})


async def tool_clean_subtitle(src: str, params: dict, meta: dict) -> dict:
    """去除/遮盖原片底部硬字幕与黑边，可选静音导出纯净空镜。"""
    mode = str(params.get('mode') or 'blur')
    ratio = _clamp(_to_float(params.get('bottom_ratio'), 0.22), 0.08, 0.45)
    mute = bool(params.get('mute', True))
    w, h = meta['width'] or 720, meta['height'] or 1280
    band_h = max(20, int(h * ratio) // 2 * 2)
    y_top = max(0, (h - band_h - int(h * 0.04)) // 2 * 2)

    out = _out_path('clean_sub', 'mp4')
    if mode == 'crop':
        keep_h = max(64, (h - band_h) // 2 * 2)
        vf = f'crop={w}:{keep_h}:0:0,scale=trunc(iw/2)*2:trunc(ih/2)*2'
    else:
        # 仅对底部字幕条做局部高斯模糊，保留画面主体清晰度
        vf = (
            f'[0:v]split[base][sub];'
            f'[sub]crop={w}:{band_h}:0:{y_top},boxblur=14:2[blurred];'
            f'[base][blurred]overlay=0:{y_top}[outv]'
        )

    cmd = FFMPEG_BASE + ['-i', src]
    if mode == 'crop':
        cmd += ['-vf', vf]
    else:
        cmd += ['-filter_complex', vf, '-map', '[outv]']
        if meta.get('has_audio') and not mute:
            cmd += ['-map', '0:a?']
    cmd += ['-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast']
    if mute or not meta.get('has_audio'):
        cmd += ['-an']
    else:
        cmd += ['-c:a', 'aac', '-b:a', '128k']
    cmd += ['-movflags', '+faststart', out]
    await _run_ffmpeg(cmd, timeout=max(120, int((meta['duration'] or 30) * 3)))
    return _file_result('clean_subtitle', out, {'mode': mode, 'mute': mute})


async def tool_screenshot(src: str, params: dict, meta: dict) -> dict:
    duration = meta['duration']
    time_at = _to_float(params.get('time'), duration / 2 if duration else 0.0)
    time_at = _clamp(time_at, 0.0, max(duration - 0.1, 0.0))
    out = _out_path('screenshot', 'jpg')
    await _run_ffmpeg(FFMPEG_BASE + ['-ss', f'{time_at:.2f}', '-i', src,
                                     '-frames:v', '1', '-q:v', '2', out])
    return _file_result('screenshot', out, {
        'time': round(time_at, 1),
        'width': meta['width'], 'height': meta['height'],
    })


async def tool_clip(src: str, params: dict, meta: dict) -> dict:
    if params.get('segments'):
        return await tool_clip_segments(src, params, meta)
    duration = meta['duration']
    start = _to_float(params.get('start'), 0.0)
    end = _to_float(params.get('end'), duration)
    start = _clamp(start, 0.0, max(duration - 0.5, 0.0)) if duration else start
    end = _clamp(end, 0.0, duration) if duration else end
    if end - start < 1:
        raise HTTPException(status_code=400, detail='裁剪片段太短（至少 1 秒）')
    if end - start > MAX_ASSESS_SECONDS:
        raise HTTPException(status_code=400, detail='裁剪片段最长支持 10 分钟')

    out = _out_path('clip', 'mp4')
    await _run_ffmpeg(FFMPEG_BASE + ['-i', src, '-ss', f'{start:.2f}', '-to', f'{end:.2f}',
                                     '-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast',
                                     '-c:a', 'aac', '-b:a', '128k',
                                     '-movflags', '+faststart', out])
    return _file_result('clip', out, {'start': round(start, 1), 'end': round(end, 1)})


async def tool_clip_segments(src: str, params: dict, meta: dict) -> dict:
    """按台词时间段多段裁剪并无损拼接（支持 1~12 段）。"""
    raw_segs = params.get('segments')
    if isinstance(raw_segs, str):
        try:
            raw_segs = json.loads(raw_segs)
        except Exception:
            raw_segs = []
    if not isinstance(raw_segs, list) or not raw_segs:
        raise HTTPException(status_code=400, detail='请至少选择 1 段台词时间区间')

    duration = meta['duration'] or 0.0
    valid = []
    for seg in raw_segs[:12]:
        if not isinstance(seg, dict):
            continue
        s = max(0.0, _to_float(seg.get('start'), 0.0))
        e = _to_float(seg.get('end'), duration)
        if duration > 0:
            s = min(s, max(duration - 0.3, 0.0))
            e = min(e, duration)
        if e - s >= 0.3:
            valid.append((round(s, 2), round(e, 2)))

    if not valid:
        raise HTTPException(status_code=400, detail='所选台词片段时长过短，无法裁剪')

    total_dur = sum(e - s for s, e in valid)
    if total_dur > MAX_ASSESS_SECONDS:
        raise HTTPException(status_code=400, detail='合并总时长最长支持 10 分钟')

    out = _out_path('clip_seg', 'mp4')
    has_audio = bool(meta.get('has_audio'))
    if len(valid) == 1:
        s, e = valid[0]
        cmd = FFMPEG_BASE + ['-i', src, '-ss', f'{s:.2f}', '-to', f'{e:.2f}',
                             '-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast']
        if has_audio:
            cmd += ['-c:a', 'aac', '-b:a', '128k']
        else:
            cmd += ['-an']
        cmd += ['-movflags', '+faststart', out]
        await _run_ffmpeg(cmd, timeout=max(120, int(total_dur * 3)))
    else:
        parts = []
        v_labels = []
        a_labels = []
        for idx, (s, e) in enumerate(valid):
            parts.append(f'[0:v]trim=start={s:.2f}:end={e:.2f},setpts=PTS-STARTPTS[v{idx}]')
            v_labels.append(f'[v{idx}]')
            if has_audio:
                parts.append(f'[0:a]atrim=start={s:.2f}:end={e:.2f},asetpts=PTS-STARTPTS[a{idx}]')
                a_labels.append(f'[a{idx}]')
        if has_audio:
            concat_in = ''.join(f'{v}{a}' for v, a in zip(v_labels, a_labels))
            parts.append(f'{concat_in}concat=n={len(valid)}:v=1:a=1[outv][outa]')
            cmd = FFMPEG_BASE + ['-i', src, '-filter_complex', ';'.join(parts),
                                 '-map', '[outv]', '-map', '[outa]',
                                 '-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast',
                                 '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]
        else:
            parts.append(f'{"".join(v_labels)}concat=n={len(valid)}:v=1:a=0[outv]')
            cmd = FFMPEG_BASE + ['-i', src, '-filter_complex', ';'.join(parts),
                                 '-map', '[outv]', '-an',
                                 '-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast',
                                 '-movflags', '+faststart', out]
        await _run_ffmpeg(cmd, timeout=max(120, int(total_dur * 3)))

    return _file_result('clip_segments', out, {
        'segments': len(valid),
        'duration': round(total_dur, 1),
    })


async def tool_compress(src: str, params: dict, meta: dict) -> dict:
    quality = params.get('quality')
    target_limits = {'wx_25mb': 23.5 * 1024 * 1024, 'wx_10mb': 9.2 * 1024 * 1024}
    out = _out_path('compressed', 'mp4')
    orig_bytes = os.path.getsize(src)

    if quality in target_limits:
        target_bytes = target_limits[quality]
        if orig_bytes <= target_bytes:
            shutil.copyfile(src, out)
            return _file_result('compressed', out, {
                'note': '原视频已小于目标体积，直接保留原画质',
                'duration': round(meta['duration'], 1),
            })
        dur = max(1.0, float(meta.get('duration') or 10.0))
        total_kbps = int((target_bytes * 8 / 1000) / dur)
        video_kbps = max(220, total_kbps - 96)
        await _run_ffmpeg(FFMPEG_BASE + [
            '-i', src, '-c:v', 'libx264',
            '-b:v', f'{video_kbps}k',
            '-maxrate', f'{int(video_kbps * 1.25)}k',
            '-bufsize', f'{video_kbps * 2}k',
            '-preset', 'veryfast',
            '-c:a', 'aac', '-b:a', '96k',
            '-movflags', '+faststart', out,
        ])
    else:
        crf_map = {'high': '26', 'balanced': '29', 'small': '32'}
        crf = crf_map.get(quality, '29')
        await _run_ffmpeg(FFMPEG_BASE + ['-i', src, '-c:v', 'libx264', '-crf', crf,
                                         '-preset', 'veryfast', '-c:a', 'aac', '-b:a', '96k',
                                         '-movflags', '+faststart', out])

    note = ''
    out_bytes = os.path.getsize(out)
    # 极端情况：压完反而更大 → 直接返回原片
    if out_bytes >= orig_bytes:
        os.remove(out)
        shutil.copyfile(src, out)
        out_bytes = orig_bytes
        note = '原视频已经很精简，未再压缩'
    saved_pct = round(max(0.0, (orig_bytes - out_bytes) / max(orig_bytes, 1)) * 100, 1)
    return _file_result('compressed', out, {
        'note': note,
        'duration': round(meta['duration'], 1),
        'orig_size': orig_bytes,
        'saved_pct': saved_pct,
    })


async def tool_convert(src: str, params: dict, meta: dict) -> dict:
    out = _out_path('converted', 'mp4')
    await _run_ffmpeg(FFMPEG_BASE + ['-i', src, '-c:v', 'libx264', '-crf', '23',
                                     '-preset', 'veryfast', '-c:a', 'aac', '-b:a', '128k',
                                     '-movflags', '+faststart', out])
    return _file_result('converted', out, {'duration': round(meta['duration'], 1)})


REVERSE_MAX_SECONDS = 120  # reverse 滤镜需要全帧缓存，限制时长防内存爆炸


async def tool_reverse(src: str, params: dict, meta: dict) -> dict:
    if meta['duration'] > REVERSE_MAX_SECONDS:
        raise HTTPException(status_code=400,
                            detail=f'倒放最长支持 {REVERSE_MAX_SECONDS // 60} 分钟（视频过长会占满服务器内存）')
    args = FFMPEG_BASE + ['-i', src, '-vf', 'reverse']
    if meta['has_audio']:
        args += ['-af', 'areverse', '-c:a', 'aac', '-b:a', '128k']
    args += ['-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast', '-movflags', '+faststart']
    out = _out_path('reversed', 'mp4')
    await _run_ffmpeg(args + [out], timeout=max(120, int(meta['duration'] * 4)))
    return _file_result('reversed', out, {'duration': round(meta['duration'], 1)})


async def tool_mute(src: str, params: dict, meta: dict) -> dict:
    if not meta['has_audio']:
        raise HTTPException(status_code=400, detail='这个视频本来就没有声音')
    out = _out_path('muted', 'mp4')
    # 只移除音轨，视频流直接复制，秒级完成
    await _run_ffmpeg(FFMPEG_BASE + ['-i', src, '-c:v', 'copy', '-an',
                                     '-movflags', '+faststart', out])
    return _file_result('muted', out, {'duration': round(meta['duration'], 1)})


AUDIO_FORMATS = {
    # 目标格式 -> (输出扩展名, 编码参数)
    'mp3': ('mp3', ['-c:a', 'libmp3lame', '-b:a', '192k']),
    'wav': ('wav', ['-c:a', 'pcm_s16le']),
    'aac': ('aac', ['-c:a', 'aac', '-b:a', '192k']),
    'm4a': ('m4a', ['-c:a', 'aac', '-b:a', '192k']),
    'ogg': ('ogg', ['-c:a', 'libopus', '-b:a', '128k']),
}


async def tool_audio_convert(src: str, params: dict, meta: dict) -> dict:
    if not meta['has_audio']:
        raise HTTPException(status_code=400, detail='源文件没有音轨，无法转换音频格式')
    fmt = params.get('format') if params.get('format') in AUDIO_FORMATS else 'mp3'
    ext, codec_args = AUDIO_FORMATS[fmt]
    out = _out_path('audio_converted', ext)
    await _run_ffmpeg(FFMPEG_BASE + ['-i', src, '-vn'] + codec_args + [out])
    return _file_result('audio_converted', out, {
        'format': fmt, 'duration': round(meta['duration'], 1)})


def _atempo_chain(factor: float) -> str:
    """atempo 单次只支持 [0.5, 2.0]，超出范围串多级。"""
    parts = []
    while factor > 2.0:
        parts.append('atempo=2.0')
        factor /= 2.0
    while factor < 0.5:
        parts.append('atempo=0.5')
        factor /= 0.5
    parts.append(f'atempo={factor:.4g}')
    return ','.join(parts)


async def tool_speed(src: str, params: dict, meta: dict) -> dict:
    factor = _clamp(_to_float(params.get('factor'), 1.0), 0.25, 4.0)
    vf = f'setpts=PTS/{factor:.4g}'
    out = _out_path('speed', 'mp4')
    if meta['has_audio']:
        args = FFMPEG_BASE + ['-i', src, '-vf', vf, '-af', _atempo_chain(factor)]
    else:
        args = FFMPEG_BASE + ['-i', src, '-vf', vf]
    args += ['-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast',
             '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]
    await _run_ffmpeg(args, timeout=max(120, int(meta['duration'] * 2)))
    return _file_result('speed', out, {
        'factor': round(factor, 2), 'duration': round(meta['duration'] / factor, 1)})


# 镜像/翻转/旋转：mirror 水平镜像(自拍常用)、vflip 垂直翻转、r90/r180/r270 顺时针旋转
TRANSFORM_MODES = {
    'mirror': ('hflip', False),
    'vflip': ('vflip', False),
    'r90': ('transpose=1', True),
    'r180': ('transpose=1,transpose=1', False),
    'r270': ('transpose=2', True),
}


async def tool_transform(src: str, params: dict, meta: dict) -> dict:
    mode = params.get('mode') if params.get('mode') in TRANSFORM_MODES else 'mirror'
    vf, swap = TRANSFORM_MODES[mode]
    width, height = (meta['height'], meta['width']) if swap else (meta['width'], meta['height'])
    out = _out_path('transformed', 'mp4')
    # 音频统一转 aac：源音轨可能是 PCM/opus（MOV/WebM 源），copy 进 MP4 容器会报错
    await _run_ffmpeg(FFMPEG_BASE + ['-i', src, '-vf', vf,
                                     '-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast',
                                     '-c:a', 'aac', '-b:a', '128k',
                                     '-movflags', '+faststart', out])
    return _file_result('transformed', out, {
        'mode': mode, 'width': width, 'height': height,
        'duration': round(meta['duration'], 1)})


# 视频转竖屏 9:16（1080x1920）：
# blur  放大模糊垫背景（搬运横屏视频最常用）、white  白底居中、crop  居中裁剪铺满
VERTICAL_MODES = ('blur', 'white', 'crop')


async def tool_vertical(src: str, params: dict, meta: dict) -> dict:
    mode = params.get('mode') if params.get('mode') in VERTICAL_MODES else 'blur'
    out = _out_path('vertical', 'mp4')
    if mode == 'crop':
        vf = 'crop=ih*9/16:ih,scale=1080:1920,setsar=1,format=yuv420p'
        args = FFMPEG_BASE + ['-i', src, '-vf', vf]
    elif mode == 'white':
        # pad 直接给白边，单输入有限流（lavfi color 是无限流，做 overlay 主输入会永不结束）
        vf = ('scale=1080:1920:force_original_aspect_ratio=decrease,'
              'pad=1080:1920:(ow-iw)/2:(oh-ih)/2:white,setsar=1,format=yuv420p')
        args = FFMPEG_BASE + ['-i', src, '-vf', vf]
    else:
        fc = ('[0:v]split=2[bg][fg];'
              '[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,'
              'boxblur=20:2,setsar=1[bgb];'
              '[fg]scale=1080:1920:force_original_aspect_ratio=decrease,setsar=1[fgs];'
              '[bgb][fgs]overlay=x=(W-w)/2:y=(H-h)/2,format=yuv420p[v]')
        args = FFMPEG_BASE + ['-i', src, '-filter_complex', fc, '-map', '[v]', '-map', '0:a:0?']
    if meta['has_audio']:
        args += ['-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast',
                 '-c:a', 'aac', '-b:a', '128k']
    else:
        args += ['-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast', '-an']
    args += ['-movflags', '+faststart', out]
    await _run_ffmpeg(args, timeout=max(120, int(meta['duration'] * 2)))
    return _file_result('vertical', out, {
        'mode': mode, 'width': 1080, 'height': 1920,
        'duration': round(meta['duration'], 1)})


async def tool_gif(src: str, params: dict, meta: dict) -> dict:
    duration = meta['duration']
    preset = str(params.get('preset') or 'standard')
    start = _clamp(_to_float(params.get('start'), 0.0), 0.0, max(duration - 1, 0.0) if duration else 0.0)
    gif_duration = _clamp(_to_float(params.get('duration'), 5.0), 1.0, 15.0)
    if preset == 'wechat_emoji':
        width = 240
        fps = 10
        gif_duration = min(gif_duration, 5.0)
        palette_opts = 'palettegen=max_colors=96:stats_mode=diff'
    else:
        width = int(_clamp(_to_float(params.get('width'), 480), 200, 720))
        fps = 12
        palette_opts = 'palettegen=stats_mode=diff'

    out = _out_path('gif', 'gif')
    vf = (f'fps={fps},scale={width}:-2:flags=lanczos,split[s0][s1];'
          f'[s0]{palette_opts}[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3')
    await _run_ffmpeg(FFMPEG_BASE + ['-ss', f'{start:.2f}', '-t', f'{gif_duration:.2f}', '-i', src,
                                     '-filter_complex', vf, '-loop', '0', out])
    return _file_result('gif', out, {
        'start': round(start, 1), 'gif_duration': round(gif_duration, 1), 'width': width, 'preset': preset,
    })


async def tool_watermark(src: str, params: dict, meta: dict) -> dict:
    text = str(params.get('text') or '').strip()
    if not text:
        raise HTTPException(status_code=400, detail='请输入水印文字')
    text = text[:30]
    for ch in ('\r', '\n', '\t'):
        text = text.replace(ch, '')

    position = WATERMARK_POSITIONS.get(params.get('position'), WATERMARK_POSITIONS['br'])
    font_size = WATERMARK_SIZES.get(params.get('size'), WATERMARK_SIZES['medium'])
    font = _find_font().replace('\\', '/')
    # 注意：f-string 表达式里不能出现反斜杠（Docker 镜像是 Python 3.11），先在外面转义
    font_escaped = font.replace(':', '\\:')
    x_expr, y_expr = position

    vf = (f"drawtext=fontfile='{font_escaped}':"
          f"text='{_escape_drawtext(text)}':fontsize={font_size}:"
          f"fontcolor=white@0.85:shadowx=2:shadowy=2:shadowcolor=black@0.6:"
          f"x={x_expr}:y={y_expr}")

    out = _out_path('watermarked', 'mp4')
    await _run_ffmpeg(FFMPEG_BASE + ['-i', src, '-vf', vf,
                                     '-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast',
                                     '-c:a', 'aac', '-b:a', '128k',
                                     '-movflags', '+faststart', out])
    return _file_result('watermarked', out, {'duration': round(meta['duration'], 1)})


async def tool_grid(src: str, params: dict, meta: dict) -> dict:
    # 视频先抽第一帧，图片直接切九宫格
    frame_path = _out_path('_grid_src', 'jpg')
    await _run_ffmpeg(FFMPEG_BASE + ['-i', src, '-frames:v', '1', '-q:v', '2', frame_path])
    try:
        outputs = [_out_path('grid', 'jpg', index=i + 1) for i in range(9)]
        filter_parts = []
        for i in range(9):
            col, row = i % 3, i // 3
            filter_parts.append(f'[0:v]crop=floor(iw/3):floor(ih/3):{col}*floor(iw/3):{row}*floor(ih/3)[v{i}]')
        args = FFMPEG_BASE + ['-i', frame_path, '-filter_complex', ';'.join(filter_parts)]
        for i, path in enumerate(outputs):
            args += ['-map', f'[v{i}]', path]
        await _run_ffmpeg(args, timeout=120)

        return {
            'output_type': 'images',
            'images': [f'/api/tools/file/{os.path.basename(p)}' for p in outputs],
            'filenames': [os.path.basename(p) for p in outputs],
        }
    finally:
        _quiet_remove(frame_path)


# 视频抽帧：按间隔抽取关键帧，输出图片集（截图/封面/做素材用）
FRAMES_INTERVALS = (0.5, 1.0, 2.0, 5.0)
FRAMES_MAX_COUNT = 48


async def tool_frames(src: str, params: dict, meta: dict) -> dict:
    interval = _to_float(params.get('interval'), 1.0)
    if interval not in FRAMES_INTERVALS:
        interval = 1.0
    duration = meta['duration'] or 0.0
    if duration <= 0:
        raise HTTPException(status_code=400, detail='无法读取视频时长，请换一个视频')
    count = int(duration / interval) + 1
    if count > FRAMES_MAX_COUNT:
        raise HTTPException(
            status_code=400,
            detail=f'按当前间隔会抽出约 {count} 帧（上限 48 帧），请选更大的间隔')
    token = secrets.token_hex(12)
    pattern = os.path.join(TOOLS_DIR, f'frames_{token}_%02d.jpg')
    vf = f'fps=1/{interval:g},scale=720:-2'
    await _run_ffmpeg(FFMPEG_BASE + ['-i', src, '-vf', vf, '-q:v', '2', pattern],
                      timeout=max(120, int(duration)))
    outputs = sorted(glob.glob(os.path.join(TOOLS_DIR, f'frames_{token}_*.jpg')))
    if not outputs:
        raise HTTPException(status_code=500, detail='抽帧失败，请稍后重试')
    return {
        'output_type': 'images',
        'images': [f'/api/tools/file/{os.path.basename(p)}' for p in outputs],
        'filenames': [os.path.basename(p) for p in outputs],
        'count': len(outputs),
        'interval': interval,
    }


# 视频字幕烧录：多行文本逐条按时长轮播（drawtext + enable 时间窗，不用 subtitles 滤镜省去文件路径转义）
SUBTITLE_SIZES = {'small': 36, 'medium': 48, 'large': 64}
SUBTITLE_MAX_LINES = 40


async def tool_subtitle(src: str, params: dict, meta: dict) -> dict:
    text = str(params.get('text') or '').strip()
    if not text:
        raise HTTPException(status_code=400, detail='请输入字幕文字')
    lines = [l.strip()[:60] for l in text.replace('\r\n', '\n').split('\n') if l.strip()]
    lines = lines[:SUBTITLE_MAX_LINES]
    if not lines:
        raise HTTPException(status_code=400, detail='请输入字幕文字')
    per = _clamp(_to_float(params.get('per'), 3.0), 1.0, 10.0)
    size = SUBTITLE_SIZES.get(params.get('size'), SUBTITLE_SIZES['medium'])
    font = _find_font().replace('\\', '/')
    font_escaped = font.replace(':', '\\:')

    parts = []
    t = 0.0
    for line in lines:
        parts.append(
            f"drawtext=fontfile='{font_escaped}':text='{_escape_drawtext(line)}':"
            f"fontsize={size}:fontcolor=white:borderw=2:bordercolor=black@0.75:"
            f"x=(w-text_w)/2:y=h*0.82:enable='between(t,{t:.2f},{t + per:.2f})'")
        t += per
    vf = ','.join(parts)

    out = _out_path('subtitled', 'mp4')
    await _run_ffmpeg(FFMPEG_BASE + ['-i', src, '-vf', vf,
                                     '-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast',
                                     '-c:a', 'aac', '-b:a', '128k',
                                     '-movflags', '+faststart', out],
                      timeout=max(120, int(meta['duration'] * 2)))
    extra = {'lines': len(lines), 'per': round(per, 1), 'duration': round(meta['duration'], 1)}
    if t > meta['duration']:
        extra['note'] = '字幕较长，超出视频结尾的部分不会显示'
    return _file_result('subtitled', out, extra)


ASR_CHUNK_SECONDS = 25  # 智谱 transcriptions 单片硬限制 30 秒，按 25 秒切片留足安全余量


async def _transcribe_wav_chunk(client: httpx.AsyncClient, wav_path: str, api_key: str) -> str:
    data = {'model': ASR_MODEL, 'stream': 'false'}
    headers = {'Authorization': f'Bearer {api_key}'}
    with open(wav_path, 'rb') as wav_file:
        content = wav_file.read()
    files = {'file': ('audio.wav', content, 'audio/wav')}
    resp = await client.post(ZHIPU_ASR_URL, data=data, files=files, headers=headers)
    if resp.status_code in (404, 405):
        files = {'file': ('audio.wav', content, 'audio/wav')}
        resp = await client.post(ZHIPU_ASR_FALLBACK_URL, data=data, files=files, headers=headers)

    if resp.status_code != 200:
        detail = f'语音识别失败（HTTP {resp.status_code}）'
        try:
            upstream_error = (resp.json().get('error') or {})
            if upstream_error.get('message'):
                detail = f"语音识别失败: {upstream_error['message']}"
        except ValueError:
            pass
        raise HTTPException(status_code=502, detail=detail)

    try:
        payload = resp.json()
    except ValueError:
        raise HTTPException(status_code=502, detail='语音识别返回异常')

    text = ''
    choices = payload.get('choices') or []
    if choices:
        text = ((choices[0].get('message') or {}).get('content')
                or choices[0].get('text') or '')
    return (text or payload.get('text') or '').strip()


async def tool_asr(src: str, params: dict, meta: dict) -> dict:
    api_key = os.getenv('ZHIPU_API_KEY', '')
    if not api_key:
        raise HTTPException(status_code=503, detail='语音识别未配置（服务器缺少 ZHIPU_API_KEY）')
    if not meta['has_audio']:
        raise HTTPException(status_code=400, detail='这个视频没有音轨，无法转文字')
    if meta['duration'] > ASR_MAX_SECONDS:
        raise HTTPException(status_code=400, detail='视频最长支持 10 分钟转文字')

    chunk_prefix = os.path.join(TOOLS_DIR, f'_asr_{secrets.token_hex(6)}')
    chunk_pattern = f'{chunk_prefix}_%03d.wav'
    chunk_files = []
    try:
        # 统一按 25 秒切片为 16kHz 单声道 WAV，兼容智谱 0-30 秒单文件限制
        await _run_ffmpeg(FFMPEG_BASE + [
            '-i', src, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le',
            '-f', 'segment', '-segment_time', str(ASR_CHUNK_SECONDS),
            '-reset_timestamps', '1', chunk_pattern,
        ])
        import glob as _glob
        chunk_files = sorted(_glob.glob(f'{chunk_prefix}_*.wav'))
        # 过滤末尾不足 0.3 秒的空静音碎片（16kHz*2B*0.3s ≈ 9600B）
        valid_chunks = [(idx, p) for idx, p in enumerate(chunk_files) if os.path.getsize(p) >= 9600]
        if not valid_chunks and chunk_files:
            valid_chunks = [(0, chunk_files[0])]
        if not valid_chunks:
            raise HTTPException(status_code=400, detail='未能提取出有效音频')

        total_bytes = sum(os.path.getsize(p) for _, p in valid_chunks)
        if total_bytes > ASR_MAX_WAV_BYTES:
            raise HTTPException(status_code=413, detail='音频文件过大，无法转文字')

        sem = asyncio.Semaphore(3)
        async with httpx.AsyncClient(timeout=120) as client:
            async def run_one(idx: int, path: str):
                async with sem:
                    txt = await _transcribe_wav_chunk(client, path, api_key)
                    return idx, txt

            results = await asyncio.gather(*(run_one(idx, p) for idx, p in valid_chunks))

        results.sort(key=lambda x: x[0])
        chunk_texts = []
        chunk_segments = []
        total_dur = float(meta['duration'] or 0)
        for idx, txt in results:
            if not txt:
                continue
            chunk_texts.append(txt)
            start = round(idx * ASR_CHUNK_SECONDS, 1)
            end = round(min(total_dur, (idx + 1) * ASR_CHUNK_SECONDS), 1) if total_dur > 0 else round((idx + 1) * ASR_CHUNK_SECONDS, 1)
            chunk_segments.append({'start': start, 'end': end, 'text': txt})

        full_text = '\n'.join(chunk_texts).strip()
        if not full_text:
            raise HTTPException(status_code=400, detail='未能识别出文字内容')

        return {
            'output_type': 'text',
            'text': full_text,
            'chunks': chunk_segments,
            'duration': round(meta['duration'], 1),
        }
    finally:
        for p in chunk_files:
            _quiet_remove(p)


# 整段重编码的工具：限制源视频时长，避免长视频跑到 600s 超时白等
# （mute 是流复制、gif 只编码前 15 秒、grid/screenshot 只取一帧、frames 有 48 帧上限，不在列）
SLOW_TOOLS = {'compress', 'convert', 'watermark', 'speed', 'transform', 'vertical', 'subtitle'}
# 只处理音频的工具（源可以是纯音频文件）
AUDIO_ONLY_TOOLS = {'extract_audio', 'audio_convert', 'asr'}


TOOL_HANDLERS = {
    'extract_audio': tool_extract_audio,
    'screenshot': tool_screenshot,
    'asr': tool_asr,
    'clip': tool_clip,
    'clean_subtitle': tool_clean_subtitle,
    'compress': tool_compress,
    'convert': tool_convert,
    'gif': tool_gif,
    'watermark': tool_watermark,
    'grid': tool_grid,
    'reverse': tool_reverse,
    'mute': tool_mute,
    'audio_convert': tool_audio_convert,
    'speed': tool_speed,
    'transform': tool_transform,
    'vertical': tool_vertical,
    'frames': tool_frames,
    'subtitle': tool_subtitle,
}

# 文本型工具的描述（给前端展示处理时长预期）
TOOL_TIPS = {
    'asr': '视频越长处理越久，请耐心等待',
    'compress': '压缩需要重新编码，1 分钟视频约需 30 秒',
    'watermark': '添加水印需要重新编码，请耐心等待',
    'reverse': '倒放需要整段重新编码，视频越长等待越久（最长 2 分钟）',
    'speed': '变速需要重新编码，声音会同步变速',
    'vertical': '转竖屏需要整段重新编码，视频越长等待越久',
    'frames': '按所选间隔抽帧，最多 48 张',
    'subtitle': '烧录字幕需要整段重新编码，视频越长等待越久',
}


# ---------------------------------------------------------------------------
# 接口
# ---------------------------------------------------------------------------

@router.post('/process', summary='视频小工具统一处理入口')
async def process_tool(request: Request):
    """
    # [中文]
    ### 用途:
    - 9 个视频小工具的统一入口：音频提取/视频截图/视频转文字/视频裁剪/压缩/转MP4/GIF/文字水印/九宫格切图
    - 传入分享链接或媒体直链，服务端下载后用 ffmpeg 处理，返回产物下载地址
    ### 参数:
    - tool: 工具 id（见 TOOL_HANDLERS）
    - url: 分享链接或直链
    - params: 各工具的参数（time/start/end/quality/text/position/size/duration/width）
    ### 返回:
    - {code: 200, data: {output_type: file|images|text, url|images|text, ...}}
    """
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail='请求体不是合法 JSON')

    tool = body.get('tool')
    url = str(body.get('url') or '').strip()
    params = body.get('params') if isinstance(body.get('params'), dict) else {}
    direct = bool(body.get('direct'))

    if tool not in TOOL_HANDLERS:
        raise HTTPException(status_code=400, detail=f'未知工具: {tool}')
    if not url:
        raise HTTPException(status_code=400, detail='缺少视频链接')

    # 视频转文字(asr)属 AI 能力，已随 AI 功能下线（个人主体不允许深度合成类目）
    if tool == 'asr' and os.getenv('ASR_ENABLED', '0') != '1':
        raise HTTPException(status_code=403, detail='功能已下线')

    # 用户提交的文字（水印/字幕）先过微信内容安全检测（审核要求），放在信号量前不占 ffmpeg 并发额度
    if tool in ('watermark', 'subtitle'):
        await wx_sec.ensure_text_ok(request, str(params.get('text') or ''))

    os.makedirs(TOOLS_DIR, exist_ok=True)
    if _cleanup_outputs() > MAX_DIR_BYTES:
        raise HTTPException(status_code=503, detail='服务器繁忙，请稍后再试')

    src_path = _out_path('_src', 'mp4')
    try:
        async with _semaphore:
            direct_url, headers = await _resolve_direct_url(url, direct)
            await _download_source(direct_url, headers, src_path)
            meta = await _probe(src_path)
            if not meta['has_video'] and tool not in AUDIO_ONLY_TOOLS:
                raise HTTPException(status_code=400, detail='这个链接不是视频/图片，无法处理')
            if tool in SLOW_TOOLS and meta['duration'] > MAX_ASSESS_SECONDS:
                raise HTTPException(
                    status_code=400,
                    detail=f'该工具最长支持 {MAX_ASSESS_SECONDS // 60} 分钟内的视频')
            data = await TOOL_HANDLERS[tool](src_path, params, meta)
    finally:
        _quiet_remove(src_path)

    return {'code': 200, 'message': 'ok', 'tip': TOOL_TIPS.get(tool, ''), 'data': data}


MAX_UPLOAD_VIDEO_BYTES = 50 * 1024 * 1024  # 本地上传视频上限 50MB


@router.post('/process_upload', summary='视频小工具本地上传处理入口（multipart ≤50MB）')
async def process_tool_upload(
    request: Request,
    file: UploadFile = File(...),
    tool: str = Form(...),
    params: str = Form('{}'),
):
    if tool not in TOOL_HANDLERS:
        raise HTTPException(status_code=400, detail=f'未知工具: {tool}')
    if tool == 'asr' and os.getenv('ASR_ENABLED', '0') != '1':
        raise HTTPException(status_code=403, detail='功能已下线')

    try:
        parsed_params = json.loads(params) if params else {}
        if not isinstance(parsed_params, dict):
            parsed_params = {}
    except Exception:
        raise HTTPException(status_code=400, detail='params 不是合法 JSON')

    if tool in ('watermark', 'subtitle'):
        await wx_sec.ensure_text_ok(request, str(parsed_params.get('text') or ''))

    os.makedirs(TOOLS_DIR, exist_ok=True)
    if _cleanup_outputs() > MAX_DIR_BYTES:
        raise HTTPException(status_code=503, detail='服务器繁忙，请稍后再试')

    ext = os.path.splitext(file.filename or '')[1].lstrip('.').lower()
    if ext not in ('mp4', 'mov', 'webm', 'm4v', 'mp3', 'wav', 'aac', 'm4a', 'jpg', 'jpeg', 'png', 'webp'):
        ext = 'mp4'
    src_path = _out_path('_up', ext)

    total = 0
    try:
        async with aiofiles.open(src_path, 'wb') as out:
            while True:
                chunk = await file.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_UPLOAD_VIDEO_BYTES:
                    raise HTTPException(status_code=413, detail='本地文件不能超过 50MB')
                await out.write(chunk)

        async with _semaphore:
            meta = await _probe(src_path)
            if not meta['has_video'] and tool not in AUDIO_ONLY_TOOLS:
                raise HTTPException(status_code=400, detail='上传文件不是有效的视频/图片，无法处理')
            if tool in SLOW_TOOLS and meta['duration'] > MAX_ASSESS_SECONDS:
                raise HTTPException(
                    status_code=400,
                    detail=f'该工具最长支持 {MAX_ASSESS_SECONDS // 60} 分钟内的视频')
            data = await TOOL_HANDLERS[tool](src_path, parsed_params, meta)
    finally:
        await file.close()
        _quiet_remove(src_path)

    return {'code': 200, 'message': 'ok', 'tip': TOOL_TIPS.get(tool, ''), 'data': data}


PIPELINE_ALLOWED_TOOLS = {'vertical', 'watermark', 'compress', 'transform', 'mute', 'speed', 'convert', 'reverse'}


@router.post('/pipeline', summary='一键二创配方（最多 3 步 FFmpeg 串行处理）')
async def process_tool_pipeline(request: Request):
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail='请求体不是合法 JSON')

    url = str(body.get('url') or '').strip()
    steps = body.get('steps')
    if not url:
        raise HTTPException(status_code=400, detail='缺少视频链接')
    if not isinstance(steps, list) or not (1 <= len(steps) <= 3):
        raise HTTPException(status_code=400, detail='配方步骤需在 1~3 步之间')

    normalized = []
    for step in steps:
        if not isinstance(step, dict):
            raise HTTPException(status_code=400, detail='步骤格式非法')
        t = step.get('tool')
        p = step.get('params') if isinstance(step.get('params'), dict) else {}
        if t not in PIPELINE_ALLOWED_TOOLS or t not in TOOL_HANDLERS:
            raise HTTPException(status_code=400, detail=f'不支持串行的步骤: {t}')
        if t == 'watermark':
            await wx_sec.ensure_text_ok(request, str(p.get('text') or ''))
        normalized.append((t, p))

    os.makedirs(TOOLS_DIR, exist_ok=True)
    if _cleanup_outputs() > MAX_DIR_BYTES:
        raise HTTPException(status_code=503, detail='服务器繁忙，请稍后再试')

    current_path = _out_path('_pipe_src', 'mp4')
    temp_files = [current_path]
    final_data = None

    try:
        async with _semaphore:
            direct_url, headers = await _resolve_direct_url(url, False)
            await _download_source(direct_url, headers, current_path)
            meta = await _probe(current_path)
            if not meta['has_video']:
                raise HTTPException(status_code=400, detail='这个链接不是有效视频，无法执行配方')
            if meta['duration'] > MAX_ASSESS_SECONDS:
                raise HTTPException(
                    status_code=400,
                    detail=f'二创配方最长支持 {MAX_ASSESS_SECONDS // 60} 分钟内的视频')

            for idx, (tool_name, params) in enumerate(normalized):
                step_meta = meta if idx == 0 else await _probe(current_path)
                data = await TOOL_HANDLERS[tool_name](current_path, params, step_meta)
                final_data = data
                out_name = data.get('filename')
                if not out_name:
                    raise HTTPException(status_code=500, detail=f'步骤 {tool_name} 未生成输出文件')
                next_path = os.path.join(TOOLS_DIR, out_name)
                if idx < len(normalized) - 1:
                    temp_files.append(next_path)
                current_path = next_path
    finally:
        for f in temp_files:
            _quiet_remove(f)

    return {'code': 200, 'message': 'ok', 'steps_done': len(normalized), 'data': final_data}


@router.get('/file/{filename}', summary='下载工具产物文件')
async def serve_tool_file(filename: str):
    if not FILENAME_PATTERN.match(filename):
        raise HTTPException(status_code=400, detail='非法文件名')
    path = os.path.join(TOOLS_DIR, filename)
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail='文件已过期或不存在（产物保留 2 小时）')
    return FileResponse(path, filename=filename)


# ---------------------------------------------------------------------------
# 双视频合成（同框 / 画中画）
MERGE_MAX_SECONDS = 180          # 两路同时重编码，限 3 分钟
MERGE_PIP_POS = {                # 画中画小窗位置 -> overlay 表达式（边距 24）
    'tl': ('24', '24'),
    'tr': ('main_w-overlay_w-24', '24'),
    'bl': ('24', 'main_h-overlay_h-24'),
    'br': ('main_w-overlay_w-24', 'main_h-overlay_h-24'),
}


def _merge_filter(m1: dict, m2: dict, layout: str, pip: str) -> str:
    """生成双视频合成的 filter_complex。短视频自动停帧补齐到长视频时长。"""
    total = max(m1['duration'], m2['duration'])
    pads = [max(0.0, total - m1['duration']), max(0.0, total - m2['duration'])]

    def chain(i: int, scale: str, label: str) -> str:
        parts = [f'[{i}:v]fps=30', f'scale={scale}', 'setsar=1']
        if pads[i] > 0.5:
            parts.append(f'tpad=stop_mode=clone:stop_duration={pads[i]:.2f}')
        return ','.join(parts) + label

    if layout == 'side':      # 左右同框：统一高度 1280
        fc = ';'.join([chain(0, '-2:1280', '[s0]'),
                       chain(1, '-2:1280', '[s1]'),
                       '[s0][s1]hstack=inputs=2,format=yuv420p[v]'])
    elif layout == 'top':     # 上下同框：统一宽度 1080
        fc = ';'.join([chain(0, '1080:-2', '[s0]'),
                       chain(1, '1080:-2', '[s1]'),
                       '[s0][s1]vstack=inputs=2,format=yuv420p[v]'])
    else:                     # pip：主视频 1080 宽，小窗约 1/4
        x, y = MERGE_PIP_POS[pip]
        fc = ';'.join([chain(0, '1080:-2', '[base]'),
                       chain(1, '270:-2', '[sub]'),
                       f'[base][sub]overlay=x={x}:y={y},format=yuv420p[v]'])
    return fc


@router.post('/merge', summary='双视频合成（左右/上下同框、画中画）')
async def merge_tool(request: Request):
    """
    # [中文]
    ### 用途:
    - 两个视频合成一个：左右同框 / 上下同框 / 画中画
    - 短视频自动停帧补齐到长视频时长
    ### 参数:
    - url1: 主视频（分享链接或直链，画中画时铺满全屏）
    - url2: 第二个视频
    - params: layout=side|top|pip, pip=tl|tr|bl|br, audio=main|mix
    """
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail='请求体不是合法 JSON')

    url1 = str(body.get('url1') or '').strip()
    url2 = str(body.get('url2') or '').strip()
    params = body.get('params') if isinstance(body.get('params'), dict) else {}
    direct = bool(body.get('direct'))
    layout = params.get('layout') if params.get('layout') in ('side', 'top', 'pip') else 'side'
    pip = params.get('pip') if params.get('pip') in MERGE_PIP_POS else 'br'
    audio = params.get('audio') if params.get('audio') in ('main', 'mix') else 'main'

    if not url1 or not url2:
        raise HTTPException(status_code=400, detail='需要提供两个视频链接')

    os.makedirs(TOOLS_DIR, exist_ok=True)
    if _cleanup_outputs() > MAX_DIR_BYTES:
        raise HTTPException(status_code=503, detail='服务器繁忙，请稍后再试')

    src1 = _out_path('_src1', 'mp4')
    src2 = _out_path('_src2', 'mp4')
    try:
        async with _semaphore:
            d1, h1 = await _resolve_direct_url(url1, direct)
            await _download_source(d1, h1, src1)
            d2, h2 = await _resolve_direct_url(url2, direct)
            await _download_source(d2, h2, src2)
            m1 = await _probe(src1)
            m2 = await _probe(src2)
            if not m1['has_video'] or not m2['has_video']:
                raise HTTPException(status_code=400, detail='两个链接都需要是视频（图集不支持合成）')
            total = max(m1['duration'], m2['duration'])
            if total > MERGE_MAX_SECONDS:
                raise HTTPException(status_code=400,
                                    detail=f'合成最长支持 {MERGE_MAX_SECONDS // 60} 分钟内的视频')

            fc = _merge_filter(m1, m2, layout, pip)
            # 音频：mix 且两路都有音轨才真正混合，否则用有音轨的那路
            use_amix = audio == 'mix' and m1['has_audio'] and m2['has_audio']
            if use_amix:
                fc += f';[0:a][1:a]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[a]'
                audio_args = ['-map', '[a]']
            elif m1['has_audio']:
                audio_args = ['-map', '0:a:0']
            elif m2['has_audio']:
                audio_args = ['-map', '1:a:0']
            else:
                audio_args = []

            out = _out_path('merged', 'mp4')
            args = (FFMPEG_BASE + ['-i', src1, '-i', src2, '-filter_complex', fc,
                                   '-map', '[v]'] + audio_args +
                    ['-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast',
                     '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out])
            await _run_ffmpeg(args, timeout=max(180, int(total * 4)))
        data = _file_result('merged', out, {
            'layout': layout, 'duration': round(total, 1),
            'note': '短视频结尾自动定格补齐时长',
        })
    finally:
        _quiet_remove(src1)
        _quiet_remove(src2)

    return {'code': 200, 'message': 'ok',
            'tip': '合成需要两路视频同时重新编码，请耐心等待', 'data': data}


# ---------------------------------------------------------------------------
# 图片小工具：multipart 上传本地图（压缩/拼接/加水印）
MAX_UPLOAD_IMAGES = 9
MAX_IMAGE_BYTES = 20 * 1024 * 1024
ALLOWED_IMG_EXTS = {'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'}
IMG_WM_SIZES = {'small': 48, 'medium': 72, 'large': 96}


def _img_out_ext(src: str) -> str:
    """png 保持 png（保住透明度），其余统一 jpg。"""
    return 'png' if src.lower().endswith('.png') else 'jpg'


def _compress_to_target_kb(img, out_path: str, target_kb: int) -> None:
    """用二分法调整 JPEG 质量并在必要时等比缩放，精准压到 <= target_kb。"""
    import io
    rgb = img.convert('RGB')
    limit = target_kb * 1024
    for scale in (1.0, 0.85, 0.7, 0.55):
        cand = rgb if scale == 1.0 else rgb.resize(
            (max(120, int(rgb.width * scale)), max(120, int(rgb.height * scale)))
        )
        lo, hi, best = 20, 95, None
        while lo <= hi:
            mid = (lo + hi) // 2
            buf = io.BytesIO()
            cand.save(buf, format='JPEG', quality=mid, optimize=True)
            if buf.tell() <= limit:
                best = buf.getvalue()
                lo = mid + 1
            else:
                hi = mid - 1
        if best is not None:
            with open(out_path, 'wb') as f:
                f.write(best)
            return
    rgb.save(out_path, format='JPEG', quality=20, optimize=True)


async def img_compress(paths: list, params: dict) -> dict:
    src = paths[0]
    quality = str(params.get('quality') or 'balanced')
    kb_targets = {'kb_200': 200, 'kb_500': 500, 'kb_2048': 2048}
    if quality in kb_targets:
        from PIL import Image
        out = _out_path('img_compressed', 'jpg')
        with Image.open(src) as im:
            _compress_to_target_kb(im, out, kb_targets[quality])
        return _file_result('img_compressed', out, {'note': f'已按目标 ≤{kb_targets[quality]}KB 精准导出'})

    q_map = {'high': 3, 'balanced': 6, 'small': 10}
    q = q_map.get(quality, 6)
    ext = _img_out_ext(src)
    out = _out_path('img_compressed', ext)
    scale = "scale='min(1920,iw)':-2"  # 宽度超 1920 时等比缩小
    if ext == 'png':
        await _run_ffmpeg(FFMPEG_BASE + ['-i', src, '-vf', scale, out], timeout=120)
    else:
        await _run_ffmpeg(FFMPEG_BASE + ['-i', src, '-vf', scale, '-q:v', str(q), out], timeout=120)

    note = ''
    if os.path.getsize(out) >= os.path.getsize(src):
        os.remove(out)
        shutil.copyfile(src, out)
        note = '原图片已经很精简，未再压缩'
    return _file_result('img_compressed', out, {'note': note})


async def img_exam_photo(paths: list, params: dict) -> dict:
    """报名/考试照一键达标（精确像素 + 可选换底 + 控 KB 上限 + 6 寸 8 张排版）。"""
    from PIL import Image, ImageDraw
    src = paths[0]
    preset = str(params.get('exam_preset') or 'guokao')
    specs = {
        'guokao': (295, 413, 100),
        'jiaoshi': (360, 480, 200),
        'cet': (240, 320, 50),
        'layout_6inch': (295, 413, 0),
    }
    tw, th, max_kb = specs.get(preset, (295, 413, 100))

    with Image.open(src) as im:
        rgb = im.convert('RGB')
        # 按目标比例居中裁剪并缩放到标准像素
        src_ratio = rgb.width / max(1, rgb.height)
        dst_ratio = tw / th
        if src_ratio > dst_ratio:
            nw = int(rgb.height * dst_ratio)
            left = (rgb.width - nw) // 2
            cropped = rgb.crop((left, 0, left + nw, rgb.height))
        else:
            nh = int(rgb.width / dst_ratio)
            top = (rgb.height - nh) // 2
            cropped = rgb.crop((0, top, rgb.width, top + nh))
        unit = cropped.resize((tw, th), Image.Resampling.LANCZOS)

        out = _out_path('exam_photo', 'jpg')
        if preset == 'layout_6inch':
            # 6 寸相纸 300dpi (1795×1205) 一版排 8 张一寸照 + 浅灰裁切线
            sheet = Image.new('RGB', (1795, 1205), (255, 255, 255))
            draw = ImageDraw.Draw(sheet)
            gap_x = (1795 - 4 * tw) // 5
            gap_y = (1205 - 2 * th) // 3
            for row in range(2):
                for col in range(4):
                    x = gap_x + col * (tw + gap_x)
                    y = gap_y + row * (th + gap_y)
                    sheet.paste(unit, (x, y))
                    draw.rectangle([x - 1, y - 1, x + tw, y + th], outline=(210, 214, 220), width=1)
            sheet.save(out, format='JPEG', quality=95)
            return _file_result('exam_photo', out, {'note': '6寸相纸 8 张排版（1795×1205）已生成'})

        _compress_to_target_kb(unit, out, max_kb)
        return _file_result('exam_photo', out, {'note': f'已达标：{tw}×{th}px · ≤{max_kb}KB JPG'})


async def img_stitch(paths: list, params: dict) -> dict:
    direction = params.get('direction') if params.get('direction') in ('h', 'v') else 'h'
    n = len(paths)
    # 水平拼接统一高度 1280，垂直拼接统一宽度 1080，再 hstack/vstack
    parts, labels = [], []
    for i in range(n):
        scale = "scale=-2:1280" if direction == 'h' else "scale=1080:-2"
        parts.append(f'[{i}:v]{scale}[s{i}]')
        labels.append(f'[s{i}]')
    stack = f"hstack=inputs={n}" if direction == 'h' else f"vstack=inputs={n}"
    fc = ';'.join(parts + [''.join(labels) + stack])
    out = _out_path('img_stitched', 'jpg')
    args = FFMPEG_BASE + []
    for p in paths:
        args += ['-i', p]
    args += ['-filter_complex', fc, '-q:v', '2', out]
    await _run_ffmpeg(args, timeout=180)
    return _file_result('img_stitched', out, {'direction': '横向' if direction == 'h' else '纵向', 'count': n})


async def img_watermark(paths: list, params: dict) -> dict:
    src = paths[0]
    text = str(params.get('text') or '').strip()
    if not text:
        raise HTTPException(status_code=400, detail='请输入水印文字')
    if len(text) > 20:
        raise HTTPException(status_code=400, detail='水印文字最多 20 个字')
    pos = params.get('position') if params.get('position') in WATERMARK_POSITIONS else 'br'
    x_expr, y_expr = WATERMARK_POSITIONS[pos]
    font_size = IMG_WM_SIZES.get(params.get('size'), 72)
    font = _find_font()
    font_escaped = font.replace('\\', '/').replace(':', '\\:')
    vf = (f"drawtext=fontfile='{font_escaped}':"
          f"text='{_escape_drawtext(text)}':fontsize={font_size}:"
          f"fontcolor=white@0.85:shadowx=2:shadowy=2:shadowcolor=black@0.6:"
          f"x={x_expr}:y={y_expr}")
    ext = _img_out_ext(src)
    out = _out_path('img_watermarked', ext)
    if ext == 'png':
        await _run_ffmpeg(FFMPEG_BASE + ['-i', src, '-vf', vf, out], timeout=120)
    else:
        await _run_ffmpeg(FFMPEG_BASE + ['-i', src, '-vf', vf, '-q:v', '2', out], timeout=120)
    return _file_result('img_watermarked', out, {})


IMG_CONVERT_TARGETS = {'png': 'png', 'jpg': 'jpg', 'webp': 'webp'}


async def img_convert(paths: list, params: dict) -> dict:
    src = paths[0]
    target = IMG_CONVERT_TARGETS.get(params.get('target'), 'png')
    out = _out_path('img_converted', target)
    if target == 'png':
        args = FFMPEG_BASE + ['-i', src, out]
    elif target == 'webp':
        args = FFMPEG_BASE + ['-i', src, '-quality:v', '85', out]
    else:
        # 透明 PNG 转 JPG 垫白底：按原图尺寸生成白色底图再覆盖
        meta = await _probe(src)
        w, h = max(meta['width'], 2), max(meta['height'], 2)
        fc = '[0:v]format=rgba[fg];[1:v][fg]overlay=format=auto,format=yuv420p'
        args = FFMPEG_BASE + ['-i', src, '-f', 'lavfi', '-i', f'color=c=white:s={w}x{h}',
                              '-filter_complex', fc, '-frames:v', '1', '-q:v', '2', out]
    await _run_ffmpeg(args, timeout=120)
    return _file_result('img_converted', out, {'target': target})


# 常用证件照/头像尺寸（像素，300dpi）
IMG_RESIZE_PRESETS = {
    'in': (295, 413),      # 一寸 2.5x3.5cm
    'in2': (413, 526),     # 二寸 3.5x4.5cm
    'in_s': (260, 378),    # 小一寸 2.2x3.2cm
    'in2_s': (355, 445),   # 小二寸 3.3x3.8cm
    'avatar': (400, 400),  # 方形头像
}


async def img_resize(paths: list, params: dict) -> dict:
    src = paths[0]
    preset = params.get('preset')
    if preset in IMG_RESIZE_PRESETS:
        w, h = IMG_RESIZE_PRESETS[preset]
    else:
        w = int(_clamp(_to_float(params.get('w'), 0), 20, 4000))
        h = int(_clamp(_to_float(params.get('h'), 0), 20, 4000))
    # cover 模式：先放大到铺满目标比例，再居中裁掉多余部分
    cover = f'scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h}'
    ext = _img_out_ext(src)
    if ext == 'png':
        out = _out_path('img_resized', 'png')
        args = FFMPEG_BASE + ['-i', src, '-vf', f'{cover},format=rgba',
                              '-frames:v', '1', out]
    else:
        # JPG/WebP 不支持透明，垫白底（画布直接用目标尺寸，无需 probe）
        out = _out_path('img_resized', ext)
        fc = f'[0:v]{cover}[fg];[1:v][fg]overlay=format=auto,format=yuv420p'
        args = FFMPEG_BASE + ['-i', src, '-f', 'lavfi', '-i', f'color=c=white:s={w}x{h}',
                              '-filter_complex', fc, '-frames:v', '1', '-q:v', '2', out]
    await _run_ffmpeg(args, timeout=120)
    return _file_result('img_resized', out, {
        'width': w, 'height': h, 'preset': preset if preset in IMG_RESIZE_PRESETS else 'custom',
        'note': '已按比例居中裁剪至目标尺寸'})


# 图片加边框：pad 按比例外扩（相框/小红书白边照）
IMG_BORDER_COLORS = {
    'white': 'white', 'black': 'black',
    'red': '0xE14141', 'blue': '0x2F6DF6', 'yellow': '0xFFD54A',
}
IMG_BORDER_WIDTHS = {'thin': 1.04, 'medium': 1.08, 'wide': 1.16}  # 输出总宽 = 原图 * 系数


async def img_border(paths: list, params: dict) -> dict:
    src = paths[0]
    color_key = params.get('color') if params.get('color') in IMG_BORDER_COLORS else 'white'
    color = IMG_BORDER_COLORS[color_key]
    width_key = params.get('width') if params.get('width') in IMG_BORDER_WIDTHS else 'medium'
    factor = IMG_BORDER_WIDTHS[width_key]
    # 截成偶数，避免 jpg 的 yuv 色度抽样报奇数尺寸错误
    vf = (f'pad=trunc(iw*{factor:g}/2)*2:trunc(ih*{factor:g}/2)*2:'
          f'(ow-iw)/2:(oh-ih)/2:color={color}')
    ext = _img_out_ext(src)
    out = _out_path('img_bordered', ext)
    if ext == 'png':
        args = FFMPEG_BASE + ['-i', src, '-vf', vf, out]
    else:
        args = FFMPEG_BASE + ['-i', src, '-vf', vf, '-q:v', '2', out]
    await _run_ffmpeg(args, timeout=120)
    return _file_result('img_bordered', out, {'color': color_key, 'width': width_key})


# 图片拼贴：2x2(4张) / 3x3(9张)，每格 cover 裁剪后 xstack
COLLAGE_LAYOUTS = {'2x2': (4, 2, 1080), '3x3': (9, 3, 1080)}


def _xstack_layout(cols: int, rows: int) -> str:
    cells = []
    for r in range(rows):
        for c in range(cols):
            x = '+'.join(f'w{i}' for i in range(c)) if c else '0'
            y = '+'.join(f'h{i * cols}' for i in range(r)) if r else '0'
            cells.append(f'{x}_{y}')
    return '|'.join(cells)


async def img_collage(paths: list, params: dict) -> dict:
    layout = params.get('layout') if params.get('layout') in COLLAGE_LAYOUTS else '2x2'
    n, cols, size = COLLAGE_LAYOUTS[layout]
    if len(paths) != n:
        raise HTTPException(status_code=400, detail=f'该拼贴模板需要 {n} 张图片')
    cell = size // cols
    fc = [f'[{i}:v]scale={cell}:{cell}:force_original_aspect_ratio=increase,'
          f'crop={cell}:{cell},setsar=1[c{i}]' for i in range(n)]
    stack_in = ''.join(f'[c{i}]' for i in range(n))
    fc.append(f'{stack_in}xstack=inputs={n}:layout={_xstack_layout(cols, cols)}[v]')

    inputs = [arg for p in paths for arg in ('-i', p)]
    out = _out_path('img_collage', _img_out_ext(paths[0]))
    args = FFMPEG_BASE + inputs + ['-filter_complex', ';'.join(fc), '-map', '[v]', '-frames:v', '1']
    if out.endswith('.jpg'):
        args += ['-q:v', '2', out]
    else:
        args += [out]
    await _run_ffmpeg(args, timeout=180)
    return _file_result('img_collage', out, {'layout': layout, 'count': n})


# 证件照换底色：chromakey 抠纯色底 + 目标色画布（仅适合影棚纯色底证件照）
RECOLOR_COLORS = {
    'blue': ('0x438EDB', 0.25),
    'red': ('0xD9001B', 0.25),
    'white': ('white', 0.12),
}


async def img_recolor(paths: list, params: dict) -> dict:
    src = paths[0]
    frm = params.get('from') if params.get('from') in RECOLOR_COLORS else 'blue'
    to = params.get('to') if params.get('to') in RECOLOR_COLORS else 'white'
    if frm == to:
        raise HTTPException(status_code=400, detail='请选择两种不同的颜色')
    key_color, similarity = RECOLOR_COLORS[frm]
    target = RECOLOR_COLORS[to][0]
    meta = await _probe(src)
    w, h = max(meta['width'], 2), max(meta['height'], 2)
    fc = f'[0:v]chromakey={key_color}:{similarity}:0.03[fg];[1:v][fg]overlay=format=auto,format=yuv420p'
    out = _out_path('img_recolored', 'jpg')
    args = FFMPEG_BASE + ['-i', src, '-f', 'lavfi', '-i', f'color=c={target}:s={w}x{h}',
                          '-filter_complex', fc, '-frames:v', '1', '-q:v', '2', out]
    await _run_ffmpeg(args, timeout=120)
    return _file_result('img_recolored', out, {
        'from': frm, 'to': to,
        'note': '仅适合纯色底证件照，复杂背景或浅色衣物可能出现边缘瑕疵'})


IMAGE_TOOL_HANDLERS = {
    'image_compress': img_compress,
    'image_stitch': img_stitch,
    'image_watermark': img_watermark,
    'image_convert': img_convert,
    'image_resize': img_resize,
    'image_border': img_border,
    'image_collage': img_collage,
    'image_recolor': img_recolor,
    'image_exam_photo': img_exam_photo,
}


async def _save_image_upload(f) -> str:
    """校验并保存一张上传图片，返回落盘路径。"""
    ext = (f.filename or '').rsplit('.', 1)[-1].lower()
    if ext not in ALLOWED_IMG_EXTS:
        raise HTTPException(status_code=400, detail=f'不支持的图片格式: .{ext}')
    dest = _out_path('imgup', ext)
    data = await f.read()
    if len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail='单张图片不能超过 20MB')
    with open(dest, 'wb') as fp:
        fp.write(data)
    return dest


@router.post('/image_upload', summary='图片小工具：单图暂存上传（wx.uploadFile 一次只能传一个文件）')
async def upload_image_tool_file(
    request: Request,
    f: Optional[UploadFile] = File(None),
    file: Optional[UploadFile] = File(None),
):
    """
    # [中文]
    ### 用途:
    - 小程序选图后先把每张图传到服务器暂存（保留 2 小时）
    - 同时兼容表单字段名 f / file，返回 name 与 file_id
    """
    up = f or file
    if up is None:
        raise HTTPException(status_code=400, detail='请上传图片文件')
    os.makedirs(TOOLS_DIR, exist_ok=True)
    if _cleanup_outputs() > MAX_DIR_BYTES:
        raise HTTPException(status_code=503, detail='服务器繁忙，请稍后再试')

    dest = await _save_image_upload(up)
    base = os.path.basename(dest)
    # 登记微信图片异步检测（mediaCheckAsync），结果经 /api/wx/push 回调更新
    await wx_sec.register_media_check(request, [base])
    return {'code': 200, 'message': 'ok', 'data': {'name': base, 'file_id': base}}


@router.post('/image_process', summary='图片小工具统一处理入口（multipart 或 JSON 两种模式）')
async def process_image_tool(request: Request):
    """
    # [中文]
    ### 用途:
    - 图片小工具：压缩 / 拼接 / 加文字水印
    ### 参数:
    - 模式一（multipart）：tool/params 表单 + files 图片（压缩/水印 1 张，拼接 2~9 张）
    - 模式二（JSON）：{tool, params, names: [image_upload 返回的 name 列表]}
    """
    content_type = (request.headers.get('content-type') or '').lower()
    is_json = content_type.startswith('application/json')

    if is_json:
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(status_code=400, detail='请求体不是合法 JSON')
        tool = body.get('tool')
        params = body.get('params') if isinstance(body.get('params'), dict) else {}
        names = body.get('names') or []
        if not isinstance(names, list):
            names = []
        saved = []
        for name in names:
            name = str(name)
            if not name.startswith('imgup_') or not FILENAME_PATTERN.match(name):
                raise HTTPException(status_code=400, detail='非法的图片引用')
            path = os.path.join(TOOLS_DIR, name)
            if not os.path.isfile(path):
                raise HTTPException(status_code=404, detail='上传的图片已过期（保留 2 小时），请重新选择')
            saved.append(path)
    else:
        form = await request.form()
        tool = form.get('tool') or ''
        try:
            params = json.loads(form.get('params')) if form.get('params') else {}
        except ValueError:
            params = {}
        saved = []
        for f in form.getlist('files'):
            saved.append(await _save_image_upload(f))

    if tool not in IMAGE_TOOL_HANDLERS:
        raise HTTPException(status_code=400, detail=f'未知工具: {tool}')

    n = len(saved)
    if tool == 'image_stitch':
        if n < 2 or n > MAX_UPLOAD_IMAGES:
            raise HTTPException(status_code=400, detail=f'拼接需要 2~{MAX_UPLOAD_IMAGES} 张图片')
    elif tool == 'image_collage':
        need = COLLAGE_LAYOUTS.get(params.get('layout'), COLLAGE_LAYOUTS['2x2'])[0]
        if n != need:
            raise HTTPException(status_code=400, detail=f'该拼贴模板需要 {need} 张图片')
    else:
        if n != 1:
            raise HTTPException(status_code=400, detail='请上传 1 张图片')

    # 内容安全（审核要求）：multipart 直传模式先登记检测；两种模式都等待检测结果（risky 拒绝）
    src_names = [os.path.basename(p) for p in saved]
    if not is_json:
        await wx_sec.register_media_check(request, src_names)
    await wx_sec.wait_media_ok(src_names)
    if tool == 'image_watermark':
        await wx_sec.ensure_text_ok(request, str(params.get('text') or ''))

    os.makedirs(TOOLS_DIR, exist_ok=True)
    if _cleanup_outputs() > MAX_DIR_BYTES:
        raise HTTPException(status_code=503, detail='服务器繁忙，请稍后再试')

    try:
        async with _semaphore:
            data = await IMAGE_TOOL_HANDLERS[tool](saved, params)
    finally:
        for p in saved:
            _quiet_remove(p)

    # 衍生产物挂回源图检测记录：违规回调时随源图一起删除
    wx_sec.register_outputs(src_names, data)

    return {'code': 200, 'message': 'ok', 'tip': '', 'data': data}


# ---------------------------------------------------------------------------
# 二维码生成（趣味工具）：同步生成 PNG
# GET 为旧版图片直出（无凭据通道，WX_SEC_STRICT=1 后关闭）；新版走 POST（文本过内容安全检测后落盘返回 URL）
_QR_CACHE: dict = {}


def _qr_png(text: str, size: int) -> bytes:
    import io
    import qrcode
    from qrcode.image.pure import PyPNGImage

    key = f'{size}:{text}'
    png = _QR_CACHE.get(key)
    if png is None:
        if len(_QR_CACHE) > 300:
            _QR_CACHE.clear()
        qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, border=2)
        qr.add_data(text)
        qr.make(fit=True)
        # 让边长尽量接近目标 size（modules + 4 边框）
        qr.box_size = max(4, round(size / (qr.modules_count + 4)))
        buf = io.BytesIO()
        qr.make_image(image_factory=PyPNGImage).save(buf)
        png = buf.getvalue()
        _QR_CACHE[key] = png
    return png


@router.get('/qrcode', summary='生成二维码图片（旧版直出，灰度期兼容）')
async def tools_qrcode(text: str = Query(..., min_length=1, max_length=1000),
                       size: int = Query(600, ge=200, le=1200)):
    if os.getenv('WX_SEC_STRICT', '0') == '1':
        raise HTTPException(status_code=403, detail='请升级小程序后使用')
    return Response(content=_qr_png(text, size), media_type='image/png',
                    headers={'Cache-Control': 'public, max-age=86400'})


class QrcodeBody(BaseModel):
    text: str = Field(min_length=1, max_length=1000)
    size: int = 600


@router.post('/qrcode', summary='生成二维码（内容安全版：文本过 msgSecCheck 后落盘返回 URL）')
async def tools_qrcode_post(body: QrcodeBody, request: Request):
    # 用户输入的任意文本先过微信内容安全检测（审核要求）
    await wx_sec.ensure_text_ok(request, body.text)

    size = _clamp(body.size, 200, 1200)
    png = _qr_png(body.text, size)
    # 确定性文件名：相同内容直接复用同一文件（FILENAME_PATTERN 兼容）
    name = f"qr_{hashlib.sha1(f'{size}:{body.text}'.encode()).hexdigest()[:24]}.png"
    os.makedirs(TOOLS_DIR, exist_ok=True)
    with open(os.path.join(TOOLS_DIR, name), 'wb') as fp:
        fp.write(png)
    return {'code': 200, 'message': 'ok', 'data': {'url': f'/api/tools/file/{name}'}}


# ---------------------------------------------------------------------------
# v1.5.0 新增工作台 1：一键分镜拉片图 (POST /api/tools/storyboard)
# ---------------------------------------------------------------------------

def _file_md5(path: str) -> str:
    h = hashlib.md5()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()


async def _acquire_video_from_request(request: Request):
    """兼容 JSON({url, direct, ...}) 与 multipart(file, params) 两种入参，返回 (src_path, params_dict)。"""
    content_type = (request.headers.get('content-type') or '').lower()
    os.makedirs(TOOLS_DIR, exist_ok=True)
    if _cleanup_outputs() > MAX_DIR_BYTES:
        raise HTTPException(status_code=503, detail='服务器繁忙，请稍后再试')

    if content_type.startswith('application/json'):
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(status_code=400, detail='请求体不是合法 JSON')
        url = str(body.get('url') or '').strip()
        if not url:
            raise HTTPException(status_code=400, detail='缺少视频链接')
        direct = bool(body.get('direct', False))
        src_path = _out_path('_src', 'mp4')
        direct_url, headers = await _resolve_direct_url(url, direct)
        await _download_source(direct_url, headers, src_path)
        return src_path, body

    form = await request.form()
    up = form.get('file')
    if up is None or not hasattr(up, 'read'):
        raise HTTPException(status_code=400, detail='请上传视频文件')
    try:
        parsed_params = json.loads(form.get('params')) if form.get('params') else {}
        if not isinstance(parsed_params, dict):
            parsed_params = {}
    except Exception:
        raise HTTPException(status_code=400, detail='params 不是合法 JSON')

    ext = os.path.splitext(getattr(up, 'filename', '') or '')[1].lstrip('.').lower()
    if ext not in ('mp4', 'mov', 'webm', 'm4v'):
        ext = 'mp4'
    src_path = _out_path('_up', ext)
    total = 0
    try:
        async with aiofiles.open(src_path, 'wb') as out:
            while True:
                chunk = await up.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_UPLOAD_VIDEO_BYTES:
                    raise HTTPException(status_code=413, detail='本地上传视频不能超过 50MB')
                await out.write(chunk)
    except Exception:
        _quiet_remove(src_path)
        raise
    return src_path, parsed_params


def _fmt_sec(sec: float) -> str:
    s = max(0, int(round(sec)))
    return f'{s // 60:02d}:{s % 60:02d}'


@router.post('/storyboard', summary='v1.5.0 一键分镜拉片图（6/9 格带时间码长图）')
async def tools_storyboard(request: Request):
    src_path, params = await _acquire_video_from_request(request)
    frame_paths = []
    try:
        meta = await _probe(src_path)
        if not meta['has_video'] or meta['duration'] <= 0:
            raise HTTPException(status_code=400, detail='无法读取视频画面或时长')
        if meta['duration'] > MAX_ASSESS_SECONDS:
            raise HTTPException(status_code=400, detail=f'最长支持 {MAX_ASSESS_SECONDS // 60} 分钟内的视频')

        grid = 9 if int(params.get('grid') or 6) == 9 else 6
        mode = params.get('mode') if params.get('mode') in ('dense15', 'uniform') else 'dense15'
        show_header = bool(params.get('show_header', True))
        show_notes = bool(params.get('show_notes', True))
        title_raw = str(params.get('title') or '').strip()[:24]
        if title_raw:
            await wx_sec.ensure_text_ok(request, title_raw)

        dur = meta['duration']
        span = min(dur, 15.0) if (mode == 'dense15' and dur > 4.0) else dur
        # 避开最末尾 0.2s 黑帧
        max_t = max(0.2, span - 0.2)
        timestamps = [round((max_t * i) / max(1, grid - 1), 2) for i in range(grid)]

        font = _find_font().replace('\\', '/').replace(':', '\\:')
        cell_w = 360
        cell_h = 480 if meta['height'] >= meta['width'] else 240

        async with _semaphore:
            for idx, ts in enumerate(timestamps):
                fp = _out_path('sb_f', 'jpg', idx)
                frame_paths.append(fp)
                ts_label = _escape_drawtext(_fmt_sec(ts))
                vf = (
                    f'scale={cell_w}:{cell_h}:force_original_aspect_ratio=increase,'
                    f'crop={cell_w}:{cell_h},setsar=1,'
                    f"drawbox=x=10:y=10:w=74:h=28:color=black@0.65:t=fill,"
                    f"drawtext=fontfile='{font}':text='{ts_label}':x=18:y=15:fontsize=18:fontcolor=0xFDE047"
                )
                await _run_ffmpeg(FFMPEG_BASE + ['-ss', str(ts), '-i', src_path, '-frames:v', '1', '-vf', vf, '-q:v', '2', fp], timeout=60)

            rows = 3 if grid == 9 else 2
            cols = 3
            gap = 12
            pad_x = 24
            head_h = 64 if show_header else 20
            foot_h = 54 if show_notes else 20
            canvas_w = pad_x * 2 + cols * cell_w + (cols - 1) * gap
            canvas_h = head_h + rows * cell_h + (rows - 1) * gap + foot_h

            inputs = []
            for fp in frame_paths:
                inputs += ['-i', fp]

            fc_parts = [f'color=c=0x0F172A:s={canvas_w}x{canvas_h}[bg0]']
            cur = '[bg0]'
            for idx in range(grid):
                r = idx // cols
                c = idx % cols
                ox = pad_x + c * (cell_w + gap)
                oy = head_h + r * (cell_h + gap)
                nxt = f'[b{idx}]'
                fc_parts.append(f'{cur}[{idx}:v]overlay=x={ox}:y={oy}{nxt}')
                cur = nxt

            if show_header:
                header_text = _escape_drawtext(title_raw or '分镜拉片拆解')
                dur_text = _escape_drawtext(f'{dur:.1f}s · {grid}格')
                fc_parts.append(
                    f"{cur}drawtext=fontfile='{font}':text='{header_text}':x={pad_x}:y=20:fontsize=26:fontcolor=white[h1];"
                    f"[h1]drawtext=fontfile='{font}':text='{dur_text}':x=w-text_w-{pad_x}:y=24:fontsize=20:fontcolor=0x94A3B8[h2]"
                )
                cur = '[h2]'

            if show_notes:
                note_y = canvas_h - 34
                note_text = _escape_drawtext('拍摄节奏备注：________________________________________')
                brand_text = _escape_drawtext('无水印助手')
                fc_parts.append(
                    f"{cur}drawtext=fontfile='{font}':text='{note_text}':x={pad_x}:y={note_y}:fontsize=18:fontcolor=0xCBD5E1[f1];"
                    f"[f1]drawtext=fontfile='{font}':text='{brand_text}':x=w-text_w-{pad_x}:y={note_y}:fontsize=18:fontcolor=0x60A5FA[out]"
                )
                cur = '[out]'
            else:
                fc_parts.append(f'{cur}null[out]')
                cur = '[out]'

            out_path = _out_path('storyboard', 'jpg')
            args = FFMPEG_BASE + inputs + [
                '-filter_complex', ';'.join(fc_parts),
                '-map', '[out]', '-frames:v', '1', '-q:v', '2', out_path
            ]
            await _run_ffmpeg(args, timeout=120)

        return {
            'code': 200,
            'message': 'ok',
            'data': _file_result('storyboard', out_path, {
                'frames': grid,
                'mode': mode,
                'duration': round(dur, 1),
                'timestamps': [_fmt_sec(t) for t in timestamps],
            }),
        }
    finally:
        _quiet_remove(src_path)
        for fp in frame_paths:
            _quiet_remove(fp)


# ---------------------------------------------------------------------------
# v1.5.0 新增工作台 2：五维二创优化工作台 (POST /api/tools/dedup)
# ---------------------------------------------------------------------------

@router.post('/dedup', summary='v1.5.0 五维二创优化工作台（单Pass清洗 + 体检报告）')
async def tools_dedup(request: Request):
    t0 = time.time()
    src_path, params = await _acquire_video_from_request(request)
    try:
        meta = await _probe(src_path)
        if not meta['has_video'] or meta['duration'] <= 0:
            raise HTTPException(status_code=400, detail='无法读取视频画面，请确认链接或文件有效')
        if meta['duration'] > MAX_ASSESS_SECONDS:
            raise HTTPException(status_code=400, detail=f'最长支持 {MAX_ASSESS_SECONDS // 60} 分钟内的视频')

        strip_meta = bool(params.get('strip_meta', True))
        micro_crop = bool(params.get('micro_crop', True))
        color_shift = bool(params.get('color_shift', True))
        micro_speed = bool(params.get('micro_speed', True))
        mirror = bool(params.get('mirror', False))

        if not any((strip_meta, micro_crop, color_shift, micro_speed, mirror)):
            raise HTTPException(status_code=400, detail='请至少启用 1 项优化维度')

        orig_size = os.path.getsize(src_path)
        orig_md5 = _file_md5(src_path)

        vfs = []
        afs = []
        applied = []

        if mirror:
            vfs.append('hflip')
            applied.append('水平镜像翻转')

        if micro_crop:
            # 裁剪掉 3% 边缘并按偶数宽高重构像素，肉眼几乎无感
            vfs.append('crop=trunc(iw*0.97/2)*2:trunc(ih*0.97/2)*2:(iw-ow)/2:(ih-oh)/2')
            applied.append('边缘微裁剪 3%')

        if color_shift:
            vfs.append('eq=brightness=0.02:contrast=1.03:saturation=1.04')
            applied.append('轻度色彩微扰')

        if micro_speed:
            vfs.append('setpts=PTS/1.03')
            if meta['has_audio']:
                afs.append('atempo=1.03')
            applied.append('1.03x 自然微变速')

        if not vfs:
            vfs.append('scale=trunc(iw/2)*2:trunc(ih/2)*2')

        out_path = _out_path('dedup', 'mp4')
        args = FFMPEG_BASE + ['-i', src_path]
        if strip_meta:
            args += ['-map_metadata', '-1', '-metadata', f'comment=dj_{secrets.token_hex(4)}']
            applied.insert(0, '抹除原片元数据')

        args += ['-vf', ','.join(vfs)]
        if meta['has_audio']:
            if afs:
                args += ['-af', ','.join(afs)]
            args += ['-c:a', 'aac', '-b:a', '128k']
        else:
            args += ['-an']

        args += ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out_path]

        async with _semaphore:
            await _run_ffmpeg(args, timeout=FFMPEG_TIMEOUT)

        new_meta = await _probe(out_path)
        new_md5 = _file_md5(out_path)
        elapsed_ms = int((time.time() - t0) * 1000)

        return {
            'code': 200,
            'message': 'ok',
            'data': _file_result('dedup', out_path, {
                'orig_size': orig_size,
                'orig_md5': orig_md5[:12],
                'new_md5': new_md5[:12],
                'orig_duration': round(meta['duration'], 1),
                'new_duration': round(new_meta['duration'], 1),
                'width': new_meta['width'] or meta['width'],
                'height': new_meta['height'] or meta['height'],
                'applied': applied,
                'elapsed_ms': elapsed_ms,
            }),
        }
    finally:
        _quiet_remove(src_path)


# ---------------------------------------------------------------------------
# v1.6.0 新增工作台：视频字幕 / 台词提取 (POST /api/tools/extract_subtitles)
# ---------------------------------------------------------------------------

def _fmt_srt_time(sec: float) -> str:
    ms_total = max(0, int(round(sec * 1000)))
    h, rem = divmod(ms_total, 3600000)
    m, rem = divmod(rem, 60000)
    s, ms = divmod(rem, 1000)
    return f'{h:02d}:{m:02d}:{s:02d},{ms:03d}'


def _segments_to_srt(segments: list) -> str:
    lines = []
    for i, seg in enumerate(segments, 1):
        lines.append(str(i))
        lines.append(f"{_fmt_srt_time(seg['start'])} --> {_fmt_srt_time(seg['end'])}")
        lines.append(seg['text'])
        lines.append('')
    return '\n'.join(lines)


async def _try_bilibili_subtitles(url: str):
    """尝试抓取 B 站原生 CC/AI 字幕列表，无则返回 None。"""
    if not ('bilibili.com' in url or 'b23.tv' in url):
        return None
    try:
        uni = await HybridCrawler.BilibiliWebCrawler.fetch_unified_video_by_url(url)
        extra = uni.get('extra') or {}
        bvid = extra.get('bvid') or uni.get('aweme_id')
        cid = extra.get('cid')
        if not (bvid and cid):
            return None
        bili_headers = (await HybridCrawler.get_platform_headers('bilibili')) or {}
        headers = bili_headers.get('headers') or {'User-Agent': DEFAULT_UA, 'Referer': 'https://www.bilibili.com/'}
        async with httpx.AsyncClient(timeout=12.0, headers=headers) as client:
            r = await client.get('https://api.bilibili.com/x/player/v2', params={'bvid': bvid, 'cid': cid})
            subs = ((r.json().get('data') or {}).get('subtitle') or {}).get('subtitles') or []
            if not subs:
                return None
            sub_url = subs[0].get('subtitle_url') or ''
            if sub_url.startswith('//'):
                sub_url = 'https:' + sub_url
            if not sub_url:
                return None
            sr = await client.get(sub_url)
            body = sr.json().get('body') or []
            segments = []
            for row in body:
                txt = str(row.get('content') or '').strip()
                if not txt:
                    continue
                segments.append({
                    'start': round(float(row.get('from') or 0), 2),
                    'end': round(float(row.get('to') or 0), 2),
                    'time_label': _fmt_sec(float(row.get('from') or 0)),
                    'text': txt,
                })
            if not segments:
                return None
            return {
                'source': 'bilibili_cc',
                'source_label': 'B站原生字幕',
                'duration': round(segments[-1]['end'], 1),
                'segments': segments,
                'full_text': '\n'.join(s['text'] for s in segments),
                'srt': _segments_to_srt(segments),
            }
    except Exception:
        return None


def _split_asr_to_segments(text: str, duration: float) -> list:
    parts = [p.strip() for p in re.split(r'[。！？；\n]+', text) if p.strip()]
    if not parts:
        parts = [text.strip()]
    dur = max(1.0, float(duration or len(parts) * 3))
    step = dur / len(parts)
    segs = []
    for i, p in enumerate(parts):
        st = round(i * step, 2)
        ed = round((i + 1) * step, 2)
        segs.append({'start': st, 'end': ed, 'time_label': _fmt_sec(st), 'text': p})
    return segs


@router.post('/extract_subtitles', summary='v1.6.0 视频字幕与台词提取（B站原生字幕优先 + ASR兜底）')
async def tools_extract_subtitles(request: Request):
    content_type = (request.headers.get('content-type') or '').lower()
    if content_type.startswith('application/json'):
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(status_code=400, detail='请求体不是合法 JSON')
        url = str(body.get('url') or '').strip()
        if url:
            bili_res = await _try_bilibili_subtitles(url)
            if bili_res:
                return {'code': 200, 'message': 'ok', 'data': bili_res}

    src_path, _ = await _acquire_video_from_request(request)
    try:
        meta = await _probe(src_path)
        if not meta['has_audio']:
            raise HTTPException(status_code=400, detail='该视频没有音轨，无法提取语音台词')
        if meta['duration'] > ASR_MAX_SECONDS:
            raise HTTPException(status_code=400, detail='最长支持 10 分钟内的视频提取台词')

        if not os.getenv('ZHIPU_API_KEY', ''):
            raise HTTPException(
                status_code=400,
                detail='该视频无内嵌软字幕，且服务端暂未配置语音转文字密钥（可先用「音频提取」导出 MP3）',
            )

        async with _semaphore:
            asr_res = await tool_asr(src_path, {}, meta)

        full_text = (asr_res.get('text') or '').strip()
        if not full_text:
            raise HTTPException(status_code=400, detail='未识别到清晰人声台词')

        segments = _split_asr_to_segments(full_text, meta['duration'])
        return {
            'code': 200,
            'message': 'ok',
            'data': {
                'source': 'asr',
                'source_label': '语音识别转写',
                'duration': round(meta['duration'], 1),
                'segments': segments,
                'full_text': full_text,
                'srt': _segments_to_srt(segments),
            },
        }
    finally:
        _quiet_remove(src_path)


@router.post('/pdf_upload', summary='上传 PDF 文件供合并/删页/转图/压缩/水印/加解密')
async def upload_pdf_file(request: Request, file: UploadFile = File(...)):
    import fitz
    raw = await file.read()
    if len(raw) > 30 * 1024 * 1024:
        raise HTTPException(status_code=400, detail='单个 PDF 不能超过 30MB')
    file_id = secrets.token_hex(12)
    path = os.path.join(TOOLS_DIR, f'{file_id}.pdf')
    with open(path, 'wb') as f:
        f.write(raw)
    try:
        doc = fitz.open(path)
        is_encrypted = bool(doc.is_encrypted)
        page_count = 0 if is_encrypted else doc.page_count
        doc.close()
    except Exception:
        _quiet_remove(path)
        raise HTTPException(status_code=400, detail='无法解析该 PDF 文件（文件可能已损坏）')
    return {
        'code': 200,
        'data': {
            'file_id': file_id,
            'page_count': page_count,
            'is_encrypted': is_encrypted,
            'size': len(raw),
            'filename': file.filename or 'doc.pdf',
        },
    }


@router.post('/pdf_process', summary='免费 PDF 急救站（拍图白底转 PDF / PDF 合并删页转图）')
async def process_pdf_tool(request: Request):
    import fitz
    body = await request.json()
    action = str(body.get('action') or 'images_to_pdf')

    if action == 'images_to_pdf':
        from PIL import Image, ImageEnhance, ImageOps
        file_ids = body.get('file_ids') or []
        if not file_ids:
            raise HTTPException(status_code=400, detail='请先选择至少 1 张图片')
        enhance = str(body.get('enhance') or 'white_stamp')
        saved = []
        for fid in file_ids[:10]:
            base = os.path.basename(str(fid or '').strip())
            if not base:
                continue
            direct = os.path.join(TOOLS_DIR, base)
            if os.path.isfile(direct):
                saved.append(direct)
                continue
            matches = glob.glob(os.path.join(TOOLS_DIR, f'{base}.*'))
            if matches:
                saved.append(matches[0])
        if not saved:
            raise HTTPException(status_code=400, detail='图片缓存已过期，请重新选图')

        processed_imgs = []
        for p in saved:
            im = Image.open(p).convert('RGB')
            if enhance == 'bw_sharp':
                gray = ImageOps.autocontrast(im.convert('L'), cutoff=2)
                im = ImageEnhance.Contrast(gray).enhance(1.6).convert('RGB')
            elif enhance == 'white_stamp':
                im = ImageOps.autocontrast(im, cutoff=1)
                im = ImageEnhance.Brightness(im).enhance(1.12)
                im = ImageEnhance.Contrast(im).enhance(1.28)
            processed_imgs.append(im)

        out = _out_path('scan_pdf', 'pdf')
        processed_imgs[0].save(out, format='PDF', save_all=True, append_images=processed_imgs[1:], resolution=150.0)
        return {'code': 200, 'data': _file_result('scan_pdf', out, {'pages': len(processed_imgs)})}

    if action == 'pdf_edit':
        file_ids = body.get('file_ids') or []
        output = str(body.get('output') or 'pdf')
        keep_raw = str(body.get('keep_pages') or '').strip()
        if not file_ids:
            raise HTTPException(status_code=400, detail='请先从微信聊天选择 PDF')

        merged = fitz.open()
        for fid in file_ids[:5]:
            p = os.path.join(TOOLS_DIR, f'{os.path.basename(str(fid))}.pdf')
            if os.path.isfile(p):
                src_doc = fitz.open(p)
                merged.insert_pdf(src_doc)
                src_doc.close()

        total = merged.page_count
        if total == 0:
            merged.close()
            raise HTTPException(status_code=400, detail='PDF 缓存已过期，请重新选择')

        if keep_raw:
            keep_indices = []
            for part in keep_raw.replace('，', ',').split(','):
                part = part.strip()
                if '-' in part:
                    try:
                        a, b = [int(x.strip()) for x in part.split('-', 1)]
                        for idx in range(max(1, a), min(total, b) + 1):
                            keep_indices.append(idx - 1)
                    except ValueError:
                        pass
                else:
                    try:
                        idx = int(part)
                        if 1 <= idx <= total:
                            keep_indices.append(idx - 1)
                    except ValueError:
                        pass
            if not keep_indices:
                merged.close()
                raise HTTPException(status_code=400, detail=f'页码无效，当前共 {total} 页')
        else:
            keep_indices = list(range(total))

        if output == 'images':
            outputs = []
            for idx in keep_indices[:15]:
                pix = merged[idx].get_pixmap(dpi=150)
                img_out = _out_path('pdf_page', 'jpg', index=idx + 1)
                pix.save(img_out)
                outputs.append(img_out)
            merged.close()
            return {'code': 200, 'data': {
                'output_type': 'images',
                'images': [f'/api/tools/file/{os.path.basename(p)}' for p in outputs],
                'filenames': [os.path.basename(p) for p in outputs],
            }}

        final_doc = fitz.open()
        for idx in keep_indices:
            final_doc.insert_pdf(merged, from_page=idx, to_page=idx)
        merged.close()
        out = _out_path('pdf_merged', 'pdf')
        final_doc.save(out)
        final_doc.close()
        return {'code': 200, 'data': _file_result('pdf_merged', out, {'pages': len(keep_indices)})}

    if action == 'pdf_compress':
        from PIL import Image
        import io
        file_ids = body.get('file_ids') or []
        level = str(body.get('level') or 'balanced')  # light | balanced | extreme
        if not file_ids:
            raise HTTPException(status_code=400, detail='请先选择需要压缩的 PDF')
        src_path = os.path.join(TOOLS_DIR, f'{os.path.basename(str(file_ids[0]))}.pdf')
        if not os.path.isfile(src_path):
            raise HTTPException(status_code=400, detail='PDF 缓存已过期，请重新选择')
        orig_size = os.path.getsize(src_path)
        doc = fitz.open(src_path)
        if doc.is_encrypted:
            doc.close()
            raise HTTPException(status_code=400, detail='该 PDF 已加密，请先使用「加密/解密」解除密码')

        out = _out_path('pdf_compress', 'pdf')
        pages = doc.page_count
        if level == 'light':
            doc.save(out, garbage=4, deflate=True, clean=True)
            doc.close()
        else:
            dpi = 115 if level == 'balanced' else 88
            quality = 68 if level == 'balanced' else 48
            imgs = []
            for idx in range(min(pages, 40)):
                pix = doc[idx].get_pixmap(dpi=dpi)
                im = Image.frombytes('RGB', [pix.width, pix.height], pix.samples)
                buf = io.BytesIO()
                im.save(buf, format='JPEG', quality=quality, optimize=True)
                buf.seek(0)
                imgs.append(Image.open(buf).convert('RGB'))
            doc.close()
            if not imgs:
                raise HTTPException(status_code=400, detail='PDF 页面为空')
            imgs[0].save(out, format='PDF', save_all=True, append_images=imgs[1:], resolution=float(dpi))
        new_size = os.path.getsize(out)
        ratio = round((1 - new_size / max(1, orig_size)) * 100, 1)
        return {'code': 200, 'data': _file_result('pdf_compress', out, {
            'pages': pages,
            'orig_size': orig_size,
            'saved_pct': max(0.0, ratio),
        })}

    if action == 'pdf_watermark':
        file_ids = body.get('file_ids') or []
        wm_text = str(body.get('text') or '').strip()[:40]
        add_page_num = bool(body.get('page_num', True))
        if not file_ids:
            raise HTTPException(status_code=400, detail='请先选择需要处理的 PDF')
        if not wm_text and not add_page_num:
            raise HTTPException(status_code=400, detail='请输入水印文字或勾选添加页码')
        if wm_text:
            await wx_sec.ensure_text_ok(request, wm_text)
        src_path = os.path.join(TOOLS_DIR, f'{os.path.basename(str(file_ids[0]))}.pdf')
        if not os.path.isfile(src_path):
            raise HTTPException(status_code=400, detail='PDF 缓存已过期，请重新选择')
        doc = fitz.open(src_path)
        if doc.is_encrypted:
            doc.close()
            raise HTTPException(status_code=400, detail='该 PDF 已加密，请先解除密码')
        total = doc.page_count
        font_path = _find_font()
        for idx, page in enumerate(doc):
            rect = page.rect
            w, h = rect.width, rect.height
            if wm_text:
                # 3x3 铺排水印，低饱和灰半透明感
                for r in range(3):
                    for c in range(2):
                        x = w * (0.14 + c * 0.45)
                        y = h * (0.22 + r * 0.30)
                        try:
                            if font_path and os.path.isfile(font_path):
                                page.insert_text((x, y), wm_text, fontsize=22, fontname='wmfont', fontfile=font_path, color=(0.72, 0.72, 0.76), rotate=0)
                            else:
                                page.insert_text((x, y), wm_text, fontsize=22, fontname='china-ss', color=(0.72, 0.72, 0.76), rotate=0)
                        except Exception:
                            page.insert_text((x, y), wm_text, fontsize=20, fontname='china-ss', color=(0.72, 0.72, 0.76))
            if add_page_num:
                p_label = f'{idx + 1} / {total}'
                page.insert_text((w / 2 - 18, h - 18), p_label, fontsize=10, color=(0.45, 0.45, 0.5))
        out = _out_path('pdf_wm', 'pdf')
        doc.save(out, deflate=True)
        doc.close()
        return {'code': 200, 'data': _file_result('pdf_wm', out, {'pages': total})}

    if action == 'pdf_protect':
        file_ids = body.get('file_ids') or []
        mode = str(body.get('mode') or 'encrypt')  # encrypt | decrypt
        password = str(body.get('password') or '').strip()
        if not file_ids:
            raise HTTPException(status_code=400, detail='请先选择需要处理的 PDF')
        if not password or len(password) > 32:
            raise HTTPException(status_code=400, detail='请输入 1~32 位密码')
        src_path = os.path.join(TOOLS_DIR, f'{os.path.basename(str(file_ids[0]))}.pdf')
        if not os.path.isfile(src_path):
            raise HTTPException(status_code=400, detail='PDF 缓存已过期，请重新选择')
        doc = fitz.open(src_path)
        if mode == 'decrypt':
            if doc.is_encrypted and not doc.authenticate(password):
                doc.close()
                raise HTTPException(status_code=400, detail='密码错误，无法解密该 PDF')
            pages = doc.page_count
            out = _out_path('pdf_decrypt', 'pdf')
            doc.save(out, encryption=fitz.PDF_ENCRYPT_NONE)
            doc.close()
            return {'code': 200, 'data': _file_result('pdf_decrypt', out, {'pages': pages, 'mode': 'decrypt'})}
        else:
            if doc.is_encrypted:
                doc.close()
                raise HTTPException(status_code=400, detail='该 PDF 已处于加密状态，如需修改请先解密')
            pages = doc.page_count
            out = _out_path('pdf_encrypt', 'pdf')
            doc.save(
                out,
                encryption=fitz.PDF_ENCRYPT_AES_256,
                user_pw=password,
                owner_pw=password,
                permissions=int(fitz.PDF_PERM_PRINT | fitz.PDF_PERM_ACCESSIBILITY),
            )
            doc.close()
            return {'code': 200, 'data': _file_result('pdf_encrypt', out, {'pages': pages, 'mode': 'encrypt'})}

    if action == 'pdf_to_docx':
        from docx import Document
        from docx.shared import Inches
        import io
        file_ids = body.get('file_ids') or []
        if not file_ids:
            raise HTTPException(status_code=400, detail='请先选择需要转 Word 的 PDF')
        src_path = os.path.join(TOOLS_DIR, f'{os.path.basename(str(file_ids[0]))}.pdf')
        if not os.path.isfile(src_path):
            raise HTTPException(status_code=400, detail='PDF 缓存已过期，请重新选择')
        doc = fitz.open(src_path)
        if doc.is_encrypted:
            doc.close()
            raise HTTPException(status_code=400, detail='该 PDF 已加密，请先解密后再转 Word')
        total = doc.page_count
        word_doc = Document()
        for idx in range(min(total, 50)):
            page = doc[idx]
            text = (page.get_text('text') or '').strip()
            if text:
                for para in text.split('\n'):
                    p_str = para.strip()
                    if p_str:
                        word_doc.add_paragraph(p_str)
            # 嵌入页面中的主图（若纯扫描页无文本则直接转页图嵌入）
            if not text:
                pix = page.get_pixmap(dpi=130)
                img_bytes = pix.tobytes('png')
                word_doc.add_picture(io.BytesIO(img_bytes), width=Inches(5.8))
            if idx < min(total, 50) - 1:
                word_doc.add_page_break()
        doc.close()
        out = _out_path('pdf2word', 'docx')
        word_doc.save(out)
        return {'code': 200, 'data': _file_result('pdf2word', out, {'pages': total, 'ext': 'docx'})}

    if action == 'pdf_invoice_a4':
        # 2合1 / 4合1 电子发票拼 A4 报销单 PDF（支持图片或 PDF 文件）
        file_ids = body.get('file_ids') or []
        layout = str(body.get('layout') or '2in1')  # 2in1 | 4in1
        if len(file_ids) < 2:
            raise HTTPException(status_code=400, detail='请至少选择 2 张发票（图片或 PDF）')
        a4_w, a4_h = 595.0, 842.0
        margin = 24.0
        out_doc = fitz.open()
        sources = []
        for fid in file_ids[:12]:
            base = os.path.basename(str(fid or '').strip())
            pdf_p = os.path.join(TOOLS_DIR, f'{base}.pdf')
            if os.path.isfile(pdf_p):
                sdoc = fitz.open(pdf_p)
                if not sdoc.is_encrypted and sdoc.page_count > 0:
                    pix = sdoc[0].get_pixmap(dpi=160)
                    sources.append(pix.tobytes('png'))
                sdoc.close()
                continue
            direct = os.path.join(TOOLS_DIR, base)
            if os.path.isfile(direct):
                with open(direct, 'rb') as f:
                    sources.append(f.read())
                continue
            matches = glob.glob(os.path.join(TOOLS_DIR, f'{base}.*'))
            if matches:
                with open(matches[0], 'rb') as f:
                    sources.append(f.read())
        if len(sources) < 2:
            out_doc.close()
            raise HTTPException(status_code=400, detail='有效发票不足 2 张，请重新选择')

        per_page = 4 if layout == '4in1' else 2
        cols = 2 if layout == '4in1' else 1
        rows = 2
        cell_w = (a4_w - margin * (cols + 1)) / cols
        cell_h = (a4_h - margin * (rows + 1)) / rows

        for start in range(0, len(sources), per_page):
            batch = sources[start:start + per_page]
            page = out_doc.new_page(width=a4_w, height=a4_h)
            for idx, img_bytes in enumerate(batch):
                r = idx // cols
                c = idx % cols
                rect = fitz.Rect(
                    margin + c * (cell_w + margin),
                    margin + r * (cell_h + margin),
                    margin + c * (cell_w + margin) + cell_w,
                    margin + r * (cell_h + margin) + cell_h,
                )
                page.insert_image(rect, stream=img_bytes, keep_proportion=True)
        out = _out_path('invoice_a4', 'pdf')
        out_doc.save(out, deflate=True)
        pages = out_doc.page_count
        out_doc.close()
        return {'code': 200, 'data': _file_result('invoice_a4', out, {'pages': pages, 'count': len(sources), 'layout': layout})}

    if action == 'pdf_rotate':
        file_ids = body.get('file_ids') or []
        angle = int(body.get('angle') or 90)
        if angle not in (90, 180, 270):
            angle = 90
        if not file_ids:
            raise HTTPException(status_code=400, detail='请先选择需要旋转的 PDF')
        src_path = os.path.join(TOOLS_DIR, f'{os.path.basename(str(file_ids[0]))}.pdf')
        if not os.path.isfile(src_path):
            raise HTTPException(status_code=400, detail='PDF 缓存已过期，请重新选择')
        doc = fitz.open(src_path)
        if doc.is_encrypted:
            doc.close()
            raise HTTPException(status_code=400, detail='该 PDF 已加密，请先解密')
        pages = doc.page_count
        for page in doc:
            page.set_rotation((page.rotation + angle) % 360)
        out = _out_path('pdf_rotate', 'pdf')
        doc.save(out, deflate=True)
        doc.close()
        return {'code': 200, 'data': _file_result('pdf_rotate', out, {'pages': pages, 'angle': angle})}

    raise HTTPException(status_code=400, detail=f'不支持的操作类型: {action}')


@router.post('/remix_bgm', summary='v1.13.0 视频换 BGM / 混音配乐工坊')
async def tools_remix_bgm(request: Request):
    _cleanup_outputs()
    src_path, params, cleanup_paths = await _acquire_video_from_request(request)
    bgm_tmp = ''
    try:
        bgm_url = str(params.get('bgm_url') or '').strip()
        if not bgm_url:
            raise HTTPException(status_code=400, detail='请提供配乐链接（支持直接粘贴抖音/小红书视频链接自动提取 BGM）')
        orig_vol = _clamp(_to_float(params.get('orig_volume'), 0.25), 0.0, 2.0)
        bgm_vol = _clamp(_to_float(params.get('bgm_volume'), 1.0), 0.1, 2.0)
        fade_out = bool(params.get('fade_out', True))

        meta = await _probe(src_path)
        duration = float(meta.get('duration') or 0)
        if duration <= 0 or duration > 600:
            raise HTTPException(status_code=400, detail='仅支持 10 分钟以内的视频配乐')

        # 解析 BGM 源（支持抖音等视频链接或直链音频）
        resolved_bgm, bgm_headers = await _resolve_direct_url(bgm_url, direct=False)
        bgm_tmp = os.path.join(TOOLS_DIR, f'bgm_{secrets.token_hex(8)}.media')
        await _download_source(resolved_bgm, bgm_headers, bgm_tmp)
        cleanup_paths.append(bgm_tmp)

        has_orig_audio = bool(meta.get('has_audio', True))
        out = _out_path('remix_bgm', 'mp4')
        fade_filter = f',afade=t=out:st={max(0.0, duration - 1.5):.2f}:d=1.5' if (fade_out and duration > 2.5) else ''

        if orig_vol <= 0.01 or not has_orig_audio:
            filter_complex = f'[1:a]aloop=loop=-1:size=2e+09,atrim=0:{duration:.2f},volume={bgm_vol:.2f}{fade_filter}[aout]'
        else:
            filter_complex = (
                f'[0:a]volume={orig_vol:.2f}[a0];'
                f'[1:a]aloop=loop=-1:size=2e+09,atrim=0:{duration:.2f},volume={bgm_vol:.2f}{fade_filter}[a1];'
                f'[a0][a1]amix=inputs=2:duration=first:dropout_transition=2[aout]'
            )

        await _run_ffmpeg([
            '-y', '-i', src_path, '-i', bgm_tmp,
            '-filter_complex', filter_complex,
            '-map', '0:v:0', '-map', '[aout]',
            '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k',
            '-shortest', '-movflags', '+faststart', out,
        ])
        return {'code': 200, 'data': _file_result('remix_bgm', out, {
            'duration': round(duration, 1),
            'orig_volume': orig_vol,
            'bgm_volume': bgm_vol,
        })}
    finally:
        for p in cleanup_paths:
            _quiet_remove(p)
        _quiet_remove(src_path)


@router.post('/images_to_video', summary='v1.13.0 图文一键转卡点视频（图集 -> MP4）')
async def tools_images_to_video(request: Request):
    _cleanup_outputs()
    body = await request.json()
    file_ids = body.get('file_ids') or []
    image_urls = body.get('image_urls') or []
    bgm_url = str(body.get('bgm_url') or '').strip()
    ratio = str(body.get('ratio') or '9:16')
    sec_per_img = _clamp(_to_float(body.get('duration_per_img'), 2.2), 1.0, 5.0)
    use_fade = bool(body.get('fade', True))

    size_map = {'9:16': (720, 1280), '1:1': (720, 720), '16:9': (1280, 720)}
    tw, th = size_map.get(ratio, (720, 1280))

    cleanup_paths = []
    img_paths = []
    try:
        for fid in file_ids[:9]:
            base = os.path.basename(str(fid or '').strip())
            if not base:
                continue
            direct = os.path.join(TOOLS_DIR, base)
            if os.path.isfile(direct):
                img_paths.append(direct)
                continue
            matches = glob.glob(os.path.join(TOOLS_DIR, f'{base}.*'))
            if matches:
                img_paths.append(matches[0])

        if not img_paths and image_urls:
            async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
                for idx, u in enumerate(image_urls[:9]):
                    u_str = str(u or '').strip()
                    if not u_str.startswith('http'):
                        continue
                    r = await client.get(u_str, headers={'User-Agent': 'Mozilla/5.0'})
                    if r.status_code == 200 and r.content:
                        p = os.path.join(TOOLS_DIR, f'i2v_dl_{secrets.token_hex(6)}_{idx}.jpg')
                        with open(p, 'wb') as f:
                            f.write(r.content)
                        img_paths.append(p)
                        cleanup_paths.append(p)

        if len(img_paths) < 2:
            raise HTTPException(status_code=400, detail='请至少提供 2 张图片（最多 9 张）')

        # 逐张用 Pillow 规范化为统一分辨率（毛玻璃背景+居中前景），避免 FFmpeg 复杂滤镜出错
        from PIL import Image, ImageFilter, ImageOps
        norm_paths = []
        for idx, p in enumerate(img_paths):
            im = ImageOps.exif_transpose(Image.open(p)).convert('RGB')
            bg = ImageOps.fit(im, (tw, th), method=Image.Resampling.BILINEAR).filter(ImageFilter.GaussianBlur(radius=24))
            fg = ImageOps.contain(im, (tw, th), method=Image.Resampling.LANCZOS)
            bg.paste(fg, ((tw - fg.width) // 2, (th - fg.height) // 2))
            np_path = os.path.join(TOOLS_DIR, f'i2v_norm_{secrets.token_hex(6)}_{idx}.jpg')
            bg.save(np_path, format='JPEG', quality=90)
            norm_paths.append(np_path)
            cleanup_paths.append(np_path)

        bgm_tmp = ''
        if bgm_url:
            resolved_bgm, bgm_headers = await _resolve_direct_url(bgm_url, direct=False)
            bgm_tmp = os.path.join(TOOLS_DIR, f'i2v_bgm_{secrets.token_hex(6)}.media')
            await _download_source(resolved_bgm, bgm_headers, bgm_tmp)
            cleanup_paths.append(bgm_tmp)

        out = _out_path('img2vid', 'mp4')
        n = len(norm_paths)
        fade_dur = 0.4 if (use_fade and sec_per_img >= 1.5) else 0.0
        total_dur = n * sec_per_img - (n - 1) * fade_dur if fade_dur > 0 else n * sec_per_img

        args = ['-y']
        for p in norm_paths:
            args += ['-loop', '1', '-t', f'{sec_per_img:.2f}', '-i', p]
        if bgm_tmp:
            args += ['-i', bgm_tmp]

        fc = []
        for i in range(n):
            fc.append(f'[{i}:v]fps=25,format=yuv420p,setsar=1[v{i}]')
        if fade_dur > 0 and n > 1:
            prev = 'v0'
            offset = sec_per_img - fade_dur
            for i in range(1, n):
                nxt = f'xf{i}'
                fc.append(f'[{prev}][v{i}]xfade=transition=fade:duration={fade_dur:.2f}:offset={offset:.2f}[{nxt}]')
                prev = nxt
                offset += (sec_per_img - fade_dur)
            v_out = prev
        else:
            concat_in = ''.join(f'[v{i}]' for i in range(n))
            fc.append(f'{concat_in}concat=n={n}:v=1:a=0[vout]')
            v_out = 'vout'

        if bgm_tmp:
            fc.append(f'[{n}:a]aloop=loop=-1:size=2e+09,atrim=0:{total_dur:.2f},afade=t=out:st={max(0.0, total_dur - 1.2):.2f}:d=1.2[aout]')
            args += ['-filter_complex', ';'.join(fc), '-map', f'[{v_out}]', '-map', '[aout]', '-c:a', 'aac', '-b:a', '128k']
        else:
            args += ['-filter_complex', ';'.join(fc), '-map', f'[{v_out}]']

        args += ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-t', f'{total_dur:.2f}', out]
        await _run_ffmpeg(args)
        return {'code': 200, 'data': _file_result('img2vid', out, {
            'duration': round(total_dur, 1),
            'count': n,
            'ratio': ratio,
        })}
    finally:
        for p in cleanup_paths:
            _quiet_remove(p)


@router.post('/trim_silence', summary='v1.13.0 口播视频一键去气口（音画同步切除静音 + 响度标准化）')
async def tools_trim_silence(request: Request):
    import re
    _cleanup_outputs()
    src_path, params, cleanup_paths = await _acquire_video_from_request(request)
    try:
        noise_db = _clamp(_to_float(params.get('noise_db'), -30.0), -50.0, -15.0)
        min_silence = _clamp(_to_float(params.get('min_silence'), 0.45), 0.2, 2.0)
        pad_sec = _clamp(_to_float(params.get('pad_sec'), 0.08), 0.0, 0.25)
        normalize = bool(params.get('normalize', True))

        meta = await _probe(src_path)
        duration = float(meta.get('duration') or 0)
        if duration <= 0 or duration > 600:
            raise HTTPException(status_code=400, detail='仅支持 10 分钟以内的口播视频')
        if not meta.get('has_audio', True):
            raise HTTPException(status_code=400, detail='该视频没有音轨，无法检测静音气口')

        # Step 1: 使用 silencedetect 精准扫描静音区间
        proc = await asyncio.create_subprocess_exec(
            FFMPEG_BIN, '-hide_banner', '-i', src_path,
            '-af', f'silencedetect=n={noise_db:.0f}dB:d={min_silence:.2f}',
            '-f', 'null', '-',
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        _, err_bytes = await asyncio.wait_for(proc.communicate(), timeout=60)
        log_txt = err_bytes.decode('utf-8', errors='ignore')

        silences = []
        cur_start = None
        for line in log_txt.splitlines():
            m_s = re.search(r'silence_start:\s*([0-9.]+)', line)
            if m_s:
                cur_start = float(m_s.group(1))
            m_e = re.search(r'silence_end:\s*([0-9.]+)', line)
            if m_e and cur_start is not None:
                silences.append((cur_start, float(m_e.group(1))))
                cur_start = None
        if cur_start is not None:
            silences.append((cur_start, duration))

        # 计算保留的有声片段（带前后留白，防止切字）
        keep = []
        cursor = 0.0
        for s_start, s_end in silences:
            seg_end = min(duration, s_start + pad_sec)
            if seg_end - cursor >= 0.12:
                keep.append((cursor, seg_end))
            cursor = max(cursor, s_end - pad_sec)
        if duration - cursor >= 0.12:
            keep.append((cursor, duration))

        # 防止片段过多导致 filter_complex 过长，最多保留前 45 段
        if not keep:
            keep = [(0.0, duration)]
        elif len(keep) > 45:
            keep = keep[:45]

        out = _out_path('trim_silence', 'mp4')
        fc = []
        concat_in = []
        kept_total = 0.0
        for idx, (st, ed) in enumerate(keep):
            kept_total += (ed - st)
            fc.append(f'[0:v]trim=start={st:.3f}:end={ed:.3f},setpts=PTS-STARTPTS[v{idx}]')
            fc.append(f'[0:a]atrim=start={st:.3f}:end={ed:.3f},asetpts=PTS-STARTPTS[a{idx}]')
            concat_in.append(f'[v{idx}][a{idx}]')

        fc.append(f'{"".join(concat_in)}concat=n={len(keep)}:v=1:a=1[vout][a_raw]')
        if normalize:
            fc.append('[a_raw]loudnorm=I=-16:TP=-1.5:LRA=11[aout]')
            a_map = '[aout]'
        else:
            a_map = '[a_raw]'

        await _run_ffmpeg([
            '-y', '-i', src_path,
            '-filter_complex', ';'.join(fc),
            '-map', '[vout]', '-map', a_map,
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22',
            '-c:a', 'aac', '-b:a', '128k',
            '-movflags', '+faststart', out,
        ])
        saved_sec = max(0.0, round(duration - kept_total, 1))
        return {'code': 200, 'data': _file_result('trim_silence', out, {
            'orig_duration': round(duration, 1),
            'new_duration': round(kept_total, 1),
            'saved_sec': saved_sec,
            'cuts': len(silences),
            'normalized': normalize,
        })}
    finally:
        for p in cleanup_paths:
            _quiet_remove(p)
        _quiet_remove(src_path)


@router.post('/audio_concat', summary='v1.13.0 多段音频拼接 & 精准剪裁（支持视频链接自动抽音频）')
async def tools_audio_concat(request: Request):
    _cleanup_outputs()
    body = await request.json()
    urls = [str(u or '').strip() for u in (body.get('urls') or []) if str(u or '').strip()][:5]
    fmt = str(body.get('format') or 'mp3').lower()
    if fmt not in ('mp3', 'm4a'):
        fmt = 'mp3'
    crossfade = _clamp(_to_float(body.get('crossfade'), 0.8), 0.0, 3.0)
    trim_start = _clamp(_to_float(body.get('start_sec'), 0.0), 0.0, 600.0)
    trim_end = _clamp(_to_float(body.get('end_sec'), 0.0), 0.0, 600.0)

    if not urls:
        raise HTTPException(status_code=400, detail='请至少提供 1 条音频或视频链接（最多 5 条）')

    cleanup_paths = []
    audio_files = []
    try:
        for idx, u in enumerate(urls):
            resolved, headers = await _resolve_direct_url(u, direct=False)
            raw_p = os.path.join(TOOLS_DIR, f'aconcat_raw_{secrets.token_hex(6)}_{idx}.media')
            await _download_source(resolved, headers, raw_p)
            cleanup_paths.append(raw_p)
            wav_p = os.path.join(TOOLS_DIR, f'aconcat_wav_{secrets.token_hex(6)}_{idx}.wav')
            await _run_ffmpeg(['-y', '-i', raw_p, '-vn', '-ar', '44100', '-ac', '2', '-f', 'wav', wav_p])
            audio_files.append(wav_p)
            cleanup_paths.append(wav_p)

        out = _out_path('audio_mix', fmt)
        codec_args = ['-c:a', 'libmp3lame', '-b:a', '192k'] if fmt == 'mp3' else ['-c:a', 'aac', '-b:a', '160k']

        args = ['-y']
        for p in audio_files:
            args += ['-i', p]

        fc = []
        n = len(audio_files)
        if n == 1:
            a_chain = '[0:a]anull[amix]'
            fc.append(a_chain)
        elif crossfade > 0.05:
            prev = '0:a'
            for i in range(1, n):
                nxt = f'cf{i}'
                fc.append(f'[{prev}][{i}:a]acrossfade=d={crossfade:.2f}:c1=tri:c2=tri[{nxt}]')
                prev = nxt
            fc.append(f'[{prev}]anull[amix]')
        else:
            ins = ''.join(f'[{i}:a]' for i in range(n))
            fc.append(f'{ins}concat=n={n}:v=0:a=1[amix]')

        if trim_end > trim_start and trim_end > 0:
            fc.append(f'[amix]atrim=start={trim_start:.2f}:end={trim_end:.2f},asetpts=PTS-STARTPTS[aout]')
            a_map = '[aout]'
        elif trim_start > 0:
            fc.append(f'[amix]atrim=start={trim_start:.2f},asetpts=PTS-STARTPTS[aout]')
            a_map = '[aout]'
        else:
            a_map = '[amix]'

        args += ['-filter_complex', ';'.join(fc), '-map', a_map] + codec_args + [out]
        await _run_ffmpeg(args)
        meta = await _probe(out)
        return {'code': 200, 'data': _file_result('audio_mix', out, {
            'duration': round(float(meta.get('duration') or 0), 1),
            'tracks': n,
            'format': fmt,
        })}
    finally:
        for p in cleanup_paths:
            _quiet_remove(p)


@router.post('/delogo', summary='v1.14.0 本地视频手指框选去水印（FFmpeg delogo 精准抹除）')
async def tools_delogo(request: Request):
    _cleanup_outputs()
    src_path, params, cleanup_paths = await _acquire_video_from_request(request)
    try:
        boxes = params.get('boxes') or []
        if not isinstance(boxes, list) or not boxes:
            raise HTTPException(status_code=400, detail='请先在视频画面上框选水印区域')
        meta = await _probe(src_path)
        vw = int(meta.get('width') or 0)
        vh = int(meta.get('height') or 0)
        duration = float(meta.get('duration') or 0)
        if vw < 32 or vh < 32:
            raise HTTPException(status_code=400, detail='无法识别视频分辨率')
        if duration > 300:
            raise HTTPException(status_code=400, detail='单次去水印支持 5 分钟以内的视频')

        filters = []
        for b in boxes[:5]:
            rx = _clamp(_to_float(b.get('x'), 0.0), 0.0, 0.96)
            ry = _clamp(_to_float(b.get('y'), 0.0), 0.0, 0.96)
            rw = _clamp(_to_float(b.get('w'), 0.15), 0.03, 0.95)
            rh = _clamp(_to_float(b.get('h'), 0.08), 0.03, 0.95)
            x = max(2, min(vw - 12, int(rx * vw)))
            y = max(2, min(vh - 12, int(ry * vh)))
            w = max(8, min(vw - x - 2, int(rw * vw)))
            h = max(8, min(vh - y - 2, int(rh * vh)))
            filters.append(f'delogo=x={x}:y={y}:w={w}:h={h}:show=0')

        out = _out_path('delogo', 'mp4')
        await _run_ffmpeg([
            '-y', '-i', src_path,
            '-vf', ','.join(filters),
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22',
            '-c:a', 'copy', '-movflags', '+faststart', out,
        ])
        return {'code': 200, 'data': _file_result('delogo', out, {
            'boxes': len(filters),
            'duration': round(duration, 1),
        })}
    finally:
        for p in cleanup_paths:
            _quiet_remove(p)
        _quiet_remove(src_path)


@router.post('/meme_gif', summary='v1.14.0 3秒视频变带字微信斗图表情包（<500KB GIF）')
async def tools_meme_gif(request: Request):
    _cleanup_outputs()
    src_path, params, cleanup_paths = await _acquire_video_from_request(request)
    try:
        start_sec = _clamp(_to_float(params.get('start_sec'), 0.0), 0.0, 300.0)
        dur_sec = _clamp(_to_float(params.get('duration'), 3.0), 1.0, 5.0)
        top_text = str(params.get('top_text') or '').strip()[:24]
        bottom_text = str(params.get('bottom_text') or '').strip()[:24]
        if top_text:
            await wx_sec.ensure_text_ok(request, top_text)
        if bottom_text:
            await wx_sec.ensure_text_ok(request, bottom_text)

        font_path = _find_font()
        out = _out_path('meme', 'gif')
        # 逐档压缩确保 <= 490KB（微信表情包 500KB 红线）
        for width, fps in ((280, 12), (240, 10), (200, 8)):
            vf_parts = [f'fps={fps},scale={width}:-1:flags=lanczos']
            if font_path and os.path.isfile(font_path):
                fp = font_path.replace('\\', '/').replace(':', '\\:')
                fsize = max(18, int(width * 0.095))
                if top_text:
                    et = _escape_drawtext(top_text)
                    vf_parts.append(f"drawtext=fontfile='{fp}':text='{et}':fontcolor=white:borderw=3:bordercolor=black:fontsize={fsize}:x=(w-text_w)/2:y=10")
                if bottom_text:
                    eb = _escape_drawtext(bottom_text)
                    vf_parts.append(f"drawtext=fontfile='{fp}':text='{eb}':fontcolor=#FDE047:borderw=3:bordercolor=black:fontsize={fsize}:x=(w-text_w)/2:y=h-text_h-12")
            base_vf = ','.join(vf_parts)
            fc = f'[0:v]{base_vf},split[s0][s1];[s0]palettegen=max_colors=96:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3'
            await _run_ffmpeg([
                '-y', '-ss', f'{start_sec:.2f}', '-t', f'{dur_sec:.2f}', '-i', src_path,
                '-filter_complex', fc, '-loop', '0', out,
            ])
            if os.path.isfile(out) and os.path.getsize(out) <= 490 * 1024:
                break

        size = os.path.getsize(out) if os.path.isfile(out) else 0
        return {'code': 200, 'data': _file_result('meme', out, {
            'size_kb': round(size / 1024, 1),
            'wechat_ok': size <= 500 * 1024,
        })}
    finally:
        for p in cleanup_paths:
            _quiet_remove(p)
        _quiet_remove(src_path)


@router.post('/split_video', summary='v1.14.0 超长视频一键切片发朋友圈（15s/30s/60s 无损分段）')
async def tools_split_video(request: Request):
    _cleanup_outputs()
    src_path, params, cleanup_paths = await _acquire_video_from_request(request)
    try:
        seg_sec = int(_clamp(_to_float(params.get('segment_sec'), 30.0), 10.0, 60.0))
        meta = await _probe(src_path)
        duration = float(meta.get('duration') or 0)
        if duration <= 0 or duration > 600:
            raise HTTPException(status_code=400, detail='仅支持 10 分钟以内的视频切片')

        # 最多切 10 段，避免单次产物过多
        max_segs = min(10, max(1, int((duration + seg_sec - 0.1) // seg_sec)))
        outputs = []
        for idx in range(max_segs):
            st = idx * seg_sec
            if st >= duration - 0.5:
                break
            out = _out_path('split', 'mp4', index=idx + 1)
            await _run_ffmpeg([
                '-y', '-ss', f'{st:.2f}', '-i', src_path, '-t', f'{seg_sec}',
                '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
                '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out,
            ])
            if os.path.isfile(out) and os.path.getsize(out) > 1024:
                outputs.append({
                    'index': idx + 1,
                    'url': f'/api/tools/file/{os.path.basename(out)}',
                    'filename': os.path.basename(out),
                    'size': os.path.getsize(out),
                    'range': f'{int(st)}s - {int(min(duration, st + seg_sec))}s',
                })
        return {'code': 200, 'data': {
            'duration': round(duration, 1),
            'segment_sec': seg_sec,
            'count': len(outputs),
            'segments': outputs,
        }}
    finally:
        for p in cleanup_paths:
            _quiet_remove(p)
        _quiet_remove(src_path)
