"""The BAU register as an Excel workbook, in the owner's "warm editorial" house style (charcoal and terracotta on
cream, Aptos throughout). The extension sends the rows already worded; this only lays them out.

bau.export request: {path, generatedAt, pieces: [...], history: [...], improvements: [...], evidence: [...]}.
The workbook is written to a temporary file first and then moved into place, so a half-written file never
replaces a good one. If the register is open in Excel, nothing is changed and the error says so.
"""
from __future__ import annotations

import os
import tempfile
from collections import Counter

from outlook_mail import BridgeError

CHARCOAL, CREAM, TERRACOTTA = "2B2A28", "FAF7F2", "B5532A"
RUST, SAND, BEIGE, TAUPE, GREY, LIGHT = "8A3E1C", "F1E4D3", "F3EDE3", "E6DED2", "7A736A", "BFBFBF"
REFERENCE_TABS = ("A89F91", "D9B99B", "CFC6B8")
QUANTITY, COUNT, PERCENT = '#,##0;-#,##0;"-"', "0", "0.0%"
CADENCES = ("Daily", "Weekly", "Fortnightly", "Monthly", "Quarterly")
STATUS_COLUMNS = ("Done", "Due", "Overdue", "Problem", "Upcoming", "Other")
LOUD = {"Overdue", "Problem"}
QUIET = {"Upcoming", "Off today", "Not active", "Held", "Passed"}


def styles():
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

    thin = lambda c: Side(style="thin", color=c)  # noqa: E731
    return {
        "Alignment": Alignment,
        "Border": Border,
        "Font": Font,
        "fill": lambda c: PatternFill("solid", start_color=c, end_color=c),
        "thin": thin,
        "medium": lambda c: Side(style="medium", color=c),
    }


class Sheet:
    """One worksheet in the house style."""

    def __init__(self, wb, name: str, tab: str, first: bool = False):
        self.ws = wb.active if first else wb.create_sheet()
        self.ws.title = name
        self.ws.sheet_properties.tabColor = tab
        self.ws.sheet_view.showGridLines = False
        self.ws.sheet_view.zoomScale = 90
        self.s = styles()

    def font(self, **kw):
        return self.s["Font"](name="Aptos", size=kw.pop("size", 11), color=kw.pop("color", CHARCOAL), **kw)

    def title(self, text: str) -> None:
        cell = self.ws.cell(row=1, column=1, value=text)
        cell.font = self.font(size=20, bold=True)
        self.ws.row_dimensions[1].height = 32

    def section(self, row: int, text: str) -> None:
        self.ws.cell(row=row, column=1, value=text).font = self.font(size=13, bold=True, color=TERRACOTTA)

    def band(self, row: int, first: int, last: int, text: str) -> None:
        s = self.s
        if last > first:
            self.ws.merge_cells(start_row=row, start_column=first, end_row=row, end_column=last)
        side = s["thin"](LIGHT)
        for col in range(first, last + 1):
            cell = self.ws.cell(row=row, column=col)
            cell.fill = s["fill"](SAND)
            cell.font = self.font(bold=True, color=RUST)
            cell.alignment = s["Alignment"](horizontal="center", vertical="center")
            cell.border = s["Border"](left=side, right=side, top=side, bottom=side)
        self.ws.cell(row=row, column=first, value=text)

    def header(self, row: int, labels: list[str], first: int = 1) -> None:
        s = self.s
        side = s["thin"](LIGHT)
        for i, label in enumerate(labels):
            cell = self.ws.cell(row=row, column=first + i, value=label)
            cell.font = self.font(bold=True, color=CREAM)
            cell.fill = s["fill"](CHARCOAL)
            cell.alignment = s["Alignment"](horizontal="center", vertical="center", wrap_text=True)
            cell.border = s["Border"](left=side, right=side, top=side, bottom=s["medium"](TERRACOTTA))
        self.ws.row_dimensions[row].height = 26

    def body(self, row: int, values: list, first: int = 1, *, colour: str = CHARCOAL, bold_last: bool = False, wrap: set[int] | None = None) -> None:
        s = self.s
        side = s["thin"](TAUPE)
        for i, value in enumerate(values):
            cell = self.ws.cell(row=row, column=first + i, value=value)
            cell.font = self.font(color=colour, bold=bold_last and i == len(values) - 1)
            cell.border = s["Border"](top=side, bottom=side)
            cell.alignment = s["Alignment"](vertical="top", wrap_text=bool(wrap and i in wrap))

    def total(self, row: int, values: list, first: int = 1, *, last_on_sheet: bool = False) -> None:
        s = self.s
        for i, value in enumerate(values):
            cell = self.ws.cell(row=row, column=first + i, value=value)
            cell.font = self.font(bold=True)
            cell.fill = s["fill"](BEIGE)
            cell.border = s["Border"](top=s["thin"](TAUPE), bottom=s["medium"](CHARCOAL) if last_on_sheet else s["thin"](TAUPE))

    def raw_header(self, labels: list[str]) -> None:
        """A raw data sheet: only the header row is styled."""
        self.header(1, labels)
        self.ws.freeze_panes = "A2"

    def widths(self, widths: list[float]) -> None:
        from openpyxl.utils import get_column_letter

        for i, width in enumerate(widths, start=1):
            self.ws.column_dimensions[get_column_letter(i)].width = width

    def finish(self, header_row: int, last_row: int, last_col: int, freeze: str | None = None) -> None:
        from openpyxl.utils import get_column_letter

        ws = self.ws
        if last_row > header_row:
            ws.auto_filter.ref = f"A{header_row}:{get_column_letter(last_col)}{last_row}"
        if freeze:
            ws.freeze_panes = freeze
        ws.page_setup.orientation = "landscape"
        ws.page_setup.fitToWidth = 1
        ws.page_setup.fitToHeight = 0
        ws.sheet_properties.pageSetUpPr.fitToPage = True
        ws.print_title_rows = f"{header_row}:{header_row}"
        # Aptos everywhere, blank cells inside the tables included.
        for row in ws.iter_rows(min_row=1, max_row=max(last_row, ws.max_row), max_col=max(last_col, ws.max_column)):
            for cell in row:
                if cell.font is None or cell.font.name != "Aptos":
                    cell.font = self.font()


