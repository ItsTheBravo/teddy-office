"""Opens Teddy Office on working days if it isn't running, and brings it back if it stops.

Run hidden by the "Teddy Office morning start" scheduled task (pythonw; installed by scripts/install-start-task.ps1):
at 08:30 on working days and every quarter of an hour after that until 17:00, and whenever you sign in or unlock the
PC. The office writes a heartbeat (.teddy-office/heartbeat.json) every half minute with the id of its process, and
says so in it when it's closed cleanly (closedAt). The office counts as running while that process is there, however
old the heartbeat (a PC asleep writes none). If it isn't running, the office is opened, on working days from 08:30
until the end of the working day (17:00), unless you closed it that day: a clean close stays closed, except one that
came with VS Code restarting (VS Code started again within a few minutes), which is put right. An office that stopped
without closing (a crash, a frozen window ended, the PC shut down) comes back. At most four opens a day, in case
something keeps stopping it. It opens the office in VS Code (the extension development host for the workspace),
through Explorer with a shortcut, because a VS Code started from inside a scheduled task never opens its window. The
new window is kept behind the others and never activated while it starts (minimising it straight away stops VS Code
starting the office), then minimised once the office reports in, so nothing takes over the screen. If the office's
window was still open (its extension host had stopped), VS Code reloads that window instead and may bring it back
un-minimised: it's pushed behind the others while the office starts, and minimised too. Everything is logged to
%LOCALAPPDATA%\\TeddyOffice\\start-office.log (kept to its last 2,000 lines).

    pythonw start-office.py --workspace <folder with .teddy-office> --extension <teddy-office folder>
                            [--from 08:30] [--until 17:00] [--dry-run]
"""
from __future__ import annotations

import argparse
import ctypes
import json
import os
import re
import shutil
import subprocess
import sys
import time
from ctypes import wintypes
from datetime import datetime, timedelta, timezone

LOG = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "TeddyOffice", "start-office.log")
CREATE_NO_WINDOW = 0x08000000
SW_SHOWNOACTIVATE = 4
SW_SHOWMINNOACTIVE = 7
HWND_BOTTOM = 1
SWP_NOSIZE, SWP_NOMOVE, SWP_NOACTIVATE = 0x0001, 0x0002, 0x0010
FRESH_SECONDS = 180
TITLE = "Extension Development Host"
# Monday to Friday (datetime.weekday), as the task's 08:30 trigger.
WORKING_DAYS = {0, 1, 2, 3, 4}
# A clean close followed this soon by a new VS Code was VS Code restarting (an update, say), not you closing the office.
RESTART_WINDOW = timedelta(minutes=15)
# The script opens the office at most this many times a day: if it keeps stopping, opening it again won't help.
MAX_OPENS_A_DAY = 4
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
STILL_ACTIVE = 259
TH32CS_SNAPPROCESS = 0x2


def log(message: str) -> None:
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    with open(LOG, "a", encoding="utf-8") as handle:
        handle.write(f"{datetime.now():%Y-%m-%d %H:%M:%S} {message}\n")


def trim_log(keep: int = 2000, limit: int = 400_000) -> None:
    """The check runs every quarter of an hour in working hours: keep the log to its last `keep` lines."""
    try:
        if os.path.getsize(LOG) <= limit:
            return
        with open(LOG, encoding="utf-8") as handle:
            lines = handle.readlines()[-keep:]
        with open(LOG, "w", encoding="utf-8") as handle:
            handle.writelines(lines)
    except OSError:
        pass


def parse_time(value) -> datetime | None:
    """An ISO time from the heartbeat (UTC), or None."""
    try:
        moment = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


def read_heartbeat(workspace: str) -> dict:
    """The office's heartbeat (.teddy-office/heartbeat.json): {at, pid, workspace}, plus closedAt when it was closed
    cleanly. {} if there's none."""
    try:
        with open(os.path.join(workspace, ".teddy-office", "heartbeat.json"), encoding="utf-8-sig") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def heartbeat_at(workspace: str) -> datetime | None:
    """When the office last wrote its heartbeat (UTC), or None if it never has."""
    return parse_time(read_heartbeat(workspace).get("at"))


def heartbeat_age(workspace: str) -> float | None:
    """Seconds since the office last wrote its heartbeat, or None if it never has."""
    moment = heartbeat_at(workspace)
    return None if moment is None else (datetime.now(timezone.utc) - moment).total_seconds()


