// The BAU register: the owner's routine work (daily, weekly, monthly…), how the office knows each period's has been
// done, and Bearistotle's weekly improvements. The register is .teddy-office/bau.json (yours to edit); what has
// happened is .teddy-office/bau-state.json (this period's statuses, marks, history, improvements). Pure logic, no I/O.
import { isRecord, localDate, truncate } from './util';

export const BAU_CADENCES = ['daily', 'weekly', 'fortnightly', 'four-weekly', 'monthly', 'quarterly'] as const;
export type BauCadence = (typeof BAU_CADENCES)[number];
/** work: something done and sent; drop: data that should arrive; refresh: something automatic that can fail; meeting. */
export const BAU_KINDS = ['work', 'drop', 'refresh', 'meeting'] as const;
export type BauKind = (typeof BAU_KINDS)[number];
export const BAU_AUTOMATION = ['automatic', 'partly', 'manual'] as const;
export type BauAutomation = (typeof BAU_AUTOMATION)[number];
export const CHECK_KINDS = ['sent', 'received', 'file', 'task'] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

/**
 * How the office sees a piece is done (role "done"), or that something went wrong (role "problem", such as a
 * "Refresh failed" email). sent/received: a subject pattern; file: a folder and a * ? name pattern; task: a
 * scheduled task. File folders and patterns may use {year} {week} {lastWeek} {month} {lastMonth} and the like, and
 * {number} for a piece with numbered periods.
 */
export interface BauCheck {
  id: string;
  kind: CheckKind;
  role: 'done' | 'problem';
  pattern?: string;
  folder?: string;
  task?: string;
  /** sent: how many matching emails count as done (fewer is "started"). */
  minCount?: number;
  /** How the check reads to a person, when the pattern alone wouldn't: "Power BI emails that … failed to refresh". */
  label?: string;
}

/**
 * When in its period a piece is due. weekday: 1 Monday … 7 Sunday. Monthly: a day of the month, the nth working day,
 * or the nth weekday (weekOfMonth 1–4, 5 = the last; "the 2nd Wednesday" is weekday 3, weekOfMonth 2).
 */
export interface BauDue {
  weekday?: number;
  day?: number;
  workingDay?: number;
  weekOfMonth?: number;
  monthOfQuarter?: number;
  time: string;
  /** How long after the due time it becomes overdue (default 90 minutes for daily pieces, 4 hours otherwise). */
  graceMinutes?: number;
}

/** A routine email Bearistotle can draft: recipients copied from the last sent email like it, never sent. */
export interface BauDraft {
  likeLast: string;
  subject: string;
  body: string;
  attach: { folder: string; pattern: string }[];
}

/**
 * Numbered periods (a client's P1 to P13): the period starting at the anchor is number `first`, each one after it
 * the next, and after `of` it starts again at 1. Templates get it as {number} (and {number2}, two digits).
 */
export interface BauNumbering {
  first: number;
  of: number;
}

/**
 * A routine data drop the office files by itself when it's emailed in (a weekly EPOS file, say): only from these
 * senders (an address, or "@domain"), and only attachments named like a pattern (* ?), each into its folder, never over
 * another file. Folders may use the same {year} {month} … templates as file checks.
 */
export interface BauFiling {
  from: string[];
  files: { pattern: string; folder: string }[];
}

export interface BauPiece {
  id: string;
  name: string;
  client: string;
  /** Which part of the work it belongs to (refresh, clientWeekly, otherclientMonthly…). */
  area: string;
  kind: BauKind;
  cadence: BauCadence;
  due: BauDue | null;
  /** For fortnightly and four-weekly pieces: a date in a week when it's due. */
  anchor: string | null;
  /** Weekly, fortnightly and four-weekly pieces with an anchor: numbered periods (P11), for {number}. */
  numbering: BauNumbering | null;
  /** What it is, and what done looks like. */
  what: string;
  /** Subject pattern of the email that starts it or brings its data, if any. */
  trigger: string | null;
  checks: BauCheck[];
  sops: string[];
  automation: BauAutomation;
  /** How it runs now, and what is still done by hand. */
  automationNote: string;
  /** The bear who looks after it, or "you". */
  owner: string;
  /** When it needs the owner, it goes on his Planner. */
  planner: boolean;
  draft: BauDraft | null;
  /** A scheduled task Bearistotle may offer to run again (after your OK). */
  rerun: string | null;
  /** For a data drop: where the office files it when it's emailed in (see BauFiling). */
  filing?: BauFiling;
  active: boolean;
  notes: string;
}

export interface BauRegister {
  version: 1;
  updatedAt: string;
  pieces: BauPiece[];
}

export const BAU_STATUSES = ['done', 'started', 'ok', 'due', 'overdue', 'problem', 'upcoming', 'unconfirmed', 'off', 'skipped', 'unknown'] as const;
export type BauStatus = (typeof BAU_STATUSES)[number];

/** What the bridge found for one check (bau.status). */
export interface CheckAnswer {
  found?: boolean;
  count?: number;
  at?: string;
  subject?: string;
  who?: string;
  name?: string;
  changed?: string;
  state?: string;
  enabled?: boolean;
  lastRun?: string | null;
  lastResult?: number | null;
  lastResultText?: string;
  nextRun?: string | null;
  error?: string;
}

export interface PieceStatus {
  pieceId: string;
  period: string;
  status: BauStatus;
  dueAt: string | null;
  evidence: string;
  checkedAt: string;
}

export interface BauMark {
  period: string;
  status: 'done' | 'skipped';
  note: string;
  by: string;
  at: string;
}

export interface BauHistoryEntry {
  period: string;
  pieceId: string;
  status: BauStatus;
  evidence: string;
  at: string;
}

export const IMPROVEMENT_STATUSES = ['reviewing', 'waiting', 'taken', 'passed', 'failed'] as const;
export type ImprovementStatus = (typeof IMPROVEMENT_STATUSES)[number];

export interface BauImprovement {
  id: string;
  week: string;
  pieceId: string;
  title: string;
  idea: string;
  why: string;
  firstStep: string;
  forBear: string;
  approvalId: string | null;
  status: ImprovementStatus;
  at: string;
}

export interface BauState {
  version: 1;
  checkedAt: string | null;
  statuses: Record<string, PieceStatus>;
  marks: Record<string, BauMark[]>;
  history: BauHistoryEntry[];
  /** pieceId|period|status: when the in-tray was told, so it's told once. */
  alerted: Record<string, string>;
  /** pieceId|period: drafts and re-run offers already made this period. */
  drafted: Record<string, string>;
  reruns: Record<string, string>;
  rounds: { morning: string | null; improvements: string | null; discovery: string | null; exported: string | null };
  improvements: BauImprovement[];
}

