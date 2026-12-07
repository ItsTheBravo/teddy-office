"""The bears' data: the owner's published Power BI models, read-only (DAX through Power BI's executeQueries, with the
silent sign-in his KPI tools use), Excel and CSV files (read-only), and house-style workbooks the bears make, written
only inside the office's own folder. Nothing here changes a model, a source file or a mailbox.

pbi.models {signInFolder, workspaces}: the models in the workspaces whose names start with one of `workspaces`.
pbi.describe {signInFolder, workspaces, model, workspace?}: a model's tables, columns and measures (INFO.VIEW).
pbi.query {signInFolder, workspaces, model, workspace?, dax, saveTo?}: runs one DAX query (EVALUATE or DEFINE only);
    the rows go to saveTo (a CSV in the office's folder) and the first few come back.
files.readTable {path, sheet?, startRow?, maxRows?}: the sheets of an Excel file, or a CSV, and some of its rows.
files.writeWorkbook {path, title, sheets, notes?}: a workbook in the house style, in the office's folder only.
"""
from __future__ import annotations

import csv
import math
import os
import re
import sys
import tempfile
from datetime import date, datetime
from pathlib import Path

import bau_excel
from outlook_mail import BridgeError

API = "https://api.powerbi.com/v1.0/myorg"
SKIP_MODELS = {"usage metrics report", "report usage metrics model"}
MAX_ROWS = 100_000      # rows kept from one query (executeQueries returns at most 100,000)
SHOW_ROWS = 60          # rows sent back to the bear
MAX_COLS = 60
MAX_READ_ROWS = 500
OFFICE_DIR = ".teddy-office"
QUERY_START = re.compile(r"^\s*((--|//)[^\n]*\n\s*|/\*.*?\*/\s*)*(DEFINE|EVALUATE)\b", re.I | re.S)
FORMATS = {
    "quantity": bau_excel.QUANTITY,
    "number": '#,##0.00;-#,##0.00;"-"',
    "count": bau_excel.COUNT,
    "percent": bau_excel.PERCENT,
    "date": "dd mmm yyyy",
}
CELL_CHARS = 2000


# ---- Power BI ----------------------------------------------------------------------------------------------------

def session(req: dict):
    """A requests session with a Power BI token from the KPI tools' silent sign-in (no prompt, ever)."""
    folder = str(req.get("signInFolder") or "")
    if not folder or not os.path.isfile(os.path.join(folder, "auth.py")):
        raise BridgeError("config", "The Power BI sign-in isn't set up: teddyOffice.data.signInFolder must be the folder with the KPI tools' auth.py.")
    if folder not in sys.path:
        sys.path.insert(0, folder)
    try:
        import auth  # noqa: PLC0415  (the owner's own sign-in module: an MSAL token cache)

        token = auth.get_token(allow_interactive=False)["access_token"]
    except Exception as error:
        raise BridgeError("signin", f"There's no silent Power BI sign-in ({error}). Run one of the KPI tools once to sign in again.")
    import requests  # noqa: PLC0415

    s = requests.Session()
    s.headers["Authorization"] = "Bearer " + token
    return s


def allowed(name: str, prefixes) -> bool:
    wanted = [str(p).strip().lower() for p in (prefixes or ["Workspace"]) if str(p).strip()]
    return any(name.strip().lower().startswith(p) for p in wanted)


def get_json(s, url: str) -> dict:
    r = s.get(url, timeout=60)
    if not r.ok:
        raise BridgeError("powerbi", f"Power BI said {r.status_code}: {r.text[:300]}")
    return r.json()


def list_models(s, prefixes) -> list[dict]:
    found = []
    for w in get_json(s, f"{API}/groups?$top=500").get("value", []):
        if not allowed(w.get("name", ""), prefixes):
            continue
        for d in get_json(s, f"{API}/groups/{w['id']}/datasets").get("value", []):
            name = str(d.get("name") or "").strip()
            if name and name.lower() not in SKIP_MODELS:
                found.append({"workspace": w["name"], "model": name, "workspaceId": w["id"], "modelId": d["id"]})
    return found


def models(req: dict) -> dict:
    return {"models": [{"workspace": m["workspace"], "model": m["model"]} for m in list_models(session(req), req.get("workspaces"))]}