def process_info(pid: int) -> tuple[str, datetime | None] | None:
    """(program file name, when it started, UTC) of the running process with this id, or None if there's none."""
    if os.name != "nt":
        return None
    kernel = ctypes.windll.kernel32
    kernel.OpenProcess.restype = wintypes.HANDLE
    handle = kernel.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not handle:
        return None
    try:
        code = wintypes.DWORD()
        if not kernel.GetExitCodeProcess(handle, ctypes.byref(code)) or code.value != STILL_ACTIVE:
            return None
        size = wintypes.DWORD(1024)
        buffer = ctypes.create_unicode_buffer(1024)
        name = os.path.basename(buffer.value) if kernel.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)) else ""
        created, exited, in_kernel, in_user = (wintypes.FILETIME() for _ in range(4))
        if not kernel.GetProcessTimes(handle, ctypes.byref(created), ctypes.byref(exited), ctypes.byref(in_kernel), ctypes.byref(in_user)):
            return name, None
        ticks = (created.dwHighDateTime << 32) | created.dwLowDateTime
        return name, datetime(1601, 1, 1, tzinfo=timezone.utc) + timedelta(microseconds=ticks // 10)
    finally:
        kernel.CloseHandle(handle)


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
        ("th32DefaultHeapID", ctypes.c_void_p), ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD),
        ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", ctypes.c_long), ("dwFlags", wintypes.DWORD),
        ("szExeFile", ctypes.c_wchar * 260),
    ]


def vscode_started() -> datetime | None:
    """When the VS Code that's running now started (its oldest main process: a Code.exe not started by another
    Code.exe), UTC; None when VS Code isn't running."""
    if os.name != "nt":
        return None
    kernel = ctypes.windll.kernel32
    kernel.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    snapshot = kernel.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if not snapshot or snapshot == ctypes.c_void_p(-1).value:
        return None
    processes: list[tuple[int, int, str]] = []
    try:
        entry = PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
        more = kernel.Process32FirstW(snapshot, ctypes.byref(entry))
        while more:
            processes.append((entry.th32ProcessID, entry.th32ParentProcessID, entry.szExeFile.lower()))
            more = kernel.Process32NextW(snapshot, ctypes.byref(entry))
    finally:
        kernel.CloseHandle(snapshot)
    code = {pid for pid, _, name in processes if name == "code.exe"}
    starts = []
    for pid, parent, name in processes:
        if name == "code.exe" and parent not in code:
            found = process_info(pid)
            if found and found[1]:
                starts.append(found[1])
    return min(starts) if starts else None


def office_alive(beat: dict, info=None) -> bool | None:
    """Whether the office that wrote this heartbeat is still running: its process (VS Code's extension host) is still
    there, and was there when it wrote the heartbeat (so it isn't a new process that was given the same id). None when
    the heartbeat doesn't say which process."""
    info = info or process_info
    pid = beat.get("pid")
    if not isinstance(pid, int) or pid <= 0:
        return None
    found = info(pid)
    if found is None:
        return False
    name, started = found
    if name and name.lower() != "code.exe":
        return False
    at = parse_time(beat.get("at"))
    return not (started and at and started > at + timedelta(seconds=5))


def clock(text: str) -> tuple[int, int]:
    """'HH:MM' as (hours, minutes)."""
    match = re.fullmatch(r"([01]?\d|2[0-3]):([0-5]\d)", text.strip())
    if not match:
        raise argparse.ArgumentTypeError(f"{text!r} isn't a time like 08:30")
    return int(match.group(1)), int(match.group(2))


def not_now(now: datetime, closed: datetime | None, start: tuple[int, int], until: tuple[int, int]) -> str | None:
    """Why the office, which isn't running, shouldn't be opened now; None to open it. now is local time; closed is
    when you closed it (local time), or None when it stopped without being closed (a crash, a frozen window ended,
    the PC shut down) or never ran. Only on working days, from the start time (a minute's grace for the 08:30 run)
    until the end of the working day; and once you've closed it that day, it stays closed until the next morning."""
    if now.weekday() not in WORKING_DAYS:
        return f"it's {now:%A}"
    begin = now.replace(hour=start[0], minute=start[1], second=0, microsecond=0)
    end = now.replace(hour=until[0], minute=until[1], second=0, microsecond=0)
    if now < begin - timedelta(minutes=1):
        return f"it's before {begin:%H:%M}"
    if now >= end:
        return f"it's after {end:%H:%M}"
    if closed is not None and closed >= begin:
        return f"you closed it at {closed:%H:%M}, so it stays closed until the next working morning"
    return None


def state_path() -> str:
    return os.path.join(os.path.dirname(LOG), "start-office.json")


def opens_today(now: datetime) -> int:
    """How many times this script has opened the office today."""
    try:
        with open(state_path(), encoding="utf-8") as handle:
            state = json.load(handle)
        return int(state.get("opens", 0)) if state.get("date") == f"{now:%Y-%m-%d}" else 0
    except (OSError, ValueError, AttributeError, TypeError):
        return 0


