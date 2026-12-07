// The morning plan: at the start of your working day the bears gather, and the day's plan lands in your in-tray.
// You OK it once; until then, new work from email and the Data Desk waits as "proposed". Pure logic, no I/O.
import { HoursLike, isOpenAt } from './hours';
import { Task, USER_ID } from './types';
import { isRecord, localDate } from './util';

export interface BriefingNote {
  ts: string;
  text: string;
  emailId: string | null;
}

export interface DayPlan {
  version: 1;
  /** Local date, YYYY-MM-DD. */
  date: string;
  status: 'waiting' | 'ok';
  createdAt: string;
  okAt: string | null;
  /** Briefing notes from this time on belong to this plan (the previous plan's time, or a day earlier). */
  since: string | null;
}

export type PlanSource = 'email' | 'datadesk' | 'bear' | 'you' | 'carryover';

export interface PlanItem {
  taskId: string;
  bearId: string;
  title: string;
  source: PlanSource;
  /** proposed: waits for your OK. queued: yours, already going ahead. interrupted: carried over from before. */
  status: Task['status'];
}

export function parsePlan(raw: unknown): DayPlan | null {
  if (!isRecord(raw) || typeof raw.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.date)) {
    return null;
  }
  return {
    version: 1,
    date: raw.date,
    status: raw.status === 'ok' ? 'ok' : 'waiting',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    okAt: typeof raw.okAt === 'string' ? raw.okAt : null,
    since: typeof raw.since === 'string' ? raw.since : null,
  };
}

/**
 * Time for today's stand-up: inside your working hours, with no plan for today yet. Opened after hours, the
 * office waits for the next working morning; anything new meanwhile waits for your OK in the in-tray.
 */
export function planDue(now: Date, hours: HoursLike, plan: DayPlan | null): boolean {
  return isOpenAt(now, hours) && plan?.date !== localDate(now);
}

/**
 * Whether new work from email or the Data Desk goes straight in the queue. "goAhead": always. "ask": never
 * (it waits for your OK). "afterMorningOk": during your hours once today's plan is OK'd.
 */
export function newWorkStatus(now: Date, hours: HoursLike, plan: DayPlan | null, mode: NewWorkMode): 'queued' | 'proposed' {
  if (mode === 'goAhead') {
    return 'queued';
  }
  if (mode === 'ask') {
    return 'proposed';
  }
  const okToday = plan?.date === localDate(now) && plan.status === 'ok';
  return isOpenAt(now, hours) && okToday ? 'queued' : 'proposed';
}

/** When new work from email and the Data Desk starts (setting teddyOffice.plan.newWork). */
export type NewWorkMode = 'goAhead' | 'afterMorningOk' | 'ask';

export function sourceOf(task: Task): PlanSource {
  if (task.status === 'interrupted') {
    return 'carryover';
  }
  if (task.refs?.ticket) {
    return 'datadesk';
  }
  if (task.refs?.mail?.length) {
    return 'email';
  }
  return task.createdBy === USER_ID ? 'you' : 'bear';
}

/**
 * What the plan shows: everything waiting for your OK, your own queued tasks, and work cut off when VS Code
 * closed. Pito's post rounds are standing duties, so they aren't listed one by one.
 */
export function planItems(tasks: readonly Task[], onRoster: ReadonlySet<string>): PlanItem[] {
  const items: PlanItem[] = [];
  for (const t of tasks) {
    if (!onRoster.has(t.assignee) || t.kind === 'mail') {
      continue;
    }
    const mine = t.status === 'queued' && t.createdBy === USER_ID;
    if (t.status === 'proposed' || mine || t.status === 'interrupted') {
      items.push({ taskId: t.id, bearId: t.assignee, title: t.title, source: sourceOf(t), status: t.status });
    }
  }
  const order: Record<string, number> = { proposed: 0, interrupted: 1, queued: 2 };
  return items.sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || a.taskId.localeCompare(b.taskId));
}

/** Briefing notes since the previous plan was made (or the last day), oldest first. */
export function notesSince(notes: readonly BriefingNote[], since: string | null, now: Date): BriefingNote[] {
  const from = since ?? new Date(now.getTime() - 86_400_000).toISOString();
  return notes.filter((n) => n.ts >= from);
}
