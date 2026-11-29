"""抖音 ``x-secsdk-web-signature`` 签名（纯 Python）。

2026-11-29 从上游 Evil0ctal/Douyin_TikTok_Download_API 5.1.x 的
``src/dtk/signing/native/websign.py`` 移植。抖音对 detail 等一批接口启用了
签名保护：请求缺少该参数时无论携带什么都返回
``403 Blocked by ArgusSecurityPlugin Uifid Not Found`` / ``Signature Not Found``，
这正是 V4.2.0 只带 a_bogus 请求 403 的原因（a_bogus 本身是被接受的）。

算法（上游 2026-09-08 两次验证：离线对拍浏览器产物逐字节一致；线上 6/6 全量返回）::

    query = URLSearchParams(除签名外全部参数).toString()
    sig   = md5(f"{uifid}_{timestamp}_{SALT}_{query}").hexdigest()

盐值来自 douyin_web 的 ``runtime_bundler_34.js``（@byted/secsdk-strategy
v1.0.40）字节码 VM 的字符串表，按 project 固定。
"""

from __future__ import annotations

import hashlib
import time
from collections.abc import Iterable, Mapping, Sequence
from urllib.parse import quote

#: VM 字符串表 #39，douyin_web 项目专属。
SALT = "A96D855A08C0A9707F8BEF0D9A527E4E"

#: SDK 按此顺序取访客 id，第一个非空生效。
UIFID_COOKIE_NAMES: tuple[str, ...] = (
    "uifid",
    "uifid_temp",
    "uifidtemp",
    "UIFID",
    "UIFID_TEMP",
    "UIFIDTEMP",
)

#: 该 cookie 的值就是 verifyFp / fp，原样复制进 query。
VERIFY_FP_COOKIE = "s_v_web_id"

SIGNATURE_PARAM = "x-secsdk-web-signature"
UIFID_PARAM = "uifid"
TIMESTAMP_PARAM = "timestamp"
VERIFY_FP_PARAMS: tuple[str, ...] = ("verifyFp", "fp")

#: 随 query 一起发送的过期时间头。平台不带也能接受，但它自己的页面都带。
EXPIRE_HEADER = "x-secsdk-web-expire"


def parse_cookie_header(cookie_header: str) -> dict[str, str]:
    """把 Cookie 请求头解析成字典（取首个同名值）。"""
    jar: dict[str, str] = {}
    for part in (cookie_header or "").split(";"):
        name, _, value = part.strip().partition("=")
        if name and name not in jar:
            jar[name] = value
    return jar


def pick_uifid(cookies: Mapping[str, str] | None) -> str | None:
    """从身份自己的 Cookie 里取签名的绑定访客 id。"""
    for name in UIFID_COOKIE_NAMES:
        value = (cookies or {}).get(name)
        if value:
            return value
    return None


def encode_pairs(pairs: Iterable[tuple[str, str]]) -> str:
    """按 SDK 的 ``URLSearchParams.toString()`` 序列化。

    编码必须逐字节一致：同一字符串既被哈希也被发送，preimage 与 URL 转义
    不一致等于给平台从没见过的字节签名。``*-._`` 是 URLSearchParams 不动
    的字符。
    """
    return "&".join(f"{quote(k, safe='*-._')}={quote(v, safe='*-._')}" for k, v in pairs)


def sign(
    pairs: Sequence[tuple[str, str]],
    uifid: str,
    *,
    timestamp: int | None = None,
) -> tuple[str, str, dict[str, str]]:
    """返回 ``(query, signature, headers)``。

    ``pairs`` 是签名前 query 里的全部键值对、按序——业务参数，再到 a_bogus
    层追加的内容。``uifid`` 和 ``timestamp`` 在这里追加，因为签名覆盖它们。

    ``pairs`` 里已有的 ``uifid`` 保留原位、不重复追加；SDK 同款行为，重复
    追加会产生不同 preimage、被平台拒绝。
    """
    stamp = str(int(time.time() if timestamp is None else timestamp))
    covered = list(pairs)
    if not any(name == UIFID_PARAM for name, _ in covered):
        covered.append((UIFID_PARAM, uifid))
    covered.append((TIMESTAMP_PARAM, stamp))
    query = encode_pairs(covered)
    signature = hashlib.md5(f"{uifid}_{stamp}_{SALT}_{query}".encode()).hexdigest()
    headers = {
        UIFID_PARAM: uifid,
        SIGNATURE_PARAM: signature,
        EXPIRE_HEADER: stamp,
    }
    return f"{query}&{SIGNATURE_PARAM}={signature}", signature, headers


__all__ = [
    "EXPIRE_HEADER",
    "SALT",
    "SIGNATURE_PARAM",
    "UIFID_COOKIE_NAMES",
    "VERIFY_FP_COOKIE",
    "VERIFY_FP_PARAMS",
    "encode_pairs",
    "parse_cookie_header",
    "pick_uifid",
    "sign",
]
