"""Tests for what has happened in an email's thread since it arrived (outlook_thread.py), clearing a stale draft, and
the Data Desk's client names and test-mode guard (datadesk.py). Stand-in Outlook objects: nothing real is touched.

Run with: py -3 -m unittest discover -s bridge -p "test_*.py"
"""
from __future__ import annotations

import csv
import os
import re
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import bau  # noqa: E402
import datadesk  # noqa: E402
import outlook_mail as om  # noqa: E402
import outlook_thread  # noqa: E402
from outlook_mail import BridgeError  # noqa: E402

ARRIVED = datetime(2026, 11, 11, 12, 53, 0)  # local wall-clock time, as Outlook's tables hold it


def utc(local: datetime) -> str:
    return local.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Attachment:
    def __init__(self, name):
        self.FileName = name
        self.PropertyAccessor = None  # om.is_inline reads nothing from it: no hidden flag, no content id


class Attachments:
    def __init__(self, names):
        self.items = [Attachment(n) for n in names]

    @property
    def Count(self):
        return len(self.items)

    def Item(self, i):
        return self.items[i - 1]


class Item:
    def __init__(self, entry_id, subject, when, conversation="c1", sent=False, to="", sender="", body="", attachments=()):
        self.EntryID, self.Subject, self.ConversationID = entry_id, subject, conversation
        self.SentOn = when if sent else None
        self.ReceivedTime = None if sent else when
        self.To, self.SenderName, self.SenderEmailAddress, self.SenderEmailType = to, sender, "", "SMTP"
        self.Body, self.Attachments, self.MessageClass, self.Sent = body, Attachments(attachments), "IPM.Note", sent

    def row(self):
        if self.SentOn:
            return {"Subject": self.Subject, "SentOn": self.SentOn, "To": self.To, "EntryID": self.EntryID, "MessageClass": self.MessageClass}
        return {"Subject": self.Subject, "ReceivedTime": self.ReceivedTime, "SenderName": self.SenderName, "EntryID": self.EntryID, "MessageClass": self.MessageClass}


class Folder:
    def __init__(self, entry_id, items=()):
        self.EntryID, self.items = entry_id, list(items)


class Namespace:
    def __init__(self, sent=(), received=(), drafts=()):
        self.sent, self.inbox = Folder("sent", sent), Folder("inbox", received)
        self.drafts, self.deleted = Folder("drafts", drafts), Folder("deleted")
        for item in drafts:
            item.Parent = self.drafts

    def GetDefaultFolder(self, number):
        return {om.SENT: self.sent, om.INBOX: self.inbox, om.DRAFTS: self.drafts, om.DELETED: self.deleted}[number]

    def GetItemFromID(self, entry_id, store_id=None):
        for folder in (self.sent, self.inbox, self.drafts, self.deleted):
            for item in folder.items:
                if item.EntryID == entry_id:
                    return item
        raise RuntimeError("The operation failed: the item could not be found.")


def fake_table_rows(folder, columns, date_column, since, budget):
    """bau.table_rows over a stand-in folder: its rows, newest first, back to `since`."""
    rows = sorted((i.row() for i in folder.items), key=lambda r: r[date_column], reverse=True)
    return columns, [tuple(r.get(c) for c in columns) for r in rows if r[date_column] >= since]


class Moving(Item):
    def Move(self, folder):
        self.Parent.items.remove(self)
        folder.items.append(self)
        self.Parent = folder
        return self


