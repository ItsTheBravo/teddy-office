"""Tests for the morning start (scripts/start-office.py): when it opens the office and when it leaves it be. Stand-in
processes, a fixed clock, a heartbeat and log in a temporary folder, and dry runs only: nothing is opened.

Run with: py -3 -m unittest discover -s bridge -p "test_*.py"
"""
from __future__ import annotations

import importlib.util
import json
import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "start-office.py"
spec = importlib.util.spec_from_file_location("start_office", SCRIPT)
so = importlib.util.module_from_spec(spec)
spec.loader.exec_module(so)

MORNING, END = (8, 30), (17, 0)
# Tuesday 10 November 2026, local time.
TUESDAY = datetime(2026, 11, 10)
MONDAY = datetime(2026, 11, 9)


def at(day: datetime, hours: int, minutes: int = 0, seconds: int = 0) -> datetime:
    return day.replace(hour=hours, minute=minutes, second=seconds)


def utc(local: datetime) -> datetime:
    return local.astimezone(timezone.utc)


class NotNow(unittest.TestCase):
    def test_opens_on_a_working_day_unless_you_closed_it_that_day(self):
        self.assertIsNone(so.not_now(at(TUESDAY, 8, 30, 1), None, MORNING, END), "never closed")
        self.assertIsNone(so.not_now(at(TUESDAY, 9, 1), None, MORNING, END), "stopped without being closed")
        self.assertIsNone(so.not_now(at(TUESDAY, 8, 43), at(MONDAY, 17, 30), MORNING, END), "closed yesterday")
        self.assertIsNone(so.not_now(at(TUESDAY, 8, 30, 1), at(TUESDAY, 8, 10), MORNING, END), "closed before 08:30")

    def test_closed_by_you_today_stays_closed(self):
        why = so.not_now(at(TUESDAY, 11), at(TUESDAY, 10, 12), MORNING, END)
        self.assertEqual(why, "you closed it at 10:12, so it stays closed until the next working morning")

    def test_the_0830_run_may_be_a_little_early(self):
        self.assertIsNone(so.not_now(at(TUESDAY, 8, 29, 30), None, MORNING, END))

    def test_not_at_weekends_before_the_start_or_after_the_working_day(self):
        self.assertEqual(so.not_now(at(datetime(2026, 11, 7), 10), None, MORNING, END), "it's Saturday")
        self.assertEqual(so.not_now(at(datetime(2026, 11, 8), 10), None, MORNING, END), "it's Sunday")
        self.assertEqual(so.not_now(at(TUESDAY, 7, 50), None, MORNING, END), "it's before 08:30")
        self.assertEqual(so.not_now(at(TUESDAY, 17, 0), None, MORNING, END), "it's after 17:00")

    def test_other_times(self):
        self.assertIsNone(so.not_now(at(TUESDAY, 8, 20), None, (8, 15), END))
        self.assertEqual(so.not_now(at(TUESDAY, 16, 0), None, MORNING, (15, 30)), "it's after 15:30")

    def test_clock(self):
        self.assertEqual(so.clock("08:30"), (8, 30))
        self.assertEqual(so.clock("8:05"), (8, 5))
        for bad in ("8.30", "24:00", "08:60", "soon"):
            with self.assertRaises(Exception):
                so.clock(bad)


