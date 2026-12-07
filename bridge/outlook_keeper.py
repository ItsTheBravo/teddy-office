"""Holds classic Outlook open, hidden, until the changes the bridge made in it have reached the mailbox on the server.

Started by outlook_mail.keep_open() after each draft, routine draft, filing, flag or mark-read, with pythonw and no
window. One keeper at a time: it holds a locked file, and a second one finds it locked and stops at once. It keeps a
reference to Outlook, which keeps Outlook running, until Outlook has been connected for SETTLE_SECONDS and the newest
change is KEEP_SECONDS old (each change pushes that time back), or KEEPER_MAX_SECONDS have passed. How it ended is
written to KEEPER_STATUS. It never sends or deletes anything: it only waits.
"""
from __future__ import annotations

import os
import sys
import time
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import outlook_mail as om  # noqa: E402


def pump_wait(seconds: float) -> None:
    """Sleeps while letting COM deliver its messages, as a single-threaded COM client must."""
    import pythoncom

    end = time.monotonic() + seconds
    while time.monotonic() < end:
        pythoncom.PumpWaitingMessages()
        time.sleep(0.25)


def hold(ns, until, clock=time.time, wait=pump_wait, max_seconds: float | None = None, settle: float | None = None,
         poll: float | None = None) -> tuple[str, float | None]:
    """Waits until Outlook has been connected for `settle` seconds and `until()` has passed, or `max_seconds`.
    Returns why it stopped and when Outlook was first seen connected (None if never)."""
    max_seconds = om.KEEPER_MAX_SECONDS if max_seconds is None else max_seconds
    settle = om.SETTLE_SECONDS if settle is None else settle
    poll = om.KEEPER_POLL_SECONDS if poll is None else poll
    started, connected = clock(), None
    while True:
        now = clock()
        if om.prop(ns, "ExchangeConnectionMode", 0) in om.CONNECTED_MODES:
            connected = now if connected is None else connected
            if now - connected >= settle and now >= until():
                return "settled", connected
        if now - started >= max_seconds:
            return "time limit", connected
        wait(poll)


def stamp(seconds: float | None) -> str | None:
    return None if seconds is None else datetime.fromtimestamp(seconds, timezone.utc).isoformat(timespec="seconds")


def main() -> int:
    lock = om.try_lock()
    if lock is None:
        return 0   # another keeper already holds Outlook open
    status: dict = {"pid": os.getpid(), "started": stamp(time.time())}
    try:
        _, ns = om.connect()
        reason, connected = hold(ns, lambda: float(om.read_json(om.KEEP_FILE).get("until") or 0))
        status.update(reason=reason, connected=stamp(connected), mode=om.prop(ns, "ExchangeConnectionMode", None))
    except Exception as error:   # nobody to answer: the bridge call that started this has long finished
        status["reason"] = f"error: {type(error).__name__}: {error}"
    finally:
        status["ended"] = stamp(time.time())
        try:
            om.write_json(om.KEEPER_STATUS, status)
        except OSError:
            pass
        om.unlock(lock)
    return 0


if __name__ == "__main__":
    sys.exit(main())