class ThreadTests(unittest.TestCase):
    def setUp(self):
        self.saved = (om.connect, bau.table_rows, bau.mail_folders, getattr(om, "keep_open", None))
        bau.table_rows = fake_table_rows
        if hasattr(om, "keep_open"):
            del om.keep_open

    def tearDown(self):
        om.connect, bau.table_rows, bau.mail_folders, keep = self.saved
        if keep is not None:
            om.keep_open = keep

    def mailbox(self, sent=(), received=(), drafts=()):
        ns = Namespace(sent, received, drafts)
        om.connect = lambda: (None, ns)
        bau.mail_folders = lambda n: [n.inbox]
        return ns

    def ask(self, **extra):
        email = {"id": "M-0076", "entryId": "filed-76", "entryIds": ["e76"], "conversationId": "c1", "subject": "Account for deletion and P11 report",
                 "receivedAt": utc(ARRIVED), "from": {"name": "Jordan Lee", "address": "jordan.lee@client.com"}, **extra}
        return outlook_thread.thread({"emails": [email]})["threads"]["M-0076"]

    def test_his_reply_after_it_arrived_counts_with_its_attachments_and_one_before_does_not(self):
        self.mailbox(sent=[
            Item("s0", "RE: Account for deletion and P11 report", ARRIVED - timedelta(hours=2), sent=True, to="Jordan Lee", body="Earlier"),
            Item("s1", "RE: Account for deletion and P11 report", ARRIVED + timedelta(hours=1), sent=True, to="Jordan Lee",
                 body="Hi Jordan, the P11 report is attached.\n\nFrom: Jordan Lee\nSent: earlier", attachments=["P11 vs KPI.xlsx", "image001.png"]),
        ])
        found = self.ask()
        self.assertEqual([r["preview"] for r in found["replies"]], ["Hi Jordan, the P11 report is attached."])
        self.assertEqual(found["replies"][0]["attachments"], ["P11 vs KPI.xlsx"], "signature pictures left out")
        self.assertEqual(found["replies"][0]["to"], "Jordan Lee")
        self.assertRegex(found["replies"][0]["at"], r"^2026-11-11T\d\d:53:00Z$")

    def test_later_messages_in_the_thread_but_not_the_email_itself_filed_under_another_id(self):
        self.mailbox(received=[
            Item("filed-76", "Account for deletion and P11 report", ARRIVED, sender="Jordan Lee", body="The email itself"),
            Item("copy-76", "Account for deletion and P11 report", ARRIVED + timedelta(seconds=1), sender="Jordan Lee", body="A copy"),
            Item("r1", "RE: Account for deletion and P11 report", ARRIVED + timedelta(minutes=22), sender="Nora Ashby", body="I deleted the visit."),
        ])
        found = self.ask()
        self.assertEqual([(m["from"]["name"], m["preview"]) for m in found["later"]], [("Nora Ashby", "I deleted the visit.")])

    def test_another_conversation_with_the_same_subject_is_left_out(self):
        self.mailbox(sent=[Item("s1", "RE: Account for deletion and P11 report", ARRIVED + timedelta(hours=1), conversation="other", sent=True, to="Someone")])
        self.assertEqual(self.ask()["replies"], [])

    def test_an_answer_sent_to_the_sender_in_another_thread_is_shown_too(self):
        self.mailbox(sent=[
            Item("s2", "BANNERB files for the deep dive", ARRIVED + timedelta(days=1), conversation="c9", sent=True, to="Bea Mercer; 'jordan.lee@client.com'", attachments=["Gap Report.xlsx"]),
            Item("s3", "Something else", ARRIVED + timedelta(days=1), conversation="c8", sent=True, to="a colleague"),
        ])
        found = self.ask()
        self.assertEqual(found["replies"], [])
        self.assertEqual([(m["subject"], m["attachments"]) for m in found["toSender"]], [("BANNERB files for the deep dive", ["Gap Report.xlsx"])])

    def test_nothing_to_check_and_bad_emails_are_skipped(self):
        self.mailbox()
        self.assertEqual(outlook_thread.thread({"emails": []})["threads"], {})
        self.assertEqual(outlook_thread.thread({"emails": [{"id": "M-1", "receivedAt": "not a time"}]})["threads"], {})
        self.assertEqual(self.ask(), {"replies": [], "later": [], "toSender": []})

    def test_a_stale_draft_goes_to_deleted_items_only_while_it_is_an_unsent_draft(self):
        draft = Moving("d1", "RE: P11 report", ARRIVED, body="Hi Jordan")
        ns = self.mailbox(drafts=[draft])
        self.assertEqual(outlook_thread.clear_draft({"draftId": "d1"})["cleared"], True)
        self.assertEqual([i.EntryID for i in ns.deleted.items], ["d1"])
        again = outlook_thread.clear_draft({"draftId": "d1"})
        self.assertEqual(again["cleared"], False, "already in Deleted Items")
        self.assertEqual(outlook_thread.clear_draft({"draftId": "gone"})["cleared"], False)
        sent = Moving("d2", "RE: P11 report", ARRIVED, sent=True)
        ns2 = self.mailbox(drafts=[sent])
        self.assertEqual(outlook_thread.clear_draft({"draftId": "d2"})["cleared"], False, "a sent one is never moved")
        self.assertEqual(ns2.deleted.items, [])
        with self.assertRaises(BridgeError):
            outlook_thread.clear_draft({})

    def test_the_module_only_reads_apart_from_moving_one_draft(self):
        source = (HERE / "outlook_thread.py").read_text(encoding="utf-8")
        self.assertNotRegex(source, r"\.Send\s*\(")
        self.assertNotRegex(source, r"\.Delete\s*\(")
        self.assertEqual(len(re.findall(r"\.Move\s*\(", source)), 1, "only clear_draft moves anything")
        self.assertIn("ns.GetDefaultFolder(om.DELETED)", source)

    def test_the_inbox_lists_the_emails_and_invitations_sitting_in_it_newest_first(self):
        old = Item("e1", "Store list", ARRIVED - timedelta(days=3), sender="Ada Brook")
        new = Item("e2", "Account for deletion and P11 report", ARRIVED, sender="Jordan Lee")
        meeting = Item("e3", "Grocery review", ARRIVED - timedelta(hours=1), sender="Moira Hale")
        meeting.MessageClass = "IPM.Schedule.Meeting.Request"
        receipt = Item("e4", "Read: P11", ARRIVED - timedelta(hours=2), sender="Jordan Lee")
        receipt.MessageClass = "REPORT.IPM.Note.IPNRN"
        ns = self.mailbox(received=[old, new, meeting, receipt])
        listed = outlook_thread.inbox({})
        self.assertEqual([e["entryId"] for e in listed["emails"]], ["e2", "e3", "e1"], "a read receipt isn't an email to sort")
        self.assertEqual(listed["emails"][0], {"entryId": "e2", "receivedAt": utc(ARRIVED), "subject": "Account for deletion and P11 report", "from": "Jordan Lee"})
        self.assertEqual(len(outlook_thread.inbox({"max": 1})["emails"]), 1)
        self.assertEqual(len(outlook_thread.inbox({"max": "lots"})["emails"]), 3)
        # Exchange: the table's short-term id opens the item, whose own (long-term) id is the one the office keeps.
        short = {"short-e2": new}
        found = ns.GetItemFromID
        ns.GetItemFromID = lambda entry_id, store_id=None: short[entry_id] if entry_id in short else found(entry_id)
        rows = bau.table_rows
        bau.table_rows = lambda *a: (lambda cols, got: (cols, [tuple("short-e2" if v == "e2" else v for v in r) for r in got]))(*rows(*a))
        try:
            self.assertEqual(outlook_thread.inbox({})["emails"][0]["entryId"], "e2")
        finally:
            bau.table_rows = rows


class DataDeskTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        os.makedirs(os.path.join(self.folder, "config"))
        with open(os.path.join(self.folder, "config", "clients.csv"), "w", encoding="utf-8", newline="") as f:
            w = csv.writer(f)
            w.writerow(["ClientId", "Name", "Aliases"])
            w.writerow(["CLIENT_ROI", "Client ROI", "Client ROI;Client Republic of Ireland;Client Ireland"])
            w.writerow(["OTHERCLIENT", "Otherclient", ""])
        with open(os.path.join(self.folder, "config", "request_types.csv"), "w", encoding="utf-8", newline="") as f:
            csv.writer(f).writerows([["TypeId", "Name"], ["5", "Data pull or analysis"]])
        self.saved = (datadesk.environment, datadesk.call)
        self.posts = []
        self.mode = "test"
        datadesk.environment = lambda req: (None, {"owner": "owner@example.com"}, self.mode, {"Tickets": "t", "Events": "e"})
        datadesk.call = lambda tenant, cfg, method, uri, body=None: self.posts.append(body) or {"Id": 41}

    def tearDown(self):
        datadesk.environment, datadesk.call = self.saved

    def ticket(self, **extra):
        return {"folder": self.folder, "title": "P11 report vs KPI", "requesterEmail": "jordan.lee@client.com", "requestType": "Data pull or analysis",
                "neededByChoice": "this_week", "clientId": "CLIENT_ROI", **extra}

    def test_the_client_list_carries_each_clients_other_names(self):
        clients = datadesk.options({"folder": self.folder})["clients"]
        self.assertEqual(clients[0], {"id": "CLIENT_ROI", "name": "Client ROI", "aliases": ["Client ROI", "Client Republic of Ireland", "Client Ireland"]})
        self.assertEqual(clients[1]["aliases"], [])

    def test_a_ticket_logged_by_itself_only_goes_in_test_mode(self):
        self.assertEqual(datadesk.create_ticket(self.ticket(requireMode="test"))["itemId"], 41)
        self.mode = "live"
        with self.assertRaisesRegex(BridgeError, "live mode, so this ticket wasn't logged by itself") as caught:
            datadesk.create_ticket(self.ticket(requireMode="test"))
        self.assertEqual(caught.exception.code, "mode")
        self.assertEqual(len(self.posts), 1, "nothing written in live mode")
        self.assertEqual(datadesk.create_ticket(self.ticket())["itemId"], 41, "the owner's own OK logs it in live mode")

    def test_an_unknown_client_code_is_still_refused(self):
        with self.assertRaisesRegex(BridgeError, 'no client "CLIENT"'):
            datadesk.create_ticket(self.ticket(clientId="CLIENT"))


if __name__ == "__main__":
    unittest.main()
