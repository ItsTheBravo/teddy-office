"""Public web pages and feeds for Beartholemew's research, read through Windows' own certificate store.

A company proxy that inspects HTTPS signs pages with its own certificate, which Windows trusts but Node's built-in
list doesn't. Python's default SSL context on Windows loads the Windows store, so this reads what the browser can.
Only GET requests to http(s) addresses; nothing is sent anywhere.
"""
from __future__ import annotations

import re
import ssl
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from outlook_mail import BridgeError

MAX_BYTES = 3_000_000
MAX_URLS = 20
USER_AGENT = "TeddyOffice/0.1 (VS Code extension; research)"


def fetch_one(url: str, timeout: float, max_bytes: int) -> dict:
    if not re.match(r"^https?://", url or "", re.I):
        return {"url": url, "ok": False, "error": "Only http and https addresses can be read."}
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
    try:
        with urllib.request.urlopen(request, timeout=timeout, context=ssl.create_default_context()) as response:
            raw = response.read(max_bytes + 1)
            charset = response.headers.get_content_charset() or "utf-8"
            return {
                "url": url,
                "ok": True,
                "status": response.status,
                "finalUrl": response.geturl(),
                "contentType": response.headers.get("Content-Type", ""),
                "truncated": len(raw) > max_bytes,
                "text": raw[:max_bytes].decode(charset, errors="replace"),
            }
    except urllib.error.HTTPError as error:
        return {"url": url, "ok": False, "status": error.code, "error": f"HTTP {error.code}"}
    except Exception as error:   # timeouts, DNS, certificates
        return {"url": url, "ok": False, "error": f"{type(error).__name__}: {error}"}


def fetch(req: dict) -> dict:
    """{"urls": [...]} → {"pages": [{url, ok, status, text | error}, ...]}, fetched side by side."""
    urls = req.get("urls")
    if not isinstance(urls, list) or not urls or not all(isinstance(u, str) for u in urls):
        raise BridgeError("input", 'web.fetch needs "urls": a list of addresses.')
    urls = urls[:MAX_URLS]
    timeout = max(3.0, min(60.0, float(req.get("timeoutSeconds", 20))))
    max_bytes = max(10_000, min(MAX_BYTES, int(req.get("maxBytes", MAX_BYTES))))
    with ThreadPoolExecutor(max_workers=min(8, len(urls))) as pool:
        pages = list(pool.map(lambda u: fetch_one(u, timeout, max_bytes), urls))
    return {"pages": pages}