def find_model(s, req: dict) -> dict:
    """The model asked for, by name (and workspace, when two share a name), among the ones the bears may read."""
    wanted = str(req.get("model") or "").strip().lower()
    workspace = str(req.get("workspace") or "").strip().lower()
    if not wanted:
        raise BridgeError("input", "Say which model (its name, from list_models).")
    every = list_models(s, req.get("workspaces"))
    hits = [m for m in every if m["model"].lower() == wanted and (not workspace or m["workspace"].lower() == workspace)]
    if not hits:
        near = [f'{m["model"]} ({m["workspace"]})' for m in every if wanted in m["model"].lower()][:8]
        raise BridgeError("input", f'There\'s no model "{req.get("model")}" the bears may read.' + (f" Did you mean: {'; '.join(near)}?" if near else " list_models shows them."))
    if len(hits) > 1:
        raise BridgeError("input", f'"{req.get("model")}" is in {len(hits)} workspaces: say which ({", ".join(m["workspace"] for m in hits)}).')
    return hits[0]


def column_name(key: str) -> str:
    """'Store[Store Name]' or '[Total]' as the bear would write it back: 'Store Name', 'Total'."""
    return key.split("[", 1)[-1].rstrip("]") if "[" in key else key


def error_text(body: str) -> str:
    """The useful part of a failed query's answer: Power BI's own message."""
    m = re.search(r'"value"\s*:\s*"((?:[^"\\]|\\.)*)"', body)
    text = m.group(1) if m else body
    return re.sub(r"</?oii>", "", text.encode().decode("unicode_escape", errors="ignore"))[:600]


def execute(s, model: dict, dax: str) -> list[dict]:
    r = s.post(
        f"{API}/groups/{model['workspaceId']}/datasets/{model['modelId']}/executeQueries",
        json={"queries": [{"query": dax}], "serializerSettings": {"includeNulls": True}},
        timeout=300,
    )
    if not r.ok:
        raise BridgeError("query", f"The query failed: {error_text(r.text)}")
    payload = r.json()
    result = (payload.get("results") or [{}])[0]
    table = (result.get("tables") or [{}])[0]
    if payload.get("error") or result.get("error") or table.get("error"):
        raise BridgeError("query", f"The query failed: {error_text(str(payload))}")
    return [{column_name(k): v for k, v in row.items()} for row in table.get("rows", [])[:MAX_ROWS]]


def describe(req: dict) -> dict:
    s = session(req)
    model = find_model(s, req)
    tables = {str(t.get("Name")): {"name": str(t.get("Name")), "hidden": bool(t.get("IsHidden")), "columns": [], "measures": []}
              for t in execute(s, model, "EVALUATE INFO.VIEW.TABLES()")}
    for c in execute(s, model, "EVALUATE INFO.VIEW.COLUMNS()"):
        table = tables.get(str(c.get("Table")))
        if table is not None and not str(c.get("Name") or "").startswith("RowNumber-"):
            table["columns"].append({"name": str(c.get("Name")), "type": str(c.get("DataType") or ""), "hidden": bool(c.get("IsHidden"))})
    for m in execute(s, model, "EVALUATE INFO.VIEW.MEASURES()"):
        table = tables.get(str(m.get("Table")))
        if table is not None:
            table["measures"].append({"name": str(m.get("Name")), "expression": str(m.get("Expression") or "")[:400]})
    return {"workspace": model["workspace"], "model": model["model"], "tables": list(tables.values())}


def inside_office(path: str, suffix: str) -> Path:
    """Only files in an office folder (.teddy-office) are written."""
    p = Path(path)
    if not p.is_absolute() or OFFICE_DIR not in p.parts or p.suffix.lower() != suffix:
        raise BridgeError("input", f"The bears write only {suffix} files inside the office's own folder.")
    return p


def query(req: dict) -> dict:
    dax = str(req.get("dax") or "")
    if not QUERY_START.match(dax):
        raise BridgeError("input", "A query starts with EVALUATE (or DEFINE): it only reads.")
    s = session(req)
    model = find_model(s, req)
    rows = execute(s, model, dax)
    columns = list(rows[0].keys()) if rows else []
    saved = None
    if req.get("saveTo"):
        target = inside_office(str(req["saveTo"]), ".csv")
        target.parent.mkdir(parents=True, exist_ok=True)
        with open(target, "w", encoding="utf-8-sig", newline="") as f:
            w = csv.writer(f)
            w.writerow(columns)
            for row in rows:
                w.writerow(["" if row.get(c) is None else row.get(c) for c in columns])
        saved = str(target)
    return {"workspace": model["workspace"], "model": model["model"], "columns": columns, "rowCount": len(rows), "rows": rows[:SHOW_ROWS], "saved": saved,
            "capped": len(rows) >= MAX_ROWS}


