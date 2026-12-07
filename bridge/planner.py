"""Microsoft Planner, through the Data Desk project's own tools/tenant.py (silent sign-in; it never prompts).

Pito adds the owner's own actions to a plan: one task, assigned to the owner, in the bucket named in settings, with
a due date and a note of where it came from. Nothing here changes or deletes another task. A title never starts
with "DD-": the Data Desk's Planner sync reads those as tickets.
"""
from __future__ import annotations

import re
import time
from datetime import date

from datadesk import tenant_module
from outlook_mail import BridgeError

PLAN_ID = re.compile(r"^[A-Za-z0-9_-]{20,40}$")
MAX_TITLE = 250
MAX_NOTES = 4000


def graph(req: dict):
    tenant, cfg = tenant_module(req)
    try:
        return tenant.Graph(cfg)
    except Exception as error:
        raise BridgeError("signin", f"Couldn't sign in to Microsoft Graph silently: {str(error)[:300]}")


def _get(g, path: str):
    try:
        return g.get(path)
    except Exception as error:
        raise BridgeError("planner", f"Planner didn't answer: {str(error)[:300]}")


def find_plan(g, wanted: str) -> dict:
    """A plan by its id, or by its title among the owner's plans."""
    wanted = wanted.strip()
    if PLAN_ID.match(wanted):
        try:
            return g.get(f"/planner/plans/{wanted}?$select=id,title")
        except Exception:
            pass  # not an id after all: look for the title
    plans = _get(g, "/me/planner/plans?$select=id,title").get("value", [])
    match = next((p for p in plans if str(p.get("title", "")).strip().lower() == wanted.lower()), None)
    if not match:
        titles = ", ".join(f"\"{p.get('title')}\"" for p in plans) or "none"
        raise BridgeError("planner", f"There's no plan called \"{wanted}\" among the owner's plans ({titles}).")
    return match


def find_bucket(g, plan_id: str, wanted: str) -> dict:
    buckets = _get(g, f"/planner/plans/{plan_id}/buckets?$select=id,name").get("value", [])
    match = next((b for b in buckets if str(b.get("name", "")).strip().lower() == wanted.strip().lower()), None)
    if not match:
        names = ", ".join(f"\"{b.get('name')}\"" for b in buckets) or "none"
        raise BridgeError("planner", f"The plan has no bucket \"{wanted}\" (it has {names}).")
    return match


def clean_title(raw: str) -> str:
    title = " ".join(str(raw or "").split())[:MAX_TITLE]
    if not title:
        raise BridgeError("input", "A Planner task needs a title.")
    if title.upper().startswith("DD-"):
        title = ("Action: " + title)[:MAX_TITLE]
    return title


def clean_due(raw) -> str:
    due = str(raw or "").strip()
    if not due:
        return ""
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", due):
        raise BridgeError("input", f"The due date must be YYYY-MM-DD, not \"{due}\".")
    try:
        date.fromisoformat(due)
    except ValueError:
        raise BridgeError("input", f"There's no date {due}.")
    return due


def add_task(req: dict) -> dict:
    """One task for the owner, assigned to him. Returns its id, where it went and the title used."""
    title = clean_title(req.get("title"))
    due = clean_due(req.get("due"))
    notes = str(req.get("notes") or "").strip()[:MAX_NOTES]
    g = graph(req)
    plan = find_plan(g, str(req.get("plan") or ""))
    bucket = find_bucket(g, plan["id"], str(req.get("bucket") or ""))
    me = _get(g, "/me?$select=id,displayName")
    body = {
        "planId": plan["id"],
        "bucketId": bucket["id"],
        "title": title,
        "assignments": {me["id"]: {"@odata.type": "#microsoft.graph.plannerAssignment", "orderHint": " !"}},
    }
    if due:
        # Noon UTC, as the Data Desk does: the same day in Ireland, summer or winter.
        body["dueDateTime"] = f"{due}T12:00:00Z"
    try:
        task, _ = g.call("POST", "/planner/tasks", body)
    except Exception as error:
        raise BridgeError("planner", f"Planner didn't take the task: {str(error)[:300]}")
    if notes:
        # The details record can take a moment to appear after the task is created.
        for attempt in range(4):
            try:
                details = g.get(f"/planner/tasks/{task['id']}/details")
                g.call("PATCH", f"/planner/tasks/{task['id']}/details", {"description": notes},
                       headers={"If-Match": details["@odata.etag"], "Prefer": "return=minimal"})
                break
            except Exception:
                if attempt == 3:
                    break  # the task is there; only its note is missing
                time.sleep(1.5)
    return {"taskId": task["id"], "plan": plan.get("title", ""), "bucket": bucket.get("name", ""), "title": title,
            "due": due or None, "assignedTo": me.get("displayName", "")}


def check(req: dict) -> dict:
    """The plan and bucket in settings exist, and the sign-in can see them."""
    g = graph(req)
    plan = find_plan(g, str(req.get("plan") or ""))
    bucket = find_bucket(g, plan["id"], str(req.get("bucket") or ""))
    return {"plan": plan.get("title", ""), "bucket": bucket.get("name", "")}
