"""Routine work (BAU): what the owner does daily, weekly and monthly, and whether this period's has been done.

Reading only, apart from bau.runTask:
- bau.discover: sent and received email (subject, date, who, and whether it had attachments: never the text),
  recurring meetings, files changed in the folders given (names and dates only: nothing is opened, so OneDrive
  files aren't downloaded), his own scheduled tasks, and the requests he typed to Copilot. What repeats is grouped,
  with how often it happens.
- bau.status: for the BAU register's checks, sent and received email whose subject matches (how many, and the
  newest), the newest file matching a pattern in a folder, and scheduled tasks' last and next runs.
- bau.runTask: starts one of the owner's own scheduled tasks now, after his OK in the in-tray, and only one the
  register lists as re-runnable. It changes nothing else.
"""
from __future__ import annotations

import csv
import fnmatch
import glob
import io
import json
import os
import re
import statistics
import subprocess
import time
from collections import Counter, defaultdict
from datetime import datetime, timedelta

from outlook_mail import INBOX, SENT, BridgeError, connect, prop

DELETED, OUTBOX, DRAFTS, JUNK, CALENDAR = 3, 4, 16, 23, 9
CREATE_NO_WINDOW = 0x08000000
HAS_ATTACHMENT = "urn:schemas:httpmail:hasattachment"
WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")

PREFIX = re.compile(r"^(?:\s*(?:re|fw|fwd|aw|wg|rv|tr|sv|antw)\s*(?:\[\d+\])?\s*:\s*|\s*\[?external\]?\s*:?\s+)+", re.I)
MONTHS = r"jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?"
DAYS = r"mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?"

# name, the usual gap in days, and the gaps that still count as that rhythm
CADENCES = (
    ("daily", 1, 0.5, 3.5),  # working days: Friday to Monday is 3
    ("several a week", 3, 1.5, 4.9),
    ("weekly", 7, 5, 9.5),
    ("fortnightly", 14, 10, 18),
    ("monthly", 30, 21, 40),
    ("quarterly", 91, 70, 115),
)

SKIP_DIRS = {
    ".git", "node_modules", "__pycache__", ".venv", "venv", "env", ".mypy_cache", ".pytest_cache", "site-packages",
    "dist", "build", "out", ".next", ".idea", ".vscode", "$recycle.bin", ".teddy-office", "appdata", ".cache",
    "temp", "tmp", ".worktrees", "cache", "logs",
}
SCRIPT_EXT = {".py", ".ps1", ".bat", ".cmd", ".sql", ".ipynb", ".m", ".dax", ".r", ".pbip", ".tmdl"}
# The office's own summary email (src/core/summary.ts SUMMARY_PREFIX) repeats every day; it's not routine work.
OFFICE_SUMMARY = re.compile(r"^\s*teddy office summary\b", re.I)


# ---- the shape of a repeat -------------------------------------------------------------------------------------

def template(text) -> str:
    """A subject or file name with its dates, weeks, periods and numbers taken out, so repeats look the same."""
    t = PREFIX.sub("", str(text or "")).lower().replace("_", " ")
    t = re.sub(r"\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b", " <date> ", t)
    t = re.sub(r"\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b", " <date> ", t)
    t = re.sub(rf"\b\d{{1,2}}(?:st|nd|rd|th)?[ -]?(?:{MONTHS})\b(?:[ -]?\d{{2,4}})?", " <date> ", t)
    t = re.sub(rf"\b(?:{MONTHS})[ -]?\d{{1,2}}(?:st|nd|rd|th)?\b(?:,? \d{{4}})?", " <date> ", t)
    t = re.sub(rf"\b(?:{MONTHS})\b", " <month> ", t)
    t = re.sub(r"\b(?:w/?c|w/?e|wk|wks|week|weeks|wc|we|w|p|period|q|qtr|quarter|fy)[ .]?\d{1,2}\b", " <period> ", t)
    t = re.sub(rf"\b(?:{DAYS})\b", " <day> ", t)
    t = re.sub(r"\b(?:19|20)\d{2}\b", " <year> ", t)
    t = re.sub(r"\d+", "#", t)
    t = re.sub(r"[^a-z0-9<>#&+ ]+", " ", t)
    return " ".join(t.split())


