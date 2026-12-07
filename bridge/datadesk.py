"""The Data Desk, through the Data Desk project's own tools/tenant.py (silent sign-in; it never prompts).

Bears act on tickets the way a ticket owner's Teams card does: by writing one event row, which the Data Desk
engine then applies (moving the Planner task, posting the card to the requester). Only the events an owner's
buttons write are allowed here, and the office only calls this after you've OK'd it in your in-tray.
"""
from __future__ import annotations

import csv
import os
import sys
from datetime import datetime, timezone

from outlook_mail import BridgeError

CLOSED = {"Closed", "Declined", "Cancelled"}
# Event type -> what the bear must supply. MarkedDone's message is the resolution; its effort goes in ToValue.
EVENTS = {"QuestionAsked": "message", "UpdatePosted": "message", "Started": None, "MarkedDone": "message"}
EFFORT = ["Under 30 minutes", "Half a day", "1 day", "More than a day", "More than a week"]
NEEDED = ["today", "within_2_days", "this_week", "next_week_or_later", "no_date"]
PRIORITY_ORDER = {"Urgent": 0, "Important": 1, "Medium": 2, "Low": 3}
FIELDS = ("ID,TicketId,Title,Summary,Details,Status,Priority,PriorityReason,NeededBy,NeededByChoice,RequestType,"
          "RequestKind,ClientId,ProductId,RequesterName,RequesterEmail,RequesterTitle,RequesterDept,OwnerEmail,"
          "Created,LastActivityAt,ReopenCount")
MAX_TEXT = 4000


def now_utc() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def tenant_module(req: dict):
    """(tenant module, config) for the Data Desk folder in the request: its own silent sign-in."""
    folder = str(req.get("folder") or "")
    tools = os.path.join(folder, "tools")
    if not folder or not os.path.isfile(os.path.join(tools, "tenant.py")):
        raise BridgeError("config", f"There's no Data Desk at \"{folder}\" (tools/tenant.py is missing).")
    if tools not in sys.path:
        sys.path.insert(0, tools)
    try:
        import tenant
        cfg = tenant.load_config()
    except Exception as error:
        raise BridgeError("config", f"Couldn't read the Data Desk config: {error}")
    return tenant, cfg


def environment(req: dict):
    """(tenant module, config, mode, list ids) for the Data Desk folder in the request."""
    tenant, cfg = tenant_module(req)
    mode = str(cfg.get("mode") or "test")
    ids = (cfg.get("list_ids") or {}).get(mode)
    if not ids or "Tickets" not in ids or "Events" not in ids:
        raise BridgeError("config", f"The Data Desk config has no Tickets and Events lists for mode \"{mode}\".")
    return tenant, cfg, mode, ids


def list_path(ids: dict, name: str) -> str:
    return "_api/web/lists(guid'" + ids[name] + "')"


def call(tenant, cfg, method: str, uri: str, body=None):
    try:
        return tenant.sharepoint(cfg, method, uri, body)
    except Exception as error:
        text = str(error)
        code = "signin" if any(w in text.lower() for w in ("token", "auth", "sign", "login", "401")) else "datadesk"
        raise BridgeError(code, f"The Data Desk didn't answer: {text[:300]}")


def ticket_json(row: dict) -> dict:
    return {
        "ticketId": row.get("TicketId") or "",
        "itemId": row.get("ID") or row.get("Id"),
        "title": row.get("Title") or "",
        "summary": row.get("Summary") or "",
        "details": (row.get("Details") or "")[:MAX_TEXT],
        "status": row.get("Status") or "",
        "priority": row.get("Priority") or "",
        "priorityReason": row.get("PriorityReason") or "",
        "neededBy": row.get("NeededBy"),
        "neededByChoice": row.get("NeededByChoice") or "",
        "requestType": row.get("RequestType") or "",
        "requestKind": row.get("RequestKind") or "",
        "client": row.get("ClientId") or "",
        "product": row.get("ProductId") or "",
        "requesterName": row.get("RequesterName") or "",
        "requesterEmail": row.get("RequesterEmail") or "",
        "requesterTitle": row.get("RequesterTitle") or "",
        "requesterDept": row.get("RequesterDept") or "",
        "created": row.get("Created"),
        "lastActivityAt": row.get("LastActivityAt"),
        "reopenCount": int(row.get("ReopenCount") or 0),
    }


def tickets(req: dict) -> dict:
    """Open tickets owned by the Data Desk's owner (you), most pressing first."""
    tenant, cfg, mode, ids = environment(req)
    owner = str(cfg.get("owner") or "").lower()
    safe = owner.replace("'", "''")
    rows = call(tenant, cfg, "GET", list_path(ids, "Tickets") +
                f"/items?$select={FIELDS}&$filter=OwnerEmail eq '{safe}'&$orderby=ID desc&$top=500")["value"]
    found = [ticket_json(r) for r in rows if (r.get("OwnerEmail") or "").lower() == owner and r.get("Status") not in CLOSED]
    found.sort(key=lambda t: (PRIORITY_ORDER.get(t["priority"], 9), t["neededBy"] or "9999", t["ticketId"]))
    return {"mode": mode, "owner": cfg.get("owner"), "tickets": found, "checkedAt": now_utc()}


def find_ticket(tenant, cfg, ids, ticket_id: str) -> dict:
    safe = ticket_id.strip().replace("'", "''")
    if not safe:
        raise BridgeError("input", "Say which ticket, for example DD-0042.")
    rows = call(tenant, cfg, "GET", list_path(ids, "Tickets") + f"/items?$select={FIELDS}&$filter=TicketId eq '{safe}'&$top=1")["value"]
    if not rows:
        raise BridgeError("input", f"There's no Data Desk ticket {ticket_id}.")
    return rows[0]