# ---- Excel and CSV files -----------------------------------------------------------------------------------------

def cell(value):
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d %H:%M") if (value.hour or value.minute) else value.strftime("%Y-%m-%d")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, float):
        return round(value, 6) if math.isfinite(value) else ""
    text = str(value) if not isinstance(value, (int, bool)) else value
    return text[:CELL_CHARS] if isinstance(text, str) else text


def trim(rows: list[list]) -> list[list]:
    """Drops the empty columns on the right and the empty rows at the bottom."""
    width = max((max((i + 1 for i, v in enumerate(r) if v not in ("", None)), default=0) for r in rows), default=0)
    out = [r[:width] for r in rows]
    while out and not any(v not in ("", None) for v in out[-1]):
        out.pop()
    return out


def read_table(req: dict) -> dict:
    path = str(req.get("path") or "")
    if not os.path.isfile(path):
        raise BridgeError("input", f"There's no file {path}.")
    try:
        start = max(1, int(req.get("startRow") or 1))
        limit = max(1, min(int(req.get("maxRows") or 60), MAX_READ_ROWS))
    except (TypeError, ValueError):
        raise BridgeError("input", "startRow and maxRows are numbers.")
    ext = os.path.splitext(path)[1].lower()
    rows: list[list] = []
    more = False
    if ext in (".xlsx", ".xlsm"):
        from openpyxl import load_workbook  # noqa: PLC0415

        try:
            wb = load_workbook(path, read_only=True, data_only=True)
        except PermissionError:
            raise BridgeError("input", "The file is open and locked; try again in a while.")
        sheets = [{"name": ws.title, "rows": ws.max_row, "columns": ws.max_column} for ws in wb.worksheets]
        wanted = str(req.get("sheet") or "")
        if wanted and wanted not in wb.sheetnames:
            raise BridgeError("input", f'There\'s no sheet "{wanted}": the sheets are {", ".join(wb.sheetnames)}.')
        ws = wb[wanted] if wanted else wb.worksheets[0]
        for i, values in enumerate(ws.iter_rows(values_only=True), start=1):
            if i < start:
                continue
            if len(rows) >= limit:
                more = True
                break
            rows.append([cell(v) for v in values[:MAX_COLS]])
        wb.close()
        sheet = ws.title
    elif ext in (".csv", ".txt"):
        with open(path, encoding="utf-8-sig", errors="replace", newline="") as f:
            for i, values in enumerate(csv.reader(f), start=1):
                if i < start:
                    continue
                if len(rows) >= limit:
                    more = True
                    break
                rows.append([cell(v) for v in values[:MAX_COLS]])
        sheets, sheet = [], None
    else:
        raise BridgeError("input", "Only Excel workbooks (.xlsx, .xlsm) and CSV files can be read as tables. An older .xls file has to be saved as .xlsx first.")
    return {"path": path, "sheets": sheets, "sheet": sheet, "startRow": start, "rows": trim(rows), "more": more}


# ---- Whole tables, saved and summed in the office --------------------------------------------------------------

MAX_LOAD_ROWS = 1_000_000
LOAD_SHOW = 20