def local(value) -> datetime | None:
    """A COM date as the local wall-clock time it holds (pywin32 may label it UTC)."""
    try:
        moment = datetime(value.year, value.month, value.day, value.hour, value.minute, value.second)
    except (AttributeError, TypeError, ValueError):
        return None
    return moment if 1990 <= moment.year <= 2100 else None


def clock(value) -> str | None:
    """The time of day in a COM time (a recurrence's start time has no real date)."""
    try:
        return f"{int(value.hour):02d}:{int(value.minute):02d}"
    except (AttributeError, TypeError, ValueError):
        return None


def cadence(moments: list[datetime], now: datetime) -> dict | None:
    """How often something happens, from when it happened. None when there's no steady rhythm."""
    moments = sorted(m for m in moments if m)
    days = sorted({m.date() for m in moments})
    if len(days) < 3:
        return None
    gaps = [(b - a).days for a, b in zip(days, days[1:])]
    median = statistics.median(gaps)
    if median <= 1.5:
        name, _, low, high = CADENCES[0]
    else:
        match = next((c for c in CADENCES[1:] if c[2] <= median <= c[3]), None)
        if match is None:
            return None
        name, _, low, high = match
    regular = sum(1 for g in gaps if low <= g <= high) / len(gaps)
    weekday, on_weekday = Counter(m.weekday() for m in moments).most_common(1)[0]
    minutes = int(statistics.median(m.hour * 60 + m.minute for m in moments))
    return {
        "cadence": name,
        "medianGapDays": round(median, 1),
        "regularity": round(regular, 2),
        "days": len(days),
        "first": days[0].isoformat(),
        "last": days[-1].isoformat(),
        "active": (now.date() - days[-1]).days <= max(2 * high, 4),
        "weekday": WEEKDAYS[weekday],
        "weekdayShare": round(on_weekday / len(moments), 2),
        "time": f"{minutes // 60:02d}:{minutes % 60:02d}",
        "dayOfMonth": int(statistics.median(m.day for m in moments)),
    }


def group(rows: list[dict], now: datetime, *, min_days: int = 4, top: int = 80) -> list[dict]:
    """Rows ({subject, when, people, attachments, id}) grouped by their template, with each group's rhythm."""
    groups: dict[str, list[dict]] = defaultdict(list)
    for row in rows:
        key = template(row.get("subject"))
        if len(key) >= 3:
            groups[key].append(row)
    found = []
    for key, items in groups.items():
        if len({r["when"].date() for r in items}) < min_days:
            continue
        shape = cadence([r["when"] for r in items], now)
        if not shape:
            continue
        items.sort(key=lambda r: r["when"])
        people = Counter(p for r in items for p in r.get("people", []) if p)
        examples: list[str] = []
        for r in reversed(items):
            subject = " ".join(str(r.get("subject") or "").split())[:140]
            if subject not in examples:
                examples.append(subject)
            if len(examples) == 3:
                break
        found.append({
            "template": key,
            "count": len(items),
            **shape,
            "score": round(shape["days"] * shape["regularity"] * (1 if shape["active"] else 0.3), 1),
            "people": [p for p, _ in people.most_common(4)],
            "withAttachments": round(sum(1 for r in items if r.get("attachments")) / len(items), 2),
            "examples": examples,
            "latestId": items[-1].get("id"),
        })
    found.sort(key=lambda p: -p["score"])
    return found[:top]


# ---- email and the calendar ----------------------------------------------------------------------------------

def table_rows(folder, columns: list[str], date_column: str, since: datetime, budget: float) -> tuple[list[str], list[tuple]]:
    """Rows of an Outlook folder, newest first, back to `since`, through the fast Table interface."""
    table = folder.GetTable()
    cols = table.Columns
    cols.RemoveAll()
    added = []
    for name in columns:
        try:
            cols.Add(name)
            added.append(name)
        except Exception:
            pass  # a column this store doesn't offer
    table.Sort(f"[{date_column}]", True)
    index = added.index(date_column)
    rows = []
    started = time.monotonic()
    while not table.EndOfTable and time.monotonic() - started < budget:
        values = table.GetNextRow().GetValues()
        when = local(values[index])
        if when is None:
            continue
        if when < since:
            break
        rows.append(values)
    return added, rows


