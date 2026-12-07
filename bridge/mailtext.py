"""Text helpers for the Teddy Office bridge: email bodies, links, times and attachment text.

Pure functions (no Outlook), so they can be unit tested.
"""
from __future__ import annotations

import html
import os
import re
import time
import urllib.parse
from datetime import datetime, timezone

PLAIN = {".txt", ".csv", ".tsv", ".md", ".json", ".log", ".xml"}
HTML = {".html", ".htm"}
READABLE = PLAIN | HTML | {".docx", ".xlsx", ".xlsm", ".pdf", ".pptx"}
IMAGES = {".png", ".jpg", ".jpeg", ".gif", ".bmp", ".tif", ".tiff", ".emf", ".wmf", ".svg", ".webp"}

XLSX_MAX_SHEETS = 8
XLSX_MAX_ROWS = 300
XLSX_MAX_COLS = 30
PDF_MAX_PAGES = 40

# Where an earlier message in a thread starts: Outlook's line, "Original Message", "From: ... Sent:", "On ... wrote:".
THREAD_MARKERS = [
    re.compile(r"^_{8,}\s*$", re.M),
    re.compile(r"^-{2,}\s*Original Message\s*-{2,}", re.M | re.I),
    re.compile(r"^From:[^\n]+\nSent:", re.M),
    re.compile(r"^On [^\n]{5,200} wrote:\s*$", re.M),
]
SAFELINK = re.compile(r"https://[a-z0-9.-]*safelinks\.protection\.outlook\.com/\?url=([^&\s>\]]+)[^\s>\]]*", re.I)
URL = re.compile(r"https?://[^\s<>\]\)]+")


def kind_of(ext: str) -> str:
    ext = ext.lower()
    if ext in (".docx", ".doc"):
        return "word"
    if ext in (".xlsx", ".xlsm", ".xls", ".csv"):
        return "excel"
    if ext == ".pdf":
        return "pdf"
    if ext in (".pptx", ".ppt"):
        return "powerpoint"
    if ext in IMAGES:
        return "image"
    if ext in PLAIN | HTML:
        return "text"
    return "other"


def clean_body(text: str) -> str:
    """Normalises line endings and blank lines, drops pasted-picture placeholders and shortens links."""
    text = (text or "").replace("\r\n", "\n").replace("\r", "\n").replace("\u00a0", " ")
    text = re.sub(r"\[cid:[^\]]*\]", "", text)
    text = "\n".join(line.rstrip() for line in text.split("\n"))
    text = re.sub(r"\n{3,}", "\n\n", text)
    return shorten_links(text).strip()


def shorten_links(text: str) -> str:
    """Unwraps Microsoft Safe Links and shortens very long URLs, which cost tokens and say little."""
    def unwrap(m: re.Match) -> str:
        return urllib.parse.unquote(m.group(1))

    def shorten(m: re.Match) -> str:
        url = m.group(0)
        if len(url) <= 120:
            return url
        parts = urllib.parse.urlsplit(url)
        return f"{parts.scheme}://{parts.netloc}{parts.path[:40]}…"

    return URL.sub(shorten, SAFELINK.sub(unwrap, text))


def split_thread(body: str) -> tuple[str, str]:
    """(the newest message, the earlier thread). The earlier part is everything from the first reply marker."""
    cut = len(body)
    for marker in THREAD_MARKERS:
        found = marker.search(body)
        if found and 0 < found.start() < cut:
            cut = found.start()
    return body[:cut].strip(), body[cut:].strip()


