"""Tests for the summary email (outlook_notify.py), routine drafts that are already in Drafts, and the untagged drafts.
Fake Outlook objects: nothing real is touched.

Run with: py -3 -m unittest discover -s bridge -p "test_*.py"
"""
from __future__ import annotations

import re
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import bau  # noqa: E402
import outlook_mail as om  # noqa: E402
import outlook_notify  # noqa: E402
import teddy_bridge  # noqa: E402

ME = "owner@example.com"
ME_X500 = "/o=ExchangeLabs/ou=Exchange Administrative Group/cn=Recipients/cn=owner"


class Accessor:
    def __init__(self, props):
        self.props = props

    def GetProperty(self, name):
        if name not in self.props:
            raise RuntimeError("property not found")
        return self.props[name]


class Recipient:
    def __init__(self, address):
        # Outlook resolves your own address to your Exchange entry: Address is the X500 one, PR_SMTP the SMTP one.
        mine = address.lower() == ME
        self.Address = ME_X500 if mine else address
        self.Type = 1
        self.PropertyAccessor = Accessor({om.PR_SMTP: address})


class Recipients:
    def __init__(self, resolves_to=None, resolves=True):
        self.items: list[Recipient] = []
        self.resolves_to, self.resolves = resolves_to, resolves

    def Add(self, address):
        recipient = Recipient(self.resolves_to or address)
        self.items.append(recipient)
        return recipient

    def ResolveAll(self):
        return self.resolves

    @property
    def Count(self):
        return len(self.items)

    def Item(self, i):
        return self.items[i - 1]


class Items(list):
    """An Outlook Items collection: a list that sorts by a [Field], newest first when descending."""

    def Sort(self, field, descending=False):
        self.sort(key=lambda item: getattr(item, field.strip("[]")), reverse=bool(descending))


class Folder:
    def __init__(self, items=()):
        self.items = list(items)

    @property
    def Items(self):
        return Items(self.items)


class Unreadable(Folder):
    @property
    def Items(self):
        raise RuntimeError("the folder isn't available offline")


class Outbox(Folder):
    """Outlook hands an email to the server after `polls` looks at the Outbox."""

    def __init__(self, polls, items=()):
        super().__init__(items)
        self.polls = polls

    @property
    def Items(self):
        if self.polls <= 0:
            self.items.clear()
        self.polls -= 1
        return Items(self.items)


class Sent:
    """An email in Sent Items (or one waiting in the Outbox): its subject, and when it went or was made."""

    def __init__(self, subject, minutes_ago):
        self.Subject, self.Class = subject, om.OL_MAIL
        self.SentOn = self.CreationTime = datetime.now().replace(microsecond=0) - timedelta(minutes=minutes_ago)


class Message:
    def __init__(self, outbox, recipients):
        self.outbox, self.Recipients = outbox, recipients
        self.Subject = self.HTMLBody = self.CC = self.BCC = ""
        self.CreationTime = self.SentOn = datetime.now().replace(microsecond=0)
        self.sends = 0

    def Send(self):
        self.sends += 1
        self.outbox.items.append(self)


class App:
    def __init__(self, message):
        self.message, self.created = message, 0

    def CreateItem(self, kind):
        self.created += 1
        return self.message


class ExchangeUser:
    PrimarySmtpAddress = ME


class Entry:
    def __init__(self, user):
        self.user = user

    def GetExchangeUser(self):
        if isinstance(self.user, Exception):
            raise self.user
        return self.user


class CurrentUser:
    def __init__(self, user=ExchangeUser()):
        self.Address = ME_X500
        self.AddressEntry = Entry(user)


class Account:
    SmtpAddress = ME


class Accounts:
    def Item(self, i):
        return Account()