const HISTORY_KEPT = 800;
const MARKS_KEPT = 12;
const IMPROVEMENTS_KEPT = 300;
const DAY = 86_400_000;
/** A scheduled job (a round, the workbook, the monthly look) that didn't happen is tried again after this long. */
export const BAU_RETRY_MS = 60 * 60_000;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ID_RE = /^BAU-\d{3,}$/;
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const pad = (n: number): string => String(n).padStart(2, '0');

// ---- reading the register ----------------------------------------------------------------------------------------

function parseCheck(raw: unknown, i: number): BauCheck | string {
  if (!isRecord(raw)) {
    return `check ${i + 1} isn't an object`;
  }
  const kind = str(raw.kind) as CheckKind;
  if (!CHECK_KINDS.includes(kind)) {
    return `check ${i + 1} has an unknown kind "${str(raw.kind)}"`;
  }
  const check: BauCheck = { id: str(raw.id) || `${kind}${i + 1}`, kind, role: raw.role === 'problem' ? 'problem' : 'done' };
  if (str(raw.label)) {
    check.label = str(raw.label);
  }
  if (kind === 'sent' || kind === 'received') {
    check.pattern = str(raw.pattern);
    try {
      new RegExp(check.pattern, 'i');
    } catch {
      return `check ${check.id}'s pattern isn't a valid regular expression`;
    }
    if (!check.pattern) {
      return `check ${check.id} needs a subject pattern`;
    }
    if (typeof raw.minCount === 'number' && raw.minCount > 1) {
      check.minCount = Math.floor(raw.minCount);
    }
  } else if (kind === 'file') {
    check.folder = str(raw.folder);
    check.pattern = str(raw.pattern);
    if (!check.folder || !check.pattern) {
      return `check ${check.id} needs a folder and a file name pattern`;
    }
  } else {
    check.task = str(raw.task);
    if (!check.task) {
      return `check ${check.id} needs a scheduled task name`;
    }
  }
  return check;
}

function parseDue(raw: unknown): BauDue | null {
  if (!isRecord(raw) || !TIME_RE.test(str(raw.time))) {
    return null;
  }
  const due: BauDue = { time: str(raw.time).padStart(5, '0') };
  const int = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : undefined);
  due.weekday = int(raw.weekday, 1, 7);
  due.day = int(raw.day, 1, 31);
  due.workingDay = int(raw.workingDay, 1, 23);
  due.weekOfMonth = int(raw.weekOfMonth, 1, 5);
  due.monthOfQuarter = int(raw.monthOfQuarter, 1, 3);
  due.graceMinutes = int(raw.graceMinutes, 0, 7 * 24 * 60);
  for (const key of Object.keys(due) as (keyof BauDue)[]) {
    if (due[key] === undefined) {
      delete due[key];
    }
  }
  return due;
}

function parseDraft(raw: unknown): BauDraft | null {
  if (!isRecord(raw) || !str(raw.likeLast) || !str(raw.subject)) {
    return null;
  }
  const attach = Array.isArray(raw.attach)
    ? raw.attach.filter(isRecord).map((a) => ({ folder: str(a.folder), pattern: str(a.pattern) })).filter((a) => a.folder && a.pattern)
    : [];
  return { likeLast: str(raw.likeLast), subject: str(raw.subject), body: typeof raw.body === 'string' ? raw.body.trim() : '', attach };
}

function parseNumbering(raw: unknown): BauNumbering | null {
  if (!isRecord(raw)) {
    return null;
  }
  const { first, of } = raw;
  return typeof first === 'number' && typeof of === 'number' && Number.isInteger(first) && Number.isInteger(of) && of >= 1 && of <= 366 && first >= 1 && first <= of
    ? { first, of }
    : null;
}

function parseFiling(raw: unknown): BauFiling | null {
  if (!isRecord(raw)) {
    return null;
  }
  const from = (Array.isArray(raw.from) ? raw.from : [raw.from]).map(str).map((s) => s.toLowerCase()).filter((s) => s.includes('@'));
  const files = (Array.isArray(raw.files) ? raw.files : []).filter(isRecord).map((f) => ({ pattern: str(f.pattern), folder: str(f.folder) })).filter((f) => f.pattern && f.folder);
  return from.length && files.length ? { from, files } : null;
}

/** The register, with a line for each piece that couldn't be read (those are left out). */
export function parseRegister(raw: unknown): { register: BauRegister; problems: string[] } {
  const list = isRecord(raw) && Array.isArray(raw.pieces) ? raw.pieces : Array.isArray(raw) ? raw : [];
  const problems: string[] = [];
  const pieces: BauPiece[] = [];
  const seen = new Set<string>();
  list.forEach((p: unknown, i: number) => {
    if (!isRecord(p)) {
      problems.push(`Piece ${i + 1} isn't an object.`);
      return;
    }
    const id = str(p.id).toUpperCase();
    const label = id || `Piece ${i + 1}`;
    if (!ID_RE.test(id) || seen.has(id)) {
      problems.push(`${label}: needs a unique id like BAU-001.`);
      return;
    }
    const cadence = str(p.cadence) as BauCadence;
    if (!BAU_CADENCES.includes(cadence)) {
      problems.push(`${id}: cadence must be one of ${BAU_CADENCES.join(', ')}.`);
      return;
    }
    const checks: BauCheck[] = [];
    for (const [n, c] of (Array.isArray(p.checks) ? p.checks : []).entries()) {
      const parsed = parseCheck(c, n);
      if (typeof parsed === 'string') {
        problems.push(`${id}: ${parsed}; that check is ignored.`);
      } else {
        checks.push(parsed);
      }
    }
    const kind = BAU_KINDS.includes(str(p.kind) as BauKind) ? (str(p.kind) as BauKind) : 'work';
    const automation = BAU_AUTOMATION.includes(str(p.automation) as BauAutomation) ? (str(p.automation) as BauAutomation) : 'manual';
    const due = parseDue(p.due);
    if (p.due && !due) {
      problems.push(`${id}: due needs a time as HH:MM; it has no due time for now.`);
    }
    const anchor = /^\d{4}-\d{2}-\d{2}$/.test(str(p.anchor)) ? str(p.anchor) : null;
    let numbering = parseNumbering(p.numbering);
    if (p.numbering !== undefined && p.numbering !== null && !numbering) {
      problems.push(`${id}: numbering needs whole numbers first and of (first from 1 to of); {number} is left as it is for now.`);
    } else if (numbering && (!anchor || !WEEKS[cadence])) {
      problems.push(`${id}: numbering needs a weekly, fortnightly or four-weekly cadence and an anchor (the first numbered period's start); {number} is left as it is for now.`);
      numbering = null;
    }
    seen.add(id);
    const filing = parseFiling(p.filing);
    if (p.filing !== undefined && p.filing !== null && !filing) {
      problems.push(`${id}: filing needs "from" (who sends it: addresses, or "@domain") and "files" (a pattern and a folder each); the office won't file it for now.`);
    }
    pieces.push({
      id,
      name: str(p.name) || id,
      client: str(p.client) || 'Internal',
      area: str(p.area) || 'other',
      kind,
      cadence,
      due,
      anchor,
      numbering,
      what: str(p.what),
      trigger: str(p.trigger) || null,
      checks,
      sops: Array.isArray(p.sops) ? p.sops.map(str).filter(Boolean) : [],
      automation,
      automationNote: str(p.automationNote),
      owner: str(p.owner) || 'you',
      planner: p.planner === true,
      draft: parseDraft(p.draft),
      rerun: str(p.rerun) || null,
      ...(filing ? { filing } : {}),
      active: p.active !== false,
      notes: str(p.notes),
    });
  });
  return { register: { version: 1, updatedAt: isRecord(raw) ? str(raw.updatedAt) : '', pieces }, problems };
}