def cap(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    return text[:limit].rstrip() + f"\n[… cut at {limit:,} of {len(text):,} characters]"


def com_time_to_utc(value) -> datetime | None:
    """Outlook times are local wall-clock times (pywin32 may label them UTC). Read the clock fields as local time."""
    if value is None:
        return None
    try:
        naive = datetime(value.year, value.month, value.day, value.hour, value.minute, value.second)
    except (AttributeError, TypeError, ValueError):
        return None
    if naive.year < 1990 or naive.year > 3000:   # Outlook's "no date" is 1 Jan 4501
        return None
    return datetime.fromtimestamp(time.mktime(naive.timetuple()), timezone.utc)


def iso_utc(moment: datetime | None) -> str | None:
    if moment is None:
        return None
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(value) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        moment = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


def strip_html(markup: str) -> str:
    markup = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", markup)
    markup = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</tr>|</h\d>|</li>", "\n", markup)
    return html.unescape(re.sub(r"<[^>]+>", " ", markup))


def normalise(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"[ \t]{3,}", "  ", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def read_plain(path: str) -> str:
    with open(path, "rb") as handle:
        raw = handle.read(8 * 1024 * 1024)
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", "replace")


def docx_text(path: str) -> str:
    import docx   # python-docx

    document = docx.Document(path)
    lines = [p.text for p in document.paragraphs if p.text.strip()]
    for table in document.tables:
        for row in table.rows:
            cells = [c.text.strip() for c in row.cells]
            if any(cells):
                lines.append(" | ".join(cells))
    return "\n".join(lines)


def _cell(value) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d %H:%M") if (value.hour or value.minute) else value.strftime("%Y-%m-%d")
    if isinstance(value, float):
        return f"{value:.10g}"
    return str(value).replace("\n", " ").strip()


def xlsx_text(path: str, max_chars: int) -> str:
    import openpyxl

    book = openpyxl.load_workbook(path, read_only=True, data_only=True)
    lines: list[str] = []
    total = 0
    try:
        for sheet in book.worksheets[:XLSX_MAX_SHEETS]:
            lines.append(f"## Sheet: {sheet.title}")
            for row in sheet.iter_rows(min_row=1, max_row=XLSX_MAX_ROWS, values_only=True):
                cells = [_cell(v) for v in row[:XLSX_MAX_COLS]]
                while cells and not cells[-1]:
                    cells.pop()
                if not cells:
                    continue
                line = "\t".join(cells)
                lines.append(line)
                total += len(line) + 1
                if total > max_chars:
                    return "\n".join(lines)
        if len(book.worksheets) > XLSX_MAX_SHEETS:
            lines.append(f"[{len(book.worksheets) - XLSX_MAX_SHEETS} more sheets not read]")
    finally:
        book.close()
    return "\n".join(lines)


def pdf_text(path: str, max_chars: int) -> str:
    try:
        import pymupdf
    except ImportError:
        pymupdf = None
    if pymupdf is not None:
        parts: list[str] = []
        with pymupdf.open(path) as document:
            for number, page in enumerate(document):
                if number >= PDF_MAX_PAGES or sum(len(p) for p in parts) > max_chars:
                    break
                parts.append(page.get_text())
        return "\n".join(parts)
    import pypdf

    reader = pypdf.PdfReader(path)
    return "\n".join((page.extract_text() or "") for page in reader.pages[:PDF_MAX_PAGES])


def pptx_text(path: str) -> str:
    from pptx import Presentation   # python-pptx; optional

    lines: list[str] = []
    for number, slide in enumerate(Presentation(path).slides, start=1):
        lines.append(f"## Slide {number}")
        for shape in slide.shapes:
            if getattr(shape, "has_text_frame", False) and shape.text_frame.text.strip():
                lines.append(shape.text_frame.text.strip())
    return "\n".join(lines)


def extract_text(path: str, ext: str, max_chars: int) -> tuple[str | None, str | None]:
    """(text, note). text is None when the file wasn't read; note says why, or that the text was cut."""
    ext = ext.lower()
    try:
        if ext in PLAIN:
            text = read_plain(path)
        elif ext in HTML:
            text = strip_html(read_plain(path))
        elif ext == ".docx":
            text = docx_text(path)
        elif ext in (".xlsx", ".xlsm"):
            text = xlsx_text(path, max_chars)
        elif ext == ".pdf":
            text = pdf_text(path, max_chars)
        elif ext == ".pptx":
            try:
                text = pptx_text(path)
            except ImportError:
                return None, "not read: PowerPoint text needs python-pptx"
        else:
            return None, "not read: not a document type the bears can read"
    except Exception as error:   # a damaged or protected file shouldn't stop the rest of the email
        return None, f"not read: {type(error).__name__}: {str(error)[:120]}"
    text = normalise(text)
    if not text:
        return "", "no text found (it may be scanned pages or pictures)"
    if len(text) > max_chars:
        return text[:max_chars], f"cut at {max_chars:,} of {len(text):,} characters"
    return text, None


def safe_name(name: str, fallback: str) -> str:
    base = os.path.basename(name or "").strip()
    return re.sub(r"[^\w.\- ]", "_", base)[:120] or fallback