def raw_rows(path: str, sheet: str) -> tuple[str | None, list[list]]:
    """Every row of a sheet (or a CSV), as cell values. A sheet with more than MAX_LOAD_ROWS rows is refused, never
    cut short: totals from part of a file would be wrong."""
    if not os.path.isfile(path):
        raise BridgeError("input", f"There's no file {path}.")
    ext = os.path.splitext(path)[1].lower()
    rows: list[list] = []
    if ext in (".xlsx", ".xlsm"):
        from openpyxl import load_workbook  # noqa: PLC0415

        try:
            wb = load_workbook(path, read_only=True, data_only=True)
        except PermissionError:
            raise BridgeError("input", "The file is open and locked; try again in a while.")
        if sheet and sheet not in wb.sheetnames:
            wb.close()
            raise BridgeError("input", f'There\'s no sheet "{sheet}": the sheets are {", ".join(wb.sheetnames)}.')
        ws = wb[sheet] if sheet else wb.worksheets[0]
        for values in ws.iter_rows(values_only=True):
            rows.append([cell(v) for v in values[:MAX_COLS]])
            if len(rows) > MAX_LOAD_ROWS + 50:
                wb.close()
                raise BridgeError("input", f"That sheet has more than {MAX_LOAD_ROWS:,} rows, too many to load whole, and part of it would give wrong totals.")
        name = ws.title
        wb.close()
        return name, rows
    if ext in (".csv", ".txt"):
        with open(path, encoding="utf-8-sig", errors="replace", newline="") as f:
            rows = [[cell(v) for v in r[:MAX_COLS]] for r in csv.reader(f)]
        return None, rows
    raise BridgeError("input", "Only Excel workbooks (.xlsx, .xlsm) and CSV files can be loaded.")


def header_row(rows: list[list]) -> int:
    """The header's index: the first of the top 30 rows filled at least 60% as wide as the widest of them."""
    filled = [sum(1 for v in r if v not in ("", None)) for r in rows[:30]]
    widest = max(filled, default=0)
    for i, n in enumerate(filled):
        if n >= max(2, 0.6 * widest):
            return i
    return 0


def column_names(values: list) -> list[str]:
    names, seen = [], {}
    for i, v in enumerate(values, start=1):
        name = " ".join(str(v).split()) if v not in ("", None) else f"Column {i}"
        seen[name] = seen.get(name, 0) + 1
        names.append(name if seen[name] == 1 else f"{name} {seen[name]}")
    return names


def read_saved(path: Path) -> tuple[list[str], list[list]]:
    with open(path, encoding="utf-8-sig", newline="") as f:
        reader = csv.reader(f)
        return next(reader, []), [list(r) for r in reader]


