// The Work board: what every bear is doing, what's on their list, what each finished today and what it cost, what
// Pito did with each of today's emails, and everyone's activity log. Pure logic, no I/O.
import { localTime, MailIndexEntry } from './mail';
import { NOTE_STATUSES, RETRYABLE_STATUSES } from './taskQueue';
import { BearConfig, BearState, BearStatus, LogEntry, LogType, Task, TaskStatus, USER_ID } from './types';
import { localDate, oneLine, truncate } from './util';

export interface WorkTaskView {
  id: string;
  title: string;
  status: TaskStatus;
  kind: string | null;
  /** Where it came from: "you", "your email (M-0022), via Pito", "the Data Desk (DD-0012)", "standing duty"… */
  from: string;
  steps: number;
  tokens: number;
  /** Created (waiting), started (running) or finished, as an ISO time. */
  at: string;
  /** The start of the result, on one line. */
  result: string | null;
  note: string | null;
  /** Waiting for your OK. */
  canOk: boolean;
  hasResult: boolean;
  /** The bear it's for (Reply opens its panel). */
  assignee: string;
  /** Stopped short (a limit, a restart, a failure): Continue or Retry starts it again. */
  canRetry: boolean;
  /** Reply: a task that hasn't finished carries on with your reply; a done one gets a follow-up. */
  canReply: boolean;
  /** Where the council has it: "With the council (round 1)", "Council: SHIP"… */
  council?: string;
  /** For an answer to a question: "✓ Checked by Furlock Holmes", or what he flagged. */
  check?: string;
}

export interface WorkBearView {
  id: string;
  name: string;
  role: string;
  fur: string;
  status: BearStatus;
  statusText: string;
  tokensToday: number;
  now: WorkTaskView | null;
  next: WorkTaskView[];
  done: WorkTaskView[];
}

export type DidTone = 'task' | 'ticket' | 'note' | 'flag' | 'read' | 'draft' | 'file' | 'planner' | 'none';

export interface WorkDidView {
  tone: DidTone;
  text: string;
  taskId?: string;
  /** For a hand-off, the task's status; for a ticket, the proposal's. */
  status?: string;
}

export interface WorkEmailView {
  id: string;
  time: string;
  from: string;
  subject: string;
  did: WorkDidView[];
}

export interface WorkActivityView {
  ts: string;
  bearId: string;
  bearName: string;
  fur: string;
  type: LogType;
  text: string;
  tokens: number | null;
  taskId: string | null;
}

/** What the council has now, and today's verdicts. */
export interface WorkCouncilView {
  open: { id: string; title: string; kind: string; round: number; stage: string; bearName: string }[];
  today: { id: string; title: string; kind: string; line: string; outcome: string; at: string }[];
}

export interface WorkBauItemView {
  id: string;
  name: string;
  client: string;
  area: string;
  cadence: string;
  due: string;
  /** done, due, overdue, problem… (BauStatus) */
  status: string;
  statusWord: string;
  evidence: string;
  dueAt: string | null;
  automation: string;
  /** A draft or re-run the office has already made this period. */
  prepared: string | null;
  /** This period's status comes from a mark (yours or Bearistotle's), which can be taken back. */
  marked: boolean;
}

/** Bearistotle's BAU board: this period's routine work, the week's improvements and his latest round. */
export interface WorkBauView {
  bearName: string;
  checkedAt: string | null;
  checking: boolean;
  lastError: string | null;
  headline: string;
  problems: string[];
  items: WorkBauItemView[];
  improvements: { week: string; perWeek: number; items: { id: string; pieceId: string; title: string; status: string; forBear: string }[] };
  round: { taskId: string; title: string; status: string; at: string; result: string | null } | null;
}

export interface WorkView {
  date: string;
  used: number;
  budget: number;
  bears: WorkBearView[];
  post: { enabled: boolean; emails: WorkEmailView[]; rounds: number; roundTokens: number };
  activity: WorkActivityView[];
  /** Null when the council is off. */
  council: WorkCouncilView | null;
  /** Null when there's no BAU bear or register. */
  bau: WorkBauView | null;
}