export function emptyBauState(): BauState {
  return { version: 1, checkedAt: null, statuses: {}, marks: {}, history: [], alerted: {}, drafted: {}, reruns: {}, rounds: { morning: null, improvements: null, discovery: null, exported: null }, improvements: [] };
}

export function parseBauState(raw: unknown): BauState {
  const s = emptyBauState();
  if (!isRecord(raw)) {
    return s;
  }
  s.checkedAt = str(raw.checkedAt) || null;
  const record = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});
  for (const [id, v] of Object.entries(record(raw.statuses))) {
    if (isRecord(v) && BAU_STATUSES.includes(v.status as BauStatus)) {
      s.statuses[id] = { pieceId: id, period: str(v.period), status: v.status as BauStatus, dueAt: str(v.dueAt) || null, evidence: str(v.evidence), checkedAt: str(v.checkedAt) };
    }
  }
  for (const [id, v] of Object.entries(record(raw.marks))) {
    if (Array.isArray(v)) {
      s.marks[id] = v
        .filter(isRecord)
        .filter((m) => m.status === 'done' || m.status === 'skipped')
        .map((m) => ({ period: str(m.period), status: m.status as 'done' | 'skipped', note: str(m.note), by: str(m.by), at: str(m.at) }));
    }
  }
  s.history = (Array.isArray(raw.history) ? raw.history : [])
    .filter(isRecord)
    .filter((h) => BAU_STATUSES.includes(h.status as BauStatus))
    .map((h) => ({ period: str(h.period), pieceId: str(h.pieceId), status: h.status as BauStatus, evidence: str(h.evidence), at: str(h.at) }));
  const strings = (v: unknown) => Object.fromEntries(Object.entries(record(v)).filter((e): e is [string, string] => typeof e[1] === 'string'));
  s.alerted = strings(raw.alerted);
  s.drafted = strings(raw.drafted);
  s.reruns = strings(raw.reruns);
  const rounds = record(raw.rounds);
  s.rounds = { morning: str(rounds.morning) || null, improvements: str(rounds.improvements) || null, discovery: str(rounds.discovery) || null, exported: str(rounds.exported) || null };
  s.improvements = (Array.isArray(raw.improvements) ? raw.improvements : [])
    .filter(isRecord)
    .filter((i) => IMPROVEMENT_STATUSES.includes(i.status as ImprovementStatus) && str(i.id))
    .map((i) => ({
      id: str(i.id),
      week: str(i.week),
      pieceId: str(i.pieceId),
      title: str(i.title),
      idea: str(i.idea),
      why: str(i.why),
      firstStep: str(i.firstStep),
      forBear: str(i.forBear),
      approvalId: str(i.approvalId) || null,
      status: i.status as ImprovementStatus,
      at: str(i.at),
    }));
  return s;
}

// ---- dates and periods ----------------------------------------------------------------------------------------------

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes(), d.getSeconds());
}

function atTime(d: Date, time: string): Date {
  const [h, m] = time.split(':').map(Number);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m);
}

export function mondayOf(d: Date): Date {
  const day = startOfDay(d);
  return addDays(day, -((day.getDay() + 6) % 7));
}

export function isoWeek(d: Date): { year: number; week: number } {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  return { year: t.getUTCFullYear(), week: Math.ceil(((t.getTime() - yearStart) / DAY + 1) / 7) };
}

/** "2026-W45" */
export function weekKey(d: Date): string {
  const w = isoWeek(d);
  return `${w.year}-W${pad(w.week)}`;
}