def write_saved(path: Path, columns: list[str], rows: list[list]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(columns)
        w.writerows(rows)


def load_table(req: dict) -> dict:
    """A whole sheet (or CSV) saved as rows in the office, for summarise and make_workbook, without the bear reading
    them: {path, sheet, headerRow, saveTo, append, tags} -> {sheet, columns, rowCount, added, rows, saved}. tags adds
    columns with one value each (the file's year or month), so several files can be stacked with append."""
    target = inside_office(str(req.get("saveTo") or ""), ".csv")
    name, rows = raw_rows(str(req.get("path") or ""), str(req.get("sheet") or ""))
    rows = trim(rows)
    if not rows:
        raise BridgeError("input", "That sheet is empty.")
    try:
        at = int(req["headerRow"]) - 1 if req.get("headerRow") else header_row(rows)
    except (TypeError, ValueError):
        raise BridgeError("input", "headerRow is a number (1 is the top row).")
    if not 0 <= at < len(rows):
        raise BridgeError("input", f"headerRow must be between 1 and {len(rows)}.")
    columns = column_names(rows[at])
    body = [r + [""] * (len(columns) - len(r)) for r in rows[at + 1:] if any(v not in ("", None) for v in r)]
    if len(body) > MAX_LOAD_ROWS:
        raise BridgeError("input", f"That sheet has {len(body):,} rows; at most {MAX_LOAD_ROWS:,} can be loaded whole, and part of it would give wrong totals.")
    body = [r[: len(columns)] for r in body]
    tags = req.get("tags") if isinstance(req.get("tags"), dict) else {}
    tags = {" ".join(str(k).split()): tags[k] for k in tags if str(k).strip()}
    columns = column_names(list(tags) + columns)
    body = [[cell(v) for v in tags.values()] + r for r in body]
    if req.get("append") and target.exists():
        old_cols, old_rows = read_saved(target)
        merged = old_cols + [c for c in columns if c not in old_cols]
        index = {c: i for i, c in enumerate(columns)}
        old_rows = [r + [""] * (len(merged) - len(r)) for r in old_rows]
        new_rows = [[r[index[c]] if c in index and index[c] < len(r) else "" for c in merged] for r in body]
        write_saved(target, merged, old_rows + new_rows)
        columns, total = merged, len(old_rows) + len(new_rows)
    else:
        write_saved(target, columns, body)
        total = len(body)
    return {"sheet": name, "headerRow": at + 1, "columns": columns, "rowCount": total, "added": len(body), "rows": body[:LOAD_SHOW], "saved": str(target)}


def amount(value) -> float | None:
    """A number from a cell as people write them: 1,234.5, €38,915, (120), 12.5%."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value) if math.isfinite(value) else None
    text = str(value or "").strip().replace(",", "").replace("€", "").replace("£", "").replace("$", "").strip()
    negative = text.startswith("(") and text.endswith(")")
    text = text.strip("()").strip()
    percent = text.endswith("%")
    text = text.rstrip("%").strip()
    try:
        n = float(text)
    except ValueError:
        return None
    n = -n if negative else n
    return n / 100 if percent else n


def summarise(req: dict) -> dict:
    """Totals of a saved result, saved as another: {source, saveTo, groupBy, sum, count, filter, exclude, pivot,
    change, sortBy, descending, top} -> {columns, rowCount, rows, saved}."""
    source = inside_office(str(req.get("source") or ""), ".csv")
    if not source.exists():
        raise BridgeError("input", "There's no saved result of that name in this task.")
    target = inside_office(str(req.get("saveTo") or ""), ".csv")
    header, rows = read_saved(source)
    col = {c: i for i, c in enumerate(header)}

    def names(key: str) -> list[str]:
        value = req.get(key) or []
        items = [value] if isinstance(value, str) else [str(v) for v in value]
        missing = [c for c in items if c not in col]
        if missing:
            raise BridgeError("input", f'There\'s no column "{missing[0]}". The columns are: {", ".join(header)}.')
        return items

    group, sums, pivot = names("groupBy"), names("sum"), (names("pivot") or [None])[0]
    if not sums and not req.get("count"):
        raise BridgeError("input", "Say which columns to add up (sum), or ask for count.")

    def matches(rule) -> callable:
        rule = rule if isinstance(rule, dict) else {}
        for c in rule:
            if c not in col:
                raise BridgeError("input", f'There\'s no column "{c}". The columns are: {", ".join(header)}.')
        wanted = {c: {str(v).strip().lower() for v in (rule[c] if isinstance(rule[c], list) else [rule[c]])} for c in rule}
        return lambda r: all(str(r[col[c]] if col[c] < len(r) else "").strip().lower() in vals for c, vals in wanted.items())

    keep, drop = matches(req.get("filter")), matches(req.get("exclude"))
    has_drop = bool(req.get("exclude"))
    totals: dict[tuple, dict] = {}
    pivots: list[str] = []
    for r in rows:
        r = r + [""] * (len(header) - len(r))
        if not keep(r) or (has_drop and drop(r)):
            continue
        key = tuple(r[col[c]] for c in group)
        p = str(r[col[pivot]]) if pivot else ""
        if pivot and p not in pivots:
            pivots.append(p)
        slot = totals.setdefault(key, {}).setdefault(p, {"rows": 0, **{s: 0.0 for s in sums}})
        slot["rows"] += 1
        for s in sums:
            slot[s] += amount(r[col[s]]) or 0.0
    pivots.sort()
    cols = list(group)
    order = pivots if pivot else [""]
    for p in order:
        for s in sums:
            cols.append(f"{p} {s}".strip())
        if req.get("count"):
            cols.append(f"{p} Rows".strip())
    pair = bool(req.get("change")) and pivot and len(pivots) == 2
    if pair:
        for s in sums:
            cols += [f"Change {s}", f"% Change {s}"]
    out = []
    for key, by in totals.items():
        line = list(key)
        for p in order:
            slot = by.get(p, {"rows": 0, **{s: 0.0 for s in sums}})
            line += [round(slot[s], 6) for s in sums]
            if req.get("count"):
                line.append(slot["rows"])
        if pair:
            a, b = by.get(pivots[0], {}), by.get(pivots[1], {})
            for s in sums:
                first, second = a.get(s, 0.0), b.get(s, 0.0)
                line += [round(second - first, 6), round((second - first) / first, 6) if first else ""]
        out.append(line)
    sort = str(req.get("sortBy") or "")
    if sort:
        if sort not in cols:
            raise BridgeError("input", f'sortBy must be one of the result\'s columns: {", ".join(cols)}.')
        i = cols.index(sort)
        filled = [line for line in out if line[i] not in ("", None)]
        blank = [line for line in out if line[i] in ("", None)]
        filled.sort(key=lambda line: (0, line[i], "") if isinstance(line[i], (int, float)) else (1, 0, str(line[i]).lower()), reverse=req.get("descending", True) is not False)
        out = filled + blank
    try:
        top = int(req.get("top") or 0)
    except (TypeError, ValueError):
        top = 0
    if top > 0:
        out = out[:top]
    write_saved(target, cols, out)
    return {"columns": cols, "rowCount": len(out), "rows": out[:SHOW_ROWS], "saved": str(target), "pivots": pivots}


# ---- Workbooks in the house style --------------------------------------------------------------------------------

def number(value):
    """A cell's value as a number when it is one (CSV values arrive as text)."""
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value
    text = str(value).strip().replace(",", "")
    if re.fullmatch(r"-?\d+", text):
        return int(text)
    if re.fullmatch(r"-?(\d+\.\d*|\.\d+)([eE]-?\d+)?|-?\d+[eE]-?\d+", text):
        return float(text)
    if text.endswith("%") and re.fullmatch(r"-?\d+(\.\d+)?", text[:-1]):
        return float(text[:-1]) / 100
    return value


def as_date(value):
    if isinstance(value, (date, datetime)):
        return value
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", str(value))
    return date(int(m.group(1)), int(m.group(2)), int(m.group(3))) if m else value


def guess_format(values: list) -> str:
    seen = [number(v) for v in values if v not in ("", None)][:200]
    if seen and all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in seen):
        return "quantity" if all(float(v).is_integer() for v in seen) else "number"
    if seen and all(re.match(r"^\d{4}-\d{2}-\d{2}", str(v)) for v in seen):
        return "date"
    return "text"