class Namespace:
    def __init__(self, outbox, user=ExchangeUser(), drafts=(), sent=None):
        self.CurrentUser, self.Accounts = CurrentUser(user), Accounts()
        self.folders = {om.OUTBOX: outbox, om.DRAFTS: Folder(drafts), om.SENT: sent if isinstance(sent, Folder) else Folder(sent or ())}

    def GetDefaultFolder(self, number):
        return self.folders[number]


class Clock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t

    def sleep(self, seconds):
        self.t += seconds


class NotifyTests(unittest.TestCase):
    def setUp(self):
        self.real_connect = om.connect
        self.had_keep = hasattr(om, "keep_open")
        self.real_keep = getattr(om, "keep_open", None)
        self.kept = 0

        def keep(**kw):
            self.kept += 1
            return {"keeper": "test"}

        om.keep_open = keep

    def tearDown(self):
        om.connect = self.real_connect
        if self.had_keep:
            om.keep_open = self.real_keep
        elif hasattr(om, "keep_open"):
            del om.keep_open

    def outlook(self, polls=0, resolves_to=None, resolves=True, user=ExchangeUser(), sent=None, waiting=()):
        outbox = Outbox(polls, waiting)
        message = Message(outbox, Recipients(resolves_to, resolves))
        app, ns = App(message), Namespace(outbox, user, sent=sent)
        om.connect = lambda: (app, ns)
        return app, ns, message

    def send(self, req, **kw):
        clock = Clock()
        return outlook_notify.notify(req, sleep=clock.sleep, clock=clock)

    def test_sends_once_to_your_own_address_and_nobody_else(self):
        _, _, message = self.outlook(polls=2)
        got = self.send({"subject": "Teddy Office summary, 13:00:  2 need you", "html": "<p>Hello</p>"})
        self.assertEqual(message.sends, 1)
        self.assertEqual([r.PropertyAccessor.props[om.PR_SMTP] for r in message.Recipients.items], [ME])
        self.assertEqual(message.Recipients.items[0].Type, 1, "on the To line")
        self.assertEqual((message.CC, message.BCC), ("", ""))
        self.assertEqual((message.Subject, message.HTMLBody), ("Teddy Office summary, 13:00: 2 need you", "<p>Hello</p>"))
        self.assertEqual((got["to"], got["outbox"], got["waited"]), (ME, "empty", 6.0))
        self.assertEqual((got["upload"], self.kept), ({"keeper": "test"}, 1), "Outlook is held open until it has gone")

    def test_an_email_still_in_the_outbox_is_reported_not_retried(self):
        _, _, message = self.outlook(polls=10**6)
        got = self.send({"subject": "Teddy Office summary", "html": "<p>x</p>"})
        self.assertEqual(message.sends, 1)
        self.assertTrue(got["outbox"].startswith("still in the Outbox"), got["outbox"])
        self.assertGreaterEqual(got["waited"], outlook_notify.OUTBOX_WAIT_SECONDS)

    def test_a_request_that_names_anyone_is_refused_before_outlook_is_touched(self):
        touched = []
        om.connect = lambda: touched.append(1)
        for key in ("to", "cc", "bcc", "recipients", "replyTo"):
            with self.assertRaisesRegex(om.BridgeError, "own address", msg=key):
                self.send({"subject": "Teddy Office summary", "html": "<p>x</p>", key: ["someone@example.com"]})
        self.assertEqual(touched, [])

    def test_empty_or_huge_summaries_are_refused(self):
        app, _, message = self.outlook()
        for req in ({"subject": " ", "html": "<p>x</p>"}, {"subject": "Teddy Office summary", "html": "  "}, {}):
            with self.assertRaises(om.BridgeError):
                self.send(req)
        with self.assertRaisesRegex(om.BridgeError, "too long"):
            self.send({"subject": "Teddy Office summary", "html": "x" * (outlook_notify.MAX_HTML_CHARS + 1)})
        self.assertEqual((app.created, message.sends), (0, 0))

    def test_it_never_sends_when_outlook_resolves_the_address_to_someone_else(self):
        _, _, message = self.outlook(resolves_to="client@example.com")
        with self.assertRaisesRegex(om.BridgeError, "isn't your own address"):
            self.send({"subject": "Teddy Office summary", "html": "<p>x</p>"})
        self.assertEqual(message.sends, 0)
        _, _, message = self.outlook(resolves=False)
        with self.assertRaisesRegex(om.BridgeError, "couldn't resolve"):
            self.send({"subject": "Teddy Office summary", "html": "<p>x</p>"})
        self.assertEqual(message.sends, 0)

    def test_it_never_sends_with_anyone_copied_in(self):
        _, _, message = self.outlook()
        message.CC = "kai@example.com"
        with self.assertRaisesRegex(om.BridgeError, "copy anyone"):
            self.send({"subject": "Teddy Office summary", "html": "<p>x</p>"})
        self.assertEqual(message.sends, 0)

    def test_your_address_comes_from_the_account_when_exchange_doesnt_say(self):
        _, ns, message = self.outlook(user=RuntimeError("offline"))
        self.assertEqual(outlook_notify.own_address(ns), ME)
        self.send({"subject": "Teddy Office summary", "html": "<p>x</p>"})
        self.assertEqual(message.sends, 1)

    def test_without_the_keeper_it_still_sends(self):
        del om.keep_open
        _, _, message = self.outlook()
        got = self.send({"subject": "Teddy Office summary", "html": "<p>x</p>"})
        self.assertEqual((message.sends, got["upload"]), (1, None))

    # A try the office gave up on (the PC slept mid-send) may have gone all the same: the retry names it.
    EARLIER = "Teddy Office summary, 13:00: 16 need you, 2 drafts to check, 2 done"

    def retry(self, minutes_ago=50):
        since = (datetime.now(timezone.utc) - timedelta(minutes=minutes_ago)).isoformat()
        return {"subject": "Teddy Office summary, 14:03: 18 need you, 2 done", "html": "<p>x</p>",
                "earlier": {"since": since, "subjects": [self.EARLIER]}}

    def test_a_retry_sends_nothing_when_the_earlier_try_went_after_all(self):
        app, _, message = self.outlook(sent=[Sent("Something else", 1), Sent(" Teddy Office summary,  13:00: 16 need you, 2 drafts to check, 2 done", 45)])
        got = self.send(self.retry())
        self.assertEqual((app.created, message.sends), (0, 0), "not sent twice")
        self.assertEqual((got["already"], got["subject"], got["where"]), (True, self.EARLIER, "sent"))
        self.assertRegex(got["sentAt"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")

    def test_an_earlier_try_waiting_in_the_outbox_counts_as_gone(self):
        app, _, message = self.outlook(polls=10**6, waiting=[Sent(self.EARLIER, 40)])
        got = self.send(self.retry())
        self.assertEqual((app.created, message.sends), (0, 0))
        self.assertEqual((got["already"], got["where"], got["sentAt"]), (True, "outbox", None))

    def test_a_retry_sends_when_the_earlier_try_isnt_there(self):
        # The same subject a day ago is another day's summary, not this try.
        _, _, message = self.outlook(sent=[Sent("Teddy Office summary, 12:14: 16 need you, 2 done", 30), Sent(self.EARLIER, 24 * 60)])
        got = self.send(self.retry())
        self.assertEqual(message.sends, 1)
        self.assertNotIn("already", got)
        self.assertNotIn("unchecked", got)

    def test_when_sent_items_cant_be_read_it_sends_and_says_so(self):
        _, _, message = self.outlook(sent=Unreadable())
        got = self.send(self.retry())
        self.assertEqual(message.sends, 1, "a second copy is better than no summary")
        self.assertIn("couldn't look in Sent Items", got["unchecked"])

    def test_without_earlier_tries_it_doesnt_look_in_sent_items(self):
        for req in ({}, {"earlier": {"since": "not a time", "subjects": [self.EARLIER]}}, {"earlier": "13:00"}):
            _, _, message = self.outlook(sent=Unreadable())
            got = self.send({"subject": "Teddy Office summary", "html": "<p>x</p>", **req})
            self.assertEqual(message.sends, 1, req)
            self.assertNotIn("unchecked", got, req)


class SendingStaysInOnePlaceTests(unittest.TestCase):
    def test_outlook_notify_is_the_only_bridge_file_that_sends(self):
        for path in sorted(HERE.glob("*.py")):
            if path.name.startswith("test_"):
                continue
            sends = len(re.findall(r"\.Send\s*\(", path.read_text(encoding="utf-8")))
            self.assertEqual(sends, 1 if path.name == "outlook_notify.py" else 0, path.name)

    def test_only_mail_notify_reaches_it(self):
        self.assertIs(teddy_bridge.COMMANDS["mail.notify"], outlook_notify.notify)
        reaching = sorted(name for name, fn in teddy_bridge.COMMANDS.items() if getattr(fn, "__module__", "") == "outlook_notify")
        self.assertEqual(reaching, ["mail.notify"])


class Draft:
    def __init__(self, subject, sent=False, attachments=()):
        self.Subject, self.Sent, self.Class, self.EntryID = subject, sent, om.OL_MAIL, "existing-1"
        self.To, self.CC = "rhys@example.com; noel@example.com", "kai@example.com"

        class Attachment:
            def __init__(self, name):
                self.FileName = name

        class Attachments:
            def __init__(self, names):
                self.items = [Attachment(n) for n in names]

            @property
            def Count(self):
                return len(self.items)

            def Item(self, i):
                return self.items[i - 1]

        self.Attachments = Attachments(attachments)


class ComposeTests(unittest.TestCase):
    def setUp(self):
        self.real_connect = om.connect

    def tearDown(self):
        om.connect = self.real_connect

    def test_a_routine_draft_already_in_drafts_isnt_saved_twice(self):
        existing = Draft("Impulse and Grocery P11 Scorecards", attachments=["Client-Grocery-P11.pdf", "Client-Impulse-P11.pdf"])
        ns = Namespace(Outbox(0), drafts=[Draft("Something else"), Draft("Impulse and Grocery P11 Scorecards", sent=True), existing])
        app = App(None)
        om.connect = lambda: (app, ns)
        got = om.compose({"likeLast": r"Impulse and Grocery P\d+ Scorecards", "subject": "Impulse and  Grocery P11 Scorecards", "body": "Hi all",
                          "attach": [{"folder": "C:\\nowhere", "pattern": "x.pdf"}]})
        self.assertTrue(got["existing"])
        self.assertEqual((got["draftId"], got["attachments"]), ("existing-1", ["Client-Grocery-P11.pdf", "Client-Impulse-P11.pdf"]))
        self.assertEqual(app.created, 0, "no second draft")

    def test_without_one_it_goes_on_to_look_for_the_files(self):
        ns = Namespace(Outbox(0), drafts=[Draft("Impulse and Grocery P10 Scorecards")])
        om.connect = lambda: (App(None), ns)
        with self.assertRaisesRegex(om.BridgeError, "no file matching"):
            om.compose({"likeLast": "x", "subject": "Impulse and Grocery P11 Scorecards", "body": "Hi", "attach": [{"folder": str(HERE), "pattern": "nothing-*.pdf"}]})


class DiscoveryTests(unittest.TestCase):
    def test_the_offices_own_summary_isnt_routine_work(self):
        self.assertTrue(bau.OFFICE_SUMMARY.match("Teddy Office summary, 13:00: 2 need you, 1 draft to check, 4 done"))
        for subject in ("RE: Teddy Office summary", "Impulse and Grocery P11 Scorecards", "Teddy Office summaryish"):
            self.assertFalse(bau.OFFICE_SUMMARY.match(subject), subject)


if __name__ == "__main__":
    unittest.main()
