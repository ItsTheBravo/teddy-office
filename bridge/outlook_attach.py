"""Puts the files a bear made on the reply draft the office saved for them, once the owner has OK'd the work. Only an
unsent draft in Drafts is changed, and nothing is sent: he checks the draft and presses Send himself.
"""
from __future__ import annotations

import os

import outlook_mail as om
from outlook_mail import BridgeError, prop

ALLOWED = {".xlsx", ".xlsm", ".csv", ".pdf", ".pptx", ".docx"}
MAX_BYTES = 20 * 1024 * 1024


def attach(req: dict) -> dict:
    draft_id = str(req.get("draftId") or "").strip()
    files = [str(f) for f in (req.get("files") or []) if str(f).strip()]
    if not draft_id or not files:
        raise BridgeError("input", "Say which draft (draftId) and which files.")
    for f in files:
        name = os.path.basename(f)
        if os.path.splitext(f)[1].lower() not in ALLOWED:
            raise BridgeError("input", f"{name}: only Excel, CSV, PDF, PowerPoint and Word files are attached.")
        if not os.path.isfile(f):
            raise BridgeError("input", f"There's no file {f}.")
        if os.path.getsize(f) > MAX_BYTES:
            raise BridgeError("input", f"{name} is over 20 MB, too big to attach.")
    _, ns = om.connect()
    try:
        item = ns.GetItemFromID(draft_id)
    except Exception:
        raise BridgeError("gone", "The draft isn't in the mailbox any more (sent or deleted).")
    drafts = ns.GetDefaultFolder(om.DRAFTS)
    if prop(prop(item, "Parent", None), "EntryID", "") != prop(drafts, "EntryID", "") or prop(item, "Sent", False):
        raise BridgeError("gone", "The draft isn't an unsent draft in Drafts any more.")
    attachments = item.Attachments
    have = {str(prop(attachments.Item(i), "FileName", "")).lower() for i in range(1, attachments.Count + 1)}
    added = []
    for f in files:
        name = os.path.basename(f)
        if name.lower() not in have:
            attachments.Add(f)
            added.append(name)
    item.Save()
    keep = getattr(om, "keep_open", None)
    return {"draftId": prop(item, "EntryID", "") or draft_id, "attached": added, "upload": keep() if callable(keep) else None}
