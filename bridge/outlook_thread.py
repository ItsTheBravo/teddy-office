"""What has happened in an email's thread since it arrived, so Pito doesn't hand out work that's already done:
the owner's own replies and forwards (Sent Items) and anyone else's later messages (the Inbox, its folders and
Archive); and what's still sitting in the Inbox itself, for Sort My Inbox. It only reads, except clear_draft, which
moves a reply draft the office saved, still unsent, to Deleted Items (where it can be got back) once the owner has
answered the thread himself.
"""
from __future__ import annotations

import re
import time
from datetime import datetime, timedelta, timezone

import bau
import mailtext as mt
import outlook_mail as om
from outlook_mail import BridgeError, prop

MAX_EMAILS = 40
MAX_PER_EMAIL = 5
MAX_TO_SENDER = 3
PREVIEW_CHARS = 400
LOOKBACK_DAYS = 60
SCAN_SECONDS = 20.0
# The email itself (or a copy of it filed elsewhere, under another EntryID) has the same time to the second.
ITSELF = timedelta(seconds=2)
INLINE_IMAGE = re.compile(r"^image\d*\.(png|jpe?g|gif|bmp)$", re.I)


def topic(subject: str) -> str:
    """The subject without RE:, FW: and [External] prefixes, in lower case: what the thread is about."""
    return " ".join(bau.PREFIX.sub("", str(subject or "")).split()).lower()


def local_naive(moment: datetime) -> datetime:
    """An aware time as the local wall-clock time Outlook's tables hold."""
    return moment.astimezone().replace(tzinfo=None)


def attachment_names(item) -> list[str]:
    names = []
    try:
        attachments = item.Attachments
        for i in range(1, attachments.Count + 1):
            attachment = attachments.Item(i)
            name = str(prop(attachment, "FileName", "") or prop(attachment, "DisplayName", "") or "")
            ext = ("." + name.rsplit(".", 1)[-1].lower()) if "." in name else ""
            if not name or INLINE_IMAGE.match(name) or om.is_inline(attachment, ext):
                continue
            names.append(name)
    except Exception:
        pass
    return names[:8]


def preview(item) -> str:
    latest, _ = mt.split_thread(mt.clean_body(prop(item, "Body", "")))
    text = " ".join(str(latest or "").split())
    return text if len(text) <= PREVIEW_CHARS else text[: PREVIEW_CHARS - 1].rstrip() + "…"


def detail(ns, row: dict, when_column: str, conversation: str | None, sent: bool) -> dict | None:
    """One message in the thread, read in full; None when it turns out to be another conversation."""
    try:
        item = ns.GetItemFromID(str(row.get("EntryID") or ""))
    except Exception:
        return None
    other = prop(item, "ConversationID", None)
    if conversation and other and str(other) != str(conversation):
        return None
    when = mt.com_time_to_utc(prop(item, "SentOn" if sent else "ReceivedTime", None) or row.get(when_column))
    found = {"at": mt.iso_utc(when), "subject": str(prop(item, "Subject", "") or ""), "preview": preview(item), "attachments": attachment_names(item)}
    if sent:
        found["to"] = str(prop(item, "To", "") or row.get("To") or "")
    else:
        found["from"] = om.sender_of(item)
    return found