def mail_folders(ns) -> list:
    """The Inbox, its subfolders and an Archive folder: where received mail is kept."""
    blocked = set()
    for number in (DELETED, OUTBOX, SENT, DRAFTS, JUNK):
        try:
            blocked.add(ns.GetDefaultFolder(number).EntryID)
        except Exception:
            pass
    found = []

    def walk(folder, depth: int) -> None:
        if depth > 6 or prop(folder, "EntryID", "") in blocked:
            return
        if prop(folder, "DefaultItemType", 0) == 0:
            found.append(folder)
        try:
            for sub in folder.Folders:
                walk(sub, depth + 1)
        except Exception:
            pass

    inbox = ns.GetDefaultFolder(INBOX)
    walk(inbox, 0)
    try:
        for folder in inbox.Parent.Folders:
            if str(prop(folder, "Name", "")).lower() == "archive":
                walk(folder, 0)
    except Exception:
        pass
    return found


def scan_mail(ns, since: datetime, now: datetime, budget: float) -> dict:
    sent_cols, sent = table_rows(ns.GetDefaultFolder(SENT), ["Subject", "SentOn", "To", "MessageClass", HAS_ATTACHMENT, "EntryID"], "SentOn", since, budget)
    sent_rows = []
    for values in sent:
        row = dict(zip(sent_cols, values))
        if not str(row.get("MessageClass") or "").startswith("IPM.Note") or OFFICE_SUMMARY.match(str(row.get("Subject") or "")):
            continue
        sent_rows.append({
            "subject": row.get("Subject") or "",
            "when": local(row["SentOn"]),
            "people": [p.strip() for p in str(row.get("To") or "").split(";") if p.strip()][:6],
            "attachments": bool(row.get(HAS_ATTACHMENT)),
            "id": row.get("EntryID"),
        })
    received_rows = []
    folders = mail_folders(ns)
    per_folder = max(10.0, budget / max(1, len(folders)))
    for folder in folders:
        cols, rows = table_rows(folder, ["Subject", "ReceivedTime", "SenderName", "MessageClass", HAS_ATTACHMENT], "ReceivedTime", since, per_folder)
        name = str(prop(folder, "FolderPath", "") or prop(folder, "Name", "")).split("\\")[-1]
        for values in rows:
            row = dict(zip(cols, values))
            if not str(row.get("MessageClass") or "").startswith("IPM.Note") or OFFICE_SUMMARY.match(str(row.get("Subject") or "")):
                continue
            received_rows.append({
                "subject": row.get("Subject") or "",
                "when": local(row["ReceivedTime"]),
                "people": [str(row.get("SenderName") or "").strip()],
                "attachments": bool(row.get(HAS_ATTACHMENT)),
                "folder": name,
            })
    sent_patterns = group(sent_rows, now)
    attachment_names(ns, sent_patterns)
    received_patterns = group(received_rows, now)
    for pattern in received_patterns:
        folders_of = Counter(r.get("folder") for r in received_rows if template(r["subject"]) == pattern["template"])
        pattern["folders"] = [f for f, _ in folders_of.most_common(2)]
    return {
        "sent": {"scanned": len(sent_rows), "patterns": sent_patterns},
        "received": {"scanned": len(received_rows), "folders": len(folders), "patterns": received_patterns},
    }


def attachment_names(ns, patterns: list[dict], limit: int = 30, budget: float = 40.0) -> None:
    """The file names on the newest email of each regular sent pattern that usually has attachments."""
    started = time.monotonic()
    for pattern in [p for p in patterns if p["withAttachments"] >= 0.5][:limit]:
        if time.monotonic() - started > budget or not pattern.get("latestId"):
            break
        try:
            item = ns.GetItemFromID(pattern["latestId"])
            names = [str(a.FileName) for a in item.Attachments]
        except Exception:
            continue
        pattern["attachmentNames"] = [n for n in names if not re.match(r"(?i)^image\d+\.(png|jpe?g|gif)$", n)][:6]


