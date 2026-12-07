"""The summary email: the only thing Teddy Office sends, and only ever to the owner himself.

mail.notify sends an HTML email from the mailbox to the mailbox's own address. To is that one address, nobody is
copied, and a request that names any recipient is refused before Outlook is touched. Everything else in the bridge
only reads, saves drafts or files mail (outlook_mail.py has no code that sends), and test_notify.py checks that this
is the only file with a Send call.

A retry names the earlier tries the office gave up on (the PC slept mid-send, or Outlook was slow). If one of them is
in Sent Items or the Outbox, it went after all, and nothing is sent twice.
"""
from __future__ import annotations

import time
from datetime import datetime, timedelta

import mailtext as mt
import outlook_mail as om
from outlook_mail import BridgeError, prop

TO = 1
OUTBOX_WAIT_SECONDS = 90.0
POLL_SECONDS = 3.0
MAX_HTML_CHARS = 400_000
# Earlier tries are looked for from a little before the first one, in case Outlook's clock and the office's differ.
CHECK_MARGIN = timedelta(minutes=10)
CHECK_LIMIT = 300
MAX_EARLIER = 20
# Any of these in a request means someone tried to choose who it goes to: refused.
RECIPIENT_KEYS = ("to", "cc", "bcc", "recipients", "recipient", "address", "replyTo", "replyRecipients")


def own_address(ns) -> str:
    """The mailbox's own SMTP address: the Exchange user's, or the first account's."""
    try:
        user = ns.CurrentUser.AddressEntry.GetExchangeUser()
        address = str(prop(user, "PrimarySmtpAddress", "") or "").strip() if user else ""
        if address:
            return address
    except Exception:
        pass
    try:
        address = str(prop(ns.Accounts.Item(1), "SmtpAddress", "") or "").strip()
        if address:
            return address
    except Exception:
        pass
    raise BridgeError("outlook", "Couldn't find your own email address in Outlook, so the summary wasn't sent.")


def own_ids(ns, me: str) -> set[str]:
    """Every way Outlook may write the mailbox's own address: SMTP, and the Exchange (X500) address."""
    ids = {me.lower()}
    try:
        ids.add(str(prop(ns.CurrentUser, "Address", "") or "").strip().lower())
    except Exception:
        pass
    return {i for i in ids if i}


def recipient_ids(recipient) -> set[str]:
    ids = {str(om.accessor_get(recipient, om.PR_SMTP, "") or "").strip(), str(prop(recipient, "Address", "") or "").strip()}
    try:
        user = recipient.AddressEntry.GetExchangeUser()
        ids.add(str(prop(user, "PrimarySmtpAddress", "") or "").strip() if user else "")
    except Exception:
        pass
    return {i.lower() for i in ids if i}


def only_me(message, mine: set[str]) -> None:
    """Refuses to go on unless the email has exactly one recipient, on the To line, and it's the mailbox itself."""
    recipients = message.Recipients
    if prop(recipients, "Count", 0) != 1:
        raise BridgeError("input", "The summary must have exactly one recipient (you); it wasn't sent.")
    r = recipients.Item(1)
    if prop(r, "Type", TO) != TO or not (recipient_ids(r) & mine):
        raise BridgeError("input", "The summary's only recipient isn't your own address; it wasn't sent.")
    if str(prop(message, "CC", "") or "").strip() or str(prop(message, "BCC", "") or "").strip():
        raise BridgeError("input", "The summary can't copy anyone in; it wasn't sent.")


def clean_subject(value) -> str:
    return " ".join(str(value or "").split())[:250]