export interface WorkInput {
  now: Date;
  roster: readonly BearConfig[];
  state(bearId: string): BearState;
  tasks: readonly Task[];
  mailEnabled: boolean;
  emails: readonly MailIndexEntry[];
  notesFor(emailId: string): string[];
  /** waiting, sending, done, failed or discarded; null if unknown. */
  approvalStatus(approvalId: string): string | null;
  logs: ReadonlyMap<string, readonly LogEntry[]>;
  budget: number;
  nameOf(id: string): string;
  council?: WorkCouncilView | null;
  councilLabel?(taskId: string): string | null;
  bau?: WorkBauView | null;
}

const NEXT_MAX = 8;
const DONE_MAX = 10;
const EMAILS_MAX = 60;
const ACTIVITY_MAX = 200;
const RESULT_PREVIEW = 260;

/** Where a task came from, in words. */
export function taskSource(task: Task, nameOf: (id: string) => string): string {
  if (task.kind === 'mail' || task.kind === 'research' || task.kind === 'bau') {
    return 'standing duty';
  }
  if (task.kind === 'review') {
    return `the council (${task.refs?.council ?? 'a review'})`;
  }
  if (task.refs?.council) {
    return `the council's brief (${task.refs.council})`;
  }
  if (task.kind === 'ticket' && task.refs?.ticket) {
    return `the Data Desk (${task.refs.ticket})`;
  }
  const email = task.refs?.mail?.[0];
  if (email) {
    return task.createdBy === USER_ID ? `you, about ${email}` : `your email (${email}), via ${nameOf(task.createdBy)}`;
  }
  return task.createdBy === USER_ID ? 'you' : nameOf(task.createdBy);
}

function taskView(task: Task, nameOf: (id: string) => string, councilLabel?: (taskId: string) => string | null): WorkTaskView {
  const at = task.status === 'in_progress' ? (task.startedAt ?? task.updatedAt) : (task.finishedAt ?? task.createdAt);
  const council = councilLabel?.(task.id);
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    kind: task.kind ?? null,
    from: taskSource(task, nameOf),
    steps: task.steps,
    tokens: task.tokensUsed,
    at,
    result: task.result ? truncate(oneLine(task.result), RESULT_PREVIEW) : null,
    note: task.note,
    canOk: task.status === 'proposed',
    hasResult: !!task.result,
    assignee: task.assignee,
    canRetry: RETRYABLE_STATUSES.includes(task.status),
    canReply: task.status === 'done' || NOTE_STATUSES.includes(task.status),
    ...(council ? { council } : {}),
    ...(task.check ? { check: task.check.ok ? `✓ Checked by ${nameOf(task.check.by)}` : `⚠️ ${nameOf(task.check.by)} flags: ${task.check.note}` } : {}),
  };
}

/** One of Pito's recorded actions on an email, in words. */
export function describeDid(action: string, taskStatus: (id: string) => string | null, approvalStatus: (id: string) => string | null): WorkDidView {
  const task = /^task (T-\d+) for (.+)$/.exec(action);
  if (task) {
    return { tone: 'task', text: `→ ${task[2]}`, taskId: task[1], status: taskStatus(task[1]) ?? undefined };
  }
  const ticket = /^Data Desk ticket proposed \((A-\d+)\)$/.exec(action);
  if (ticket) {
    return { tone: 'ticket', text: 'Data Desk ticket', status: approvalStatus(ticket[1]) ?? 'waiting' };
  }
  if (action.startsWith('reply draft saved')) {
    return { tone: 'draft', text: action.includes('reply all') ? 'Reply-all draft in Outlook' : 'Reply draft in Outlook' };
  }
  if (action === 'marked read') {
    return { tone: 'read', text: 'Marked read' };
  }
  if (action === 'flagged') {
    return { tone: 'flag', text: 'Flagged' };
  }
  const filed = /^filed in (.+)$/.exec(action);
  if (filed) {
    return { tone: 'file', text: `Filed in ${filed[1]}` };
  }
  const planner = /^Planner task added: (.+)$/.exec(action);
  if (planner) {
    return { tone: 'planner', text: `On your Planner: ${planner[1]}` };
  }
  return { tone: 'none', text: action };
}