def record_open(now: datetime) -> None:
    count = opens_today(now) + 1
    os.makedirs(os.path.dirname(state_path()), exist_ok=True)
    with open(state_path(), "w", encoding="utf-8") as handle:
        json.dump({"date": f"{now:%Y-%m-%d}", "opens": count}, handle)


def decide(workspace: str, now: datetime, start: tuple[int, int], until: tuple[int, int], info=None,
           started=None) -> tuple[bool, str]:
    """(open it now?, what to log). now is local time. Running means the process that wrote the heartbeat is still
    there, however old the heartbeat is (a PC asleep writes none). A clean close says so in the heartbeat (closedAt):
    if VS Code started again within a few minutes of it, VS Code was restarting, so the office comes back; otherwise
    you closed it, and it stays closed that day. An office that stopped without closing comes back."""
    info = info or process_info
    started = started or vscode_started
    beat = read_heartbeat(workspace)
    at = parse_time(beat.get("at"))
    age = None if at is None else (now.astimezone(timezone.utc) - at).total_seconds()
    closed = parse_time(beat.get("closedAt"))
    if closed is None:
        alive = office_alive(beat, info)
        if alive or (alive is None and age is not None and age < FRESH_SECONDS):
            seen = "" if age is None else f"; heartbeat {age:.0f} s ago"
            what = f"its process {beat.get('pid')} is running" if alive else "no process to look at"
            return False, f"Already open ({what}{seen}): nothing to do."
    local = lambda moment: moment.astimezone().replace(tzinfo=None)  # noqa: E731
    restarted = False
    if closed is not None:
        vscode = started()
        restarted = vscode is not None and closed - timedelta(seconds=10) <= vscode <= closed + RESTART_WINDOW
    why = not_now(now, None if closed is None or restarted else local(closed), start, until)
    if why:
        return False, f"Not opening the office: {why}."
    opened = opens_today(now)
    if opened >= MAX_OPENS_A_DAY:
        return False, f"Not opening the office: it has been opened {opened} times today, so something keeps stopping it. Open it yourself and look at its log."
    if closed is not None and restarted:
        how = f"it was closed at {local(closed):%H:%M} when VS Code restarted"
    elif closed is not None:
        how = f"it was closed {local(closed):%a %d %b %H:%M}"
    elif at is None:
        how = "it hasn't run here yet"
    elif local(at).date() == now.date():
        how = f"it stopped at {local(at):%H:%M} without being closed"
    else:
        how = f"it last ran {local(at):%a %d %b %H:%M}"
    return True, f"The office isn't running ({how})"


def code_command() -> list[str]:
    for candidate in (shutil.which("code.cmd"), os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Microsoft VS Code", "bin", "code.cmd")):
        if candidate and os.path.exists(candidate):
            return [candidate]
    raise FileNotFoundError("VS Code's code.cmd wasn't found on the PATH or in its usual place.")


def office_shortcut(code_cmd: str, extension: str, workspace: str) -> str:
    """A shortcut that opens the office in VS Code. Explorer opens it, so VS Code starts the way a double-click starts
    it: a VS Code started from inside the scheduled task (its job object) never opens its window."""
    import pythoncom
    import win32com.client

    pythoncom.CoInitialize()
    code_exe = os.path.normpath(os.path.join(os.path.dirname(code_cmd), "..", "Code.exe"))
    if not os.path.exists(code_exe):
        raise FileNotFoundError(f"VS Code wasn't found at {code_exe}.")
    path = os.path.join(os.path.dirname(LOG), "Open Teddy Office.lnk")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    link = win32com.client.Dispatch("WScript.Shell").CreateShortcut(path)
    link.TargetPath = code_exe
    link.Arguments = f'--extensionDevelopmentPath="{extension}" "{workspace}"'
    link.WorkingDirectory = workspace
    # A normal window: VS Code doesn't finish starting a window that starts minimised.
    link.WindowStyle = 1
    link.Description = "Teddy Office"
    link.Save()
    return path


def windows_titled(*fragments: str) -> list[int]:
    """Visible top-level windows whose title contains every one of `fragments` (any case)."""
    user32 = ctypes.windll.user32
    found: list[int] = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def each(hwnd, _):
        if user32.IsWindowVisible(hwnd):
            length = user32.GetWindowTextLengthW(hwnd)
            if length:
                buffer = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buffer, length + 1)
                title = buffer.value.lower()
                if all(f.lower() in title for f in fragments):
                    found.append(int(hwnd))
        return True

    user32.EnumWindows(each, 0)
    return found


def push_back(hwnd: int) -> None:
    """Behind every other window, never activated (a minimised window stays minimised)."""
    ctypes.windll.user32.SetWindowPos(hwnd, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE)