RECURRENCE = {0: "daily", 1: "weekly", 2: "monthly", 3: "monthly", 5: "yearly", 6: "yearly"}


def scan_calendar(ns, now: datetime, budget: float) -> list[dict]:
    """Recurring meetings still running (or ended in the last month)."""
    items = ns.GetDefaultFolder(CALENDAR).Items
    try:
        items = items.Restrict("[IsRecurring] = True")
    except Exception:
        pass
    found = []
    started = time.monotonic()
    item = items.GetFirst()
    while item is not None and time.monotonic() - started < budget:
        try:
            subject = str(prop(item, "Subject", "") or "")
            if prop(item, "IsRecurring", False) and not re.match(r"(?i)^cancel+ed", subject):
                pattern = item.GetRecurrencePattern()
                ends = local(prop(pattern, "PatternEndDate", None))
                if prop(pattern, "NoEndDate", False) or ends is None or ends >= now - timedelta(days=30):
                    mask = int(prop(pattern, "DayOfWeekMask", 0) or 0)
                    found.append({
                        "subject": " ".join(subject.split())[:140],
                        "rhythm": RECURRENCE.get(int(prop(pattern, "RecurrenceType", -1)), "other"),
                        "every": int(prop(pattern, "Interval", 1) or 1),
                        "days": [WEEKDAYS[(i - 1) % 7] for i in range(7) if mask & (1 << i)],
                        "dayOfMonth": int(prop(pattern, "DayOfMonth", 0) or 0) or None,
                        "time": clock(prop(pattern, "StartTime", None)) or clock(prop(item, "Start", None)),
                        "minutes": int(prop(pattern, "Duration", 0) or 0),
                        "from": (local(prop(pattern, "PatternStartDate", None)) or now).date().isoformat(),
                        "until": None if prop(pattern, "NoEndDate", False) or ends is None else ends.date().isoformat(),
                        "organiser": str(prop(item, "Organizer", "") or ""),
                        "people": int(prop(prop(item, "Recipients", None), "Count", 0) or 0),
                        "response": int(prop(item, "ResponseStatus", 0) or 0),
                    })
        except Exception:
            pass
        item = items.GetNext()
    found.sort(key=lambda m: (m["rhythm"] != "daily", m["rhythm"] != "weekly", m["subject"].lower()))
    return found


# ---- files, tasks and chats ----------------------------------------------------------------------------------

def scan_files(roots: list[str], since: datetime, now: datetime, budget: float, max_entries: int = 400_000) -> dict:
    """Files changed in the roots since `since`: groups of files named alike, busy folders and scripts."""
    started = time.monotonic()
    floor = since.timestamp()
    seen = 0
    files = []
    for root in roots:
        stack = [root]
        while stack and seen < max_entries and time.monotonic() - started < budget:
            folder = stack.pop()
            try:
                with os.scandir(folder) as entries:
                    for entry in entries:
                        seen += 1
                        name = entry.name
                        try:
                            if entry.is_dir(follow_symlinks=False):
                                if name.lower() not in SKIP_DIRS and not name.startswith((".", "~")):
                                    stack.append(entry.path)
                            elif entry.is_file(follow_symlinks=False) and not name.startswith(("~$", ".")):
                                stat = entry.stat(follow_symlinks=False)
                                if stat.st_mtime >= floor:
                                    files.append((root, os.path.relpath(folder, root), name, datetime.fromtimestamp(stat.st_mtime)))
                        except OSError:
                            continue
            except OSError:
                continue
    named = defaultdict(list)
    busy = defaultdict(list)
    scripts = []
    for root, folder, name, when in files:
        stem, ext = os.path.splitext(name)
        place = os.path.join(os.path.basename(root.rstrip("\\/")), folder) if folder != "." else os.path.basename(root.rstrip("\\/"))
        named[(place, template(stem) + ext.lower())].append((name, when))
        busy[place].append(when)
        if ext.lower() in SCRIPT_EXT:
            scripts.append({"path": os.path.join(place, name), "changed": when.strftime("%Y-%m-%d %H:%M")})
    groups = []
    for (place, key), items in named.items():
        shape = cadence([w for _, w in items], now) if len({w.date() for _, w in items}) >= 3 else None
        if shape:
            items.sort(key=lambda x: x[1])
            groups.append({"folder": place, "name": key, "count": len(items), **shape, "examples": [n for n, _ in items[-3:]]})
    groups.sort(key=lambda g: -(g["days"] * g["regularity"] * (1 if g["active"] else 0.3)))
    folders = []
    for place, whens in busy.items():
        shape = cadence(whens, now) if len({w.date() for w in whens}) >= 4 else None
        if shape:
            folders.append({"folder": place, "files": len(whens), **shape})
    folders.sort(key=lambda f: -(f["days"] * f["regularity"] * (1 if f["active"] else 0.3)))
    scripts.sort(key=lambda s: s["changed"], reverse=True)
    return {
        "roots": roots,
        "entriesSeen": seen,
        "changed": len(files),
        "timedOut": time.monotonic() - started >= budget,
        "named": groups[:80],
        "folders": folders[:60],
        "scripts": scripts[:60],
    }


