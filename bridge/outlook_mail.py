"""Classic Outlook through COM (pywin32), run hidden. Reading changes nothing; drafts are saved, never sent.
After each change (a draft, a filed email, a flag), keep_open() has outlook_keeper.py hold Outlook open until the change
has reached the server.

There is deliberately no code in this file that sends mail.
"""
from __future__ import annotations

import html
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone

import mailtext as mt

OL_MAIL = 43
OL_MEETING = {53, 54, 55, 56, 57}   # request, cancellation, accepted, declined, tentative
INBOX, DRAFTS, DELETED, OUTBOX, SENT, JUNK = 6, 16, 3, 4, 5, 23
BLOCKED_FOLDERS = (DELETED, OUTBOX, SENT, DRAFTS, JUNK)   # Pito files mail; he never deletes or sends it
OL_MARK_NO_DATE = 4
PR_SMTP = "http://schemas.microsoft.com/mapi/proptag/0x39FE001F"
PR_SENDER_SMTP = "http://schemas.microsoft.com/mapi/proptag/0x5D01001F"
PR_CONTENT_ID = "http://schemas.microsoft.com/mapi/proptag/0x3712001F"
PR_HIDDEN = "http://schemas.microsoft.com/mapi/proptag/0x7FFE000B"
CATEGORY = "Teddy Office"
SCAN_LIMIT = 3000

# Keeping classic Outlook open after a change. Started by the bridge, Outlook closes as soon as the bridge exits, usually
# before it has connected to the server (a minute or two after a cold start), so a draft, a filed email or a flag stayed
# on this PC and never reached the new Outlook the owner reads (9 Nov 2026). keep_open() starts outlook_keeper.py,
# hidden, which holds Outlook open until it has been connected for SETTLE_SECONDS and the newest change is KEEP_SECONDS
# old; never longer than KEEPER_MAX_SECONDS.
CONNECTED_MODES = {500, 600, 700, 800}   # olCachedConnectedHeaders, olCachedConnectedDrizzle, olCachedConnectedFull, olOnline
KEEP_SECONDS = 180
SETTLE_SECONDS = 60
KEEPER_MAX_SECONDS = 15 * 60
KEEPER_POLL_SECONDS = 2.0
KEEP_FILE = os.path.join(tempfile.gettempdir(), "teddy-office-outlook-keep.json")
KEEPER_LOCK = os.path.join(tempfile.gettempdir(), "teddy-office-outlook-keeper.lock")
KEEPER_STATUS = os.path.join(tempfile.gettempdir(), "teddy-office-outlook-keeper.json")


class BridgeError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def prop(obj, name: str, default=None):
    try:
        value = getattr(obj, name)
    except Exception:
        return default
    return default if value is None else value


def connect():
    """(application, MAPI namespace). Starts classic Outlook in the background if it isn't running."""
    try:
        import pythoncom
        import win32com.client
    except ImportError as error:
        raise BridgeError("python", f"pywin32 isn't installed for this Python ({error}).")
    pythoncom.CoInitialize()
    try:
        app = win32com.client.Dispatch("Outlook.Application")
        return app, app.GetNamespace("MAPI")
    except Exception as error:
        raise BridgeError("outlook", f"Couldn't reach classic Outlook: {error}")


def outlook_running() -> bool:
    """Whether classic Outlook is already running (and so already in step with the mail server)."""
    try:
        import pythoncom
        import win32com.client
        pythoncom.CoInitialize()
        win32com.client.GetActiveObject("Outlook.Application")
        return True
    except Exception:
        return False


def wait_for_sync(folder, timeout: float = 45.0, settle: float = 15.0, quiet: float = 9.0, poll: float = 3.0,
                  sleep=time.sleep, clock=time.monotonic) -> float:
    """Outlook has only just started, so new mail may still be arriving from the server. Waits at least `settle`
    seconds, then until the folder's item count has been still for `quiet` seconds; never more than `timeout`.
    Returns the seconds waited."""
    start = clock()
    last = folder.Items.Count
    changed = start
    while True:
        now = clock()
        if now - start >= timeout or (now - start >= settle and now - changed >= quiet):
            return now - start
        sleep(poll)
        count = folder.Items.Count
        if count != last:
            last, changed = count, clock()


