"""Teddy Office bridge: the office's hands for classic Outlook and the Data Desk.

The VS Code extension runs this hidden, once per request:

    py -3 teddy_bridge.py <command>        (the request is a JSON object on stdin)

and reads one JSON object from stdout: {"ok": true, "data": ...} or {"ok": false, "code": "...", "error": "..."}.
Anything a library prints goes to stderr, so stdout always holds just the answer.

Commands: check, mail.fetch, mail.draft, mail.compose, mail.tidy, mail.folders, mail.notify, mail.thread,
mail.clearDraft, mail.inbox, dd.tickets, dd.ticket,
dd.event, dd.options, dd.createTicket, planner.addTask, planner.check, bau.discover, bau.status, bau.runTask,
bau.export, web.fetch, pbi.models, pbi.describe, pbi.query, files.readTable, files.loadTable, files.summarise,
files.writeWorkbook, mail.attach, mail.saveAttachments. None of
them deletes anything, and only mail.notify sends email: the office's summary, to
the owner's own address and nobody else (outlook_notify.py refuses any other recipient). mail.draft and mail.compose
only save drafts;
mail.draft, mail.compose and mail.tidy also start outlook_keeper.py, hidden, which keeps classic Outlook open until the
change has reached the server (the new Outlook shows only what has);
planner.addTask only adds a task assigned to the owner; bau.runTask only starts one of his own scheduled tasks that
the BAU register lists as re-runnable, after his OK; bau.export writes the register workbook; bau.discover,
bau.status and web.fetch only read. mail.thread and mail.inbox only read (Sent Items and the mail folders; the
emails in the Inbox itself); mail.clearDraft moves a
reply draft the office saved, still unsent, to Deleted Items (where it can be got back) once the owner has answered
the thread himself: the one exception to "deletes nothing". pbi.models, pbi.describe and pbi.query only read his
published Power BI models (a query must start with EVALUATE or DEFINE), and files.readTable only reads;
files.writeWorkbook, files.loadTable, files.summarise and pbi.query's saved rows are written only inside the office's
own folder (.teddy-office);
mail.attach adds files to an unsent reply draft in Drafts, after his OK; mail.saveAttachments only reads an email,
saving its Excel or CSV attachments inside the office for the bears to read as tables.
"""
from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bau  # noqa: E402
import bau_excel  # noqa: E402
import data_tools  # noqa: E402
import datadesk  # noqa: E402
import outlook_mail as mail  # noqa: E402
import outlook_attach  # noqa: E402
import outlook_files  # noqa: E402
import outlook_notify  # noqa: E402
import outlook_thread  # noqa: E402
import planner  # noqa: E402
import webfetch  # noqa: E402
from outlook_mail import BridgeError  # noqa: E402


def check(req: dict) -> dict:
    """Which connections work: Outlook (counts only) and, if a folder is given, the Data Desk."""
    report: dict = {"python": sys.version.split()[0]}
    if req.get("outlook", True):
        try:
            report["outlook"] = {"ok": True, **mail.check()}
        except BridgeError as error:
            report["outlook"] = {"ok": False, "code": error.code, "error": str(error)}
    if req.get("folder"):
        if req.get("dataDesk", True):
            try:
                report["dataDesk"] = {"ok": True, **datadesk.check(req)}
            except BridgeError as error:
                report["dataDesk"] = {"ok": False, "code": error.code, "error": str(error)}
        if req.get("plan"):
            try:
                report["planner"] = {"ok": True, **planner.check(req)}
            except BridgeError as error:
                report["planner"] = {"ok": False, "code": error.code, "error": str(error)}
    return report


COMMANDS = {
    "check": check,
    "mail.fetch": mail.fetch,
    "mail.draft": mail.draft,
    "mail.compose": mail.compose,
    "mail.tidy": mail.tidy,
    "mail.folders": mail.folders,
    "mail.notify": outlook_notify.notify,
    "mail.thread": outlook_thread.thread,
    "mail.clearDraft": outlook_thread.clear_draft,
    "mail.inbox": outlook_thread.inbox,
    "dd.tickets": datadesk.tickets,
    "dd.ticket": datadesk.ticket,
    "dd.event": datadesk.event,
    "dd.options": datadesk.options,
    "dd.createTicket": datadesk.create_ticket,
    "planner.addTask": planner.add_task,
    "planner.check": planner.check,
    "bau.discover": bau.discover,
    "bau.status": bau.status,
    "bau.runTask": bau.run_task,
    "bau.export": bau_excel.export,
    "web.fetch": webfetch.fetch,
    "pbi.models": data_tools.models,
    "pbi.describe": data_tools.describe,
    "pbi.query": data_tools.query,
    "files.readTable": data_tools.read_table,
    "files.loadTable": data_tools.load_table,
    "files.summarise": data_tools.summarise,
    "files.writeWorkbook": data_tools.write_workbook,
    "mail.attach": outlook_attach.attach,
    "mail.saveAttachments": outlook_files.save_attachments,
    "mail.fileAttachments": outlook_files.file_attachments,
}


def run(command: str, raw: str) -> dict:
    handler = COMMANDS.get(command)
    if handler is None:
        return {"ok": False, "code": "input", "error": f"Unknown command \"{command}\"."}
    try:
        request = json.loads(raw) if raw.strip() else {}
    except ValueError as error:
        return {"ok": False, "code": "input", "error": f"The request isn't valid JSON: {error}"}
    if not isinstance(request, dict):
        return {"ok": False, "code": "input", "error": "The request must be a JSON object."}
    try:
        with contextlib.redirect_stdout(sys.stderr):
            return {"ok": True, "data": handler(request)}
    except BridgeError as error:
        return {"ok": False, "code": error.code, "error": str(error)}
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        return {"ok": False, "code": "internal", "error": f"{type(error).__name__}: {error}"}


def main(argv: list[str]) -> int:
    out = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")
    raw = sys.stdin.buffer.read().decode("utf-8-sig") if not sys.stdin.isatty() else ""
    answer = run(argv[1] if len(argv) > 1 else "", raw)
    out.write(json.dumps(answer, ensure_ascii=False, default=str))
    out.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