def ticket(req: dict) -> dict:
    """One ticket and its timeline (the questions, answers and updates so far)."""
    tenant, cfg, mode, ids = environment(req)
    row = find_ticket(tenant, cfg, ids, str(req.get("ticketId") or ""))
    events = call(tenant, cfg, "GET", list_path(ids, "Events") +
                  "/items?$select=ID,EventType,Source,ActorRole,Message,ToValue,At" +
                  f"&$filter=TicketItemId eq {int(row['ID'])}&$orderby=ID&$top=200")["value"]
    timeline = [{"type": e.get("EventType") or "", "by": e.get("ActorRole") or e.get("Source") or "",
                 "at": e.get("At"), "message": (e.get("Message") or "")[:1500], "value": e.get("ToValue") or ""}
                for e in events]
    return {"mode": mode, "ticket": ticket_json(row), "timeline": timeline}


def event(req: dict) -> dict:
    """Writes one owner event (only after your OK). The Data Desk engine applies it within a few minutes."""
    kind = str(req.get("eventType") or "")
    if kind not in EVENTS:
        raise BridgeError("input", f"Teddy Office may only write {', '.join(EVENTS)} events, not \"{kind}\".")
    message = str(req.get("message") or "").strip()
    if EVENTS[kind] and not message:
        raise BridgeError("input", f"A {kind} event needs a message.")
    if len(message) > MAX_TEXT:
        raise BridgeError("input", f"Keep the message under {MAX_TEXT} characters.")
    effort = str(req.get("effort") or "")
    if kind == "MarkedDone" and effort not in EFFORT:
        raise BridgeError("input", f"Marking done needs the effort: one of {', '.join(EFFORT)}.")
    tenant, cfg, mode, ids = environment(req)
    row = find_ticket(tenant, cfg, ids, str(req.get("ticketId") or ""))
    if row.get("Status") in CLOSED:
        raise BridgeError("input", f"{row.get('TicketId')} is {row.get('Status')}; nothing was written.")
    stamp = now_utc()
    body = {"Title": f"{row['TicketId']} {kind}", "TicketId": row["TicketId"], "TicketItemId": int(row["ID"]),
            "EventType": kind, "ActorEmail": cfg.get("owner"), "ActorRole": "Team", "Source": "Card",
            "Message": message, "ToValue": effort if kind == "MarkedDone" else "", "FromValue": "",
            "At": stamp, "Data": str(req.get("data") or "Written by Teddy Office")[:250], "FlowStamp": stamp}
    item = call(tenant, cfg, "POST", list_path(ids, "Events") + "/items", body)
    return {"mode": mode, "ticketId": row["TicketId"], "eventType": kind, "eventItemId": item.get("Id") or item.get("ID")}


def read_table(folder: str, name: str) -> list[dict]:
    path = os.path.join(folder, "config", name)
    if not os.path.isfile(path):
        return []
    with open(path, encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def options(req: dict) -> dict:
    """The request types, needed-by choices and clients (with their other names) a new ticket can use."""
    folder = str(req.get("folder") or "")
    return {"requestTypes": [r["Name"] for r in read_table(folder, "request_types.csv")],
            "neededBy": NEEDED,
            "clients": [{"id": r["ClientId"], "name": r["Name"],
                         "aliases": [a.strip() for a in str(r.get("Aliases") or "").split(";") if a.strip()]}
                        for r in read_table(folder, "clients.csv")],
            "effort": EFFORT}


def create_ticket(req: dict) -> dict:
    """Logs a request on the Data Desk for someone who emailed you. With requireMode, only when the Data Desk is in
    that mode: the office logs tickets by itself only in test mode, where nothing reaches the requester."""
    folder = str(req.get("folder") or "")
    allowed = options(req)
    title = str(req.get("title") or "").strip()
    requester = str(req.get("requesterEmail") or "").strip()
    request_type = str(req.get("requestType") or "")
    needed = str(req.get("neededByChoice") or "")
    client = str(req.get("clientId") or "")
    if not title or "@" not in requester:
        raise BridgeError("input", "A ticket needs a title and the requester's email address.")
    if request_type not in allowed["requestTypes"]:
        raise BridgeError("input", f"requestType must be one of: {'; '.join(allowed['requestTypes'])}.")
    if needed not in NEEDED:
        raise BridgeError("input", f"neededByChoice must be one of: {', '.join(NEEDED)}.")
    if client and client not in {c["id"] for c in allowed["clients"]}:
        raise BridgeError("input", f"There's no client \"{client}\" in the Data Desk's client list.")
    tenant, cfg, mode, ids = environment(req)
    required = str(req.get("requireMode") or "")
    if required and mode != required:
        raise BridgeError("mode", f"The Data Desk is in {mode} mode, so this ticket wasn't logged by itself: logging it "
                                  f"would send the requester a receipt. It waits for your OK.")
    body = {"Title": title[:255], "Details": str(req.get("details") or "")[:MAX_TEXT], "RequestType": request_type,
            "IsBroken": bool(req.get("isBroken")), "ClientWaiting": bool(req.get("clientWaiting")),
            "NeededByChoice": needed, "ClientId": client, "RequesterEmail": requester,
            "RequesterName": str(req.get("requesterName") or requester), "RequesterTitle": "", "RequesterDept": "",
            "Channel": "Email", "LoggedByEmail": cfg.get("owner"), "Status": "New", "FlowStamp": now_utc()}
    item = call(tenant, cfg, "POST", list_path(ids, "Tickets") + "/items", body)
    return {"mode": mode, "itemId": item.get("Id") or item.get("ID"), "title": title}


def check(req: dict) -> dict:
    found = tickets(req)
    return {"mode": found["mode"], "owner": found["owner"], "openTickets": len(found["tickets"])}
