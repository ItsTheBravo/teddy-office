"""Saves a workbook someone emailed the owner as a file inside the office, so a bear can read all of it as a table
(read_table) instead of the preview taken when the email was fetched; and files a routine data drop (a weekly EPOS
file, say) where the owner keeps it, as the BAU register says. Read-only on the mailbox: nothing in Outlook is
changed, sent, moved or deleted. Files are written only inside the office's own folder, or into the register's
folders for a data drop, never over another file.
"""
from __future__ import annotations

import os
from datetime import timedelta

import bau
import mailtext as mt
import outlook_mail as om
from outlook_mail import BridgeError, prop

TABLES = {".xlsx", ".xlsm", ".csv"}
MAX_BYTES = 30 * 1024 * 1024
# A data drop can be a big export; this only stops something absurd.
MAX_DROP_BYTES = 300 * 1024 * 1024
UNSAFE = '\\/:*?"<>|'
# Finding an email that was moved since the office fetched it: the same received time (to a few seconds) and subject.
SAME_TIME = timedelta(seconds=5)
SEARCH_SECONDS = 20.0


def _inside(root: str, path: str) -> bool:
    root, path = os.path.realpath(root), os.path.realpath(path)
    try:
        return os.path.commonpath([root, path]) == root
    except ValueError:
        return False


def _topic(subject) -> str:
    return " ".join(bau.PREFIX.sub("", str(subject or "")).split()).lower()


def _moved(ns, req: dict):
    """The email by its received time and subject, in the Inbox, its subfolders or Archive, when the id the office has
    is stale: it was moved (filed) since the office fetched it, by the owner or a rule. None if it isn't found."""
    received = mt.parse_iso(req.get("receivedAt"))
    wanted = _topic(req.get("subject"))
    if not received:
        return None
    at = received.astimezone().replace(tzinfo=None)
    for folder in bau.mail_folders(ns):
        cols, rows = bau.table_rows(folder, ["EntryID", "ReceivedTime", "Subject"], "ReceivedTime", at - SAME_TIME, SEARCH_SECONDS)
        for values in rows:
            row = dict(zip(cols, values))
            when = bau.local(row.get("ReceivedTime"))
            if when and abs(when - at) <= SAME_TIME and (not wanted or _topic(row.get("Subject")) == wanted):
                try:
                    return ns.GetItemFromID(str(row.get("EntryID")))
                except Exception:
                    continue
    return None


def _email(req: dict):
    """The email by its id, or (when the id is stale) by its received time and subject."""
    entry_id = str(req.get("entryId") or "").strip()
    store_id = str(req.get("storeId") or "").strip()
    _, ns = om.connect()
    try:
        item = ns.GetItemFromID(entry_id, store_id) if store_id else ns.GetItemFromID(entry_id)
    except Exception:
        item = _moved(ns, req)
    if item is None:
        raise BridgeError("gone", "The email isn't in the mailbox any more (moved or deleted).")
    return item


def _safe_name(name: str) -> str:
    return "".join(" " if c in UNSAFE or ord(c) < 32 else c for c in name).strip()