class Decide(unittest.TestCase):
    """decide(): is the office running, and if not, should it be opened? The office's process and VS Code are stand-ins."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.ws = Path(self.tmp.name) / "workspace"
        (self.ws / ".teddy-office").mkdir(parents=True)
        self.saved_log = so.LOG
        so.LOG = os.path.join(self.tmp.name, "start-office.log")
        self.processes: dict[int, tuple[str, datetime]] = {}
        self.vscode: datetime | None = None

    def tearDown(self):
        so.LOG = self.saved_log
        self.tmp.cleanup()

    def beat(self, local_at: datetime, pid: int | None = 4242, closed: datetime | None = None):
        data = {"at": utc(local_at).isoformat().replace("+00:00", "Z"), "workspace": str(self.ws)}
        if pid is not None:
            data["pid"] = pid
        if closed is not None:
            data["closedAt"] = utc(closed).isoformat().replace("+00:00", "Z")
        (self.ws / ".teddy-office" / "heartbeat.json").write_text(json.dumps(data), encoding="utf-8")

    def decide(self, now: datetime) -> tuple[bool, str]:
        return so.decide(str(self.ws), now, MORNING, END, info=lambda pid: self.processes.get(pid), started=lambda: self.vscode)

    def test_a_heartbeat_from_an_office_that_has_gone_is_not_open(self):
        # 10 Nov: VS Code restarted at about 08:58 and the office went with it; at 09:01 its heartbeat was 159 s old.
        self.beat(at(TUESDAY, 8, 58, 25))
        opening, message = self.decide(at(TUESDAY, 9, 1, 4))
        self.assertTrue(opening)
        self.assertEqual(message, "The office isn't running (it stopped at 08:58 without being closed)")

    def test_an_office_asleep_with_the_pc_is_still_running(self):
        self.processes[4242] = ("Code.exe", utc(at(TUESDAY, 8, 30)))
        self.beat(at(TUESDAY, 12, 0))
        opening, message = self.decide(at(TUESDAY, 12, 40))
        self.assertFalse(opening)
        self.assertEqual(message, "Already open (its process 4242 is running; heartbeat 2400 s ago): nothing to do.")

    def test_its_id_given_to_another_process_is_not_the_office(self):
        self.processes[4242] = ("Code.exe", utc(at(TUESDAY, 9, 30)))
        self.beat(at(TUESDAY, 9, 0))
        self.assertTrue(self.decide(at(TUESDAY, 9, 45))[0], "a VS Code process started after the heartbeat")
        self.processes[4242] = ("notepad.exe", utc(at(TUESDAY, 8, 0)))
        self.assertTrue(self.decide(at(TUESDAY, 9, 45))[0], "not VS Code")

    def test_closed_by_you_stays_closed_that_day(self):
        self.vscode = utc(at(TUESDAY, 8, 0))
        self.beat(at(TUESDAY, 10, 12), closed=at(TUESDAY, 10, 12))
        opening, message = self.decide(at(TUESDAY, 10, 30))
        self.assertFalse(opening)
        self.assertEqual(message, "Not opening the office: you closed it at 10:12, so it stays closed until the next working morning.")
        self.vscode = None
        self.assertFalse(self.decide(at(TUESDAY, 10, 30))[0], "VS Code quit altogether")

    def test_closed_when_vs_code_restarted_comes_back(self):
        self.vscode = utc(at(TUESDAY, 10, 13))
        self.beat(at(TUESDAY, 10, 12), closed=at(TUESDAY, 10, 12))
        opening, message = self.decide(at(TUESDAY, 10, 30))
        self.assertTrue(opening)
        self.assertEqual(message, "The office isn't running (it was closed at 10:12 when VS Code restarted)")
        self.vscode = utc(at(TUESDAY, 11, 0))
        self.assertFalse(self.decide(at(TUESDAY, 11, 15))[0], "VS Code opened again much later: you had closed it")

    def test_the_morning_start_opens_it(self):
        self.vscode = utc(at(TUESDAY, 8, 0))
        self.beat(at(MONDAY, 17, 30), closed=at(MONDAY, 17, 30))
        self.assertEqual(self.decide(at(TUESDAY, 8, 30, 1)), (True, "The office isn't running (it was closed Mon 09 Nov 17:30)"))
        self.beat(at(MONDAY, 16, 2))
        self.assertEqual(self.decide(at(TUESDAY, 8, 30, 1)), (True, "The office isn't running (it last ran Mon 09 Nov 16:02)"))
        (self.ws / ".teddy-office" / "heartbeat.json").unlink()
        self.assertEqual(self.decide(at(TUESDAY, 8, 30, 1)), (True, "The office isn't running (it hasn't run here yet)"))

    def test_an_old_heartbeat_without_a_process_id_counts_while_fresh(self):
        self.beat(at(TUESDAY, 10, 0), pid=None)
        self.assertEqual(self.decide(at(TUESDAY, 10, 1))[1], "Already open (no process to look at; heartbeat 60 s ago): nothing to do.")
        self.assertTrue(self.decide(at(TUESDAY, 10, 5))[0])

    def test_at_most_four_opens_a_day(self):
        self.beat(at(TUESDAY, 9, 0))
        for _ in range(4):
            so.record_open(at(TUESDAY, 9, 5))
        opening, message = self.decide(at(TUESDAY, 9, 20))
        self.assertFalse(opening)
        self.assertIn("it has been opened 4 times today", message)
        self.assertTrue(self.decide(at(datetime(2026, 11, 11), 9, 20))[0], "a new day")

    def test_not_at_weekends(self):
        self.beat(at(datetime(2026, 11, 6), 17, 0))
        self.assertEqual(self.decide(at(datetime(2026, 11, 7), 10)), (False, "Not opening the office: it's Saturday."))

    def test_the_log_is_kept_short(self):
        with open(so.LOG, "w", encoding="utf-8") as handle:
            handle.writelines(f"line {i}\n" for i in range(50))
        so.trim_log(keep=3, limit=10)
        with open(so.LOG, encoding="utf-8") as handle:
            self.assertEqual(handle.read().splitlines(), ["line 47", "line 48", "line 49"])


class DryRun(unittest.TestCase):
    """main() with --dry-run, at a fixed time, against a workspace whose heartbeat names a process that has gone."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.ws = Path(self.tmp.name) / "workspace"
        (self.ws / ".teddy-office").mkdir(parents=True)
        self.saved = (so.LOG, so.datetime, so.process_info, so.vscode_started)
        so.LOG = os.path.join(self.tmp.name, "start-office.log")
        so.process_info = lambda pid: None
        so.vscode_started = lambda: None

    def tearDown(self):
        so.LOG, so.datetime, so.process_info, so.vscode_started = self.saved
        self.tmp.cleanup()

    def beat(self, local: datetime):
        moment = utc(local).isoformat().replace("+00:00", "Z")
        (self.ws / ".teddy-office" / "heartbeat.json").write_text(json.dumps({"at": moment, "pid": 4242}), encoding="utf-8")

    def run_at(self, now: datetime) -> str:
        class Fixed(datetime):
            @classmethod
            def now(cls, tz=None):
                return now if tz is None else now.astimezone(tz)

        so.datetime = Fixed
        code = so.main(["--workspace", str(self.ws), "--extension", self.tmp.name, "--dry-run"])
        self.assertEqual(code, 0)
        with open(so.LOG, encoding="utf-8") as handle:
            return handle.read().strip().splitlines()[-1]

    def test_slept_through_0830_opens_on_unlock(self):
        self.beat(at(MONDAY, 16, 0))
        self.assertIn("Dry run: The office isn't running (it last ran Mon 09 Nov 16:00); it would be opened.", self.run_at(at(TUESDAY, 8, 43)))

    def test_gone_since_this_morning_comes_back(self):
        self.beat(at(TUESDAY, 8, 58, 25))
        self.assertIn("it stopped at 08:58 without being closed); it would be opened.", self.run_at(at(TUESDAY, 9, 1, 4)))

    def test_weekend_does_nothing(self):
        self.beat(at(datetime(2026, 11, 6), 17, 0))
        self.assertIn("Not opening the office: it's Saturday.", self.run_at(at(datetime(2026, 11, 7), 10)))


@unittest.skipUnless(os.name == "nt", "Windows only")
class RealProcesses(unittest.TestCase):
    def test_this_process_and_one_that_doesnt_exist(self):
        name, started = so.process_info(os.getpid())
        self.assertTrue(name.lower().startswith("python"), name)
        self.assertLess(started, datetime.now(timezone.utc) + timedelta(seconds=1))
        self.assertIsNone(so.process_info(0x7FFFFFF0))

    def test_vs_code_start_is_a_time_or_none(self):
        found = so.vscode_started()
        self.assertTrue(found is None or found.tzinfo is not None)


if __name__ == "__main__":
    unittest.main()