def parse_schtasks(text: str, user: str) -> list[dict]:
    """`schtasks /query /fo CSV /v` output: the user's own tasks (not Windows' or other apps' housekeeping)."""
    found = []
    seen = set()
    for row in csv.DictReader(io.StringIO(text)):
        name = (row.get("TaskName") or "").strip()
        if not name or name == "TaskName" or name.lower().startswith("\\microsoft\\") or name in seen:
            continue
        if user and user.lower() not in (row.get("Run As User") or "").lower() and user.lower() not in (row.get("Author") or "").lower():
            continue
        run = (row.get("Task To Run") or "").strip()
        noise = re.search(r"(?i)onedrive|mozilla|firefox|google|microsoftedge|adobe|softlanding|teams", name) or re.search(
            r"(?i)onedrive(standaloneupdater|launcher|setup)|firefox\.exe|default-browser-agent|googleupdate|msedgeupdate", run
        )
        if not run or noise:
            continue
        seen.add(name)
        found.append({
            "name": name,
            "status": (row.get("Status") or "").strip(),
            "schedule": (row.get("Schedule Type") or "").strip(),
            "days": (row.get("Days") or "").strip(),
            "startTime": (row.get("Start Time") or "").strip(),
            "lastRun": (row.get("Last Run Time") or "").strip(),
            "lastResult": (row.get("Last Result") or "").strip(),
            "nextRun": (row.get("Next Run Time") or "").strip(),
            "run": run[:300],
        })
    return found


def scheduled_tasks(names: list[str] | None = None) -> list[dict]:
    command = ["schtasks", "/query", "/fo", "CSV", "/v"]
    try:
        done = subprocess.run(command, capture_output=True, text=True, timeout=90, creationflags=CREATE_NO_WINDOW)
    except (OSError, subprocess.SubprocessError) as error:
        raise BridgeError("tasks", f"Couldn't read the scheduled tasks: {error}")
    tasks = parse_schtasks(done.stdout, os.environ.get("USERNAME", ""))
    if names:
        wanted = {n.lower().lstrip("\\") for n in names}
        tasks = [t for t in tasks if t["name"].lower().lstrip("\\") in wanted]
    return tasks


def requests_in(value, found: list, depth: int = 0) -> None:
    """Chat requests ({message: {text}, timestamp}) anywhere in a VS Code chat session record."""
    if depth > 6:
        return
    if isinstance(value, dict):
        message = value.get("message")
        if isinstance(message, dict) and isinstance(message.get("text"), str) and isinstance(value.get("timestamp"), (int, float)):
            found.append((value["timestamp"] / 1000, message["text"]))
            return
        for inner in value.values():
            requests_in(inner, found, depth + 1)
    elif isinstance(value, list):
        for inner in value:
            requests_in(inner, found, depth + 1)