def send_to_back(hwnd: int) -> None:
    """Behind every other window, never activated; restored first if something minimised it."""
    user32 = ctypes.windll.user32
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, SW_SHOWNOACTIVATE)
    push_back(hwnd)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Open Teddy Office if it isn't running.")
    parser.add_argument("--workspace", required=True, help="The folder that holds .teddy-office.")
    parser.add_argument("--extension", required=True, help="The teddy-office extension folder.")
    parser.add_argument("--wait", type=int, default=480, help="Seconds to wait for the office to report in (three tries).")
    parser.add_argument("--from", dest="start", type=clock, default="08:30", help="The morning start's time (HH:MM): no earlier.")
    parser.add_argument("--until", type=clock, default="17:00", help="The end of the working day (HH:MM): no later.")
    parser.add_argument("--dry-run", action="store_true", help="Say what would happen; open nothing.")
    args = parser.parse_args(argv)
    workspace, extension = os.path.abspath(args.workspace), os.path.abspath(args.extension)
    now = datetime.now()
    opening, message = decide(workspace, now, args.start, args.until)
    if not opening:
        log(message)
        trim_log()
        return 0
    if args.dry_run:
        log(f"Dry run: {message}; it would be opened.")
        return 0
    try:
        code_cmd = code_command()[0]
    except FileNotFoundError as error:
        log(f"Couldn't open the office: {error}")
        return 2
    log(f"{message}: opening it.")
    record_open(now)
    # The new office's heartbeat is one written after this, not one left by the office that stopped.
    asked = datetime.now(timezone.utc)
    before = set(windows_titled(TITLE))
    # VS Code sometimes drops a request to open the window (for example just after a window closed), so it is asked up
    # to three times, two minutes apart, through Explorer and then directly; never while a new window is starting.
    methods = ["explorer", "direct", "explorer"]
    attempts = 0
    next_try = 0.0
    new: set[int] = set()
    deadline = time.time() + args.wait
    while time.time() < deadline:
        if not new and attempts < len(methods) and time.time() >= next_try:
            how = launch(methods[attempts], code_cmd, extension, workspace)
            attempts += 1
            next_try = time.time() + 120
            log(f"Opening the office {how} (attempt {attempts}): {workspace}")
        # VS Code doesn't finish starting a window that is minimised straight away (its extension host never starts),
        # so a new window is kept behind the others while it starts, never activated, and minimised once the office
        # reports in. The office's own window, if VS Code reloaded it, is kept behind the others too.
        for hwnd in windows_titled(TITLE):
            if hwnd not in before and hwnd not in new:
                new.add(hwnd)
                send_to_back(hwnd)
        user32 = ctypes.windll.user32
        reloaded = [h for h in windows_titled(TITLE, os.path.basename(workspace)) if h not in new and not user32.IsIconic(h)]
        for hwnd in reloaded:
            push_back(hwnd)
        beat = read_heartbeat(workspace)
        at = parse_time(beat.get("at"))
        if at is not None and at > asked and not beat.get("closedAt"):
            for hwnd in [*new, *reloaded]:
                user32.ShowWindow(hwnd, SW_SHOWMINNOACTIVE)
            done = f"{len(new)} new window(s) minimised" if new else ""
            if reloaded:
                done = f"{done}{' and ' if done else ''}the reloaded office window minimised"
            log(f"The office is open and reporting in; {done or 'an open window was reloaded'}, nothing brought forward.")
            trim_log()
            return 0
        time.sleep(2)
    log(f"The office didn't report in within {args.wait} s: open it with 'Teddy Office: Open Office' and look at its log.")
    trim_log()
    return 1


def launch(method: str, code_cmd: str, extension: str, workspace: str) -> str:
    """Asks VS Code to open the office: through Explorer with a shortcut (as a double-click would), or with code.cmd."""
    quiet = {"creationflags": CREATE_NO_WINDOW, "close_fds": True, "stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
    if method == "explorer":
        try:
            subprocess.Popen(["explorer.exe", office_shortcut(code_cmd, extension, workspace)], **quiet)
            return "through Explorer"
        except Exception as error:  # no pywin32, or the shortcut couldn't be written
            subprocess.Popen([code_cmd, f"--extensionDevelopmentPath={extension}", workspace], **quiet)
            return f"with code.cmd (no shortcut: {type(error).__name__})"
    subprocess.Popen([code_cmd, f"--extensionDevelopmentPath={extension}", workspace], **quiet)
    return "with code.cmd"


if __name__ == "__main__":
    # Exit at once: Python 3.14 can spin while finalising after the window enumeration's ctypes callbacks, which kept
    # the scheduled task "running" long after its work was done. The log is already written and closed.
    os._exit(main(sys.argv[1:]))
