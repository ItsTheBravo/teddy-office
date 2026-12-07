"""Tests for the Teddy Office bridge. Fake Outlook objects and a fake Data Desk tenant: nothing real is touched.

Run with: py -3 -m unittest discover -s bridge -p "test_*.py"
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import datadesk  # noqa: E402
import mailtext as mt  # noqa: E402
import outlook_mail as om  # noqa: E402
import outlook_keeper as keeper  # noqa: E402
import planner  # noqa: E402
import teddy_bridge  # noqa: E402


# ---- fakes ---------------------------------------------------------------------------------------------

class Accessor:
    def __init__(self, props=None):
        self.props = props or {}

    def GetProperty(self, name):
        if name not in self.props:
            raise RuntimeError("property not found")
        return self.props[name]


class Collection:
    def __init__(self, items):
        self.items = list(items)

    @property
    def Count(self):
        return len(self.items)

    def Item(self, i):
        return self.items[i - 1]


class Attachment:
    def __init__(self, name, data=b"", props=None):
        self.FileName = name
        self.Size = len(data)
        self.data = data
        self.PropertyAccessor = Accessor(props)

    def SaveAsFile(self, path):
        Path(path).write_bytes(self.data)


class Recipient:
    def __init__(self, name, address, kind):
        self.Name, self.Address, self.Type = name, address, kind
        self.PropertyAccessor = Accessor({om.PR_SMTP: address})


class Mail:
    saved = 0

    def __init__(self, entry, received, subject="Hello", body="Hi the owner", attachments=(), cls=43, sender_type="SMTP"):
        self.EntryID, self.ReceivedTime, self.Subject, self.Body = entry, received, subject, body
        self.Class, self.SenderName, self.SenderEmailType = cls, "Ada Brook", sender_type
        self.SenderEmailAddress = "/o=ExchangeLabs/cn=ada" if sender_type == "EX" else "ada@example.com"
        self.PropertyAccessor = Accessor({om.PR_SENDER_SMTP: "ada@example.com"})
        self.Recipients = Collection([Recipient("the owner", "owner@example.com", 1), Recipient("Kai", "kai@example.com", 2)])
        self.Attachments = Collection(attachments)
        self.Importance, self.UnRead, self.FlagStatus, self.Categories = 2, True, 0, ""
        self.ConversationID = "conv-1"
        self.BodyFormat = 2
        self.HTMLBody = "<html><body lang=EN-IE><p>quoted thread</p></body></html>"
        self.moved_to = None
        self.marked = None

    def Save(self):
        Mail.saved += 1

    def MarkAsTask(self, mark):
        self.marked = mark

    def Move(self, folder):
        self.moved_to = folder
        return Mail("moved-" + self.EntryID, self.ReceivedTime)


class Items:
    def __init__(self, mails):
        self.mails = list(mails)
        self.pos = 0

    @property
    def Count(self):
        return len(self.mails)

    def Sort(self, field, descending):
        self.mails.sort(key=lambda m: m.ReceivedTime, reverse=descending)

    def GetFirst(self):
        self.pos = 0
        return self.GetNext()

    def GetNext(self):
        if self.pos >= len(self.mails):
            return None
        self.pos += 1
        return self.mails[self.pos - 1]


class Folder:
    def __init__(self, name, entry, children=(), item_type=0, parent=None):
        self.Name, self.EntryID, self.DefaultItemType, self.Parent = name, entry, item_type, parent
        self.Folders = Collection(children)
        self.StoreID = "store-1"
        for child in children:
            child.Parent = self


class Namespace:
    def __init__(self, mails):
        self.clients = Folder("Clients", "f-clients", [Folder("Client", "f-client")])
        self.inbox = Folder("Inbox", "f-inbox", [self.clients])
        self.deleted = Folder("Deleted Items", "f-deleted", [Folder("Old", "f-old")])
        self.drafts = Folder("Drafts", "f-drafts")
        self.calendar = Folder("Calendar", "f-cal", item_type=1)
        self.root = Folder("Mailbox", "f-root", [self.inbox, self.deleted, self.drafts, self.calendar])
        self.inbox.Items = Items(mails)
        self.inbox.UnReadItemCount = sum(1 for m in mails if m.UnRead)
        self.by_id = {m.EntryID: m for m in mails}
        self.Accounts = Collection([1])

    def GetDefaultFolder(self, number):
        return {om.INBOX: self.inbox, om.DELETED: self.deleted, om.DRAFTS: self.drafts}.get(number, Folder("x", f"f-{number}"))

    def GetItemFromID(self, entry, store=None):
        if entry not in self.by_id:
            raise RuntimeError("not found")
        return self.by_id[entry]


def local(*args):
    """A naive local wall-clock time, as Outlook hands it over."""
    return datetime(*args)


# ---- text helpers ------------------------------------------------------------------------------------------

class TextTests(unittest.TestCase):
    def test_split_thread_keeps_the_newest_message(self):
        body = "Thanks, that works.\n\nJP\n________________________________\nFrom: Ada\nSent: Monday\nOlder text"
        latest, history = mt.split_thread(body)
        self.assertEqual(latest, "Thanks, that works.\n\nJP")
        self.assertTrue(history.startswith("_____"))
        self.assertEqual(mt.split_thread("No reply markers here")[1], "")

    def test_clean_body_unwraps_safe_links_and_shortens_long_urls(self):
        safe = "https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Freport&data=05%7C01"
        long_url = "https://example.com/" + "a" * 200
        text = mt.clean_body(f"See {safe}\r\n\r\n\r\n\r\nand {long_url} [cid:image001.png@01DA]")
        self.assertIn("https://example.com/report", text)
        self.assertNotIn("safelinks", text)
        self.assertNotIn("a" * 100, text)
        self.assertNotIn("cid:", text)
        self.assertNotIn("\n\n\n", text)

    def test_outlook_times_are_read_as_local_time(self):
        expected = datetime.fromtimestamp(time.mktime(datetime(2026, 11, 5, 9, 30).timetuple()), timezone.utc)
        self.assertEqual(mt.com_time_to_utc(local(2026, 11, 5, 9, 30)), expected)
        self.assertIsNone(mt.com_time_to_utc(local(4501, 1, 1)))
        self.assertEqual(mt.iso_utc(datetime(2026, 11, 5, 9, 0, tzinfo=timezone.utc)), "2026-11-05T09:00:00Z")
        self.assertEqual(mt.parse_iso("2026-11-05T09:00:00Z"), datetime(2026, 11, 5, 9, tzinfo=timezone.utc))
        self.assertIsNone(mt.parse_iso("yesterday"))

    def test_extract_text_from_documents(self):
        import docx
        import openpyxl
        import pymupdf

        with tempfile.TemporaryDirectory() as folder:
            word = os.path.join(folder, "a.docx")
            document = docx.Document()
            document.add_paragraph("Margin is down 2 points.")
            table = document.add_table(rows=1, cols=2)
            table.cell(0, 0).text, table.cell(0, 1).text = "Store", "Sales"
            document.save(word)
            self.assertEqual(mt.extract_text(word, ".docx", 1000), ("Margin is down 2 points.\nStore | Sales", None))

            excel = os.path.join(folder, "b.xlsx")
            book = openpyxl.Workbook()
            book.active.title = "Weekly"
            book.active.append(["Store", "Cases", None])
            book.active.append(["Banneri", 42.0, None])
            book.save(excel)
            self.assertEqual(mt.extract_text(excel, ".xlsx", 1000), ("## Sheet: Weekly\nStore\tCases\nBanneri\t42", None))

            pdf = os.path.join(folder, "c.pdf")
            made = pymupdf.open()
            made.new_page().insert_text((72, 72), "Quarterly review")
            made.save(pdf)
            made.close()
            text, note = mt.extract_text(pdf, ".pdf", 1000)
            self.assertIn("Quarterly review", text)
            self.assertIsNone(note)

            plain = os.path.join(folder, "d.txt")
            Path(plain).write_text("x" * 50, encoding="utf-8")
            self.assertEqual(mt.extract_text(plain, ".txt", 20), ("x" * 20, "cut at 20 of 50 characters"))
            self.assertEqual(mt.extract_text(plain, ".zip", 20), (None, "not read: not a document type the bears can read"))
            broken = os.path.join(folder, "e.docx")
            Path(broken).write_text("not really a docx", encoding="utf-8")
            self.assertTrue(mt.extract_text(broken, ".docx", 20)[1].startswith("not read:"))


# ---- Outlook -------------------------------------------------------------------------------------------------

class OutlookTests(unittest.TestCase):
    def setUp(self):
        self.real_connect = om.connect
        self.real_running = om.outlook_running
        self.real_keep = om.keep_open
        self.kept = []
        om.keep_open = lambda **kw: self.kept.append(kw) or {"keeper": "test"}

    def tearDown(self):
        om.connect = self.real_connect
        om.outlook_running = self.real_running
        om.keep_open = self.real_keep

    def use(self, ns):
        om.connect = lambda: (None, ns)
        om.outlook_running = lambda: True

    def test_fetch_returns_new_mail_oldest_first_and_skips_what_it_knows(self):
        mails = [Mail("m1", local(2026, 11, 5, 8)), Mail("m2", local(2026, 11, 5, 9)), Mail("m3", local(2026, 11, 5, 10)),
                 Mail("old", local(2026, 11, 4, 8)), Mail("report", local(2026, 11, 5, 9, 30), cls=46)]
        self.use(Namespace(mails))
        since = mt.iso_utc(mt.com_time_to_utc(local(2026, 11, 5, 7)))
        got = om.fetch({"since": since, "knownEntryIds": ["m2"]})
        self.assertEqual([m["entryId"] for m in got["messages"]], ["m1", "m3"])
        self.assertFalse(got["more"])
        self.assertEqual(got["waitedForSync"], 0.0, "Outlook was already running: no wait")
        capped = om.fetch({"since": since, "max": 1})
        self.assertEqual([m["entryId"] for m in capped["messages"]], ["m1"], "a backlog is worked through oldest first")
        self.assertTrue(capped["more"])
        rest = om.fetch({"since": since, "max": 5, "knownEntryIds": ["m1"]})
        self.assertEqual([m["entryId"] for m in rest["messages"]], ["m2", "m3"])

    def test_late_mail_older_than_the_newest_seen_is_still_fetched(self):
        # An email that reaches Outlook after newer ones (a slow sync) is still unknown, so it comes in.
        mails = [Mail("late", local(2026, 11, 6, 9, 23)), Mail("seen1", local(2026, 11, 6, 9, 59)), Mail("seen2", local(2026, 11, 6, 10, 26))]
        self.use(Namespace(mails))
        since = mt.iso_utc(mt.com_time_to_utc(local(2026, 11, 5, 10, 30)))
        got = om.fetch({"since": since, "knownEntryIds": ["seen1", "seen2"]})
        self.assertEqual([m["entryId"] for m in got["messages"]], ["late"])

    def test_after_starting_outlook_it_waits_for_the_mail_to_settle(self):
        class Clock:
            def __init__(self):
                self.t = 0.0

            def __call__(self):
                return self.t

            def sleep(self, s):
                self.t += s

        class Box:
            def __init__(self, counts):
                self.counts, self.calls = counts, 0

            @property
            def Items(self):
                self.calls += 1
                return Items([None] * self.counts(self.calls))

        clock = Clock()
        quiet_box = Box(lambda n: 5)
        self.assertEqual(om.wait_for_sync(quiet_box, sleep=clock.sleep, clock=clock), 15.0, "nothing new: the minimum wait")
        clock = Clock()
        busy_box = Box(lambda n: 5 + min(n, 8))   # mail keeps arriving until the 8th look
        waited = om.wait_for_sync(busy_box, sleep=clock.sleep, clock=clock)
        self.assertTrue(21 <= waited <= 33, waited)
        clock = Clock()
        endless = Box(lambda n: n)
        self.assertEqual(om.wait_for_sync(endless, timeout=45, sleep=clock.sleep, clock=clock), 45.0, "never longer than the timeout")

    def test_mail_json_has_sender_recipients_thread_and_attachment_text(self):
        attachments = [Attachment("logo.png", b"png", {om.PR_CONTENT_ID: "logo@1"}),
                       Attachment("notes.txt", b"Ship it on Friday."),
                       Attachment("photo.jpg", b"jpg")]
        mail = Mail("m1", local(2026, 11, 5, 9), body="Can you check?\n________________________________\nFrom: X\nSent: Y\nold",
                    attachments=attachments, sender_type="EX")
        got = om.mail_to_json(mail, {}, mt.com_time_to_utc(mail.ReceivedTime), "store-1")
        self.assertEqual(got["from"], {"name": "Ada Brook", "address": "ada@example.com"})
        self.assertEqual(got["to"], [{"name": "the owner", "address": "owner@example.com"}])
        self.assertEqual(got["cc"], [{"name": "Kai", "address": "kai@example.com"}])
        self.assertEqual((got["body"], got["importance"], got["unread"]), ("Can you check?", "high", True))
        self.assertTrue(got["history"].startswith("_____"))
        self.assertEqual([a["name"] for a in got["attachments"]], ["notes.txt", "photo.jpg"])
        self.assertEqual(got["attachments"][0]["text"], "Ship it on Friday.")
        self.assertIn("not a document type", got["attachments"][1]["note"])

    def test_reply_text_goes_above_the_thread(self):
        mail = Mail("m1", local(2026, 11, 5, 9))
        om.put_on_top(mail, "Thanks Ada,\n\nI'll look today.\n\nAB")
        self.assertTrue(mail.HTMLBody.startswith('<html><body lang=EN-IE><div style="font-family:Aptos'))
        self.assertIn("<p>Thanks Ada,</p><p>I&#x27;ll look today.</p><p>AB</p></div><p>quoted thread", mail.HTMLBody)
        mail.BodyFormat, mail.Body = 1, "> older"
        om.put_on_top(mail, "Plain reply")
        self.assertEqual(mail.Body, "Plain reply\r\n\r\n> older")

    def test_draft_saves_a_reply_without_a_category_and_never_sends(self):
        original = Mail("m1", local(2026, 11, 5, 9))
        reply = Mail("draft-1", local(2026, 11, 5, 9))
        reply.Categories = "Teddy Office, Client"   # as if Outlook had copied the original's categories
        original.Reply = lambda: reply
        self.use(Namespace([original]))
        before = Mail.saved
        got = om.draft({"replyTo": {"entryId": "m1"}, "body": "On it."})
        self.assertEqual(got["draftId"], "draft-1")
        self.assertEqual(reply.Categories, "Client", "no Teddy Office tag: a client's Outlook could show it")
        self.assertEqual(Mail.saved, before + 1)
        with self.assertRaises(om.BridgeError):
            om.draft({"replyTo": {"entryId": "m1"}, "body": "  "})
        with self.assertRaises(om.BridgeError, msg="every draft is a reply to an email"):
            om.draft({"body": "A new email", "to": ["someone@example.com"]})

    def test_tidy_marks_read_flags_and_files_but_never_into_deleted_items(self):
        mail = Mail("m1", local(2026, 11, 5, 9))
        ns = Namespace([mail])
        self.use(ns)
        om.tidy({"entryId": "m1", "action": "markRead"})
        self.assertFalse(mail.UnRead)
        om.tidy({"entryId": "m1", "action": "flag"})
        self.assertEqual(mail.marked, om.OL_MARK_NO_DATE)
        moved = om.tidy({"entryId": "m1", "action": "move", "folder": "Inbox/Clients/Client"})
        self.assertEqual((moved["entryId"], moved["folder"]), ("moved-m1", "Inbox/Clients/Client"))
        for bad in ("Deleted Items", "Deleted Items/Old", "Drafts", "Calendar", "Inbox/Nowhere", ""):
            with self.assertRaises(om.BridgeError, msg=bad):
                om.tidy({"entryId": "m1", "action": "move", "folder": bad})
        with self.assertRaises(om.BridgeError):
            om.tidy({"entryId": "m1", "action": "delete"})
        with self.assertRaises(om.BridgeError):
            om.tidy({"entryId": "gone", "action": "markRead"})

    def test_outlook_refusals_come_back_in_its_own_words(self):
        mail = Mail("m1", local(2026, 11, 5, 9))

        def refuse(mark):
            raise RuntimeError(-2147352567, "Exception occurred.", (4096, "Microsoft Outlook", "Draft items cannot be marked.", None, 0, -1), None)

        mail.MarkAsTask = refuse
        self.use(Namespace([mail]))
        with self.assertRaises(om.BridgeError) as caught:
            om.tidy({"entryId": "m1", "action": "flag"})
        self.assertEqual((caught.exception.code, str(caught.exception)), ("outlook", "Outlook said no: Draft items cannot be marked."))

    def test_folders_lists_mail_folders_only(self):
        self.use(Namespace([]))
        self.assertEqual(om.folders({})["folders"], ["Inbox", "Inbox/Clients", "Inbox/Clients/Client"])

    def test_every_change_keeps_outlook_open_until_it_reaches_the_server(self):
        original = Mail("m1", local(2026, 11, 5, 9))
        original.Reply = lambda: Mail("draft-1", local(2026, 11, 5, 9))
        self.use(Namespace([original]))
        self.assertEqual(om.draft({"replyTo": {"entryId": "m1"}, "body": "On it."})["upload"], {"keeper": "test"})
        self.assertEqual(om.tidy({"entryId": "m1", "action": "markRead"})["upload"], {"keeper": "test"})
        self.assertEqual(om.tidy({"entryId": "m1", "action": "move", "folder": "Inbox/Clients"})["folder"], "Inbox/Clients")
        self.assertEqual(len(self.kept), 3)
        for bad in ({"entryId": "m1", "action": "move", "folder": "Drafts"}, {"entryId": "gone", "action": "flag"}):
            with self.assertRaises(om.BridgeError):
                om.tidy(bad)
        with self.assertRaises(om.BridgeError):
            om.draft({"replyTo": {"entryId": "m1"}, "body": " "})
        om.fetch({"lookbackHours": 1})
        self.assertEqual(len(self.kept), 3, "nothing is held open for a change that didn't happen, or for reading")

    def test_no_code_sends_or_deletes(self):
        for name in ("outlook_mail.py", "outlook_keeper.py", "datadesk.py", "teddy_bridge.py", "mailtext.py", "bau.py", "bau_excel.py"):
            source = (HERE / name).read_text(encoding="utf-8")
            self.assertNotRegex(source, r"\.Send\s*\(", name)
            self.assertNotRegex(source, r"\.Delete\s*\(", name)
            self.assertNotRegex(source, r'"DELETE"', name)


class KeeperTests(unittest.TestCase):
    """Classic Outlook held open until a change has reached the server, so it shows in the new Outlook (10 Nov 2026)."""

    class Clock:
        def __init__(self):
            self.t = 0.0

        def __call__(self):
            return self.t

        def sleep(self, seconds):
            self.t += seconds

    class Session:
        def __init__(self, modes):
            self.modes, self.last = iter(modes), modes[-1]

        @property
        def ExchangeConnectionMode(self):
            return next(self.modes, self.last)

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.saved = (om.KEEP_FILE, om.KEEPER_LOCK, om.KEEPER_STATUS, om.connect)
        om.KEEP_FILE = os.path.join(self.dir, "keep.json")
        om.KEEPER_LOCK = os.path.join(self.dir, "keeper.lock")
        om.KEEPER_STATUS = os.path.join(self.dir, "keeper.json")

    def tearDown(self):
        om.KEEP_FILE, om.KEEPER_LOCK, om.KEEPER_STATUS, om.connect = self.saved
        import shutil

        shutil.rmtree(self.dir, ignore_errors=True)

    def hold(self, modes, until, max_seconds=900):
        clock = self.Clock()
        reason, connected = keeper.hold(self.Session(modes), lambda: until(clock.t), clock=clock, wait=clock.sleep,
                                        max_seconds=max_seconds, settle=60, poll=2)
        return reason, connected, clock.t

    def test_each_change_pushes_the_keep_time_back_and_one_keeper_serves_them_all(self):
        started = []
        first = om.keep_open(clock=lambda: 1000.0, start=lambda: started.append(1), running=False)
        self.assertEqual(first["keeper"], "started")
        self.assertEqual(om.read_json(om.KEEP_FILE)["until"], 1000.0 + om.KEEP_SECONDS)
        self.assertEqual(om.keep_open(clock=lambda: 1100.0, start=lambda: started.append(1), running=True)["keeper"], "running")
        self.assertEqual(om.read_json(om.KEEP_FILE)["until"], 1100.0 + om.KEEP_SECONDS, "a later change pushes the time back")
        om.keep_open(seconds=5, clock=lambda: 1101.0, start=lambda: started.append(1), running=True)
        self.assertEqual(om.read_json(om.KEEP_FILE)["until"], 1100.0 + om.KEEP_SECONDS, "and is never shortened")
        self.assertEqual(len(started), 1, "one keeper for all of them")

    def test_keep_open_never_fails_the_change_it_follows(self):
        def broken():
            raise OSError("no pythonw")

        self.assertEqual(om.keep_open(start=broken, running=False)["keeper"], "not started: no pythonw")

    @unittest.skipUnless(os.name == "nt", "Windows only: the keeper's lock and detached start use Windows APIs")
    def test_the_lock_tells_whether_a_keeper_is_running(self):
        self.assertFalse(om.keeper_running())
        held = om.try_lock()
        self.assertIsNotNone(held)
        try:
            self.assertTrue(om.keeper_running())
            self.assertIsNone(om.try_lock(), "a second keeper finds it locked")
            om.connect = lambda: self.fail("a second keeper must not touch Outlook")
            self.assertEqual(keeper.main(), 0, "and stops at once")
        finally:
            om.unlock(held)
        self.assertFalse(om.keeper_running(), "free again once the keeper lets go")

    def test_the_keeper_waits_for_outlook_to_connect_then_settle(self):
        reason, connected, ended = self.hold([400] * 45 + [700], lambda t: 0.0)
        self.assertEqual((reason, connected, ended), ("settled", 90.0, 150.0), "connected at 90 s, let go 60 s later")

    def test_a_later_change_keeps_outlook_open_longer(self):
        reason, connected, ended = self.hold([700], lambda t: 100.0 if t < 50 else 300.0)
        self.assertEqual((reason, connected, ended), ("settled", 0.0, 300.0))

    def test_the_keeper_gives_up_if_outlook_never_connects(self):
        self.assertEqual(self.hold([400], lambda t: 0.0), ("time limit", None, 900.0))

    @unittest.skipUnless(os.name == "nt", "Windows only: the keeper's lock and detached start use Windows APIs")
    def test_the_keeper_records_how_it_ended_and_lets_go_of_the_lock(self):
        def no_outlook():
            raise om.BridgeError("outlook", "Couldn't reach classic Outlook")

        om.connect = no_outlook
        self.assertEqual(keeper.main(), 0)
        status = om.read_json(om.KEEPER_STATUS)
        self.assertIn("Couldn't reach classic Outlook", status["reason"])
        self.assertTrue(status["started"] and status["ended"])
        self.assertFalse(om.keeper_running())

    @unittest.skipUnless(os.name == "nt", "Windows only: the keeper's lock and detached start use Windows APIs")
    def test_the_keeper_starts_hidden_detached_and_without_the_bridges_pipes(self):
        calls = []
        real = om.subprocess.Popen
        om.subprocess.Popen = lambda args, **kw: calls.append((args, kw))
        try:
            om.start_keeper()
        finally:
            om.subprocess.Popen = real
        (args, kw), = calls
        self.assertTrue(args[1].endswith("outlook_keeper.py"))
        self.assertIn(os.path.basename(args[0]).lower(), ("pythonw.exe", os.path.basename(sys.executable).lower()))
        for pipe in ("stdin", "stdout", "stderr"):
            self.assertEqual(kw[pipe], subprocess.DEVNULL, pipe)
        self.assertTrue(kw["creationflags"] & subprocess.DETACHED_PROCESS)


# ---- BAU: routine work ----------------------------------------------------------------------------------------

class SentMail(Mail):
    def __init__(self, entry, sent_on, subject, recipients):
        super().__init__(entry, sent_on, subject=subject)
        self.SentOn = sent_on
        self.Recipients = Collection(recipients)


class SentItems:
    def __init__(self, mails):
        self.mails = list(mails)

    def Sort(self, field, descending):
        self.mails.sort(key=lambda m: m.SentOn, reverse=descending)

    def __iter__(self):
        return iter(self.mails)


class Draft:
    def __init__(self):
        self.added, self.attached, self.saved, self.Categories = [], [], False, ""
        self.Subject = self.HTMLBody = ""
        outer = self

        class Recipients:
            def Add(self, address):
                r = Recipient("", address, 1)
                outer.added.append(r)
                return r

            def ResolveAll(self):
                return True

        class Attachments:
            def Add(self, path):
                outer.attached.append(path)

        self.Recipients, self.Attachments = Recipients(), Attachments()
        self.EntryID = "draft-1"

    @property
    def To(self):
        return "; ".join(r.Address for r in self.added if r.Type == 1)

    @property
    def CC(self):
        return "; ".join(r.Address for r in self.added if r.Type == 2)

    def Save(self):
        self.saved = True


class FakeTask:
    def __init__(self, path, user="you", state=3, result=0, last=None):
        self.Path, self.State, self.LastTaskResult, self.Enabled = path, state, result, True
        self.LastRunTime = last or local(1899, 12, 30)
        self.NextRunTime = local(2026, 11, 9, 7, 30)
        self.runs = 0

        class Principal:
            UserId = f"AzureAD\\{user}"

        class Definition:
            pass

        Definition.Principal = Principal
        self.Definition = Definition

    def Run(self, params):
        self.runs += 1
        self.State, self.LastRunTime = 4, local(2026, 11, 9, 10, 0)


class FakeScheduler:
    def __init__(self, tasks):
        self.tasks = {t.Path.lower(): t for t in tasks}

    def GetFolder(self, path):
        outer = self

        class TaskFolder:
            def GetTask(self, leaf):
                key = (path.rstrip("\\") + "\\" + leaf).lower()
                if key not in outer.tasks:
                    raise RuntimeError("The system cannot find the file specified.")
                return outer.tasks[key]

        return TaskFolder()


class BauTests(unittest.TestCase):
    def setUp(self):
        import bau
        import bau_excel

        self.bau, self.excel = bau, bau_excel
        self.saved = {name: getattr(bau, name) for name in ("connect", "table_rows", "mail_folders", "scheduler")}
        self.real_connect = om.connect
        self.real_keep = om.keep_open
        om.keep_open = lambda **kw: {"keeper": "test"}
        self.dir = tempfile.mkdtemp()
        os.environ["USERNAME"] = "you"

    def tearDown(self):
        for name, value in self.saved.items():
            setattr(self.bau, name, value)
        om.connect = self.real_connect
        om.keep_open = self.real_keep
        import shutil

        shutil.rmtree(self.dir, ignore_errors=True)

    def use_mail(self, sent, received):
        """sent and received: lists of (subject, when, who)."""
        bau = self.bau
        bau.connect = lambda: (None, type("NS", (), {"GetDefaultFolder": lambda self, n: "SENT" if n == bau.SENT else "INBOX"})())
        bau.mail_folders = lambda ns: ["INBOX", "ARCHIVE"]

        def rows(folder, columns, date_column, since, budget):
            source = sent if folder == "SENT" else [r for r in received if (folder == "INBOX") == (r[2] != "archive")]
            return columns, [(subject, when, who, "IPM.Note") for subject, when, who in source if when >= since]

        bau.table_rows = rows

    def test_templates_and_rhythms_for_discovery(self):
        bau = self.bau
        self.assertEqual(bau.template("RE: Impulse + Grocery Scorecards Week 44"), bau.template("Impulse + Grocery Scorecards - Week 41"))
        self.assertEqual(bau.template("Banneri Sales 03.11.2026"), "banneri sales <date>")
        weekly = [local(2026, 10, d, 13, 50) for d in (6, 13, 20, 27)] + [local(2026, 11, 3, 13, 50)]
        rhythm = bau.cadence(weekly, local(2026, 11, 7))
        self.assertEqual((rhythm["cadence"], rhythm["weekday"], rhythm["time"], rhythm["active"]), ("weekly", "Tue", "13:50", True))
        self.assertIsNone(bau.cadence(weekly[:2], local(2026, 11, 7)), "two isn't a rhythm")

    def test_status_counts_sent_and_received_mail_since_each_checks_time(self):
        self.use_mail(
            sent=[("Impulse + Grocery Scorecards Week 44", local(2026, 11, 3, 15, 10), "rhys@example.com"), ("October Monthly KPI Report", local(2026, 11, 4, 16), "tommy"), ("October Monthly KPI Report", local(2026, 11, 5, 9), "alan"), ("Impulse + Grocery Scorecards Week 43", local(2026, 10, 27, 15), "x")],
            received=[("Refresh failed: Client_Quarterly_KPIs has failed to refresh", local(2026, 11, 3, 7, 54), "Microsoft Power BI"), ("Banneri Sales 03.11.2026", local(2026, 11, 3, 9, 30), "archive")],
        )
        got = self.bau.status({"checks": [
            {"id": "a", "kind": "sent", "pattern": r"Impulse \+ Grocery Scorecards", "since": "2026-11-02T00:00:00"},
            {"id": "b", "kind": "sent", "pattern": "Monthly KPI Report", "since": "2026-11-01T00:00:00"},
            {"id": "c", "kind": "received", "pattern": "Quarterly_KPIs.*fail", "since": "2026-11-03T00:00:00"},
            {"id": "d", "kind": "received", "pattern": "Banneri Sales", "since": "2026-11-02T00:00:00"},
            {"id": "e", "kind": "sent", "pattern": "Nothing like this", "since": "2026-11-02T00:00:00"},
        ]})["answers"]
        self.assertEqual((got["a"]["count"], got["a"]["subject"], got["a"]["at"]), (1, "Impulse + Grocery Scorecards Week 44", "2026-11-03T15:10:00"))
        self.assertEqual((got["b"]["count"], got["b"]["at"]), (2, "2026-11-05T09:00:00"), "counted, newest first")
        self.assertTrue(got["c"]["found"])
        self.assertTrue(got["d"]["found"], "archived mail counts too")
        self.assertEqual(got["e"], {"found": False, "count": 0})
        with self.assertRaises(om.BridgeError):
            self.bau.status({"checks": [{"id": "x", "kind": "sent", "pattern": "(", "since": "2026-11-02T00:00:00"}]})

    def test_status_files_are_the_newest_match_since_the_checks_time(self):
        folder = os.path.join(self.dir, "Team Orders")
        os.makedirs(folder)
        for name, stamp in (("OrdersDetails_2026-10-19_2026-10-25.xlsx", datetime(2026, 10, 27, 11)), ("OrdersDetails_2026-10-26_2026-11-01.xlsx", datetime(2026, 11, 3, 13, 10)), ("notes.txt", datetime(2026, 11, 6))):
            path = os.path.join(folder, name)
            Path(path).write_text("x")
            os.utime(path, (stamp.timestamp(), stamp.timestamp()))
        got = self.bau.status({"checks": [
            {"id": "now", "kind": "file", "folder": folder, "pattern": "OrdersDetails_*.xlsx", "since": "2026-11-02T00:00:00"},
            {"id": "later", "kind": "file", "folder": folder, "pattern": "OrdersDetails_*.xlsx", "since": "2026-11-09T00:00:00"},
            {"id": "gone", "kind": "file", "folder": os.path.join(self.dir, "nope"), "pattern": "*.xlsx", "since": "2026-11-02T00:00:00"},
        ]})["answers"]
        self.assertEqual((got["now"]["found"], got["now"]["name"], got["now"]["changed"]), (True, "OrdersDetails_2026-10-26_2026-11-01.xlsx", "2026-11-03T13:10:00"))
        self.assertFalse(got["later"]["found"])
        self.assertIn("error", got["gone"])

    def test_status_reads_scheduled_tasks_through_the_task_scheduler(self):
        self.bau.scheduler = lambda: FakeScheduler([FakeTask("\\Client scorecards build", last=local(2026, 11, 2, 9, 7, 36))])
        got = self.bau.status({"checks": [{"id": "t", "kind": "task", "task": "Client scorecards build"}, {"id": "u", "kind": "task", "task": "\\Missing"}]})["answers"]
        self.assertEqual((got["t"]["lastRun"], got["t"]["lastResult"], got["t"]["lastResultText"], got["t"]["state"]), ("2026-11-02T09:07:36", 0, "finished OK", "ready"))
        self.assertEqual(got["u"], {"found": False})
        never = self.bau.task_info(FakeTask("\\New"))
        self.assertEqual((never["lastRun"], never["lastResultText"]), (None, "hasn't run yet"))

    def test_run_task_only_starts_his_own_task_from_the_register(self):
        mine, theirs = FakeTask("\\Client scorecards build"), FakeTask("\\Other", user="someone.else")
        self.bau.scheduler = lambda: FakeScheduler([mine, theirs, FakeTask("\\Microsoft\\Windows\\Defrag")])
        allowed = ["\\Client scorecards build", "\\Other", "\\Microsoft\\Windows\\Defrag"]
        with self.assertRaisesRegex(om.BridgeError, "re-runnable"):
            self.bau.run_task({"task": "\\Client ROI morning pull", "allowed": allowed})
        with self.assertRaisesRegex(om.BridgeError, "own tasks"):
            self.bau.run_task({"task": "\\Other", "allowed": allowed})
        with self.assertRaisesRegex(om.BridgeError, "own tasks"):
            self.bau.run_task({"task": "\\Microsoft\\Windows\\Defrag", "allowed": allowed})
        got = self.bau.run_task({"task": "Client scorecards build", "allowed": allowed})
        self.assertEqual((got["started"], mine.runs, got["state"]), (True, 1, "running"))
        again = self.bau.run_task({"task": "\\Client scorecards build", "allowed": allowed})
        self.assertEqual((again["started"], again["alreadyRunning"], mine.runs), (False, True, 1), "not started twice")

    def test_compose_saves_a_routine_draft_with_last_times_recipients_and_this_periods_files(self):
        weekly = os.path.join(self.dir, "W44")
        os.makedirs(weekly)
        for name in ("Client_Grocery_Scorecard_W44.pdf", "Client_Impulse_Scorecard_W44.pdf"):
            Path(weekly, name).write_bytes(b"%PDF")
        recent = datetime.now().replace(microsecond=0)
        last = SentMail("s1", recent - timedelta(days=10), "Impulse + Grocery Scorecards Week 43", [Recipient("Rhys", "rhys@example.com", 1), Recipient("Noel", "noel@example.com", 1), Recipient("Kai", "kai@example.com", 2), Recipient("Hidden", "bcc@example.com", 3)])
        other = SentMail("s2", recent - timedelta(days=7), "Lunch?", [Recipient("Pat", "pat@example.com", 1)])
        draft = Draft()
        sent_folder = Folder("Sent Items", "f-sent")
        sent_folder.Items = SentItems([last, other])
        ns = type("NS", (), {"GetDefaultFolder": lambda self, n: sent_folder})()
        app = type("App", (), {"CreateItem": lambda self, kind: draft})()
        om.connect = lambda: (app, ns)
        spec = {"folder": weekly, "pattern": "Client_*_Scorecard_W44.pdf", "since": "2026-11-02T00:00:00"}
        got = om.compose({"likeLast": r"Impulse \+ Grocery Scorecards", "subject": "Impulse + Grocery Scorecards Week 44", "body": "Hi all,\n\nAttached.", "attach": [spec]})
        self.assertTrue(draft.saved)
        self.assertEqual((draft.To, draft.CC), ("rhys@example.com; noel@example.com", "kai@example.com"), "To and CC copied, never BCC")
        self.assertEqual(draft.Subject, "Impulse + Grocery Scorecards Week 44")
        self.assertIn("<p>Attached.</p>", draft.HTMLBody)
        self.assertEqual(draft.Categories, "", "no Teddy Office tag: a client's Outlook could show it")
        self.assertEqual(len(draft.attached), 1, "the newest matching file")
        self.assertEqual(got["copiedFrom"]["subject"], "Impulse + Grocery Scorecards Week 43")
        stale = dict(spec, since="2099-01-01T00:00:00")
        with self.assertRaisesRegex(om.BridgeError, "isn't there yet"):
            om.compose({"likeLast": "Impulse", "subject": "s", "body": "b", "attach": [stale]})
        with self.assertRaisesRegex(om.BridgeError, "nobody to copy"):
            om.compose({"likeLast": "Never sent this", "subject": "s", "body": "b"})

    def test_export_writes_the_register_in_the_house_style(self):
        target = os.path.join(self.dir, "out", "BAU register.xlsx")
        pieces = [
            {"id": "BAU-011", "name": "Impulse + Grocery Scorecards to Client", "client": "Client", "area": "Client weekly", "cadence": "Weekly", "due": "Tue 14:00", "check": "Done when an email like “Impulse + Grocery Scorecards” is sent", "automation": "Partly", "automationNote": "Built on Monday", "owner": "You", "planner": True, "status": "Overdue", "evidence": "Nothing found yet.", "sop": "SOP.md", "notes": "", "active": True},
            {"id": "BAU-003", "name": "Quarterly KPIs refresh", "client": "Client", "area": "Daily refreshes", "cadence": "Daily", "due": "07:45 on working days", "check": "Problem if…", "automation": "Automatic", "automationNote": "Service refresh", "owner": "Automatic", "planner": False, "status": "OK", "evidence": "No failure seen.", "sop": "", "notes": "", "active": True},
        ]
        got = self.excel.export({"path": target, "generatedAt": "Mon 9 Nov 08:45", "pieces": pieces, "history": [{"period": "2026-W45", "pieceId": "BAU-011", "piece": "x", "status": "Done", "evidence": "", "at": "2026-11-08"}], "improvements": [], "evidence": [{"source": "Sent email", "what": "Impulse + Grocery Scorecards Week 44", "cadence": "weekly", "when": "Tue 13:51", "first": "2026-10-08", "last": "2026-11-03", "active": "Yes", "count": 4, "pieceId": "BAU-011"}]})
        self.assertEqual(got["sheets"], ["BAU calendar", "Summary", "Already automated", "Improvement ideas", "History", "Evidence"])
        from openpyxl import load_workbook

        wb = load_workbook(target)
        cal = wb["BAU calendar"]
        self.assertEqual((cal["A1"].value, cal["A1"].font.name, cal["A1"].font.sz, cal["A1"].font.b), ("BAU register: the routine work", "Aptos", 20, True))
        self.assertEqual(cal["A4"].fill.start_color.rgb[-6:], "2B2A28")
        self.assertEqual(cal["A4"].font.color.rgb[-6:], "FAF7F2")
        self.assertEqual(cal["A4"].border.bottom.style, "medium")
        self.assertEqual(cal["A3"].value, "The piece")
        self.assertEqual(cal.freeze_panes, "C5")
        self.assertEqual(cal.auto_filter.ref, "A4:N6")
        self.assertFalse(cal.sheet_view.showGridLines)
        self.assertEqual(cal.sheet_properties.tabColor.rgb[-6:], "2B2A28")
        self.assertEqual(cal["K5"].font.color.rgb[-6:], "8A3E1C", "overdue reads in bold rust")
        self.assertEqual(wb["Summary"].sheet_properties.tabColor.rgb[-6:], "B5532A")
        self.assertEqual(wb["Evidence"]["A1"].value, "Source")
        # openpyxl forgets merged cells' styles when it reads a file back, so those are checked in the sheet's XML.
        self.assertTrue(all(c.font.name == "Aptos" for row in cal.iter_rows(min_row=1, max_row=8, max_col=14) for c in row if type(c).__name__ != "MergedCell"))
        import re
        import zipfile

        xml = zipfile.ZipFile(target).read("xl/worksheets/sheet1.xml").decode()
        band = dict(re.findall(r'<c r="([A-N]3)" s="(\d+)"', xml))
        self.assertEqual(len(band), 14, "every cell of the band row is written with its style")
        self.assertEqual(len(set(band[c] for c in ("A3", "B3", "C3", "D3"))), 1, "the merged cells share the band's style")
        with self.assertRaises(om.BridgeError):
            self.excel.export({"path": os.path.join(self.dir, "x.csv")})

    def test_the_bridge_knows_the_bau_commands(self):
        for name in ("bau.discover", "bau.status", "bau.runTask", "bau.export", "mail.compose"):
            self.assertIn(name, teddy_bridge.COMMANDS)


# ---- Data Desk -----------------------------------------------------------------------------------------------

FAKE_TENANT = '''
CALLS = []
TICKETS = []
EVENTS = []
GRAPH_CALLS = []
PLANS = [{"id": "PlanAAAAAAAAAAAAAAAAAAAA1", "title": "Data Team Project Management"}]
BUCKETS = [{"id": "b-backlog", "name": "Backlog"}, {"id": "b-requests", "name": "Requests"}]
def load_config():
    return {"mode": "test", "owner": "owner@example.com", "list_ids": {"test": {"Tickets": "t-guid", "Events": "e-guid"}}}
def sharepoint(cfg, method, uri, body=None, site=None, headers=None):
    CALLS.append((method, uri, body))
    if method == "GET" and "t-guid" in uri:
        if "TicketId eq '" in uri:
            wanted = uri.split("TicketId eq '")[1].split("'")[0]
            return {"value": [t for t in TICKETS if t["TicketId"] == wanted][:1]}
        return {"value": list(TICKETS)}
    if method == "GET":
        return {"value": list(EVENTS)}
    return {"Id": 99}
class Graph:
    def __init__(self, cfg):
        self.cfg = cfg
    def call(self, method, path, body=None, headers=None):
        GRAPH_CALLS.append((method, path, body, headers))
        if method == "POST" and path == "/planner/tasks":
            return {"id": "task-1", **body}, {}
        if method == "PATCH":
            return None, {}
        raise RuntimeError("Graph " + method + " " + path + " -> 404")
    def get(self, path, headers=None):
        GRAPH_CALLS.append(("GET", path, None, headers))
        route = path.split("?")[0]
        if route == "/me/planner/plans":
            return {"value": list(PLANS)}
        if route.startswith("/planner/plans/"):
            plan_id = route.split("/")[3]
            if route.endswith("/buckets"):
                return {"value": list(BUCKETS)}
            for plan in PLANS:
                if plan["id"] == plan_id:
                    return plan
            raise RuntimeError("Graph GET " + path + " -> 404")
        if route == "/me":
            return {"id": "user-1", "displayName": "the owner"}
        if route.startswith("/planner/tasks/") and route.endswith("/details"):
            return {"@odata.etag": 'W/"etag-1"'}
        raise RuntimeError("Graph GET " + path + " -> 404")
'''


class DataDeskTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.mkdtemp(prefix="teddy-dd-")
        os.makedirs(os.path.join(cls.folder, "tools"))
        os.makedirs(os.path.join(cls.folder, "config"))
        Path(cls.folder, "tools", "tenant.py").write_text(FAKE_TENANT, encoding="utf-8")
        Path(cls.folder, "config", "request_types.csv").write_text(
            "TypeId,Name,Kind,NeedsApproval\n5,Data pull or analysis,analyst,no\n", encoding="utf-8")
        Path(cls.folder, "config", "clients.csv").write_text("ClientId,Name\nOTHERCLIENT,Otherclient\n", encoding="utf-8")
        sys.modules.pop("tenant", None)
        datadesk.environment({"folder": cls.folder})
        cls.tenant = sys.modules["tenant"]

    def setUp(self):
        self.tenant.CALLS.clear()
        self.tenant.TICKETS[:] = [
            {"ID": 7, "TicketId": "DD-0007", "Title": "Pull store list", "Status": "New", "Priority": "Medium",
             "OwnerEmail": "owner@example.com", "NeededBy": "2026-11-10"},
            {"ID": 8, "TicketId": "DD-0008", "Title": "Broken KPI", "Status": "In progress", "Priority": "Urgent",
             "OwnerEmail": "owner@example.com"},
            {"ID": 9, "TicketId": "DD-0009", "Title": "Done", "Status": "Closed", "Priority": "Low", "OwnerEmail": "owner@example.com"},
            {"ID": 10, "TicketId": "DD-0010", "Title": "Not mine", "Status": "New", "Priority": "Low", "OwnerEmail": "x@example.com"},
        ]

    def test_tickets_are_mine_open_and_most_pressing_first(self):
        got = datadesk.tickets({"folder": self.folder})
        self.assertEqual([t["ticketId"] for t in got["tickets"]], ["DD-0008", "DD-0007"])
        self.assertEqual(got["mode"], "test")

    def test_an_event_is_written_like_an_owner_card_button(self):
        got = datadesk.event({"folder": self.folder, "ticketId": "DD-0007", "eventType": "QuestionAsked",
                              "message": "Which stores?", "data": "Teddy Office: Barnaby's draft, OK'd by you"})
        self.assertEqual((got["eventType"], got["eventItemId"]), ("QuestionAsked", 99))
        method, uri, body = self.tenant.CALLS[-1]
        self.assertEqual((method, "e-guid" in uri), ("POST", True))
        self.assertEqual({k: body[k] for k in ("TicketId", "TicketItemId", "EventType", "ActorEmail", "ActorRole", "Source", "Message")},
                         {"TicketId": "DD-0007", "TicketItemId": 7, "EventType": "QuestionAsked", "ActorEmail": "owner@example.com",
                          "ActorRole": "Team", "Source": "Card", "Message": "Which stores?"})

    def test_events_are_checked_before_anything_is_written(self):
        bad = [{"eventType": "Declined", "message": "no"}, {"eventType": "UpdatePosted", "message": ""},
               {"eventType": "MarkedDone", "message": "Sent the file", "effort": "ages"},
               {"ticketId": "DD-0009", "eventType": "Started"}, {"ticketId": "DD-0404", "eventType": "Started"}]
        for request in bad:
            with self.assertRaises(om.BridgeError, msg=str(request)):
                datadesk.event({"folder": self.folder, "ticketId": "DD-0007", **request})
        self.assertFalse([c for c in self.tenant.CALLS if c[0] == "POST"])
        done = datadesk.event({"folder": self.folder, "ticketId": "DD-0008", "eventType": "MarkedDone",
                               "message": "Fixed the filter", "effort": "Half a day"})
        self.assertEqual(done["eventType"], "MarkedDone")
        self.assertEqual(self.tenant.CALLS[-1][2]["ToValue"], "Half a day")

    def test_a_new_ticket_needs_known_values(self):
        good = {"folder": self.folder, "title": "Store list for Otherclient", "requesterEmail": "ada@example.com",
                "requestType": "Data pull or analysis", "neededByChoice": "this_week", "clientId": "OTHERCLIENT"}
        self.assertEqual(datadesk.create_ticket(good)["itemId"], 99)
        body = self.tenant.CALLS[-1][2]
        self.assertEqual((body["Channel"], body["LoggedByEmail"], body["Status"]), ("Email", "owner@example.com", "New"))
        for change in ({"requestType": "Magic"}, {"neededByChoice": "soon"}, {"clientId": "NOPE"}, {"requesterEmail": "ada"}):
            with self.assertRaises(om.BridgeError, msg=str(change)):
                datadesk.create_ticket({**good, **change})

    def test_a_missing_data_desk_folder_is_a_config_error(self):
        with self.assertRaises(om.BridgeError) as caught:
            datadesk.tickets({"folder": os.path.join(self.folder, "nowhere")})
        self.assertEqual(caught.exception.code, "config")


# ---- Planner (the owner's own actions) ---------------------------------------------------------------------

class PlannerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.mkdtemp(prefix="teddy-planner-")
        os.makedirs(os.path.join(cls.folder, "tools"))
        Path(cls.folder, "tools", "tenant.py").write_text(FAKE_TENANT, encoding="utf-8")
        sys.modules.pop("tenant", None)
        datadesk.tenant_module({"folder": cls.folder})
        cls.tenant = sys.modules["tenant"]

    def setUp(self):
        self.tenant.GRAPH_CALLS.clear()
        self.request = {"folder": self.folder, "plan": "Data Team Project Management", "bucket": "Backlog"}

    def writes(self):
        return [c for c in self.tenant.GRAPH_CALLS if c[0] != "GET"]

    def test_adds_one_task_assigned_to_john_paul_with_a_due_date_and_a_note(self):
        got = planner.add_task({**self.request, "title": "  Sign off the  Otherclient store list ", "due": "2026-11-10",
                                "notes": "Ada needs his OK.\n\nFrom M-0042."})
        self.assertEqual(got, {"taskId": "task-1", "plan": "Data Team Project Management", "bucket": "Backlog",
                               "title": "Sign off the Otherclient store list", "due": "2026-11-10", "assignedTo": "the owner"})
        (post, patch) = self.writes()
        self.assertEqual((post[0], post[1]), ("POST", "/planner/tasks"))
        body = post[2]
        self.assertEqual((body["planId"], body["bucketId"], body["dueDateTime"]), ("PlanAAAAAAAAAAAAAAAAAAAA1", "b-backlog", "2026-11-10T12:00:00Z"))
        self.assertEqual(list(body["assignments"]), ["user-1"])
        self.assertEqual((patch[0], patch[1], patch[2]), ("PATCH", "/planner/tasks/task-1/details", {"description": "Ada needs his OK.\n\nFrom M-0042."}))
        self.assertEqual(patch[3]["If-Match"], 'W/"etag-1"')

    def test_finds_the_plan_by_id_too_and_leaves_out_what_was_not_given(self):
        got = planner.add_task({**self.request, "plan": "PlanAAAAAAAAAAAAAAAAAAAA1", "bucket": "requests", "title": "Call Kai"})
        self.assertEqual((got["bucket"], got["due"]), ("Requests", None))
        (post,) = self.writes()
        self.assertNotIn("dueDateTime", post[2])

    def test_never_starts_a_title_with_dd_so_the_data_desk_sync_leaves_it_alone(self):
        got = planner.add_task({**self.request, "title": "DD-0042 follow-up with Ada"})
        self.assertEqual(got["title"], "Action: DD-0042 follow-up with Ada")

    def test_checks_everything_before_writing(self):
        bad = [{"title": ""}, {"title": "x", "due": "10/11/2026"}, {"title": "x", "due": "2026-02-30"},
               {"title": "x", "bucket": "Someday"}, {"title": "x", "plan": "Not my plan"}]
        for change in bad:
            with self.assertRaises(om.BridgeError, msg=str(change)) as caught:
                planner.add_task({**self.request, **change})
            self.assertIn(caught.exception.code, ("input", "planner"))
        self.assertEqual(self.writes(), [])
        with self.assertRaises(om.BridgeError) as caught:
            planner.add_task({**self.request, "title": "x", "bucket": "Someday"})
        self.assertIn('"Backlog", "Requests"', str(caught.exception))

    def test_the_check_names_the_plan_and_bucket(self):
        self.assertEqual(planner.check(self.request), {"plan": "Data Team Project Management", "bucket": "Backlog"})
        self.assertEqual(self.writes(), [])

    def test_the_bridge_knows_the_planner_commands(self):
        self.assertIn("planner.addTask", teddy_bridge.COMMANDS)
        self.assertIn("planner.check", teddy_bridge.COMMANDS)
        report = teddy_bridge.check({"outlook": False, "folder": self.folder, "dataDesk": False, **{k: self.request[k] for k in ("plan", "bucket")}})
        self.assertNotIn("dataDesk", report)
        self.assertEqual(report["planner"], {"ok": True, "plan": "Data Team Project Management", "bucket": "Backlog"})


# ---- reading the web (research) ------------------------------------------------------------------------------

class WebFetchTests(unittest.TestCase):
    def test_reads_pages_side_by_side_and_reports_failures_per_page(self):
        import http.server
        import threading

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path == "/feed":
                    body = "<rss><item><title>Caf\u00e9 news</title></item></rss>".encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/rss+xml; charset=utf-8")
                    self.end_headers()
                    self.wfile.write(body)
                else:
                    self.send_response(404)
                    self.end_headers()

            def log_message(self, *args):
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_address[1]}"
        try:
            got = teddy_bridge.run("web.fetch", json.dumps({"urls": [f"{base}/feed", f"{base}/missing", "file:///C:/secret.txt"]}))
        finally:
            server.shutdown()
        self.assertTrue(got["ok"])
        feed, missing, local_file = got["data"]["pages"]
        self.assertTrue(feed["ok"])
        self.assertIn("Caf\u00e9 news", feed["text"])
        self.assertEqual((missing["ok"], missing["status"]), (False, 404))
        self.assertFalse(local_file["ok"], "only http(s): no local files")
        self.assertEqual(teddy_bridge.run("web.fetch", "{}")["code"], "input")


# ---- the protocol --------------------------------------------------------------------------------------------

class ProtocolTests(unittest.TestCase):
    def test_bad_requests_get_a_json_error(self):
        self.assertEqual(teddy_bridge.run("nope", "")["code"], "input")
        self.assertEqual(teddy_bridge.run("mail.fetch", "{not json")["code"], "input")
        self.assertEqual(teddy_bridge.run("mail.fetch", "[1]")["code"], "input")

    def test_the_script_answers_with_one_json_object(self):
        done = subprocess.run([sys.executable, str(HERE / "teddy_bridge.py"), "check"], input=b'{"outlook": false}',
                              capture_output=True, timeout=60)
        answer = json.loads(done.stdout.decode("utf-8"))
        self.assertTrue(answer["ok"])
        self.assertIn("python", answer["data"])


if __name__ == "__main__":
    unittest.main()