/** Local time as the bridge compares it: "2026-11-09T08:30:00". */
export function localIso(d: Date): string {
  return `${localDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** A local "2026-11-09T08:30:00" (as the bridge writes it) as a Date. */
export function parseLocal(value: string | null | undefined): Date | null {
  const m = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(value) : null;
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0)) : null;
}

function isWeekend(d: Date): boolean {
  return d.getDay() === 0 || d.getDay() === 6;
}

function nthWorkingDay(year: number, month: number, n: number): Date {
  let last = new Date(year, month, 1);
  let count = 0;
  for (let day = 1; day <= 31; day++) {
    const d = new Date(year, month, day);
    if (d.getMonth() !== month) {
      break;
    }
    if (!isWeekend(d)) {
      last = d;
      if (++count === n) {
        return d;
      }
    }
  }
  return last;
}

function dueDay(year: number, month: number, due: BauDue): Date {
  if (due.workingDay) {
    return nthWorkingDay(year, month, due.workingDay);
  }
  if (due.weekOfMonth && due.weekday) {
    // weekday 1 Monday … 7 Sunday; Date.getDay() is 0 Sunday … 6 Saturday.
    const target = due.weekday % 7;
    const first = new Date(year, month, 1);
    const firstMatch = 1 + ((target - first.getDay() + 7) % 7);
    let day = firstMatch + 7 * (due.weekOfMonth - 1);
    const lastDay = new Date(year, month + 1, 0).getDate();
    while (day > lastDay) {
      day -= 7;
    }
    return new Date(year, month, day);
  }
  const lastDay = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(due.day ?? 1, lastDay));
}

export interface BauPeriod {
  key: string;
  start: Date;
  end: Date;
  dueAt: Date | null;
  /** A daily piece at the weekend. */
  off: boolean;
}

const WEEKS: Partial<Record<BauCadence, number>> = { weekly: 1, fortnightly: 2, 'four-weekly': 4 };

/** The period a piece is in at `now` (today, this week, this fortnight, this month or quarter) and when it's due. */
export function periodOf(piece: Pick<BauPiece, 'cadence' | 'due' | 'anchor'>, now: Date): BauPeriod {
  const due = piece.due;
  const weeks = WEEKS[piece.cadence];
  if (piece.cadence === 'daily') {
    const start = startOfDay(now);
    const off = isWeekend(now);
    return { key: localDate(start), start, end: addDays(start, 1), dueAt: due && !off ? atTime(start, due.time) : null, off };
  }
  if (weeks) {
    const monday = mondayOf(now);
    const anchor = mondayOf(parseLocal(piece.anchor) ?? monday);
    const since = Math.round((monday.getTime() - anchor.getTime()) / (7 * DAY));
    const start = addDays(monday, -7 * (((since % weeks) + weeks) % weeks));
    const dueAt = due ? atTime(addDays(start, (due.weekday ?? 1) - 1), due.time) : null;
    return { key: weekKey(start), start, end: addDays(start, 7 * weeks), dueAt, off: false };
  }
  if (piece.cadence === 'monthly') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    return { key: `${start.getFullYear()}-${pad(start.getMonth() + 1)}`, start, end, dueAt: due ? atTime(dueDay(start.getFullYear(), start.getMonth(), due), due.time) : null, off: false };
  }
  const q = Math.floor(now.getMonth() / 3);
  const start = new Date(now.getFullYear(), q * 3, 1);
  const end = new Date(now.getFullYear(), q * 3 + 3, 1);
  const month = q * 3 + (due?.monthOfQuarter ?? 1) - 1;
  return { key: `${start.getFullYear()}-Q${q + 1}`, start, end, dueAt: due ? atTime(dueDay(start.getFullYear(), month, due), due.time) : null, off: false };
}

/**
 * The piece's own template values: {number} and {number2} for a piece with numbered periods (the period it's in at
 * `now`, counted from the anchor). Empty for other pieces, so their templates keep any {number} as it is.
 */
export function pieceTokens(piece: Pick<BauPiece, 'cadence' | 'due' | 'anchor' | 'numbering'>, now: Date): Record<string, string> {
  const weeks = WEEKS[piece.cadence];
  const anchorDay = parseLocal(piece.anchor);
  if (!piece.numbering || !weeks || !anchorDay) {
    return {};
  }
  const blocks = Math.round((periodOf(piece, now).start.getTime() - mondayOf(anchorDay).getTime()) / (7 * DAY * weeks));
  const { first, of } = piece.numbering;
  const n = ((((first - 1 + blocks) % of) + of) % of) + 1;
  return { number: String(n), number2: pad(n) };
}

/**
 * {year} {week} {week2} {lastWeek} {lastWeek2} {month} {lastMonth} {lastMonthShort} {lastMonthYear} in a template, and
 * any of `extra` (a piece's own, from pieceTokens). Unknown names are left as they are.
 */
export function expand(template: string, now: Date, extra: Readonly<Record<string, string>> = {}): string {
  const thisWeek = isoWeek(now);
  const lastWeek = isoWeek(addDays(now, -7));
  const previous = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const values: Record<string, string> = {
    year: String(now.getFullYear()),
    week: String(thisWeek.week),
    week2: pad(thisWeek.week),
    lastWeek: String(lastWeek.week),
    lastWeek2: pad(lastWeek.week),
    lastWeekYear: String(lastWeek.year),
    month: MONTHS[now.getMonth()],
    lastMonth: MONTHS[previous.getMonth()],
    lastMonthShort: MONTHS[previous.getMonth()].slice(0, 3),
    lastMonthYear: String(previous.getFullYear()),
    ...extra,
  };
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);
}

// ---- checks and statuses --------------------------------------------------------------------------------------------

export interface CheckRequest {
  id: string;
  kind: CheckKind;
  pattern?: string;
  folder?: string;
  task?: string;
  since: string;
}

export function checkKey(piece: Pick<BauPiece, 'id'>, check: Pick<BauCheck, 'id'>): string {
  return `${piece.id}:${check.id}`;
}

/** What to ask the bridge (bau.status) for every active piece's checks in its current period. */
export function checkRequests(register: BauRegister, now: Date): CheckRequest[] {
  const out: CheckRequest[] = [];
  for (const piece of register.pieces) {
    if (!piece.active) {
      continue;
    }
    const period = periodOf(piece, now);
    const tokens = pieceTokens(piece, now);
    for (const check of piece.checks) {
      out.push({
        id: checkKey(piece, check),
        kind: check.kind,
        ...(check.pattern ? { pattern: check.kind === 'file' ? expand(check.pattern, now, tokens) : check.pattern } : {}),
        ...(check.folder ? { folder: expand(check.folder, now, tokens) } : {}),
        ...(check.task ? { task: check.task } : {}),
        since: localIso(period.start),
      });
    }
  }
  return out;
}

/** "Tue 3 Nov 15:10" */
export function when(d: Date): string {
  return `${WEEKDAYS[(d.getDay() + 6) % 7]} ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function graceOf(piece: Pick<BauPiece, 'cadence' | 'due'>): number {
  return (piece.due?.graceMinutes ?? (piece.cadence === 'daily' ? 90 : 240)) * 60_000;
}

/** This period's status of a piece, from the bridge's answers and any mark (Bearistotle's or yours). */
export function evaluate(piece: BauPiece, period: BauPeriod, answers: Readonly<Record<string, CheckAnswer | undefined>>, marks: readonly BauMark[], now: Date): PieceStatus {
  const base = { pieceId: piece.id, period: period.key, dueAt: period.dueAt ? localIso(period.dueAt) : null, checkedAt: localIso(now) };
  if (!piece.active) {
    return { ...base, status: 'off', evidence: 'Not active.' };
  }
  const mark = [...marks].reverse().find((m) => m.period === period.key);
  if (mark) {
    return { ...base, status: mark.status, evidence: truncate(`${mark.status === 'done' ? 'Marked done' : 'Skipped this time'} by ${mark.by}${mark.note ? `: ${mark.note}` : ''}`, 300) };
  }
  if (period.off) {
    return { ...base, status: 'off', evidence: 'Not due at the weekend.' };
  }
  const evidence: string[] = [];
  let done = false;
  let started = false;
  let problem = false;
  let doneChecks = 0;
  let answered = 0;
  for (const check of piece.checks) {
    if (check.role === 'done') {
      doneChecks++;
    }
    const a = answers[checkKey(piece, check)];
    if (!a) {
      continue;
    }
    if (a.error) {
      evidence.push(`Couldn't check (${truncate(a.error, 120)}).`);
      continue;
    }
    if (check.role === 'done') {
      answered++;
    }
    if (check.kind === 'task') {
      const name = check.task ?? 'the task';
      if (!a.found) {
        problem = true;
        evidence.push(`There's no scheduled task called ${name}.`);
        continue;
      }
      const last = parseLocal(a.lastRun);
      const next = parseLocal(a.nextRun);
      if (a.state === 'running') {
        started = true;
        evidence.push(`${name} is running now.`);
      } else if (last && last >= period.start && a.lastResult === 0) {
        done ||= check.role === 'done';
        evidence.push(`Ran ${when(last)}: finished OK.`);
      } else if (last && last >= period.start) {
        problem = true;
        evidence.push(`Ran ${when(last)} but ${a.lastResultText || `failed (code ${a.lastResult})`}.`);
      } else {
        evidence.push(`Last ran ${last ? when(last) : 'never'}${next ? `; next run ${when(next)}` : ''}.`);
      }
      continue;
    }
    const at = parseLocal(check.kind === 'file' ? a.changed : a.at);
    const inPeriod = !!a.found && !!at && at >= period.start;
    const what = check.kind === 'file' ? `${a.name ?? 'the file'}` : `“${truncate(a.subject ?? '', 90)}”`;
    const verb = check.kind === 'file' ? 'Saved' : check.kind === 'sent' ? 'Sent' : 'Received';
    if (check.role === 'problem') {
      if (inPeriod && at) {
        problem = true;
        evidence.push(`${verb} ${what} ${when(at)}${(a.count ?? 1) > 1 ? ` (${a.count} this period)` : ''}.`);
      }
      continue;
    }
    if (inPeriod && at) {
      const count = a.count ?? 1;
      if (check.minCount && count < check.minCount) {
        started = true;
        evidence.push(`${count} of about ${check.minCount} sent so far (newest ${when(at)}).`);
      } else {
        done = true;
        evidence.push(`${verb} ${what} ${when(at)}${count > 1 && check.kind !== 'file' ? ` (${count} this period)` : ''}.`);
      }
    } else if (a.found && at) {
      evidence.push(`Nothing this period yet; last ${verb.toLowerCase()} ${when(at)}.`);
    } else {
      evidence.push('Nothing found yet.');
    }
  }
  const text = evidence.join(' ');
  const status = ((): BauStatus => {
    if (problem) {
      return 'problem';
    }
    if (done) {
      return 'done';
    }
    const dueAt = period.dueAt;
    if (piece.kind === 'meeting') {
      return !dueAt ? 'upcoming' : now >= dueAt ? 'done' : now >= startOfDay(dueAt) ? 'due' : 'upcoming';
    }
    if (started) {
      return 'started';
    }
    if (!dueAt || now < startOfDay(dueAt)) {
      return 'upcoming';
    }
    if (doneChecks === 0) {
      // Only problem checks (a refresh that emails when it fails): fine once its time has passed. Nothing the office
      // can see at all: it needs a mark once the grace is over.
      if (piece.checks.length > 0) {
        return now >= dueAt ? 'ok' : 'upcoming';
      }
      return now >= new Date(dueAt.getTime() + graceOf(piece)) ? 'unconfirmed' : 'due';
    }
    if (now < new Date(dueAt.getTime() + graceOf(piece))) {
      return 'due';
    }
    return answered === 0 ? 'unknown' : 'overdue';
  })();
  const fallback: Partial<Record<BauStatus, string>> = {
    ok: 'No failure seen.',
    unconfirmed: "Due time passed; nothing the office can check, so it needs a mark.",
    upcoming: period.dueAt ? `Due ${when(period.dueAt)}.` : 'No set date this period.',
    done: piece.kind === 'meeting' && period.dueAt ? `Held ${when(period.dueAt)}.` : 'Done.',
  };
  return { ...base, status, evidence: truncate(text || fallback[status] || (period.dueAt ? `Due ${when(period.dueAt)}.` : ''), 400) };
}

/** Every active piece's status now, from one bau.status answer. */
export function evaluateAll(register: BauRegister, state: BauState, answers: Readonly<Record<string, CheckAnswer | undefined>>, now: Date): PieceStatus[] {
  return register.pieces.map((p) => evaluate(p, periodOf(p, now), answers, state.marks[p.id] ?? [], now));
}

const ALERTING: readonly BauStatus[] = ['overdue', 'problem'];

/**
 * Takes in new statuses: a piece whose period has moved on leaves its last status in the history; returns the
 * pieces that have just become overdue or hit a problem this period (each told once).
 */
export function applyStatuses(state: BauState, next: readonly PieceStatus[], nowIsoText: string): { state: BauState; alerts: PieceStatus[]; closed: BauHistoryEntry[] } {
  const s: BauState = { ...state, statuses: { ...state.statuses }, history: [...state.history], alerted: { ...state.alerted } };
  const alerts: PieceStatus[] = [];
  const closed: BauHistoryEntry[] = [];
  for (const status of next) {
    const before = s.statuses[status.pieceId];
    if (before && before.period !== status.period) {
      const entry = { period: before.period, pieceId: before.pieceId, status: before.status, evidence: before.evidence, at: before.checkedAt };
      s.history.push(entry);
      closed.push(entry);
    }
    s.statuses[status.pieceId] = status;
    const key = `${status.pieceId}|${status.period}|${status.status}`;
    if (ALERTING.includes(status.status) && !s.alerted[key]) {
      s.alerted[key] = nowIsoText;
      alerts.push(status);
    }
  }
  s.history = s.history.slice(-HISTORY_KEPT);
  // Alerts older than ~10 weeks can't come round again (their periods are over).
  const cutoff = new Date(Date.parse(nowIsoText) - 70 * DAY).toISOString();
  s.alerted = Object.fromEntries(Object.entries(s.alerted).filter(([, at]) => at >= cutoff));
  s.drafted = Object.fromEntries(Object.entries(s.drafted).filter(([, at]) => at >= cutoff));
  s.reruns = Object.fromEntries(Object.entries(s.reruns).filter(([, at]) => at >= cutoff));
  s.checkedAt = nowIsoText;
  return { state: s, alerts, closed };
}

/** Bearistotle's or your mark on this period of a piece: done (with what shows it), or skipped (with why). */
export function addMark(state: BauState, pieceId: string, mark: BauMark): BauState {
  const marks = [...(state.marks[pieceId] ?? []).filter((m) => m.period !== mark.period), mark].slice(-MARKS_KEPT);
  return { ...state, marks: { ...state.marks, [pieceId]: marks } };
}

/** Takes back a piece's mark for one period (a mark made by mistake); other periods' marks stay. */
export function removeMarks(state: BauState, pieceId: string, period: string): BauState {
  const marks = (state.marks[pieceId] ?? []).filter((m) => m.period !== period);
  const rest = { ...state.marks };
  if (marks.length) {
    rest[pieceId] = marks;
  } else {
    delete rest[pieceId];
  }
  return { ...state, marks: rest };
}

// ---- wording ------------------------------------------------------------------------------------------------------

export const STATUS_WORDS: Record<BauStatus, string> = {
  done: 'Done',
  started: 'Started',
  ok: 'OK',
  due: 'Due',
  overdue: 'Overdue',
  problem: 'Problem',
  upcoming: 'Upcoming',
  unconfirmed: 'Not confirmed',
  off: 'Off',
  skipped: 'Skipped',
  unknown: "Couldn't check",
};

export const CADENCE_WORDS: Record<BauCadence, string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  fortnightly: 'Fortnightly',
  'four-weekly': 'Every 4 weeks',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
};