def text(value) -> str:
    return "" if value is None else str(value)


def calendar_sheet(wb, pieces: list[dict], generated: str) -> None:
    sh = Sheet(wb, "BAU calendar", CHARCOAL, first=True)
    sh.title("BAU register: the routine work")
    sh.ws.cell(row=2, column=1)
    bands = [(1, 4, "The piece"), (5, 6, "When"), (7, 10, "How it's checked"), (11, 12, "This period"), (13, 14, "Reference")]
    for first, last, label in bands:
        sh.band(3, first, last, label)
    labels = ["ID", "Piece", "Client", "Area", "Cadence", "Due", "How we know it's done", "Automation", "Who", "On Planner", "Status", "Evidence", "SOP", "Notes"]
    sh.header(4, labels)
    row = 5
    for p in pieces:
        status = text(p.get("status"))
        colour = GREY if not p.get("active", True) else CHARCOAL
        sh.body(row, [p.get("id"), p.get("name"), p.get("client"), p.get("area"), p.get("cadence"), p.get("due"), p.get("check"), p.get("automation"), p.get("owner"), "Yes" if p.get("planner") else "No", status, p.get("evidence"), p.get("sop"), p.get("notes")], colour=colour, wrap={6, 11, 12, 13})
        cell = sh.ws.cell(row=row, column=11)
        if status in LOUD:
            cell.font = sh.font(bold=True, color=RUST)
        elif status in QUIET:
            cell.font = sh.font(color=GREY)
        row += 1
    sh.widths([10, 50, 16, 20, 13, 24, 60, 14, 14, 11, 13, 60, 40, 70])
    sh.ws.cell(row=row + 1, column=1, value=f"Written by Teddy Office on {generated}. The register itself is .teddy-office/bau.json.").font = sh.font(color=GREY)
    sh.finish(4, row - 1, len(labels), freeze="C5")


