"""Tests for the bears' data tools (data_tools.py) and putting OK'd files on a reply draft (outlook_attach.py).
Workbooks are written to a temporary folder; Power BI and Outlook are stand-ins: nothing real is touched.

Run with: py -3 -m unittest discover -s bridge -p "test_*.py"
"""
from __future__ import annotations

import csv
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import data_tools as dt  # noqa: E402
import mailtext as mt  # noqa: E402
import outlook_attach  # noqa: E402
import outlook_files  # noqa: E402
import outlook_mail as om  # noqa: E402
from openpyxl import Workbook, load_workbook  # noqa: E402
from outlook_mail import BridgeError  # noqa: E402


class Office(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.office = os.path.join(self.dir, ".teddy-office")

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def saved(self, name: str, rows: list[list]) -> str:
        path = os.path.join(self.office, "work", "T-0001", f"{name}.csv")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8-sig", newline="") as f:
            csv.writer(f).writerows(rows)
        return path


class WorkbookTests(Office):
    def test_a_saved_query_becomes_a_house_style_sheet_with_chosen_columns_formats_and_a_total(self):
        source = self.saved("banner_sd", [["Store Name", "Product", "Distribution", "Cases"], ["Banneri Swords", "Jameson 70cl", "0.5", "1200"], ["Banneri Cornelscourt", "Jameson 70cl", "1", "950.0"]])
        target = os.path.join(self.office, "outputs", "T-0001", "Vendor - Banneri - 12 Nov 2026.xlsx")
        made = dt.write_workbook({"path": target, "title": "Banneri SD distribution", "sheets": [{
            "name": "Distribution", "csv": source, "total": True, "heatmap": True, "notes": "Source: banneri model.\nData to 9 Nov.",
            "columns": [{"from": "store name", "name": "Store"}, {"from": "Distribution", "name": "Distribution", "format": "percent"}, {"from": "Cases", "name": "Cases", "format": "quantity"}]}]})
        self.assertEqual(made["sheets"], [{"name": "Distribution", "rows": 2, "columns": ["Store", "Distribution", "Cases"]}])
        ws = load_workbook(target)["Distribution"]
        self.assertEqual((ws["A1"].value, ws["A1"].font.name, ws["A1"].font.sz, ws["A1"].font.bold), ("Banneri SD distribution", "Aptos", 20.0, True))
        self.assertEqual([c.value for c in ws[3]], ["Store", "Distribution", "Cases"])
        self.assertEqual((ws["A3"].fill.start_color.rgb[-6:], ws["A3"].font.color.rgb[-6:], ws["A3"].border.bottom.color.rgb[-6:]), ("2B2A28", "FAF7F2", "B5532A"))
        self.assertEqual((ws["B4"].value, ws["B4"].number_format, ws["C4"].value, ws["C4"].number_format), (0.5, "0.0%", 1200, '#,##0;-#,##0;"-"'))
        self.assertEqual((ws["A6"].value, ws["C6"].value, ws["A6"].font.bold, ws["A6"].fill.start_color.rgb[-6:]), ("Total", "=SUBTOTAL(9,C4:C5)", True, "F3EDE3"))
        self.assertEqual(ws["B6"].value, None, "a percentage isn't summed")
        self.assertEqual((ws.freeze_panes, ws.auto_filter.ref, ws.sheet_view.showGridLines, ws.sheet_view.zoomScale), ("B4", "A3:C6", False, 90))
        self.assertEqual(ws["A8"].value, "Source: banneri model.")
        self.assertEqual(len(ws.conditional_formatting), 1, "the number grid is shaded low to high")
        self.assertEqual(ws.page_setup.orientation, "landscape")

    def test_rows_given_by_the_bear_keep_their_formats(self):
        target = os.path.join(self.office, "outputs", "T-0002", "Otherclient - Summary - 12 Nov 2026.xlsx")
        dt.write_workbook({"path": target, "title": "Summary", "sheets": [{"name": "Summary", "columns": [{"name": "Week"}, {"name": "Start", "format": "date"}, {"name": "Value", "format": "number"}], "rows": [["W45", "2026-11-02", "12.5"]]}]})
        ws = load_workbook(target)["Summary"]
        self.assertEqual((ws["B4"].number_format, ws["C4"].value, ws["C4"].number_format), ("dd mmm yyyy", 12.5, '#,##0.00;-#,##0.00;"-"'))

    def test_it_writes_only_inside_the_office_and_says_what_is_wrong(self):
        source = self.saved("q", [["A"], ["1"]])
        with self.assertRaises(BridgeError):
            dt.write_workbook({"path": os.path.join(self.dir, "elsewhere.xlsx"), "sheets": [{"name": "S", "csv": source}]})
        with self.assertRaises(BridgeError):
            dt.write_workbook({"path": os.path.join(self.office, "outputs", "x.csv"), "sheets": [{"name": "S", "csv": source}]})
        with self.assertRaises(BridgeError):
            dt.write_workbook({"path": os.path.join(self.office, "outputs", "x.xlsx"), "sheets": []})
        with self.assertRaisesRegex(BridgeError, 'There\'s no column "Cases": the columns are A'):
            dt.write_workbook({"path": os.path.join(self.office, "outputs", "x.xlsx"), "sheets": [{"name": "S", "csv": source, "columns": [{"from": "Cases"}]}]})
        with self.assertRaises(BridgeError):
            dt.write_workbook({"path": os.path.join(self.office, "outputs", "x.xlsx"), "sheets": [{"name": "S", "csv": os.path.join(self.dir, "outside.csv")}]})


class ReadTableTests(Office):
    def test_an_excel_file_reads_as_sheets_and_rows_from_where_you_ask(self):
        path = os.path.join(self.dir, "P9.xlsx")
        wb = Workbook()
        ws = wb.active
        ws.title = "P9 vs KPI"
        ws.append(["Account", "Calls", "KPI", None])
        for i in range(10):
            ws.append([f"Bar {i}", i, 5, None])
        wb.create_sheet("Notes").append(["Made by the owner"])
        wb.save(path)
        first = dt.read_table({"path": path, "maxRows": 3})
        self.assertEqual([s["name"] for s in first["sheets"]], ["P9 vs KPI", "Notes"])
        self.assertEqual((first["sheet"], first["rows"], first["more"]), ("P9 vs KPI", [["Account", "Calls", "KPI"], ["Bar 0", 0, 5], ["Bar 1", 1, 5]], True))
        later = dt.read_table({"path": path, "startRow": 10, "maxRows": 50})
        self.assertEqual((later["rows"][0], later["more"]), (["Bar 8", 8, 5], False))
        with self.assertRaisesRegex(BridgeError, "the sheets are P9 vs KPI, Notes"):
            dt.read_table({"path": path, "sheet": "P11"})

    def test_a_csv_reads_too_and_other_files_are_refused(self):
        path = os.path.join(self.dir, "stores.csv")
        with open(path, "w", encoding="utf-8", newline="") as f:
            csv.writer(f).writerows([["Store", "Code"], ["Swords", "LR1"]])
        self.assertEqual(dt.read_table({"path": path})["rows"], [["Store", "Code"], ["Swords", "LR1"]])
        old = os.path.join(self.dir, "old.xls")
        Path(old).write_bytes(b"x")
        with self.assertRaisesRegex(BridgeError, "saved as .xlsx first"):
            dt.read_table({"path": old})
        with self.assertRaises(BridgeError):
            dt.read_table({"path": os.path.join(self.dir, "missing.xlsx")})


class Session:
    """A stand-in for Power BI's REST API."""

    def __init__(self, answer=None, status=200):
        self.answer, self.status, self.posted = answer, status, []

    def post(self, url, json=None, timeout=None):
        self.posted.append((url, json))
        session = self

        class Response:
            ok = session.status == 200
            status_code = session.status
            text = '{"error":{"pbi.error":{"details":[{"detail":{"type":1,"value":"Column \'<oii>Store</oii>\' wasn\'t found."}}]}}}'

            def json(self):
                return session.answer

        return Response()


class PowerBiTests(unittest.TestCase):
    MODELS = [{"workspace": "Workspace - Client", "model": "banneri", "workspaceId": "w1", "modelId": "m1"},
              {"workspace": "Workspace - Client", "model": "ROI Distribution - Grocery", "workspaceId": "w1", "modelId": "m2"},
              {"workspace": "Workspace - Otherclient", "model": "Grocery", "workspaceId": "w2", "modelId": "m3"},
              {"workspace": "Workspace - Retail", "model": "Grocery", "workspaceId": "w3", "modelId": "m4"}]

    def setUp(self):
        self.saved = (dt.list_models, dt.session)
        dt.list_models = lambda s, prefixes: self.MODELS

    def tearDown(self):
        dt.list_models, dt.session = self.saved

    def test_only_a_query_that_reads_is_run(self):
        for dax in ("DELETE FROM x", "", "  evaluate_not", "CREATE TABLE x"):
            with self.assertRaisesRegex(BridgeError, "starts with EVALUATE"):
                dt.query({"dax": dax, "model": "banneri"})
        for dax in ("EVALUATE 'd_Stores'", "// stores\nDEFINE VAR x = 1 EVALUATE {x}", "/* note */ evaluate {1}"):
            self.assertTrue(dt.QUERY_START.match(dax), dax)

    def test_the_model_is_found_by_name_and_workspace_and_a_near_miss_is_suggested(self):
        self.assertEqual(dt.find_model(None, {"model": "BANNERI"})["modelId"], "m1")
        self.assertEqual(dt.find_model(None, {"model": "grocery", "workspace": "Workspace - Otherclient"})["modelId"], "m3")
        with self.assertRaisesRegex(BridgeError, "is in 2 workspaces"):
            dt.find_model(None, {"model": "Grocery"})
        with self.assertRaisesRegex(BridgeError, r"Did you mean: ROI Distribution - Grocery \(Workspace - Client\)"):
            dt.find_model(None, {"model": "Distribution"})

    def test_rows_come_back_with_plain_column_names_and_are_saved_in_the_office(self):
        tmp = tempfile.mkdtemp()
        try:
            s = Session({"results": [{"tables": [{"rows": [{"d_Stores[Store Name]": "Banneri Swords", "[Distribution]": 0.5}]}]}]})
            dt.session = lambda req: s
            target = os.path.join(tmp, ".teddy-office", "work", "T-0001", "q1.csv")
            r = dt.query({"model": "banneri", "dax": "EVALUATE ROW(\"x\", 1)", "saveTo": target})
            self.assertEqual((r["columns"], r["rowCount"], r["model"]), (["Store Name", "Distribution"], 1, "banneri"))
            with open(target, encoding="utf-8-sig") as f:
                self.assertEqual(f.read().splitlines(), ["Store Name,Distribution", "Banneri Swords,0.5"])
            self.assertTrue(s.posted[0][0].endswith("/groups/w1/datasets/m1/executeQueries"))
            with self.assertRaises(BridgeError):
                dt.query({"model": "banneri", "dax": "EVALUATE {1}", "saveTo": os.path.join(tmp, "outside.csv")})
            dt.session = lambda req: Session(status=400)
            with self.assertRaisesRegex(BridgeError, "Column 'Store' wasn't found"):
                dt.query({"model": "banneri", "dax": "EVALUATE 'x'"})
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_without_the_sign_in_folder_it_says_so(self):
        dt.session = self.saved[1]
        with self.assertRaisesRegex(BridgeError, "signInFolder"):
            dt.session({"signInFolder": ""})

    def test_a_workspace_is_allowed_by_the_start_of_its_name(self):
        self.assertTrue(dt.allowed("Workspace - Client", ["Workspace"]))
        self.assertFalse(dt.allowed("Finance", ["Workspace"]))
        self.assertTrue(dt.allowed("Workspace - Otherclient", None))


class Attachments:
    def __init__(self):
        self.files = []

    @property
    def Count(self):
        return len(self.files)

    def Item(self, i):
        name = os.path.basename(self.files[i - 1])
        return type("Attachment", (), {"FileName": name})()

    def Add(self, path):
        self.files.append(path)


class Draft:
    def __init__(self, parent, sent=False):
        self.Parent, self.Sent, self.EntryID, self.Attachments, self.saved = parent, sent, "d1", Attachments(), 0

    def Save(self):
        self.saved += 1


class AttachTests(Office):
    def setUp(self):
        super().setUp()
        self.drafts = type("Folder", (), {"EntryID": "drafts"})()
        self.draft = Draft(self.drafts)
        ns = type("Namespace", (), {})()
        ns.GetDefaultFolder = lambda number: self.drafts
        ns.GetItemFromID = lambda entry_id, store=None: self.draft if entry_id == "d1" else (_ for _ in ()).throw(RuntimeError("not found"))
        self.saved_connect = (om.connect, getattr(om, "keep_open", None))
        om.connect = lambda: (None, ns)
        if hasattr(om, "keep_open"):
            del om.keep_open
        self.file = os.path.join(self.dir, "Vendor - Banneri - 12 Nov 2026.xlsx")
        Workbook().save(self.file)

    def tearDown(self):
        om.connect, keep = self.saved_connect
        if keep is not None:
            om.keep_open = keep
        super().tearDown()

    def test_the_files_go_on_the_unsent_draft_once(self):
        self.assertEqual(outlook_attach.attach({"draftId": "d1", "files": [self.file]})["attached"], ["Vendor - Banneri - 12 Nov 2026.xlsx"])
        self.assertEqual(outlook_attach.attach({"draftId": "d1", "files": [self.file]})["attached"], [], "not twice")
        self.assertEqual((self.draft.Attachments.files, self.draft.saved), ([self.file], 2))

    def test_only_an_unsent_draft_in_drafts_and_only_document_files(self):
        with self.assertRaisesRegex(BridgeError, "only Excel, CSV, PDF"):
            outlook_attach.attach({"draftId": "d1", "files": [os.path.join(self.dir, "run.bat")]})
        with self.assertRaisesRegex(BridgeError, "There's no file"):
            outlook_attach.attach({"draftId": "d1", "files": [os.path.join(self.dir, "missing.xlsx")]})
        with self.assertRaises(BridgeError):
            outlook_attach.attach({"draftId": "gone", "files": [self.file]})
        self.draft.Sent = True
        with self.assertRaisesRegex(BridgeError, "isn't an unsent draft"):
            outlook_attach.attach({"draftId": "d1", "files": [self.file]})
        with self.assertRaises(BridgeError):
            outlook_attach.attach({"draftId": "d1", "files": []})

    def test_the_module_never_sends_or_deletes(self):
        source = (HERE / "outlook_attach.py").read_text(encoding="utf-8") + (HERE / "data_tools.py").read_text(encoding="utf-8")
        self.assertNotRegex(source, r"\.Send\s*\(|\.Delete\s*\(|\.Move\s*\(")


class LoadAndSummariseTests(Office):
    def book(self, name: str, rows: list[list]) -> str:
        path = os.path.join(self.dir, name)
        wb = Workbook()
        ws = wb.active
        ws.title = "Core"
        for r in rows:
            ws.append(r)
        wb.save(path)
        return path

    def test_a_whole_sheet_is_saved_in_the_office_from_its_header_with_tags_and_stacked(self):
        july = self.book("july.xlsx", [["BANNERB Actuals July 2026"], [], ["Depot", "Sales"], ["Northgate", 83442.25], [None, None], ["Westbridge", 856.6]])
        saved = os.path.join(self.office, "work", "T-0001", "actuals.csv")
        out = dt.load_table({"path": july, "saveTo": saved, "tags": {"Year": "2026", "Month": "07"}})
        self.assertEqual((out["headerRow"], out["columns"], out["rowCount"], out["added"]), (3, ["Year", "Month", "Depot", "Sales"], 2, 2))
        june25 = self.book("june.xlsx", [["Depot", "Sales", "Cases"], ["Northgate", 54414.06, 12]])
        out = dt.load_table({"path": june25, "saveTo": saved, "tags": {"Year": "2025", "Month": "06"}, "append": True})
        self.assertEqual((out["columns"], out["rowCount"], out["added"]), (["Year", "Month", "Depot", "Sales", "Cases"], 3, 1))
        with open(saved, encoding="utf-8-sig", newline="") as f:
            rows = list(csv.reader(f))
        self.assertEqual(rows[1:], [["2026", "07", "Northgate", "83442.25", ""], ["2026", "07", "Westbridge", "856.6", ""], ["2025", "06", "Northgate", "54414.06", "12"]])
        with self.assertRaisesRegex(BridgeError, "inside the office"):
            dt.load_table({"path": july, "saveTo": os.path.join(self.dir, "out.csv")})
        with self.assertRaisesRegex(BridgeError, 'no sheet "Pivot"'):
            dt.load_table({"path": july, "sheet": "Pivot", "saveTo": saved})

    def test_a_sheet_too_big_to_load_whole_is_refused_never_cut_short(self):
        # 12 Nov 2026: a 305,499-row CSV came back as "200000 rows in all", a third of it silently missing.
        rows = [["Store", "Units"]] + [[f"S{i}", i] for i in range(12)]
        path = os.path.join(self.dir, "big.csv")
        with open(path, "w", encoding="utf-8", newline="") as f:
            csv.writer(f).writerows(rows)
        saved = os.path.join(self.office, "work", "T-0001", "big.csv")
        book = self.book("big.xlsx", rows + [[f"T{i}", i] for i in range(60)])
        was = dt.MAX_LOAD_ROWS
        dt.MAX_LOAD_ROWS = 10
        try:
            with self.assertRaisesRegex(BridgeError, "That sheet has 12 rows; at most 10 can be loaded whole"):
                dt.load_table({"path": path, "saveTo": saved})
            with self.assertRaisesRegex(BridgeError, "more than 10 rows, too many to load whole"):
                dt.load_table({"path": book, "saveTo": saved})
            dt.MAX_LOAD_ROWS = 12
            self.assertEqual(dt.load_table({"path": path, "saveTo": saved})["rowCount"], 12, "every row, or none")
        finally:
            dt.MAX_LOAD_ROWS = was

    def test_totals_by_group_with_filters_a_two_year_pivot_with_change_sorting_and_top(self):
        source = self.saved("sales", [
            ["Year", "Store", "Category", "Value"],
            ["2025", "Swords", "VMS", "1,000"], ["2026", "Swords", "VMS", "€1,500"], ["2026", "Swords", "Oral", "200"],
            ["2025", "Navan", "VMS", "400"], ["2026", "Navan", "VMS", "(100)"], ["2026", "Grand Total", "VMS", "99999"],
        ])
        target = os.path.join(self.office, "work", "T-0001", "yoy.csv")
        out = dt.summarise({"source": source, "saveTo": target, "groupBy": ["Store"], "sum": ["Value"], "pivot": "Year", "change": True,
                            "exclude": {"Store": "grand total"}, "sortBy": "Change Value", "top": 5})
        self.assertEqual(out["columns"], ["Store", "2025 Value", "2026 Value", "Change Value", "% Change Value"])
        self.assertEqual(out["rows"], [["Swords", 1000.0, 1700.0, 700.0, 0.7], ["Navan", 400.0, -100.0, -500.0, -1.25]])
        only = dt.summarise({"source": source, "saveTo": target, "groupBy": ["Category"], "sum": ["Value"], "count": True, "filter": {"Year": "2026"}, "exclude": {"Store": ["Grand Total"]}, "sortBy": "Category", "descending": False})
        self.assertEqual(only["rows"], [["Oral", 200.0, 1], ["VMS", 1400.0, 2]])
        total = dt.summarise({"source": source, "saveTo": target, "sum": ["Value"]})
        self.assertEqual(total["rows"], [[102999.0]], "no groups: one total row (the Grand Total row included, as it wasn't excluded)")
        with self.assertRaisesRegex(BridgeError, 'no column "Units"'):
            dt.summarise({"source": source, "saveTo": target, "sum": ["Units"]})
        with self.assertRaisesRegex(BridgeError, "Say which columns to add up"):
            dt.summarise({"source": source, "saveTo": target, "groupBy": ["Store"]})


class Received:
    """An email with attachments, as Outlook has it: SaveAsFile writes the attachment's bytes."""

    def __init__(self, files: dict[str, bytes], entry_id: str = "e1"):
        items = [type("Attachment", (), {"FileName": n, "Size": len(b), "SaveAsFile": (lambda self, p, b=b: Path(p).write_bytes(b))})() for n, b in files.items()]
        self.Attachments = type("Attachments", (), {"Count": len(items), "Item": lambda self, i: items[i - 1]})()
        self.EntryID = entry_id


class SaveAttachmentTests(Office):
    def setUp(self):
        super().setUp()
        self.email = Received({"BANNERB Actuals July 2026.xlsx": b"july", "BANNERB Actuals June 2026.xlsx": b"june", "logo.png": b"png"})
        self.asked = []
        self.ids = {"e1": self.email}
        ns = type("Namespace", (), {})()

        def get(entry_id, store=None):
            self.asked.append((entry_id, store))
            if entry_id not in self.ids:
                raise RuntimeError("not found")
            return self.ids[entry_id]

        ns.GetItemFromID = get
        self.saved = (om.connect, outlook_files.bau.mail_folders, outlook_files.bau.table_rows)
        om.connect = lambda: (None, ns)
        self.folder = os.path.join(self.office, "mail", "files", "M-0044")

    def tearDown(self):
        om.connect, outlook_files.bau.mail_folders, outlook_files.bau.table_rows = self.saved
        super().tearDown()

    def save(self, **kw):
        req = {"entryId": "e1", "storeId": "s1", "names": ["BANNERB Actuals July 2026.xlsx"], "folder": self.folder, "officeRoot": self.office}
        req.update(kw)
        return outlook_files.save_attachments(req)

    def test_a_workbook_attachment_is_saved_once_in_the_office_found_by_name(self):
        out = self.save(names=["bannerb actuals july 2026.xlsx", "Not There.xlsx"])
        path = os.path.join(self.folder, "bannerb actuals july 2026.xlsx")
        self.assertEqual(out, {"files": [{"name": "bannerb actuals july 2026.xlsx", "path": path, "size": 4}], "missing": ["Not There.xlsx"], "entryId": "e1"})
        self.assertEqual(Path(path).read_bytes(), b"july")
        self.assertEqual(self.asked, [("e1", "s1")])
        Path(path).write_bytes(b"kept")
        self.save(names=["bannerb actuals july 2026.xlsx"])
        self.assertEqual(Path(path).read_bytes(), b"kept", "one already saved is reused, not written again")

    def test_an_email_moved_since_it_was_fetched_is_found_by_its_time_and_subject(self):
        # 12 Nov 2026: Hana's emails of 9 Nov had been filed into a folder on 10 Nov, so their ids were stale.
        moved = Received({"BANNERB Actuals July 2026.xlsx": b"july"}, entry_id="e1-moved")
        self.ids = {"e1-moved": moved}
        at = mt.parse_iso("2026-11-09T11:09:43Z").astimezone().replace(tzinfo=None)
        rows = [("e9", at, "Something else"), ("e1-moved", at, "RE: BANNERB Dashboard for Depot Performance 2026")]
        outlook_files.bau.mail_folders = lambda ns: ["3. FYI"]
        outlook_files.bau.table_rows = lambda folder, cols, column, since, budget: (["EntryID", "ReceivedTime", "Subject"], rows)
        out = self.save(receivedAt="2026-11-09T11:09:43Z", subject="BANNERB Dashboard for Depot Performance 2026")
        self.assertEqual((out["entryId"], [f["name"] for f in out["files"]]), ("e1-moved", ["BANNERB Actuals July 2026.xlsx"]))
        with self.assertRaisesRegex(BridgeError, "isn't in the mailbox any more"):
            self.save(receivedAt="2026-11-09T12:00:00Z", subject="BANNERB Dashboard for Depot Performance 2026")

    def test_only_workbooks_and_csvs_only_inside_the_office_and_a_gone_email_said_plainly(self):
        with self.assertRaisesRegex(BridgeError, "only Excel workbooks"):
            self.save(names=["logo.png"])
        with self.assertRaisesRegex(BridgeError, "only inside the office"):
            self.save(folder=os.path.join(self.dir, "elsewhere"))
        with self.assertRaisesRegex(BridgeError, "isn't in the mailbox any more"):
            self.save(entryId="gone")
        with self.assertRaises(BridgeError):
            self.save(names=[])

    def test_the_module_only_reads_the_mailbox(self):
        source = (HERE / "outlook_files.py").read_text(encoding="utf-8")
        self.assertNotRegex(source, r"\.Send\s*\(|\.Delete\s*\(|\.Move\s*\(|\.Save\s*\(\)")


class FileAttachmentTests(Office):
    """12 Nov 2026: Kay Moss's weekly Bannern EPOS only needs filing where the owner keeps it, not a bear."""

    PAIN = "the agency - Otherclient Systemic Pain by Store Wk ending 08.11.2026 vs Last Year.xlsx"
    VMS = "the agency - Otherclient VMS by Store Wk ending 08.11.2026 vs Last Year.xlsx"

    def setUp(self):
        super().setUp()
        self.email = Received({self.PAIN: b"pain", self.VMS: b"vms"})
        ns = type("Namespace", (), {})()

        def get(entry_id, store=None):
            if entry_id != "e1":
                raise RuntimeError("not found")
            return self.email

        ns.GetItemFromID = get
        self.saved = om.connect
        om.connect = lambda: (None, ns)
        self.bannern = os.path.join(self.dir, "pipeline", "data", "bannern")
        os.makedirs(self.bannern)

    def tearDown(self):
        om.connect = self.saved
        super().tearDown()

    def file(self, files, **kw):
        req = {"entryId": "e1", "storeId": "s1", "files": files}
        req.update(kw)
        return outlook_files.file_attachments(req)

    def test_a_weekly_file_goes_where_john_paul_keeps_it_never_over_another(self):
        out = self.file([{"name": self.PAIN, "folder": self.bannern}, {"name": self.VMS.lower(), "folder": os.path.join(self.bannern, "VMS")}])
        self.assertEqual([(f["saved"], f["why"]) for f in out["files"]], [(True, ""), (True, "")])
        self.assertEqual(out["entryId"], "e1")
        self.assertEqual(Path(self.bannern, self.PAIN).read_bytes(), b"pain")
        self.assertEqual(Path(self.bannern, "VMS", self.VMS.lower()).read_bytes(), b"vms", "found by name in any case; a new folder beside the weekly files is made")
        Path(self.bannern, self.PAIN).write_bytes(b"kept")
        again = self.file([{"name": self.PAIN, "folder": self.bannern}])
        self.assertEqual((again["files"][0]["saved"], again["files"][0]["why"]), (False, "already there"))
        self.assertEqual(Path(self.bannern, self.PAIN).read_bytes(), b"kept", "never over another file")

    def test_a_missing_attachment_or_folder_is_said_plainly_and_nothing_is_made(self):
        out = self.file([{"name": "Not There.xlsx", "folder": self.bannern}, {"name": self.VMS, "folder": os.path.join(self.dir, "nowhere", "deep", "VMS")}])
        self.assertEqual([(f["saved"], f["why"]) for f in out["files"]], [(False, "no such attachment"), (False, "the folder isn't there")])
        self.assertFalse(os.path.exists(os.path.join(self.dir, "nowhere")))
        with self.assertRaisesRegex(BridgeError, "whole path"):
            self.file([{"name": self.VMS, "folder": "relative\\folder"}])
        with self.assertRaises(BridgeError):
            self.file([])
        with self.assertRaisesRegex(BridgeError, "isn't in the mailbox any more"):
            self.file([{"name": self.VMS, "folder": self.bannern}], entryId="gone")


if __name__ == "__main__":
    unittest.main()