export const AUTOMATION_WORDS: Record<BauAutomation, string> = { automatic: 'Automatic', partly: 'Partly', manual: 'By hand' };

function ordinal(n: number): string {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return `${n}${suffix}`;
}

/** "Tue 14:00", "4th working day, 17:00", "07:00 on working days". */
export function dueText(piece: Pick<BauPiece, 'cadence' | 'due'>): string {
  const due = piece.due;
  if (!due) {
    return 'No set time';
  }
  switch (piece.cadence) {
    case 'daily':
      return `${due.time} on working days`;
    case 'weekly':
      return `${WEEKDAYS[(due.weekday ?? 1) - 1]} ${due.time}`;
    case 'fortnightly':
    case 'four-weekly':
      return `${WEEKDAYS[(due.weekday ?? 1) - 1]} ${due.time}, every ${piece.cadence === 'fortnightly' ? 'other' : 'fourth'} week`;
    default: {
      const nth = (n: number) => (n === 5 ? 'last' : ordinal(n));
      const day = due.workingDay
        ? `${ordinal(due.workingDay)} working day`
        : due.weekOfMonth && due.weekday
          ? `${nth(due.weekOfMonth)} ${WEEKDAYS[due.weekday - 1]}`
          : `${ordinal(due.day ?? 1)}`;
      const quarter = piece.cadence === 'quarterly' ? ` of the ${ordinal(due.monthOfQuarter ?? 1)} month of the quarter` : '';
      return `${day}${quarter}, ${due.time}`;
    }
  }
}