def read_json(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def write_json(path: str, data: dict) -> None:
    """Written whole or not at all, so the keeper never reads half a file."""
    temp = f"{path}.{os.getpid()}.tmp"
    with open(temp, "w", encoding="utf-8") as handle:
        json.dump(data, handle)
    os.replace(temp, path)


def try_lock(path: str | None = None):
    """The keeper's lock: the lock file, open with its first byte locked, or None when another process holds it.
    Windows releases the lock if the holder dies, so a crashed keeper never blocks the next one."""
    import msvcrt

    handle = open(path or KEEPER_LOCK, "a+b")
    try:
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        return handle
    except OSError:
        handle.close()
        return None


def unlock(handle) -> None:
    import msvcrt

    try:
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
    except OSError:
        pass
    finally:
        handle.close()


def keeper_running() -> bool:
    handle = try_lock()
    if handle is None:
        return True
    unlock(handle)
    return False


def start_keeper() -> None:
    """Starts outlook_keeper.py with no window, detached so that it outlives this bridge call, and with none of the
    bridge's pipes: the extension reads the bridge's answer until its pipes close."""
    here = os.path.dirname(os.path.abspath(__file__))
    windowless = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
    flags = (getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
             | getattr(subprocess, "CREATE_NO_WINDOW", 0))
    subprocess.Popen([windowless if os.path.isfile(windowless) else sys.executable, os.path.join(here, "outlook_keeper.py")],
                     cwd=here, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     close_fds=True, creationflags=flags)


def keep_open(seconds: float | None = None, clock=time.time, start=None, running=None) -> dict:
    """After a change in Outlook: pushes the keep time back and starts the keeper if none is running, so the change
    reaches the server. Never fails the change it follows; a problem is reported in the answer instead."""
    try:
        until = max(float(read_json(KEEP_FILE).get("until") or 0), clock() + (KEEP_SECONDS if seconds is None else seconds))
        write_json(KEEP_FILE, {"until": until})
        answer = {"until": mt.iso_utc(datetime.fromtimestamp(until, timezone.utc))}
        if keeper_running() if running is None else running:
            return {"keeper": "running", **answer}
        (start or start_keeper)()
        return {"keeper": "started", **answer}
    except Exception as error:
        return {"keeper": f"not started: {error}"}


def sender_of(item) -> dict:
    name = prop(item, "SenderName", "")
    address = ""
    if prop(item, "SenderEmailType", "") == "EX":
        address = accessor_get(item, PR_SENDER_SMTP, "")
        if not address:
            try:
                user = item.Sender.GetExchangeUser()
                address = user.PrimarySmtpAddress if user else ""
            except Exception:
                address = ""
    return {"name": name, "address": address or prop(item, "SenderEmailAddress", "")}


def recipients_of(item, kind: int, limit: int = 12) -> list[dict]:
    """kind 1 = To, 2 = CC."""
    found: list[dict] = []
    try:
        recipients = item.Recipients
        for i in range(1, recipients.Count + 1):
            r = recipients.Item(i)
            if prop(r, "Type", 0) != kind:
                continue
            found.append({"name": prop(r, "Name", ""), "address": accessor_get(r, PR_SMTP, "") or prop(r, "Address", "")})
            if len(found) >= limit:
                break
    except Exception:
        pass
    return found


def accessor_get(obj, name: str, default=None):
    """One MAPI property, or default when the item doesn't have it (Outlook raises for missing properties)."""
    try:
        value = obj.PropertyAccessor.GetProperty(name)
    except Exception:
        return default
    return default if value is None else value


def is_inline(attachment, ext: str) -> bool:
    """Signature logos and pasted pictures: hidden, or images referenced from the body."""
    if accessor_get(attachment, PR_HIDDEN, False):
        return True
    return ext in mt.IMAGES and bool(accessor_get(attachment, PR_CONTENT_ID, ""))


def read_attachments(item, req: dict) -> list[dict]:
    want_text = bool(req.get("attachmentText", True))
    max_chars = int(req.get("maxAttachmentChars", 12_000))
    max_count = int(req.get("maxAttachments", 8))
    found: list[dict] = []
    folder = None
    try:
        attachments = item.Attachments
        for i in range(1, attachments.Count + 1):
            attachment = attachments.Item(i)
            name = prop(attachment, "FileName", "") or prop(attachment, "DisplayName", "") or f"attachment-{i}"
            ext = os.path.splitext(name)[1].lower()
            if is_inline(attachment, ext):
                continue
            entry = {"name": name, "size": int(prop(attachment, "Size", 0)), "kind": mt.kind_of(ext), "text": None, "note": None}
            if len(found) >= max_count:
                entry["note"] = "not read: too many attachments"
            elif not want_text:
                entry["note"] = "not read: attachment text is switched off"
            elif ext not in mt.READABLE:
                entry["note"] = "not read: not a document type the bears can read"
            elif entry["size"] > 25_000_000:
                entry["note"] = "not read: larger than 25 MB"
            else:
                folder = folder or tempfile.mkdtemp(prefix="teddy-mail-")
                path = os.path.join(folder, f"{i}-{mt.safe_name(name, 'file')}")
                attachment.SaveAsFile(path)
                entry["text"], entry["note"] = mt.extract_text(path, ext, max_chars)
            found.append(entry)
    except Exception as error:
        found.append({"name": "(attachments)", "size": 0, "kind": "other", "text": None, "note": f"not read: {error}"})
    finally:
        if folder:
            shutil.rmtree(folder, ignore_errors=True)
    return found


def mail_to_json(item, req: dict, received: datetime | None, store_id: str) -> dict:
    latest, history = mt.split_thread(mt.clean_body(prop(item, "Body", "")))
    return {
        "entryId": prop(item, "EntryID", ""),
        "storeId": store_id,
        "conversationId": prop(item, "ConversationID", None),
        "receivedAt": mt.iso_utc(received),
        "from": sender_of(item),
        "to": recipients_of(item, 1),
        "cc": recipients_of(item, 2),
        "subject": prop(item, "Subject", ""),
        "body": mt.cap(latest, int(req.get("maxBodyChars", 15_000))),
        "history": mt.cap(history, int(req.get("maxHistoryChars", 3_000))),
        "importance": {0: "low", 2: "high"}.get(prop(item, "Importance", 1), "normal"),
        "unread": bool(prop(item, "UnRead", False)),
        "flagged": bool(prop(item, "IsMarkedAsTask", False)) or prop(item, "FlagStatus", 0) == 2,
        "categories": prop(item, "Categories", ""),
        "meeting": prop(item, "Class", 0) in OL_MEETING,
        "attachments": read_attachments(item, req),
    }


def fetch(req: dict) -> dict:
    """Inbox mail received at or after `since` (or in the last lookbackHours) that isn't in `knownEntryIds`.
    The oldest come first, at most `max` of them; `more` says newer ones are left for the next call, so a backlog
    is worked through in order and nothing is skipped. If this call had to start Outlook, it first gives Outlook
    time to bring in new mail from the server."""
    now = datetime.now(timezone.utc)
    since = mt.parse_iso(req.get("since")) or now - timedelta(hours=float(req.get("lookbackHours", 24)))
    maximum = max(1, min(200, int(req.get("max", 25))))
    known = set(req.get("knownEntryIds") or [])
    started = req.get("waitForSync", True) and not outlook_running()
    _, ns = connect()
    inbox = ns.GetDefaultFolder(INBOX)
    waited = wait_for_sync(inbox, timeout=float(req.get("syncSeconds", 45))) if started else 0.0
    store_id = prop(inbox, "StoreID", "")
    items = inbox.Items
    items.Sort("[ReceivedTime]", True)
    candidates: list[tuple] = []   # newest first
    item = items.GetFirst()
    scanned = 0
    while item is not None and scanned < SCAN_LIMIT:
        scanned += 1
        received = mt.com_time_to_utc(prop(item, "ReceivedTime", None))
        if received is not None and received < since:
            break
        kind = prop(item, "Class", 0)
        entry_id = prop(item, "EntryID", "")
        if (kind == OL_MAIL or kind in OL_MEETING) and entry_id and entry_id not in known:
            candidates.append((item, received))
        item = items.GetNext()
    oldest = candidates[-maximum:]
    return {
        "messages": [mail_to_json(it, req, received, store_id) for it, received in reversed(oldest)],
        "more": len(candidates) > maximum,
        "checkedAt": mt.iso_utc(now),
        "waitedForSync": round(waited, 1),
        "inbox": {"count": items.Count, "unread": prop(inbox, "UnReadItemCount", 0)},
    }


def get_item(ns, ref: dict):
    entry_id = str(ref.get("entryId") or "")
    if not entry_id:
        raise BridgeError("input", "No email given (entryId is missing).")
    try:
        store_id = ref.get("storeId")
        return ns.GetItemFromID(entry_id, store_id) if store_id else ns.GetItemFromID(entry_id)
    except Exception:
        raise BridgeError("gone", "That email isn't in the mailbox any more (moved or deleted).")


def paragraphs_html(text: str) -> str:
    blocks = [b for b in re.split(r"\n\s*\n", text.strip()) if b.strip()]
    inner = "".join(f"<p>{html.escape(b).replace(chr(10), '<br>')}</p>" for b in blocks)
    return f'<div style="font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt">{inner}</div>'


def put_on_top(draft, text: str) -> None:
    """Puts the reply text above the quoted thread, keeping the thread's formatting."""
    if prop(draft, "BodyFormat", 1) == 2:
        markup = prop(draft, "HTMLBody", "")
        body_tag = re.search(r"<body[^>]*>", markup, re.I)
        block = paragraphs_html(text)
        draft.HTMLBody = markup[: body_tag.end()] + block + markup[body_tag.end():] if body_tag else block + markup
    else:
        draft.Body = text.strip() + "\r\n\r\n" + prop(draft, "Body", "")


def drop_category(item, name: str = CATEGORY) -> None:
    """Drafts carry no "Teddy Office" category. Outlook can send categories with an email (a Keywords header) and the
    recipient's Outlook can show them, so a client could see the tag (10 Nov 2026). Only the office's own is removed."""
    current = [c.strip() for c in prop(item, "Categories", "").split(",") if c.strip()]
    if name in current:
        item.Categories = ", ".join(c for c in current if c != name)


def draft(req: dict) -> dict:
    """Saves a reply to an email in Drafts. Saved, never sent: you check it and press Send."""
    text = str(req.get("body") or "").strip()
    if not text:
        raise BridgeError("input", "A draft needs some text.")
    reply_to = req.get("replyTo")
    if not isinstance(reply_to, dict):
        raise BridgeError("input", "Say which email to reply to (replyTo).")
    _, ns = connect()
    original = get_item(ns, reply_to)
    message = original.ReplyAll() if req.get("replyAll") else original.Reply()
    put_on_top(message, text)
    drop_category(message)
    message.Save()
    return {"draftId": prop(message, "EntryID", ""), "subject": prop(message, "Subject", ""), "to": prop(message, "To", ""),
            "upload": keep_open()}


def newest_match(folder: str, pattern: str) -> tuple[str, datetime] | None:
    """The newest file in `folder` (not below it) whose name matches the * and ? pattern."""
    import fnmatch

    best = None
    try:
        with os.scandir(folder) as entries:
            for entry in entries:
                if entry.is_file(follow_symlinks=False) and fnmatch.fnmatch(entry.name.lower(), pattern.lower()):
                    changed = entry.stat(follow_symlinks=False).st_mtime
                    if best is None or changed > best[1]:
                        best = (entry.path, changed)
    except OSError as error:
        raise BridgeError("input", f"Can't read {folder}: {error.strerror or error}")
    return (best[0], datetime.fromtimestamp(best[1])) if best else None


def last_sent_like(ns, pattern: re.Pattern, days: int):
    """The newest email in Sent Items (back `days` days) whose subject matches."""
    since = datetime.now() - timedelta(days=days)
    items = ns.GetDefaultFolder(SENT).Items
    items.Sort("[SentOn]", True)
    for count, item in enumerate(items):
        if count >= SCAN_LIMIT:
            break
        when = prop(item, "SentOn")
        try:
            when = datetime(when.year, when.month, when.day, when.hour, when.minute)
        except (AttributeError, TypeError, ValueError):
            continue
        if when < since:
            break
        if prop(item, "Class", 0) == OL_MAIL and pattern.search(str(prop(item, "Subject", ""))):
            return item, when
    return None


def existing_draft(ns, subject: str):
    """An unsent email in Drafts with exactly this subject (saved by hand, or by an earlier try that timed out)."""
    wanted = " ".join(subject.split()).lower()
    for count, item in enumerate(ns.GetDefaultFolder(DRAFTS).Items):
        if count >= SCAN_LIMIT:
            break
        if prop(item, "Class", 0) == OL_MAIL and not prop(item, "Sent", False) and " ".join(str(prop(item, "Subject", "")).split()).lower() == wanted:
            return item
    return None


def attachment_names(item) -> list[str]:
    names = []
    try:
        attachments = item.Attachments
        for i in range(1, attachments.Count + 1):
            names.append(str(prop(attachments.Item(i), "FileName", "")))
    except Exception:
        pass
    return [n for n in names if n]


def compose(req: dict) -> dict:
    """A new email saved in Drafts for a routine send, never sent: the recipients copied from the last sent email
    like it (so nobody's address is typed in), the subject and text given, and the newest file matching each
    attachment pattern (refused when that file is older than `since`). You check it and press Send. When Drafts
    already has an unsent email with the same subject, that one is returned ("existing") and no second copy is saved."""
    text = str(req.get("body") or "").strip()
    subject = str(req.get("subject") or "").strip()
    like = str(req.get("likeLast") or "").strip()
    if not text or not subject or not like:
        raise BridgeError("input", "A routine draft needs a subject, the text, and likeLast (which earlier email to copy the recipients from).")
    try:
        pattern = re.compile(like, re.I)
    except re.error as error:
        raise BridgeError("input", f"likeLast isn't a valid pattern: {error}")
    app, ns = connect()
    ready = existing_draft(ns, subject)
    if ready is not None:
        return {"draftId": prop(ready, "EntryID", ""), "subject": prop(ready, "Subject", ""), "to": prop(ready, "To", ""),
                "cc": prop(ready, "CC", ""), "attachments": attachment_names(ready), "existing": True}
    files: list[str] = []
    for spec in req.get("attach") or []:
        if not isinstance(spec, dict):
            continue
        folder, wanted = str(spec.get("folder") or ""), str(spec.get("pattern") or "")
        found = newest_match(folder, wanted)
        if found is None:
            raise BridgeError("missing", f"There's no file matching {wanted} in {folder} yet.")
        since = str(spec.get("since") or "")[:19]
        if since and found[1].strftime("%Y-%m-%dT%H:%M:%S") < since:
            raise BridgeError("missing", f"The newest {os.path.basename(found[0])} is from {found[1]:%a %d %b %H:%M}: this period's isn't there yet.")
        files.append(found[0])
    last = last_sent_like(ns, pattern, max(7, min(400, int(req.get("lookbackDays") or 120))))
    if last is None:
        raise BridgeError("missing", "No sent email matches likeLast, so there's nobody to copy the recipients from.")
    previous, sent_on = last
    message = app.CreateItem(0)
    for kind in (1, 2):
        for person in recipients_of(previous, kind, limit=40):
            if person["address"]:
                recipient = message.Recipients.Add(person["address"])
                recipient.Type = kind
    message.Recipients.ResolveAll()
    message.Subject = subject
    message.HTMLBody = paragraphs_html(text)
    for path in files:
        message.Attachments.Add(path)
    message.Save()
    return {
        "draftId": prop(message, "EntryID", ""),
        "subject": prop(message, "Subject", ""),
        "to": prop(message, "To", ""),
        "cc": prop(message, "CC", ""),
        "attachments": [os.path.basename(p) for p in files],
        "copiedFrom": {"subject": str(prop(previous, "Subject", ""))[:160], "sentOn": sent_on.strftime("%Y-%m-%dT%H:%M")},
        "upload": keep_open(),
    }


def folder_path(folder, root_id: str) -> str:
    names = []
    while folder is not None and prop(folder, "EntryID", "") != root_id:
        names.append(prop(folder, "Name", ""))
        folder = prop(folder, "Parent", None)
    return "/".join(reversed(names))


def blocked_ids(ns) -> set[str]:
    found = set()
    for number in BLOCKED_FOLDERS:
        try:
            found.add(ns.GetDefaultFolder(number).EntryID)
        except Exception:
            pass
    return found


def under_blocked(folder, blocked: set[str]) -> bool:
    """True for Deleted Items, Junk, Sent, Outbox and Drafts, and anything inside them."""
    while folder is not None:
        if prop(folder, "EntryID", "") in blocked:
            return True
        folder = prop(folder, "Parent", None)
    return False


def resolve_folder(ns, path: str):
    parts = [p for p in re.split(r"[\\/]", path or "") if p.strip()]
    if not parts:
        raise BridgeError("input", "Say which folder, for example \"Inbox/Clients\".")
    folder = ns.GetDefaultFolder(INBOX).Parent
    for name in parts:
        children = folder.Folders
        match = None
        for i in range(1, children.Count + 1):
            child = children.Item(i)
            if prop(child, "Name", "").strip().lower() == name.strip().lower():
                match = child
                break
        if match is None:
            raise BridgeError("input", f'There\'s no folder "{path}". Use one from list_mail_folders.')
        folder = match
    if under_blocked(folder, blocked_ids(ns)) or prop(folder, "DefaultItemType", 0) != 0:
        raise BridgeError("input", f'"{path}" isn\'t a folder Pito may file into (nothing in Deleted Items, Junk, Sent, Outbox or Drafts).')
    return folder


def com_text(error: Exception) -> str:
    """Outlook's own words from a COM error (for example "Draft items cannot be marked.")."""
    try:
        detail = error.excepinfo[2]   # pywintypes.com_error: (hresult, text, (wcode, source, description, ...), arg)
    except (AttributeError, IndexError, TypeError):
        detail = None
    if not detail and getattr(error, "args", None) and len(error.args) > 2 and isinstance(error.args[2], tuple):
        detail = error.args[2][2]
    return str(detail or error)


def tidy(req: dict) -> dict:
    action = str(req.get("action") or "")
    if action not in ("markRead", "markUnread", "flag", "unflag", "move"):
        raise BridgeError("input", f'Unknown tidy action "{action}": use markRead, markUnread, flag, unflag or move.')
    _, ns = connect()
    item = get_item(ns, req)
    target = resolve_folder(ns, str(req.get("folder") or "")) if action == "move" else None
    result: dict = {}
    try:
        if action == "markRead":
            item.UnRead = False
            item.Save()
        elif action == "markUnread":
            item.UnRead = True
            item.Save()
        elif action == "flag":
            item.MarkAsTask(OL_MARK_NO_DATE)
            item.Save()
        elif action == "unflag":
            item.ClearTaskFlag()
            item.Save()
        else:
            moved = item.Move(target)
            root_id = prop(ns.GetDefaultFolder(INBOX).Parent, "EntryID", "")
            result = {"entryId": prop(moved, "EntryID", ""), "storeId": prop(target, "StoreID", ""), "folder": folder_path(target, root_id)}
    except Exception as error:   # Outlook refused (pywintypes.com_error): say why in its words
        raise BridgeError("outlook", f"Outlook said no: {com_text(error)}")
    return {**(result or {"entryId": prop(item, "EntryID", "")}), "upload": keep_open()}


def folders(req: dict) -> dict:
    _, ns = connect()
    root = ns.GetDefaultFolder(INBOX).Parent
    root_id = prop(root, "EntryID", "")
    skip = blocked_ids(ns)
    found: list[str] = []
    max_depth = int(req.get("depth", 3))

    def walk(folder, depth: int) -> None:
        children = folder.Folders
        for i in range(1, children.Count + 1):
            if len(found) >= 300:
                return
            child = children.Item(i)
            if prop(child, "EntryID", "") in skip or prop(child, "DefaultItemType", 0) != 0:
                continue
            name = prop(child, "Name", "")
            if name in ("Sync Issues", "Conversation History", "RSS Feeds", "RSS Subscriptions", "Outbox"):
                continue
            found.append(folder_path(child, root_id))
            if depth < max_depth:
                walk(child, depth + 1)

    walk(root, 1)
    return {"folders": found}


def check() -> dict:
    _, ns = connect()
    inbox = ns.GetDefaultFolder(INBOX)
    return {"accounts": ns.Accounts.Count, "inbox": inbox.Items.Count, "unread": prop(inbox, "UnReadItemCount", 0),
            "drafts": ns.GetDefaultFolder(DRAFTS).Items.Count}