def load_rows(sheet: dict) -> tuple[list[str], list[list]]:
    """A sheet's columns and rows: from a saved query (csv) or given (columns, rows)."""
    if sheet.get("csv"):
        source = inside_office(str(sheet["csv"]), ".csv")
        with open(source, encoding="utf-8-sig", newline="") as f:
            reader = csv.reader(f)
            header = next(reader, [])
            rows = [list(r) for r in reader]
        return header, rows
    columns = [str(c.get("name") if isinstance(c, dict) else c) for c in sheet.get("columns") or []]
    return columns, [list(r) for r in sheet.get("rows") or []]


def pick(header: list[str], rows: list[list], columns: list) -> tuple[list[str], list[str], list[list]]:
    """The columns asked for ({from, name, format}), in that order; all of them, as they are, if none are given."""
    if not columns:
        return header, [guess_format([r[i] for r in rows if i < len(r)]) for i in range(len(header))], rows
    index = {h.lower(): i for i, h in enumerate(header)}
    names, formats, picks = [], [], []
    for c in columns:
        c = c if isinstance(c, dict) else {"name": str(c)}
        source = str(c.get("from") or c.get("name") or "")
        if source.lower() not in index:
            raise BridgeError("input", f'There\'s no column "{source}": the columns are {", ".join(header)}.')
        picks.append(index[source.lower()])
        names.append(str(c.get("name") or source))
        fmt = str(c.get("format") or "")
        formats.append(fmt if fmt in FORMATS or fmt == "text" else "")
    out = [[r[i] if i < len(r) else "" for i in picks] for r in rows]
    formats = [f or guess_format([r[j] for r in out]) for j, f in enumerate(formats)]
    return names, formats, out