/** How a check reads to a person: "Done when an email like “Impulse + Grocery Scorecards” is sent". */
export function checkText(check: BauCheck): string {
  const lead = check.role === 'problem' ? 'Problem if' : 'Done when';
  if (check.label) {
    return `${lead} ${check.label}`;
  }
  const pattern = (check.pattern ?? '').replace(/\\(.)/g, '$1').replace(/[\^$]/g, '');
  switch (check.kind) {
    case 'sent':
      return `${lead} an email like “${pattern}” is sent${check.minCount ? ` (${check.minCount} or more)` : ''}`;
    case 'received':
      return `${lead} an email like “${pattern}” arrives`;
    case 'file':
      return `${lead} a file like ${check.pattern} is saved in ${shortFolder(check.folder ?? '')}`;
    default:
      return `${lead} the scheduled task ${check.task} runs OK`;
  }
}

export function checksText(piece: BauPiece): string {
  if (piece.kind === 'meeting') {
    return 'In the calendar';
  }
  return piece.checks.length ? piece.checks.map(checkText).join('; ') : 'Nothing the office can see: Bearistotle asks, or you mark it';
}

/** The last two or three folder names, for reading. */
export function shortFolder(folder: string): string {
  const parts = folder.split(/[\\/]+/).filter(Boolean);
  return parts.length > 3 ? `…\\${parts.slice(-3).join('\\')}` : folder;
}

// ---- improvements --------------------------------------------------------------------------------------------------

/**
 * Which pieces Bearistotle looks at for this week's improvements: ones that went wrong lately, ones still done by
 * hand, and ones not looked at for longest; never one he proposed for in the last four weeks.
 */
export function improvementCandidates(register: BauRegister, state: BauState, now: Date, n: number): BauPiece[] {
  const recent = addDays(now, -56).toISOString();
  const lately = addDays(now, -28).toISOString();
  const score = (p: BauPiece): number => {
    const mine = state.improvements.filter((i) => i.pieceId === p.id);
    if (mine.some((i) => i.at >= lately)) {
      return -Infinity;
    }
    const trouble = state.history.filter((h) => h.pieceId === p.id && h.at >= recent.slice(0, 10) && (h.status === 'overdue' || h.status === 'problem' || h.status === 'unconfirmed')).length;
    const current = state.statuses[p.id];
    return (
      trouble * 3 +
      (current && (current.status === 'overdue' || current.status === 'problem') ? 4 : 0) +
      (p.automation === 'manual' ? 3 : p.automation === 'partly' ? 2 : 0) +
      (mine.length === 0 ? 2 : 0) +
      (p.kind === 'meeting' ? -2 : 0) +
      (p.cadence === 'daily' || p.cadence === 'weekly' ? 1 : 0)
    );
  };
  return register.pieces
    .filter((p) => p.active)
    .map((p) => ({ p, s: score(p) }))
    .filter((x) => Number.isFinite(x.s))
    .sort((a, b) => b.s - a.s || a.p.id.localeCompare(b.p.id))
    .slice(0, n)
    .map((x) => x.p);
}

/** This week's improvements so far (ISO week of `now`). */
export function improvementsThisWeek(state: BauState, now: Date): BauImprovement[] {
  const week = weekKey(now);
  return state.improvements.filter((i) => i.week === week);
}

/**
 * Whether the clock may start a scheduled job now, given when it last started one (ms). A job that fails (the workbook
 * open in Excel, the monthly look timing out) would otherwise be started again on every tick, tying up the bridge.
 */
export function mayStart(lastStartedMs: number | undefined, nowMs: number): boolean {
  return lastStartedMs === undefined || nowMs - lastStartedMs >= BAU_RETRY_MS;
}

export function addImprovement(state: BauState, input: Omit<BauImprovement, 'id' | 'status' | 'at' | 'approvalId'>, approvalId: string | null, status: ImprovementStatus, at: string): { state: BauState; improvement: BauImprovement } {
  const next = state.improvements.reduce((max, i) => Math.max(max, Number(/^I-(\d+)$/.exec(i.id)?.[1] ?? 0)), 0) + 1;
  const improvement: BauImprovement = { ...input, id: `I-${String(next).padStart(4, '0')}`, approvalId, status, at };
  return { state: { ...state, improvements: [...state.improvements, improvement].slice(-IMPROVEMENTS_KEPT) }, improvement };
}

export function setImprovementStatus(state: BauState, approvalId: string, status: ImprovementStatus): BauState {
  return { ...state, improvements: state.improvements.map((i) => (i.approvalId === approvalId ? { ...i, status } : i)) };
}

// ---- briefs for Bearistotle ------------------------------------------------------------------------------------------

export interface BriefLine {
  piece: BauPiece;
  status: PieceStatus | undefined;
}

function line(l: BriefLine): string {
  const s = l.status;
  const owner = l.piece.owner && l.piece.owner !== 'you' ? '' : ' [yours]';
  const dueAt = s?.dueAt ? parseLocal(s.dueAt) : null;
  const late = !!s && (s.status === 'overdue' || s.status === 'problem' || s.status === 'unconfirmed' || s.status === 'due' || s.status === 'started');
  const when_ = late && dueAt ? ` (due ${when(dueAt)})` : '';
  return `- ${l.piece.id} ${l.piece.name} (${l.piece.client}; ${CADENCE_WORDS[l.piece.cadence].toLowerCase()}, due ${dueText(l.piece)})${owner}: ${s ? `${STATUS_WORDS[s.status]}${when_}` : 'not checked yet'}${s?.evidence ? `. ${s.evidence}` : ''}`;
}