def summary_sheet(wb, pieces: list[dict], improvements: list[dict]) -> None:
    from openpyxl.formatting.rule import ColorScaleRule

    sh = Sheet(wb, "Summary", TERRACOTTA)
    sh.title("BAU summary")
    active = [p for p in pieces if p.get("active", True)]
    sh.section(3, "This period, by cadence")
    labels = ["Cadence", *STATUS_COLUMNS, "Total"]
    sh.header(4, labels)
    row = 5
    totals = Counter()
    for cadence in CADENCES:
        mine = [p for p in active if text(p.get("cadence")) == cadence]
        if not mine:
            continue
        counts = Counter(text(p.get("status")) if text(p.get("status")) in STATUS_COLUMNS[:-1] else "Other" for p in mine)
        values = [counts.get(c, 0) for c in STATUS_COLUMNS]
        totals.update(dict(zip(STATUS_COLUMNS, values)))
        sh.body(row, [cadence, *values, sum(values)], bold_last=True)
        for col in range(2, len(labels) + 1):
            sh.ws.cell(row=row, column=col).number_format = QUANTITY
        row += 1
    grid_end = row - 1
    total_values = [totals.get(c, 0) for c in STATUS_COLUMNS]
    sh.total(row, ["Total", *total_values, sum(total_values)])
    for col in range(2, len(labels) + 1):
        sh.ws.cell(row=row, column=col).number_format = QUANTITY
    if grid_end >= 5:
        sh.ws.conditional_formatting.add(f"B5:G{grid_end}", ColorScaleRule(start_type="min", start_color="FFFFFF", mid_type="percentile", mid_value=50, mid_color="F6DCC8", end_type="max", end_color="D9824F"))
    row += 1
    share = (totals.get("Done", 0) / sum(total_values)) if sum(total_values) else 0
    sh.body(row, ["Share done", share], colour=GREY)
    sh.ws.cell(row=row, column=2).number_format = PERCENT
    row += 2

    sh.section(row, "By client")
    row += 1
    sh.header(row, ["Client", "Pieces", "Automatic", "Partly", "By hand", "Overdue or problem"])
    head = row
    row += 1
    clients = sorted({text(p.get("client")) for p in active})
    for client in clients:
        mine = [p for p in active if text(p.get("client")) == client]
        auto = Counter(text(p.get("automation")) for p in mine)
        late = sum(1 for p in mine if text(p.get("status")) in LOUD)
        sh.body(row, [client, len(mine), auto.get("Automatic", 0), auto.get("Partly", 0), auto.get("By hand", 0), late])
        for col in range(2, 7):
            sh.ws.cell(row=row, column=col).number_format = QUANTITY
        row += 1
    if row > head + 1:
        sh.total(row, ["Total", len(active), sum(1 for p in active if p.get("automation") == "Automatic"), sum(1 for p in active if p.get("automation") == "Partly"), sum(1 for p in active if p.get("automation") == "By hand"), sum(1 for p in active if text(p.get("status")) in LOUD)])
        for col in range(2, 7):
            sh.ws.cell(row=row, column=col).number_format = QUANTITY
        row += 2

    sh.section(row, "Improvements, by week")
    row += 1
    sh.header(row, ["Week", "Proposed", "With the council", "Waiting for you", "Taken", "Passed"])
    row += 1
    weeks = sorted({text(i.get("week")) for i in improvements}, reverse=True)[:12]
    last = row
    for week in weeks:
        mine = [i for i in improvements if text(i.get("week")) == week]
        st = Counter(text(i.get("status")) for i in mine)
        sh.body(row, [week, len(mine), st.get("With the council", 0), st.get("Waiting for you", 0), st.get("Taken", 0), st.get("Passed", 0)])
        for col in range(2, 7):
            sh.ws.cell(row=row, column=col).number_format = COUNT
        last = row
        row += 1
    if not weeks:
        sh.body(row, ["No improvements proposed yet", None, None, None, None, None], colour=GREY)
        last = row
    sh.widths([28, 12, 15, 16, 15, 15, 15, 15])
    sh.finish(4, max(last, 5), 8, freeze="B5")
    sh.ws.auto_filter.ref = None


def automated_sheet(wb, pieces: list[dict]) -> None:
    sh = Sheet(wb, "Already automated", REFERENCE_TABS[0])
    sh.title("Already automated")
    labels = ["ID", "Piece", "Client", "Automation", "How it runs", "Status", "Evidence"]
    sh.header(3, labels)
    row = 4
    for p in pieces:
        if text(p.get("automation")) not in ("Automatic", "Partly"):
            continue
        sh.body(row, [p.get("id"), p.get("name"), p.get("client"), p.get("automation"), p.get("automationNote"), p.get("status"), p.get("evidence")], wrap={4, 6})
        row += 1
    sh.widths([10, 50, 16, 14, 70, 13, 60])
    sh.finish(3, row - 1, len(labels), freeze="C4")