def file_attachments(req: dict) -> dict:
    """{entryId, storeId, files: [{name, folder}], receivedAt?, subject?} -> {files: [{name, folder, path, saved, why}],
    entryId}. A routine data drop: each named attachment saved into its folder, where the owner keeps it. Never over
    another file (one already there is left as it is: saved false, why "already there"). A folder that isn't there is
    made only when the folder above it is (VMS beside the weekly files, say), so a mistyped path can't make a tree."""
    entry_id = str(req.get("entryId") or "").strip()
    wanted = [f for f in (req.get("files") or []) if isinstance(f, dict) and str(f.get("name") or "").strip() and str(f.get("folder") or "").strip()]
    if not entry_id or not wanted:
        raise BridgeError("input", "Say which email (entryId) and which attachments go into which folders (files: name and folder).")
    for f in wanted:
        if not os.path.isabs(str(f["folder"])):
            raise BridgeError("input", f"{f['folder']}: give the whole path of the folder.")
    item = _email(req)
    attachments = item.Attachments
    by_name: dict[str, object] = {}
    for i in range(1, attachments.Count + 1):
        att = attachments.Item(i)
        by_name.setdefault(str(prop(att, "FileName", "") or "").lower(), att)
    out = []
    for f in wanted:
        name, folder = str(f["name"]).strip(), os.path.normpath(str(f["folder"]).strip())
        safe = _safe_name(name)
        path = os.path.join(folder, safe) if safe else ""
        result = {"name": name, "folder": folder, "path": path, "saved": False, "why": ""}
        att = by_name.get(name.lower())
        if att is None or not safe:
            result["why"] = "no such attachment"
        elif int(prop(att, "Size", 0) or 0) > MAX_DROP_BYTES:
            result["why"] = "over 300 MB"
        elif not os.path.isdir(folder) and not os.path.isdir(os.path.dirname(folder)):
            result["why"] = "the folder isn't there"
        elif os.path.exists(path):
            result["why"] = "already there"
        else:
            os.makedirs(folder, exist_ok=True)
            att.SaveAsFile(path)
            result["saved"] = os.path.isfile(path)
            result["why"] = "" if result["saved"] else "Outlook didn't save it"
        out.append(result)
    return {"files": out, "entryId": str(prop(item, "EntryID", "") or entry_id)}


def save_attachments(req: dict) -> dict:
    """{entryId, storeId, names, folder, officeRoot, receivedAt?, subject?} -> {files: [{name, path, size}], missing:
    [names], entryId}. Each named attachment (Excel or CSV) is saved once in folder; one already there is reused. When
    the id is stale (the email was moved since), it's found by its received time and subject, and its id now returned."""
    entry_id = str(req.get("entryId") or "").strip()
    store_id = str(req.get("storeId") or "").strip()
    names = [str(n) for n in (req.get("names") or []) if str(n).strip()]
    folder = str(req.get("folder") or "").strip()
    office = str(req.get("officeRoot") or "").strip()
    if not entry_id or not names or not folder or not office:
        raise BridgeError("input", "Say which email (entryId), which attachments (names), where to save them (folder) and the office's folder (officeRoot).")
    if not _inside(office, folder):
        raise BridgeError("input", "Attachments are saved only inside the office's own folder.")
    for name in names:
        if os.path.splitext(name)[1].lower() not in TABLES:
            raise BridgeError("input", f"{name}: only Excel workbooks (.xlsx, .xlsm) and CSV files are saved for reading.")
    _, ns = om.connect()
    try:
        item = ns.GetItemFromID(entry_id, store_id) if store_id else ns.GetItemFromID(entry_id)
    except Exception:
        item = _moved(ns, req)
    if item is None:
        raise BridgeError("gone", "The email isn't in the mailbox any more (moved or deleted).")
    attachments = item.Attachments
    by_name: dict[str, object] = {}
    for i in range(1, attachments.Count + 1):
        att = attachments.Item(i)
        by_name.setdefault(str(prop(att, "FileName", "") or "").lower(), att)
    os.makedirs(folder, exist_ok=True)
    files, missing = [], []
    for name in names:
        att = by_name.get(name.lower())
        if att is None:
            missing.append(name)
            continue
        size = int(prop(att, "Size", 0) or 0)
        if size > MAX_BYTES:
            raise BridgeError("input", f"{name} is over 30 MB, too big to read here.")
        safe = "".join(" " if c in UNSAFE or ord(c) < 32 else c for c in name).strip() or "attachment.xlsx"
        path = os.path.join(folder, safe)
        if not _inside(office, path):
            raise BridgeError("input", "Attachments are saved only inside the office's own folder.")
        if not os.path.isfile(path):
            att.SaveAsFile(path)
        files.append({"name": name, "path": path, "size": os.path.getsize(path) if os.path.isfile(path) else size})
    return {"files": files, "missing": missing, "entryId": str(prop(item, "EntryID", "") or entry_id)}