def thread(req: dict) -> dict:
    """For each email ({id, entryId, entryIds, conversationId, subject, receivedAt, from}), oldest first:
    replies: what the owner sent in its thread after it arrived; later: anyone else's later messages in the thread;
    toSender: other emails he has sent its sender since (a reply in another thread). At most a few of each."""
    emails = []
    for e in (req.get("emails") or [])[:MAX_EMAILS]:
        received = mt.parse_iso(e.get("receivedAt")) if isinstance(e, dict) else None
        if isinstance(e, dict) and e.get("id") and received:
            sender = e.get("from") if isinstance(e.get("from"), dict) else {}
            emails.append({**e, "_topic": topic(e.get("subject")), "_after": local_naive(received),
                           "_skip": {str(x) for x in [e.get("entryId"), *(e.get("entryIds") or [])] if x},
                           "_sender": [s.lower() for s in (str(sender.get("address") or ""), str(sender.get("name") or "")) if len(s) > 2]})
    checked = mt.iso_utc(datetime.now(timezone.utc))
    if not emails:
        return {"threads": {}, "checkedAt": checked}
    since = max(min(e["_after"] for e in emails), datetime.now() - timedelta(days=LOOKBACK_DAYS))
    _, ns = om.connect()
    sent_cols, sent_rows = bau.table_rows(ns.GetDefaultFolder(om.SENT), ["Subject", "SentOn", "To", "EntryID", "MessageClass"], "SentOn", since, SCAN_SECONDS)
    sent = [dict(zip(sent_cols, r)) for r in sent_rows]
    received = []
    deadline = time.monotonic() + SCAN_SECONDS
    for folder in bau.mail_folders(ns):
        left = deadline - time.monotonic()
        if left <= 0:
            break
        cols, rows = bau.table_rows(folder, ["Subject", "ReceivedTime", "SenderName", "EntryID", "MessageClass"], "ReceivedTime", since, left)
        received += [dict(zip(cols, r)) for r in rows]

    def after(rows: list[dict], column: str, e: dict, gap: timedelta, test) -> list[dict]:
        hits = []
        for r in rows:
            when = bau.local(r.get(column))
            if (when and when > e["_after"] + gap and str(r.get("EntryID") or "") not in e["_skip"]
                    and str(r.get("MessageClass") or "IPM.Note").startswith("IPM.Note") and test(r)):
                hits.append((when, r))
        return [r for _, r in sorted(hits, key=lambda h: h[0])]

    threads = {}
    for e in emails:
        same = (lambda r, t=e["_topic"]: bool(t) and topic(r.get("Subject")) == t)
        conversation = e.get("conversationId")
        replies = [d for d in (detail(ns, r, "SentOn", conversation, True) for r in after(sent, "SentOn", e, timedelta(0), same)) if d][:MAX_PER_EMAIL]
        later = [d for d in (detail(ns, r, "ReceivedTime", conversation, False) for r in after(received, "ReceivedTime", e, ITSELF, same)) if d][:MAX_PER_EMAIL]
        to_them = (lambda r, s=e["_sender"]: not same(r) and any(x in str(r.get("To") or "").lower() for x in s))
        to_sender = [d for d in (detail(ns, r, "SentOn", None, True) for r in after(sent, "SentOn", e, timedelta(0), to_them)) if d][:MAX_TO_SENDER]
        threads[e["id"]] = {"replies": replies, "later": later, "toSender": to_sender}
    return {"threads": threads, "checkedAt": checked}


def clear_draft(req: dict) -> dict:
    """Moves a reply draft the office saved to Deleted Items, only while it's still an unsent draft in Drafts."""
    draft_id = str(req.get("draftId") or "").strip()
    if not draft_id:
        raise BridgeError("input", "Say which draft to clear (draftId).")
    _, ns = om.connect()
    try:
        item = ns.GetItemFromID(draft_id)
    except Exception:
        return {"cleared": False, "reason": "it isn't in the mailbox any more (sent, or already deleted)"}
    drafts = ns.GetDefaultFolder(om.DRAFTS)
    parent = prop(prop(item, "Parent", None), "EntryID", "")
    if not parent or parent != prop(drafts, "EntryID", "") or prop(item, "Sent", False):
        return {"cleared": False, "reason": "it isn't an unsent draft in Drafts any more"}
    subject = str(prop(item, "Subject", "") or "")
    item.Move(ns.GetDefaultFolder(om.DELETED))
    keep = getattr(om, "keep_open", None)
    return {"cleared": True, "subject": subject, "upload": keep() if callable(keep) else None}


INBOX_MAX = 500
INBOX_DAYS = 400


def inbox(req: dict) -> dict:
    """The emails sitting in the Inbox itself (not its folders), newest first, for Sort My Inbox. It only reads."""
    try:
        limit = max(1, min(int(req.get("max") or 300), INBOX_MAX))
    except (TypeError, ValueError):
        limit = 300
    _, ns = om.connect()
    folder = ns.GetDefaultFolder(om.INBOX)
    cols, rows = bau.table_rows(folder, ["EntryID", "ReceivedTime", "Subject", "SenderName", "MessageClass"], "ReceivedTime",
                                datetime.now() - timedelta(days=INBOX_DAYS), SCAN_SECONDS)
    emails = []
    for values in rows:
        row = dict(zip(cols, values))
        if not str(row.get("MessageClass") or "IPM.Note").startswith(("IPM.Note", "IPM.Schedule")):
            continue
        entry_id = str(row.get("EntryID") or "")
        try:
            # On an Exchange mailbox the table gives short-term ids; the office keeps the item's own (long-term) one.
            entry_id = str(ns.GetItemFromID(entry_id).EntryID or entry_id)
        except Exception:
            pass
        when = bau.local(row.get("ReceivedTime"))
        emails.append({
            "entryId": entry_id,
            "receivedAt": mt.iso_utc(when) if when else None,
            "subject": str(row.get("Subject") or ""),
            "from": str(row.get("SenderName") or ""),
        })
        if len(emails) >= limit:
            break
    items = prop(folder, "Items", None)
    return {"emails": emails, "count": items.Count if items is not None else len(emails)}