def write_workbook(req: dict) -> dict:
    from openpyxl import Workbook  # noqa: PLC0415
    from openpyxl.formatting.rule import ColorScaleRule  # noqa: PLC0415
    from openpyxl.utils import get_column_letter  # noqa: PLC0415

    target = inside_office(str(req.get("path") or ""), ".xlsx")
    sheets = req.get("sheets") or []
    if not sheets or len(sheets) > 8:
        raise BridgeError("input", "A workbook needs one to eight sheets.")
    wb = Workbook()
    made = []
    used: set[str] = set()
    for n, spec in enumerate(sheets):
        header, rows = load_rows(spec)
        if spec.get("csv"):
            names, formats, rows = pick(header, rows, spec.get("columns") or [])
        else:
            given = [c if isinstance(c, dict) else {"name": str(c)} for c in spec.get("columns") or []]
            names = header
            formats = [str(c.get("format") or "") for c in given]
            formats = [f if f in FORMATS or f == "text" else guess_format([r[j] if j < len(r) else "" for r in rows]) for j, f in enumerate(formats)]
        if not names:
            raise BridgeError("input", f"Sheet {n + 1} has no columns.")
        if len(rows) > MAX_ROWS:
            raise BridgeError("input", f"Sheet {n + 1} has more than {MAX_ROWS:,} rows.")
        name = re.sub(r"[\[\]:*?/\\]", " ", str(spec.get("name") or f"Sheet {n + 1}")).strip()[:31] or f"Sheet {n + 1}"
        while name.lower() in used:
            name = f"{name[:28]} {n + 1}"
        used.add(name.lower())
        tab = bau_excel.CHARCOAL if n == 0 else bau_excel.TERRACOTTA if n == 1 else bau_excel.REFERENCE_TABS[(n - 2) % 3]
        sheet = bau_excel.Sheet(wb, name, tab, first=n == 0)
        sheet.title(str(spec.get("title") or req.get("title") or name)[:120])
        top = 3
        sheet.header(top, names)
        r = top
        for values in rows:
            r += 1
            shaped = []
            for v, fmt in zip(values, formats):
                v = number(v) if fmt in ("quantity", "number", "count", "percent") else as_date(v) if fmt == "date" else ("" if v is None else v)
                shaped.append(v if not isinstance(v, str) else v[:CELL_CHARS])
            sheet.body(r, shaped)
            for j, fmt in enumerate(formats, start=1):
                if fmt in FORMATS:
                    sheet.ws.cell(row=r, column=j).number_format = FORMATS[fmt]
        last = r
        numeric = [j for j, fmt in enumerate(formats, start=1) if fmt in ("quantity", "number", "count")]
        if spec.get("total") and rows and numeric:
            last = r + 1
            values = ["Total"] + [None] * (len(names) - 1)
            for j in numeric:
                if j > 1:
                    values[j - 1] = f"=SUBTOTAL(9,{get_column_letter(j)}{top + 1}:{get_column_letter(j)}{r})"
            sheet.total(last, values, last_on_sheet=True)
            for j in numeric:
                sheet.ws.cell(row=last, column=j).number_format = FORMATS[formats[j - 1]]
        if spec.get("heatmap") and rows and len(numeric) > 0:
            first_col, last_col = get_column_letter(min(numeric)), get_column_letter(max(numeric))
            sheet.ws.conditional_formatting.add(
                f"{first_col}{top + 1}:{last_col}{r}",
                ColorScaleRule(start_type="min", start_color="FFFFFF", mid_type="percentile", mid_value=50, mid_color="F6DCC8", end_type="max", end_color="D9824F"),
            )
        widths = []
        for j, (label, fmt) in enumerate(zip(names, formats)):
            longest = max([len(str(label))] + [len(str(row[j])) for row in rows[:500] if j < len(row)])
            widths.append(15 if fmt in FORMATS else 70 if longest > 80 else min(50, max(12, longest + 2)))
        sheet.widths(widths)
        # Frozen below the header and to the right of the identifier columns (the text ones before the first number).
        first_number = next((j for j, fmt in enumerate(formats) if fmt != "text"), len(formats))
        sheet.finish(top, last, len(names), freeze=f"{get_column_letter(min(first_number, 3) + 1)}{top + 1}")
        notes = str(spec.get("notes") or "").strip()
        if notes:
            note_row = last + 2
            for k, line in enumerate(notes.splitlines()[:12]):
                c = sheet.ws.cell(row=note_row + k, column=1, value=line[:CELL_CHARS])
                c.font = sheet.font(color=bau_excel.GREY)
        made.append({"name": name, "rows": len(rows), "columns": names})
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(suffix=".xlsx", dir=str(target.parent))
    os.close(fd)
    try:
        wb.save(temp)
        os.replace(temp, target)
    except PermissionError:
        os.remove(temp)
        raise BridgeError("input", "The workbook is open in Excel; close it and try again.")
    return {"path": str(target), "sheets": made}