def improvements_sheet(wb, improvements: list[dict]) -> None:
    sh = Sheet(wb, "Improvement ideas", REFERENCE_TABS[1])
    sh.title("Improvement ideas")
    labels = ["Week", "ID", "Piece", "Idea", "Why", "First step", "For", "Status", "In-tray item"]
    sh.header(3, labels)
    row = 4
    for i in improvements:
        sh.body(row, [i.get("week"), i.get("pieceId"), i.get("piece"), i.get("title"), i.get("why"), i.get("firstStep"), i.get("forBear"), i.get("status"), i.get("approvalId")], wrap={3, 4, 5})
        row += 1
    if row == 4:
        sh.body(row, ["", "", "Bearistotle proposes three a week, on Fridays, through the council.", "", "", "", "", "", ""], colour=GREY)
        row += 1
    sh.widths([11, 10, 40, 60, 60, 60, 15, 16, 13])
    sh.finish(3, row - 1, len(labels), freeze="D4")


def raw_sheet(wb, name: str, tab: str, labels: list[str], rows: list[list], widths: list[float]) -> None:
    sh = Sheet(wb, name, tab)
    sh.raw_header(labels)
    for r, values in enumerate(rows, start=2):
        for c, value in enumerate(values, start=1):
            sh.ws.cell(row=r, column=c, value=value).font = sh.font()
    sh.widths(widths)
    sh.finish(1, len(rows) + 1, len(labels), freeze="A2")


def export(req: dict) -> dict:
    """Writes the BAU register workbook to req["path"]."""
    try:
        from openpyxl import Workbook
    except ImportError as error:
        raise BridgeError("python", f"openpyxl isn't installed for this Python ({error}).")
    path = str(req.get("path") or "")
    if not path.lower().endswith(".xlsx"):
        raise BridgeError("input", "Say where to write the workbook (an .xlsx path).")
    pieces = [p for p in (req.get("pieces") or []) if isinstance(p, dict)]
    improvements = [i for i in (req.get("improvements") or []) if isinstance(i, dict)]
    history = [h for h in (req.get("history") or []) if isinstance(h, dict)]
    evidence = [e for e in (req.get("evidence") or []) if isinstance(e, dict)]
    generated = text(req.get("generatedAt"))
    wb = Workbook()
    calendar_sheet(wb, pieces, generated)
    summary_sheet(wb, pieces, improvements)
    automated_sheet(wb, pieces)
    improvements_sheet(wb, improvements)
    raw_sheet(wb, "History", REFERENCE_TABS[2], ["Period", "ID", "Piece", "Status", "Evidence", "Recorded"], [[h.get("period"), h.get("pieceId"), h.get("piece"), h.get("status"), h.get("evidence"), h.get("at")] for h in history], [14, 10, 50, 13, 70, 18])
    raw_sheet(wb, "Evidence", REFERENCE_TABS[2], ["Source", "What repeats", "Cadence", "Usual day and time", "First seen", "Last seen", "Still active", "Times seen", "Piece"], [[e.get("source"), e.get("what"), e.get("cadence"), e.get("when"), e.get("first"), e.get("last"), e.get("active"), e.get("count"), e.get("pieceId")] for e in evidence], [16, 70, 15, 18, 13, 13, 12, 12, 10])
    folder = os.path.dirname(path) or "."
    os.makedirs(folder, exist_ok=True)
    handle, temp = tempfile.mkstemp(suffix=".xlsx", dir=folder)
    os.close(handle)
    try:
        wb.save(temp)
        try:
            os.replace(temp, path)
        except PermissionError:
            raise BridgeError("busy", f"{os.path.basename(path)} is open (in Excel?), so it wasn't replaced. Close it and export again.")
    finally:
        if os.path.exists(temp):
            os.remove(temp)
    return {"path": path, "pieces": len(pieces), "sheets": wb.sheetnames}