export function buildWorkView(input: WorkInput): WorkView {
  const today = localDate(input.now);
  const isToday = (iso: string | null | undefined) => !!iso && localDate(new Date(iso)) === today;
  const byId = new Map(input.tasks.map((t) => [t.id, t]));
  const taskStatus = (id: string) => byId.get(id)?.status ?? null;

  const bears: WorkBearView[] = input.roster.map((bear) => {
    const state = input.state(bear.id);
    const mine = input.tasks.filter((t) => t.assignee === bear.id);
    const running = mine.find((t) => t.status === 'in_progress');
    const next = mine
      .filter((t) => t.status === 'queued' || t.status === 'proposed')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, NEXT_MAX);
    const done = mine
      .filter((t) => ['done', 'failed', 'stopped', 'waiting', 'interrupted'].includes(t.status) && isToday(t.finishedAt ?? t.updatedAt))
      .sort((a, b) => (b.finishedAt ?? b.updatedAt).localeCompare(a.finishedAt ?? a.updatedAt))
      .slice(0, DONE_MAX);
    return {
      id: bear.id,
      name: bear.name,
      role: bear.role,
      fur: bear.fur,
      status: state.status,
      statusText: state.statusText,
      tokensToday: state.tokensDate === today ? state.tokensUsedToday : 0,
      now: running ? taskView(running, input.nameOf, input.councilLabel) : null,
      next: next.map((t) => taskView(t, input.nameOf, input.councilLabel)),
      done: done.map((t) => taskView(t, input.nameOf, input.councilLabel)),
    };
  });

  const emails: WorkEmailView[] = input.emails
    .filter((e) => isToday(e.receivedAt))
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
    .slice(0, EMAILS_MAX)
    .map((e) => {
      const did: WorkDidView[] = [
        ...input.notesFor(e.id).map((n): WorkDidView => ({ tone: 'note', text: truncate(oneLine(n), 240) })),
        ...e.actions.map((a) => describeDid(a, taskStatus, input.approvalStatus)),
      ];
      if (did.length === 0) {
        did.push({ tone: 'none', text: e.status === 'new' ? 'Not sorted yet' : 'Left as it is' });
      }
      return { id: e.id, time: localTime(e.receivedAt), from: e.from.replace(/\s*<[^>]*>$/, ''), subject: e.subject || '(no subject)', did };
    });
  const rounds = input.tasks.filter((t) => t.kind === 'mail' && (isToday(t.startedAt) || isToday(t.finishedAt)));

  const furOf = new Map(input.roster.map((b) => [b.id, b.fur]));
  const activity: WorkActivityView[] = [];
  for (const bear of input.roster) {
    for (const entry of input.logs.get(bear.id) ?? []) {
      if (!isToday(entry.ts) || entry.type === 'status' || (entry.type === 'model' && entry.text.startsWith('Using '))) {
        continue;
      }
      activity.push({
        ts: entry.ts,
        bearId: bear.id,
        bearName: bear.name,
        fur: furOf.get(bear.id) ?? '#c8a27a',
        type: entry.type,
        text: truncate(oneLine(entry.text), 240),
        tokens: typeof entry.tokens === 'number' ? entry.tokens : null,
        taskId: entry.taskId ?? null,
      });
    }
  }
  activity.sort((a, b) => b.ts.localeCompare(a.ts));

  return {
    date: today,
    used: bears.reduce((n, b) => n + b.tokensToday, 0),
    budget: input.budget,
    bears,
    post: { enabled: input.mailEnabled, emails, rounds: rounds.length, roundTokens: rounds.reduce((n, t) => n + t.tokensUsed, 0) },
    activity: activity.slice(0, ACTIVITY_MAX),
    council: input.council ?? null,
    bau: input.bau ?? null,
  };
}