def already_sent(ns, subjects, since) -> dict | None:
    """An earlier try's summary that went after all: in Sent Items since `since`, or waiting in the Outbox to go."""
    wanted = {clean_subject(s).lower() for s in subjects} - {""}
    for number, field, where in ((om.OUTBOX, "CreationTime", "outbox"), (om.SENT, "SentOn", "sent")):
        items = ns.GetDefaultFolder(number).Items
        items.Sort(f"[{field}]", True)
        for count, item in enumerate(items):
            if count >= CHECK_LIMIT:
                break
            when = mt.com_time_to_utc(prop(item, field))
            if when is None:
                continue
            if when < since:
                break
            subject = clean_subject(prop(item, "Subject", ""))
            if subject.lower() in wanted:
                return {"subject": subject, "sentAt": mt.iso_utc(when) if where == "sent" else None, "where": where}
    return None


def in_outbox(ns, subject: str) -> bool:
    try:
        for count, item in enumerate(ns.GetDefaultFolder(om.OUTBOX).Items):
            if count >= 200:
                break
            if str(prop(item, "Subject", "")) == subject:
                return True
    except Exception:
        return False
    return False


def wait_for_outbox(ns, subject: str, timeout: float = OUTBOX_WAIT_SECONDS, poll: float = POLL_SECONDS,
                    sleep=time.sleep, clock=time.monotonic) -> tuple[float, str]:
    """Waits until the email has left the Outbox (Outlook has handed it to the server), up to `timeout` seconds."""
    start = clock()
    while in_outbox(ns, subject):
        if clock() - start >= timeout:
            return round(clock() - start, 1), "still in the Outbox: it goes when Outlook connects"
        sleep(poll)
    return round(clock() - start, 1), "empty"


def notify(req: dict, sleep=time.sleep, clock=time.monotonic) -> dict:
    """Sends {subject, html} to the mailbox's own address, and nobody else. Returns where it went and the Outbox.

    With earlier: {since, subjects} (the tries the office isn't sure about), it first looks for those in Sent Items
    and the Outbox, and if one is there it returns {already: true, subject, sentAt, where} without sending."""
    named = [k for k in RECIPIENT_KEYS if k in req]
    if named:
        raise BridgeError("input", f"mail.notify only ever sends to your own address; it doesn't take {', '.join(named)}.")
    subject = clean_subject(req.get("subject"))
    body = str(req.get("html") or "")
    if not subject or not body.strip():
        raise BridgeError("input", "A summary needs a subject and some text.")
    if len(body) > MAX_HTML_CHARS:
        raise BridgeError("input", f"The summary is too long to send ({len(body):,} characters).")
    earlier = req.get("earlier") if isinstance(req.get("earlier"), dict) else {}
    subjects = [s for s in earlier.get("subjects") or [] if isinstance(s, str)][:MAX_EARLIER]
    since = mt.parse_iso(earlier.get("since"))
    app, ns = om.connect()
    unchecked = None
    if subjects and since:
        try:
            found = already_sent(ns, subjects, since - CHECK_MARGIN)
        except Exception as error:   # a second copy is better than no summary at all
            found, unchecked = None, f"couldn't look in Sent Items for the earlier try: {error}"
        if found:
            return {"already": True, **found}
    me = own_address(ns)
    message = app.CreateItem(0)
    message.Recipients.Add(me).Type = TO
    if not message.Recipients.ResolveAll():
        raise BridgeError("outlook", f"Outlook couldn't resolve your own address ({me}); the summary wasn't sent.")
    only_me(message, own_ids(ns, me))
    message.Subject = subject
    message.HTMLBody = body
    message.Send()
    sent_at = datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
    # Classic Outlook started by the bridge closes when it exits, maybe before the email has gone: the keeper (when
    # this copy of the bridge has it) holds Outlook open until it has.
    keep = getattr(om, "keep_open", None)
    upload = keep() if callable(keep) else None
    waited, outbox = wait_for_outbox(ns, subject, sleep=sleep, clock=clock)
    answer = {"to": me, "subject": subject, "sentAt": sent_at, "outbox": outbox, "waited": waited, "upload": upload}
    if unchecked:
        answer["unchecked"] = unchecked
    return answer