def chat_requests(since: datetime) -> list[dict]:
    """What the owner typed to Copilot: VS Code chats and Copilot sessions, newest last."""
    found: list[tuple[float, str, str]] = []
    base = os.path.join(os.environ.get("APPDATA", ""), "Code", "User")
    paths = glob.glob(os.path.join(base, "workspaceStorage", "*", "chatSessions", "*.json*")) + glob.glob(os.path.join(base, "globalStorage", "emptyWindowChatSessions", "*.json*"))
    for path in paths:
        records: list[tuple[float, str]] = []
        try:
            with open(path, encoding="utf-8") as handle:
                if path.endswith(".jsonl"):
                    for line in handle:
                        try:
                            requests_in(json.loads(line), records)
                        except ValueError:
                            continue
                else:
                    requests_in(json.load(handle), records)
        except (OSError, ValueError):
            continue
        found.extend((ts, text, "vscode") for ts, text in records)
    for path in glob.glob(os.path.join(os.path.expanduser("~"), ".copilot", "session-state", "*", "events.jsonl")):
        try:
            with open(path, encoding="utf-8") as handle:
                for line in handle:
                    if '"user.message"' not in line:
                        continue
                    try:
                        event = json.loads(line)
                    except ValueError:
                        continue
                    content = (event.get("data") or {}).get("content")
                    stamp = str(event.get("timestamp") or "")
                    if isinstance(content, str) and stamp:
                        try:
                            ts = datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp()
                        except ValueError:
                            continue
                        found.append((ts, content, "copilot"))
        except OSError:
            continue
    floor = since.timestamp()
    unique: dict[str, dict] = {}
    for ts, text, where in sorted(found):
        clean = " ".join(text.split())
        if ts >= floor and clean and not clean.startswith("<") and clean[:200] not in unique:
            unique[clean[:200]] = {"when": datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M"), "text": clean[:400], "where": where}
    return list(unique.values())


# ---- the commands ----------------------------------------------------------------------------------------------

def discover(req: dict) -> dict:
    """What repeats in the owner's email, calendar, files, scheduled tasks and Copilot chats."""
    now = datetime.now()
    days = max(30, min(1500, int(req.get("lookbackDays", 365))))
    since = now - timedelta(days=days)
    sources = set(req.get("sources") or ["mail", "calendar", "files", "tasks", "chats"])
    report: dict = {"ranAt": now.strftime("%Y-%m-%d %H:%M"), "lookbackDays": days, "problems": []}
    if sources & {"mail", "calendar"}:
        try:
            _, ns = connect()
            if "mail" in sources:
                report["mail"] = scan_mail(ns, since, now, float(req.get("mailSeconds", 240)))
            if "calendar" in sources:
                report["calendar"] = scan_calendar(ns, now, float(req.get("calendarSeconds", 90)))
        except BridgeError as error:
            report["problems"].append(f"Outlook: {error}")
        except Exception as error:
            report["problems"].append(f"Outlook: {type(error).__name__}: {str(error)[:200]}")
    if "files" in sources:
        roots = [r for r in (req.get("folders") or []) if isinstance(r, str) and os.path.isdir(r)]
        report["files"] = scan_files(roots, since, now, float(req.get("filesSeconds", 240)))
    if "tasks" in sources:
        try:
            report["tasks"] = scheduled_tasks()
        except BridgeError as error:
            report["problems"].append(str(error))
    if "chats" in sources:
        report["chats"] = chat_requests(since)
    return report


def newest_file(folder: str, pattern: str) -> dict | None:
    """The newest file in `folder` (not below it) whose name matches `pattern` (a * and ? pattern)."""
    best = None
    try:
        with os.scandir(folder) as entries:
            for entry in entries:
                if entry.is_file(follow_symlinks=False) and fnmatch.fnmatch(entry.name.lower(), pattern.lower()):
                    changed = entry.stat(follow_symlinks=False).st_mtime
                    if best is None or changed > best[1]:
                        best = (entry.name, changed)
    except OSError as error:
        return {"error": f"Can't read {folder}: {error.strerror or error}"}
    return {"name": best[0], "changed": datetime.fromtimestamp(best[1]).strftime("%Y-%m-%dT%H:%M:%S")} if best else None


# ---- scheduled tasks, through the Task Scheduler (real local times, whatever the PC's date format) -------------

TASK_STATES = {0: "unknown", 1: "disabled", 2: "queued", 3: "ready", 4: "running"}
RESULT_WORDS = {
    0: "finished OK",
    0x41300: "ready to run",
    0x41301: "running now",
    0x41302: "disabled",
    0x41303: "hasn't run yet",
    0x41306: "was stopped",
    0x8004131F: "an earlier run was still going",
    0x800710E0: "Windows refused to start it",
    0xC000013A: "was closed before it finished",
    0x1: "failed (error 1)",
    0x2: "failed: a file it needs wasn't found",
}


def scheduler():
    try:
        import pythoncom
        import win32com.client
    except ImportError as error:
        raise BridgeError("python", f"pywin32 isn't installed for this Python ({error}).")
    pythoncom.CoInitialize()
    try:
        service = win32com.client.Dispatch("Schedule.Service")
        service.Connect()
        return service
    except Exception as error:
        raise BridgeError("tasks", f"Couldn't reach the Task Scheduler: {error}")


def task_path(name) -> str:
    return "\\" + str(name or "").strip().lstrip("\\")


def find_task(service, name: str):
    folder, _, leaf = task_path(name).rpartition("\\")
    try:
        return service.GetFolder(folder or "\\").GetTask(leaf)
    except Exception:
        return None


def own_task(task, user: str) -> bool:
    """One of the owner's own tasks: it runs as him, and it isn't one of Windows' (\\Microsoft\\...)."""
    if str(prop(task, "Path", "")).lower().startswith("\\microsoft\\"):
        return False
    try:
        principal = str(task.Definition.Principal.UserId or "")
    except Exception:
        principal = ""
    return bool(user) and user.lower() in principal.lower()


def result_words(code) -> str:
    if not isinstance(code, int):
        return ""
    return RESULT_WORDS.get(code, f"failed (code 0x{code:08X})")


def task_info(task) -> dict:
    last = local(prop(task, "LastRunTime"))
    following = local(prop(task, "NextRunTime"))
    raw = prop(task, "LastTaskResult", None)
    code = int(raw) & 0xFFFFFFFF if isinstance(raw, int) else None
    return {
        "name": str(prop(task, "Path", "")),
        "state": TASK_STATES.get(prop(task, "State", 0), "unknown"),
        "enabled": bool(prop(task, "Enabled", False)),
        "lastRun": last.strftime("%Y-%m-%dT%H:%M:%S") if last else None,
        "lastResult": code,
        "lastResultText": result_words(code) if last else "hasn't run yet",
        "nextRun": following.strftime("%Y-%m-%dT%H:%M:%S") if following else None,
    }


def run_task(req: dict) -> dict:
    """Starts one of the owner's own scheduled tasks now, after his OK in the in-tray. Only a task named in `allowed`
    (the BAU register's re-runnable tasks) that runs as him; never one of Windows'. Nothing else is changed."""
    name = task_path(req.get("task"))
    allowed = {task_path(a).lower() for a in (req.get("allowed") or []) if isinstance(a, str) and a.strip()}
    if name == "\\" or name.lower() not in allowed:
        raise BridgeError("input", f"{name} isn't one of the BAU register's re-runnable tasks.")
    service = scheduler()
    task = find_task(service, name)
    if task is None:
        raise BridgeError("gone", f"There's no scheduled task called {name}.")
    if not own_task(task, os.environ.get("USERNAME", "")):
        raise BridgeError("input", f"{name} isn't one of the owner's own tasks, so it can't be run from here.")
    if not prop(task, "Enabled", False):
        raise BridgeError("input", f"{name} is disabled in the Task Scheduler.")
    if prop(task, "State", 0) == 4:
        return {"started": False, "alreadyRunning": True, **task_info(task)}
    try:
        task.Run(None)
    except Exception as error:
        raise BridgeError("tasks", f"Couldn't start {name}: {error}")
    for _ in range(10):
        time.sleep(0.5)
        task = find_task(service, name) or task
        if prop(task, "State", 0) == 4 or local(prop(task, "LastRunTime")):
            break
    return {"started": True, "alreadyRunning": False, **task_info(task)}


# ---- this period's evidence for the register --------------------------------------------------------------

def since_of(check: dict, fallback: datetime) -> datetime:
    try:
        return datetime.fromisoformat(str(check.get("since"))[:19]) if check.get("since") else fallback
    except ValueError:
        return fallback


def mail_answers(ns, checks: list[dict], now: datetime) -> dict:
    """Sent checks look in Sent Items; received checks in the Inbox, its subfolders and Archive. For each: how many
    emails since its time have a matching subject, and the newest of them."""
    try:
        patterns = {c["id"]: re.compile(str(c["pattern"]), re.I) for c in checks}
    except re.error as error:
        raise BridgeError("input", f"A subject pattern isn't valid: {error}")
    answers: dict = {}
    for kind, column, who in (("sent", "SentOn", "To"), ("received", "ReceivedTime", "SenderName")):
        mine = [c for c in checks if c.get("kind") == kind]
        if not mine:
            continue
        since = min(since_of(c, now - timedelta(days=35)) for c in mine)
        folders = [ns.GetDefaultFolder(SENT)] if kind == "sent" else mail_folders(ns)
        rows: list[dict] = []
        for folder in folders:
            cols, values = table_rows(folder, ["Subject", column, who, "MessageClass"], column, since, 20.0)
            for row in (dict(zip(cols, v)) for v in values):
                if str(row.get("MessageClass") or "").startswith("IPM.Note"):
                    rows.append({"subject": str(row.get("Subject") or ""), "when": local(row[column]), "who": str(row.get(who) or "")})
        rows.sort(key=lambda r: r["when"] or datetime.min, reverse=True)
        for check in mine:
            after = since_of(check, since)
            hits = [r for r in rows if r["when"] and r["when"] >= after and patterns[check["id"]].search(r["subject"])]
            newest = hits[0] if hits else None
            answers[check["id"]] = {
                "found": bool(hits),
                "count": len(hits),
                **({"subject": newest["subject"][:160], "at": newest["when"].strftime("%Y-%m-%dT%H:%M:%S"), "who": newest["who"][:160]} if newest else {}),
            }
    return answers


def status(req: dict) -> dict:
    """For each check of the BAU register: sent or received email whose subject matches (how many since the check's
    time, and the newest), the newest file matching a pattern in a folder, or a scheduled task's last and next runs."""
    now = datetime.now()
    checks = [c for c in (req.get("checks") or []) if isinstance(c, dict) and c.get("id")]
    answers: dict = {}
    mail_checks = [c for c in checks if c.get("kind") in ("sent", "received") and c.get("pattern")]
    if mail_checks:
        try:
            _, ns = connect()
            answers.update(mail_answers(ns, mail_checks, now))
        except BridgeError as error:
            if error.code == "input":
                raise
            for check in mail_checks:
                answers[check["id"]] = {"error": str(error)}
        except Exception as error:
            for check in mail_checks:
                answers[check["id"]] = {"error": f"Outlook: {type(error).__name__}: {str(error)[:160]}"}
    for check in checks:
        if check.get("kind") == "file" and check.get("folder") and check.get("pattern"):
            newest = newest_file(str(check["folder"]), str(check["pattern"]))
            after = since_of(check, datetime.min).strftime("%Y-%m-%dT%H:%M:%S") if check.get("since") else ""
            if newest and "error" in newest:
                answers[check["id"]] = newest
            else:
                answers[check["id"]] = {"found": bool(newest) and (not after or newest["changed"] >= after), **(newest or {})}
    task_checks = [c for c in checks if c.get("kind") == "task" and c.get("task")]
    if task_checks:
        try:
            service = scheduler()
            for check in task_checks:
                task = find_task(service, str(check["task"]))
                answers[check["id"]] = {"found": True, **task_info(task)} if task is not None else {"found": False}
        except BridgeError as error:
            for check in task_checks:
                answers[check["id"]] = {"error": str(error)}
    return {"checkedAt": now.strftime("%Y-%m-%dT%H:%M:%S"), "answers": answers}