/** Whether the morning round has anything for the owner: late, broken, due today or waiting for a mark. */
export function morningNeedsYou(lines: readonly BriefLine[]): boolean {
  return lines.some((l) => l.piece.kind !== 'meeting' && !!l.status && ['overdue', 'problem', 'unknown', 'due', 'started', 'unconfirmed'].includes(l.status.status));
}

export interface MorningInput {
  now: Date;
  lines: BriefLine[];
  /** Emails from the last day whose subjects match a piece's trigger: "BAU-021 ← M-0042 “Banneri Sales 03.11.2026”". */
  triggers: string[];
  plannerOn: boolean;
  /** Drafts and re-run offers the office has already made this period. */
  prepared: string[];
  takers: string[];
}

/** Bearistotle's morning round: what's due, late or wrong, today's meetings, and what to do about it. */
export function morningBrief(input: MorningInput): string {
  const { now, lines } = input;
  const today = localDate(now);
  const by = (statuses: BauStatus[]) => lines.filter((l) => l.status && statuses.includes(l.status.status) && l.piece.kind !== 'meeting');
  const dueToday = lines.filter((l) => l.status?.dueAt?.slice(0, 10) === today && l.piece.kind !== 'meeting' && l.status.status !== 'off');
  const meetings = lines.filter((l) => l.piece.kind === 'meeting' && l.status?.dueAt?.slice(0, 10) === today);
  const late = by(['overdue', 'problem', 'unknown']);
  const unconfirmed = by(['unconfirmed']);
  const started = by(['started']);
  const day = now.getDay();
  const nextMonday = mondayOf(addDays(now, 7));
  const weekAhead =
    day === 5
      ? lines.filter((l) => {
          const p = periodOf(l.piece, nextMonday);
          const d = periodOf(l.piece, addDays(nextMonday, 4));
          return [p.dueAt, d.dueAt].some((x) => x && x >= nextMonday && x < addDays(nextMonday, 7));
        })
      : [];
  const section = (title: string, list: BriefLine[], empty: string) => `## ${title}\n${list.length ? list.map(line).join('\n') : empty}`;
  return [
    `Your morning BAU round for ${when(now).slice(0, -6)}. You look after the owner's routine work: make sure what's due gets done, catch what's late or broken early, and tell him only what needs him.`,
    section('Late or broken', late, 'Nothing.'),
    section('Due today', dueToday, 'Nothing due today.'),
    section('Started, not finished', started, 'Nothing.'),
    section("Due time passed, nothing the office can check (ask, or look, then mark)", unconfirmed, 'Nothing.'),
    section("Today's meetings", meetings, 'None.'),
    ...(weekAhead.length ? [section('Due next week (for the Friday week-ahead planning)', weekAhead, '')] : []),
    `## Emails that start or feed a piece (last day)\n${input.triggers.length ? input.triggers.map((t) => `- ${t}`).join('\n') : 'None.'}`,
    `## Already done for you by the office\n${input.prepared.length ? input.prepared.map((p) => `- ${p}`).join('\n') : 'Nothing yet.'}`,
    [
      '## What to do',
      '1. For anything late or broken: find out why from the evidence (read_file can read the SOPs and data folders you have), then either hand the fix to the right bear with handoff, propose_rerun for a scheduled task that failed or didn\'t run, or tell the owner exactly what he needs to do.',
      '2. Mark what you can see is done (or skipped, with why) with mark_bau, when the office has nothing to check it by.',
      `3. ${input.plannerOn ? "Things only the owner can do (a sign-off, a send, a call) go on his Planner with add_to_planner, with today's date or the real deadline. " : ''}FYIs go in his morning briefing with note_for_briefing. Keep both short.`,
      `4. ${day === 1 ? "It's Monday: in your result, give the three-line BAU status for the 09:00 Data Team Check-in (last week's misses, this week's big items)." : day === 5 ? "It's Friday: in your result, give the week-ahead list for the 09:00 Check-in and Week Ahead Planning." : 'Prepare anything a meeting today needs (a short status list in your result).'}`,
      `5. Finish with complete_task: a short, plain result (what's late and what you did about it, what's due today, anything for his meetings). Bears you can hand to: ${input.takers.join(', ')}.`,
      'Never tell anyone outside the office anything: you can only draft (prepare_bau_draft), and the owner sends.',
    ].join('\n'),
  ].join('\n\n');
}

export interface ImprovementInput {
  now: Date;
  candidates: { piece: BauPiece; status: PieceStatus | undefined; history: BauHistoryEntry[]; sop: string | null }[];
  wanted: number;
  earlier: BauImprovement[];
  takers: string[];
}

/** Friday's improvement round: up to `wanted` concrete improvements to the owner's routine work. */
export function improvementBrief(input: ImprovementInput): string {
  const pieces = input.candidates.map(({ piece, status, history, sop }) =>
    [
      `### ${piece.id} ${piece.name} (${piece.client})`,
      `${CADENCE_WORDS[piece.cadence]}, due ${dueText(piece)}. ${AUTOMATION_WORDS[piece.automation]}${piece.automationNote ? `: ${piece.automationNote}` : ''}.`,
      piece.what ? `What it is: ${piece.what}` : '',
      `How the office checks it: ${checksText(piece)}.`,
      `This period: ${status ? `${STATUS_WORDS[status.status]}. ${status.evidence}` : 'not checked yet'}`,
      history.length ? `Recent periods: ${history.slice(-8).map((h) => `${h.period} ${STATUS_WORDS[h.status]}`).join(', ')}` : 'No history yet.',
      piece.sops.length ? `SOP: ${piece.sops.join('; ')}` : 'No SOP recorded.',
      sop ? `From the SOP:\n${sop}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  );
  const earlier = input.earlier.slice(-12).map((i) => `- ${i.week} ${i.pieceId}: ${i.title} (${i.status})`);
  return [
    `Your Friday improvement round for week ${weekKey(input.now)}. the owner wants his routine work to get better week on week: propose up to ${input.wanted} improvements, one per piece, from the pieces below. Each goes to the council, then to his in-tray, where one click gives it to the bear you name.`,
    'A good improvement removes a manual step, catches a failure earlier, saves real time each period, or makes the output more useful to the people who get it. Be concrete and small enough to do in a week: name the file, script, step or check. Read the SOP (read_file, full path) before proposing a change to how something runs. Never propose sending anything automatically to a client: drafts only.',
    `## The pieces\n\n${pieces.join('\n\n')}`,
    `## Earlier improvements (don't repeat them)\n${earlier.length ? earlier.join('\n') : 'None yet.'}`,
    `Use propose_bau_improvement once per idea (at most ${input.wanted}), then finish with complete_task: one line per idea. Bears who can take them: ${input.takers.join(', ')}.`,
  ].join('\n\n');
}

/** A short line per piece for the briefing or a board post: "2 late, 3 due today, 14 done this week". */
export function headline(statuses: readonly PieceStatus[], now: Date): string {
  const today = localDate(now);
  const count = (s: BauStatus[]) => statuses.filter((x) => s.includes(x.status)).length;
  const dueToday = statuses.filter((x) => x.dueAt?.slice(0, 10) === today && (x.status === 'due' || x.status === 'started')).length;
  const parts = [
    count(['overdue', 'problem']) ? `${count(['overdue', 'problem'])} late or broken` : '',
    dueToday ? `${dueToday} due today` : '',
    `${count(['done', 'ok'])} done or fine`,
    count(['unconfirmed']) ? `${count(['unconfirmed'])} to confirm` : '',
  ].filter(Boolean);
  return parts.join(', ');
}

// ---- discovery: what repeats, and whether the register covers it ------------------------------------------------

export interface EvidenceRow {
  source: 'Sent email' | 'Received email' | 'Files' | 'Calendar' | 'Scheduled task';
  what: string;
  cadence: string;
  when: string;
  first: string;
  last: string;
  active: boolean;
  count: number;
  pieceId: string | null;
}

function globRegExp(glob: string): RegExp {
  return new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
}

function safeRegExp(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

const words = (s: string) => s.toLowerCase().replace(/^\s*(re|fw|fwd)\s*:\s*/i, '').replace(/[^a-z0-9]+/g, ' ').trim();
const folderKey = (s: string) => s.toLowerCase().replace(/[\\/]+/g, '\\').replace(/\\$/, '');

/** Each repeat a bau.discover report found, matched to the register piece that covers it (null: not covered). */
export function matchDiscovery(register: BauRegister, report: unknown, now: Date): EvidenceRow[] {
  const r = isRecord(report) && isRecord(report.data) ? report.data : report;
  if (!isRecord(r)) {
    return [];
  }
  const rows: EvidenceRow[] = [];
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRecord) : []);
  const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const rhythm = (g: Record<string, unknown>) => ({
    cadence: str(g.cadence),
    when: str(g.cadence) === 'monthly' ? `around the ${ordinal(Number(g.dayOfMonth) || 1)}, ${str(g.time)}` : `${str(g.weekday)} ${str(g.time)}`.trim(),
    first: str(g.first),
    last: str(g.last),
    active: g.active === true,
    count: typeof g.count === 'number' ? g.count : typeof g.files === 'number' ? g.files : 0,
  });
  const mailPiece = (kind: 'sent' | 'received', examples: string[]): string | null => {
    for (const piece of register.pieces) {
      const patterns = [...piece.checks.filter((c) => c.kind === kind && c.pattern).map((c) => c.pattern as string), ...(piece.trigger ? [piece.trigger] : [])];
      if (patterns.some((p) => { const re = safeRegExp(p); return !!re && examples.some((e) => re.test(e)); })) {
        return piece.id;
      }
    }
    return null;
  };
  const mail = isRecord(r.mail) ? r.mail : {};
  for (const [side, source] of [['sent', 'Sent email'], ['received', 'Received email']] as const) {
    const box = isRecord(mail[side]) ? (mail[side] as Record<string, unknown>) : {};
    for (const g of list(box.patterns)) {
      const examples = strs(g.examples);
      rows.push({ source, what: examples[0] ?? str(g.template), ...rhythm(g), pieceId: mailPiece(side, examples) });
    }
  }
  const files = isRecord(r.files) ? r.files : {};
  for (const g of list(files.named)) {
    const folder = folderKey(str(g.folder));
    const examples = strs(g.examples);
    const piece = register.pieces.find((p) =>
      p.checks.some((c) => c.kind === 'file' && folderKey(expand(c.folder ?? '', now)).endsWith(folder) && examples.some((e) => globRegExp(expand(c.pattern ?? '', now).replace(/\{[^}]+\}/g, '*')).test(e) || globRegExp((c.pattern ?? '').replace(/\{[^}]+\}/g, '*')).test(e))),
    );
    rows.push({ source: 'Files', what: `${str(g.folder)}\\${examples[examples.length - 1] ?? str(g.name)}`, ...rhythm(g), pieceId: piece?.id ?? null });
  }
  for (const c of list(r.calendar)) {
    const subject = words(str(c.subject));
    const matches = register.pieces.filter((p) => p.kind === 'meeting' && (subject.includes(words(p.name)) || words(p.name).includes(subject)));
    const best = matches.sort((a, b) => b.name.length - a.name.length)[0];
    const days = strs(c.days).join(', ');
    rows.push({
      source: 'Calendar',
      what: str(c.subject),
      cadence: `${str(c.rhythm)}${Number(c.every) > 1 ? ` (every ${String(c.every)})` : ''}`,
      when: days || (c.dayOfMonth ? `the ${ordinal(Number(c.dayOfMonth))}` : ''),
      first: str(c.from),
      last: str(c.until),
      active: !str(c.until) || str(c.until) >= localDate(now),
      count: 0,
      pieceId: best?.id ?? null,
    });
  }
  for (const t of list(r.tasks)) {
    const name = str(t.name).toLowerCase().replace(/^\\/, '');
    const piece = register.pieces.find((p) => [p.rerun, ...p.checks.map((c) => c.task)].some((x) => x && x.toLowerCase().replace(/^\\/, '') === name));
    rows.push({ source: 'Scheduled task', what: str(t.name), cadence: str(t.schedule), when: `${str(t.days)} ${str(t.startTime)}`.trim(), first: '', last: str(t.lastRun), active: str(t.status).toLowerCase() !== 'disabled', count: 0, pieceId: piece?.id ?? null });
  }
  return rows;
}

/** The monthly look for new routine work: what repeats and isn't in the register yet. */
export function discoveryBrief(now: Date, rows: readonly EvidenceRow[]): string {
  const open = rows.filter((x) => !x.pieceId && x.active && x.cadence && x.cadence !== 'several a week').slice(0, 30);
  return [
    `Your monthly look for new routine work (${when(now).slice(0, -6)}). The office has just looked through the owner's sent and received email, his calendar, the files that change in his folders and his scheduled tasks for things that repeat. These repeat and aren't in the BAU register:`,
    open.length ? open.map((x) => `- ${x.source}: ${truncate(x.what, 140)} (${x.cadence}, ${x.when}; last ${x.last || 'unknown'}${x.count ? `; ${x.count} times` : ''})`).join('\n') : '(nothing new)',
    'For each one that is real routine work the owner does or depends on (a report he sends, data he needs, a meeting he prepares for), propose it with propose_bau_piece: say what it is, how often and when it is due, and how the office can tell it has been done. Leave out newsletters, notifications, digests, automatic system emails and one-off threads. At most five; then finish with complete_task listing what you proposed and what you left out, in a line each.',
  ].join('\n\n');
}
