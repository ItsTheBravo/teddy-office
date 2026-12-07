import { AnswerCheck, BAU_ROUNDS, BauRound, Deliverable, DELIVERABLES, Task, TaskFile, TaskKind, TaskRefs, TaskStatus, TASK_KINDS, TASK_STATUSES, USER_ID } from './types';
import { isRecord, oneLine, slugify, truncate } from './util';

/** Files kept on one task (each version of a workbook replaces the last). */
const MAX_FILES = 6;

/** Statuses a task can be retried (re-queued) from. */
export const RETRYABLE_STATUSES: readonly TaskStatus[] = ['interrupted', 'stopped', 'failed', 'waiting'];
/** Statuses where your reply goes into the task itself, because it hasn't finished. A done task gets a follow-up instead. */
export const NOTE_STATUSES: readonly TaskStatus[] = ['queued', 'proposed', ...RETRYABLE_STATUSES];
/** How much of a finished task's result a follow-up carries. */
export const FOLLOW_UP_RESULT = 6_000;
/** Statuses that are over and may be archived. "waiting" and "interrupted" still need you, so they stay. */
export const CLOSED_STATUSES: readonly TaskStatus[] = ['done', 'failed', 'stopped'];
/** Closed tasks kept in tasks.json; older ones move to tasks-archive.jsonl. */
export const KEEP_CLOSED_TASKS = 200;
export const MAX_TITLE = 120;

export class TaskQueueError extends Error {}

const ID_RE = /^T-(\d+)$/;

export function taskNumber(id: string): number {
  const m = ID_RE.exec(id);
  return m ? Number(m[1]) : 0;
}

export function formatTaskId(n: number): string {
  return `T-${String(n).padStart(4, '0')}`;
}

/** A one-line title from free text: its first non-empty line. */
export function titleFrom(text: string): string {
  const first = text.split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  return truncate(oneLine(first), MAX_TITLE);
}

export interface NewTaskInput {
  assignee: string;
  title: string;
  body?: string;
  createdBy?: string;
  parentId?: string | null;
  depth?: number;
  /** "proposed" waits for your OK (the morning plan); the default is "queued". */
  status?: 'queued' | 'proposed';
  kind?: TaskKind | null;
  refs?: TaskRefs | null;
  deliverTo?: 'you' | null;
  /** "workbook": the bear can't finish without making one (or asking the owner for what it needs). */
  deliver?: Deliverable | null;
}

/** What the owner's reply looks like inside a task, so the bear reads it with the rest of the details. */
export function replyLine(text: string, stamp: string): string {
  return `the owner replied (${stamp}): ${text.trim()}`;
}

/**
 * Your reply to a finished task, as a new task for the same bear: the reply, then what it follows up and the bear's
 * result. It keeps the emails or ticket the work came from (so the bear can read them again), but it isn't a post
 * round or a research round.
 */
export function followUpTask(task: Task, reply: string, stamp: string): NewTaskInput {
  const result = task.result?.trim() ? truncate(task.result.trim(), FOLLOW_UP_RESULT) : '(It finished without a result.)';
  return {
    assignee: task.assignee,
    title: task.title.startsWith('Re: ') ? task.title : `Re: ${task.title}`,
    body: [replyLine(reply, stamp), '', `This follows up ${task.id} “${task.title}”. Your result then was:`, '', result].join('\n'),
    createdBy: USER_ID,
    parentId: task.id,
    kind: task.kind === 'ticket' ? 'ticket' : null,
    // The emails and ticket the work came from, but not its council case: a follow-up is new work.
    refs: task.refs?.mail?.length || task.refs?.ticket ? { ...(task.refs.mail?.length ? { mail: task.refs.mail } : {}), ...(task.refs.ticket ? { ticket: task.refs.ticket } : {}) } : null,
    // A request for a workbook still needs one, whatever the reply says.
    deliver: task.deliver ?? null,
  };
}

/** Cleans a refs object from tasks.json: email ids like M-0042, a ticket id like DD-0042, a council case like C-0001,
 * a BAU round, and the answer a check is for (T-0042). */
export function parseRefs(raw: unknown): TaskRefs | null {
  if (!isRecord(raw)) {
    return null;
  }
  const mail = Array.isArray(raw.mail) ? raw.mail.filter((m): m is string => typeof m === 'string' && /^M-\d+$/.test(m)) : [];
  const ticket = typeof raw.ticket === 'string' && /^[A-Z]{1,6}-\d+$/.test(raw.ticket) ? raw.ticket : null;
  const council = typeof raw.council === 'string' && /^C-\d+$/.test(raw.council) ? raw.council : null;
  const bau = BAU_ROUNDS.includes(raw.bau as BauRound) ? (raw.bau as BauRound) : null;
  const checks = typeof raw.checks === 'string' && /^T-\d+$/.test(raw.checks) ? raw.checks : null;
  const attach = Array.isArray(raw.attach) ? raw.attach.filter((p): p is string => typeof p === 'string' && p.trim() !== '').slice(0, MAX_FILES) : [];
  return mail.length || ticket || council || bau || checks || attach.length
    ? {
        ...(mail.length ? { mail: [...new Set(mail)] } : {}),
        ...(ticket ? { ticket } : {}),
        ...(council ? { council } : {}),
        ...(bau ? { bau } : {}),
        ...(checks ? { checks } : {}),
        ...(attach.length ? { attach } : {}),
      }
    : null;
}

/** The files stored on a task, without any that make no sense (a hand edit, say). */
export function parseFiles(raw: unknown): TaskFile[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const files = raw.filter(isRecord).flatMap((f) =>
    typeof f.path === 'string' && f.path && typeof f.name === 'string'
      ? [
          {
            path: f.path,
            name: f.name,
            client: typeof f.client === 'string' ? f.client : '',
            sheets: Array.isArray(f.sheets)
              ? f.sheets.filter(isRecord).map((s) => ({ name: typeof s.name === 'string' ? s.name : '', rows: typeof s.rows === 'number' ? s.rows : 0 }))
              : [],
            at: typeof f.at === 'string' ? f.at : '',
            filedAt: typeof f.filedAt === 'string' ? f.filedAt : null,
          } satisfies TaskFile,
        ]
      : [],
  );
  return files.length ? files.slice(-MAX_FILES) : null;
}

/** A stored answer check, or null when it isn't one. */
export function parseCheck(raw: unknown): AnswerCheck | null {
  if (!isRecord(raw) || typeof raw.by !== 'string' || typeof raw.ok !== 'boolean') {
    return null;
  }
  return { by: raw.by, ok: raw.ok, note: typeof raw.note === 'string' ? raw.note : '', at: typeof raw.at === 'string' ? raw.at : '' };
}

export interface ParsedTasks {
  queue: TaskQueue;
  /** True when the input needed fixing (missing ids, bad statuses...) and should be written back. */
  repaired: boolean;
  problems: string[];
}

type FinishStatus = Exclude<TaskStatus, 'queued' | 'in_progress'>;

/**
 * The task queue held in tasks.json. Pure logic: no I/O, so it can be unit tested.
 * Methods validate before they change anything, so a thrown TaskQueueError leaves the queue untouched.
 */
export class TaskQueue {
  private tasks: Task[];

  constructor(tasks: readonly Task[] = []) {
    this.tasks = tasks.map((t) => ({ ...t }));
  }

  /** Parses tasks.json content, repairing hand edits (missing ids, fields, bad statuses) where it can. */
  static parse(raw: unknown, now: string): ParsedTasks {
    const problems: string[] = [];
    let repaired = false;
    let items: unknown[];
    if (Array.isArray(raw)) {
      items = raw;
    } else if (isRecord(raw) && Array.isArray(raw.tasks)) {
      items = raw.tasks;
      repaired = true;
    } else {
      problems.push('tasks.json should hold a JSON array of tasks; started an empty queue.');
      return { queue: new TaskQueue(), repaired: true, problems };
    }

    let maxNumber = 0;
    for (const item of items) {
      if (isRecord(item) && typeof item.id === 'string') {
        maxNumber = Math.max(maxNumber, taskNumber(item.id));
      }
    }

    const seen = new Set<string>();
    const tasks: Task[] = [];
    items.forEach((item, index) => {
      if (!isRecord(item)) {
        problems.push(`Entry ${index + 1} in tasks.json isn't an object, so it was dropped.`);
        repaired = true;
        return;
      }
      const fixed = { value: false };
      const str = (key: string, fallback: string): string => {
        const v = item[key];
        if (typeof v === 'string') {
          return v;
        }
        fixed.value = true;
        return fallback;
      };
      const strOrNull = (key: string): string | null => {
        const v = item[key];
        if (typeof v === 'string' || v === null) {
          return v;
        }
        fixed.value = true;
        return null;
      };
      const count = (key: string): number => {
        const v = item[key];
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
          return Math.floor(v);
        }
        fixed.value = true;
        return 0;
      };

      let id = typeof item.id === 'string' ? item.id.trim() : '';
      if (!id || seen.has(id)) {
        id = formatTaskId(++maxNumber);
        fixed.value = true;
      }
      seen.add(id);

      const rawAssignee = str('assignee', '');
      const assignee = slugify(rawAssignee);
      if (assignee !== rawAssignee) {
        fixed.value = true;
      }
      if (!assignee) {
        problems.push(`Task ${id} has no assignee, so no bear will pick it up.`);
      }

      const body = str('body', '');
      let title = oneLine(str('title', ''));
      if (!title) {
        title = titleFrom(body) || '(untitled task)';
        fixed.value = true;
      }

      let status = str('status', 'queued') as TaskStatus;
      if (!TASK_STATUSES.includes(status)) {
        problems.push(`Task ${id} had an unknown status "${String(item.status)}"; set to queued.`);
        status = 'queued';
        fixed.value = true;
      }

      const createdAt = str('createdAt', now);
      const task: Task = {
        ...item,
        id,
        assignee,
        title: truncate(title, MAX_TITLE),
        body,
        status,
        createdBy: str('createdBy', USER_ID) || USER_ID,
        result: strOrNull('result'),
        createdAt,
        updatedAt: str('updatedAt', createdAt),
        startedAt: strOrNull('startedAt'),
        finishedAt: strOrNull('finishedAt'),
        parentId: strOrNull('parentId'),
        depth: count('depth'),
        attempts: count('attempts'),
        steps: count('steps'),
        tokensUsed: count('tokensUsed'),
        note: strOrNull('note'),
        resultReadAt: strOrNull('resultReadAt'),
      };
      if ('kind' in item) {
        const kind = TASK_KINDS.includes(item.kind as TaskKind) ? (item.kind as TaskKind) : null;
        if (kind !== item.kind) {
          fixed.value = true;
        }
        task.kind = kind;
      }
      if ('refs' in item) {
        const refs = parseRefs(item.refs);
        if (JSON.stringify(refs) !== JSON.stringify(item.refs)) {
          fixed.value = true;
        }
        task.refs = refs;
      }
      if ('deliverTo' in item) {
        const deliverTo = item.deliverTo === 'you' ? 'you' : null;
        if (deliverTo !== item.deliverTo) {
          fixed.value = true;
        }
        task.deliverTo = deliverTo;
      }
      if ('check' in item) {
        const check = parseCheck(item.check);
        if (JSON.stringify(check) !== JSON.stringify(item.check)) {
          fixed.value = true;
        }
        task.check = check;
      }
      if ('files' in item) {
        const files = parseFiles(item.files);
        if (JSON.stringify(files) !== JSON.stringify(item.files)) {
          fixed.value = true;
        }
        task.files = files;
      }
      if ('deliver' in item) {
        const deliver = DELIVERABLES.includes(item.deliver as Deliverable) ? (item.deliver as Deliverable) : null;
        if (deliver !== item.deliver) {
          fixed.value = true;
        }
        task.deliver = deliver;
      }
      if ('needs' in item) {
        const needs = typeof item.needs === 'string' && item.needs.trim() ? item.needs : null;
        if (needs !== item.needs) {
          fixed.value = true;
        }
        task.needs = needs;
      }
      if (fixed.value) {
        repaired = true;
      }
      tasks.push(task);
    });
    return { queue: new TaskQueue(tasks), repaired, problems };
  }

  all(): readonly Task[] {
    return this.tasks;
  }

  get(id: string): Task | undefined {
    return this.tasks.find((t) => t.id === id);
  }

  private mustGet(id: string): Task {
    const task = this.get(id);
    if (!task) {
      throw new TaskQueueError(`No task ${id}.`);
    }
    return task;
  }

  nextId(): string {
    const max = this.tasks.reduce((m, t) => Math.max(m, taskNumber(t.id)), 0);
    return formatTaskId(max + 1);
  }

  create(input: NewTaskInput, now: string): Task {
    const title = truncate(oneLine(input.title), MAX_TITLE);
    if (!input.assignee) {
      throw new TaskQueueError('A task needs an assignee.');
    }
    if (!title) {
      throw new TaskQueueError('A task needs a title.');
    }
    const task: Task = {
      id: this.nextId(),
      assignee: input.assignee,
      title,
      body: input.body ?? '',
      status: input.status ?? 'queued',
      createdBy: input.createdBy ?? USER_ID,
      result: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
      parentId: input.parentId ?? null,
      depth: Math.max(0, input.depth ?? 0),
      attempts: 0,
      steps: 0,
      tokensUsed: 0,
      note: null,
      resultReadAt: null,
    };
    if (input.kind) {
      task.kind = input.kind;
    }
    const refs = parseRefs(input.refs);
    if (refs) {
      task.refs = refs;
    }
    if (input.deliverTo === 'you') {
      task.deliverTo = 'you';
    }
    if (input.deliver && DELIVERABLES.includes(input.deliver)) {
      task.deliver = input.deliver;
    }
    this.tasks.push(task);
    return { ...task };
  }

  /** Tasks waiting for your OK, oldest first. */
  proposed(): Task[] {
    return this.tasks
      .filter((t) => t.status === 'proposed')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || taskNumber(a.id) - taskNumber(b.id));
  }

  /** Your OK: these proposed tasks join the queue. Returns the ones that changed. */
  approve(ids: readonly string[], now: string): Task[] {
    const changed: Task[] = [];
    for (const id of ids) {
      const task = this.get(id);
      if (task && task.status === 'proposed') {
        Object.assign(task, { status: 'queued', updatedAt: now } satisfies Partial<Task>);
        changed.push({ ...task });
      }
    }
    return changed;
  }

  /** Adds email ids to a task that hasn't started yet (a waiting post round picks up more mail). */
  addMailRefs(id: string, mail: readonly string[], title: string, body: string, now: string): Task {
    const task = this.mustGet(id);
    if (task.status !== 'queued' && task.status !== 'proposed') {
      throw new TaskQueueError(`Task ${id} has already started.`);
    }
    task.refs = parseRefs({ ...task.refs, mail: [...(task.refs?.mail ?? []), ...mail] });
    Object.assign(task, { title: truncate(oneLine(title), MAX_TITLE), body, updatedAt: now } satisfies Partial<Task>);
    return { ...task };
  }

  /** The Data Desk ticket logged for work a bear already has (so it isn't shared out again). */
  linkTicket(id: string, ticketId: string, now: string): Task {
    const task = this.mustGet(id);
    task.refs = parseRefs({ ...task.refs, ticket: ticketId });
    task.updatedAt = now;
    return { ...task };
  }

  /** A council bear's check of the answer to a question the owner asked. */
  setCheck(id: string, check: AnswerCheck, now: string): Task {
    const task = this.mustGet(id);
    task.check = { ...check };
    task.updatedAt = now;
    return { ...task };
  }

  /** A file the bear made for the task; one with the same path replaces the earlier one (the bear made it again). */
  addFile(id: string, file: TaskFile, now: string): Task {
    const task = this.mustGet(id);
    task.files = [...(task.files ?? []).filter((f) => f.path.toLowerCase() !== file.path.toLowerCase()), { ...file }].slice(-MAX_FILES);
    task.updatedAt = now;
    return { ...task };
  }

  /** The task's files after they were moved (filed in the client's folder on the owner's OK). */
  setFiles(id: string, files: readonly TaskFile[], now: string): Task {
    const task = this.mustGet(id);
    task.files = files.map((f) => ({ ...f }));
    task.updatedAt = now;
    return { ...task };
  }

  /** The next queued task for a bear: work someone is waiting for first, then the oldest (see queuedFor). */
  nextQueuedFor(assignee: string): Task | undefined {
    return this.queuedFor(assignee)[0];
  }

  /** A bear's queue: work someone is waiting for (from an email or a Data Desk ticket, and the council's reviews of it)
   * first, then the rest; oldest first within each. */
  queuedFor(assignee: string): Task[] {
    const waiting = (t: Task) => ((t.refs?.mail?.length ?? 0) > 0 || !!t.refs?.ticket || t.kind === 'ticket' ? 0 : 1);
    return this.tasks
      .filter((t) => t.assignee === assignee && t.status === 'queued')
      .sort((a, b) => waiting(a) - waiting(b) || a.createdAt.localeCompare(b.createdAt) || taskNumber(a.id) - taskNumber(b.id));
  }

  /** The bear's finished, stopped or waiting tasks, most recently updated first. */
  recentFor(assignee: string, limit: number): Task[] {
    return this.tasks
      .filter((t) => t.assignee === assignee && t.status !== 'queued' && t.status !== 'in_progress' && t.status !== 'proposed')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || taskNumber(b.id) - taskNumber(a.id))
      .slice(0, limit);
  }

  start(id: string, now: string): Task {
    const task = this.mustGet(id);
    if (task.status !== 'queued') {
      throw new TaskQueueError(`Task ${id} is ${task.status}, not queued.`);
    }
    Object.assign(task, {
      status: 'in_progress',
      attempts: task.attempts + 1,
      steps: 0,
      startedAt: now,
      finishedAt: null,
      updatedAt: now,
    } satisfies Partial<Task>);
    return { ...task };
  }

  /** Records a model request against the running attempt. Missing tasks (deleted by hand) are ignored. */
  recordUsage(id: string, steps: number, tokens: number, now: string): Task | undefined {
    const task = this.get(id);
    if (!task) {
      return undefined;
    }
    task.steps = Math.max(task.steps, steps);
    task.tokensUsed += Math.max(0, Math.round(tokens));
    task.updatedAt = now;
    return { ...task };
  }

  finish(id: string, status: FinishStatus, outcome: { result?: string | null; note?: string | null; needs?: string | null }, now: string): Task {
    const task = this.mustGet(id);
    if (status === 'interrupted' && task.status !== 'in_progress') {
      throw new TaskQueueError(`Task ${id} isn't running.`);
    }
    task.status = status;
    if (outcome.result !== undefined) {
      task.result = outcome.result;
    }
    if (status === 'done') {
      task.resultReadAt = null;
      // Finished with a question for the owner (ask_john_paul), or delivered.
      if (outcome.needs?.trim()) {
        task.needs = truncate(outcome.needs.trim(), 1000);
      } else if (task.needs) {
        task.needs = null;
      }
    }
    task.note = outcome.note ?? null;
    task.finishedAt = status === 'waiting' ? null : now;
    task.updatedAt = now;
    return { ...task };
  }

  /** Marks a finished task's result as read, so it leaves your in-tray. Missing tasks are ignored. */
  markRead(id: string, now: string): Task | undefined {
    const task = this.get(id);
    if (!task || task.resultReadAt) {
      return task ? { ...task } : undefined;
    }
    task.resultReadAt = now;
    return { ...task };
  }

  /** Puts a result back in the in-tray (the council has reviewed work that had already been read). */
  markUnread(id: string): Task | undefined {
    const task = this.get(id);
    if (task?.resultReadAt) {
      task.resultReadAt = null;
    }
    return task ? { ...task } : undefined;
  }

  /** Puts a running task back in the queue without counting it as finished (e.g. waiting for Copilot consent). */
  returnToQueue(id: string, note: string, now: string): Task {
    const task = this.mustGet(id);
    if (task.status !== 'in_progress') {
      throw new TaskQueueError(`Task ${id} isn't running.`);
    }
    Object.assign(task, { status: 'queued', note, updatedAt: now } satisfies Partial<Task>);
    return { ...task };
  }

  /** Retry: interrupted, stopped, failed or waiting tasks go back in the queue with a fresh allowance. */
  requeue(id: string, now: string): Task {
    const task = this.mustGet(id);
    if (!RETRYABLE_STATUSES.includes(task.status)) {
      throw new TaskQueueError(`Task ${id} is ${task.status}; only interrupted, stopped, failed or waiting tasks can be retried.`);
    }
    Object.assign(task, { status: 'queued', finishedAt: null, updatedAt: now } satisfies Partial<Task>);
    return { ...task };
  }

  /** Adds your reply to a task that hasn't finished, at the end of its details, for its next attempt (or its first). */
  addReply(id: string, text: string, stamp: string, now: string): Task {
    const task = this.mustGet(id);
    if (!NOTE_STATUSES.includes(task.status)) {
      throw new TaskQueueError(
        task.status === 'in_progress'
          ? `Task ${id} is running. Reply once it finishes, or stop it first.`
          : `Task ${id} is ${task.status}; a reply to it becomes a new task.`,
      );
    }
    const line = replyLine(text, stamp);
    Object.assign(task, { body: task.body.trim() ? `${task.body.trimEnd()}\n\n${line}` : line, updatedAt: now } satisfies Partial<Task>);
    return { ...task };
  }

  /** Cancels a queued task, or drops one waiting for your OK (it is kept, marked stopped). */
  cancel(id: string, note: string, now: string): Task {
    const task = this.mustGet(id);
    if (task.status !== 'queued' && task.status !== 'proposed') {
      throw new TaskQueueError(`Task ${id} is ${task.status}; only queued or proposed tasks can be cancelled.`);
    }
    Object.assign(task, { status: 'stopped', note, finishedAt: now, updatedAt: now } satisfies Partial<Task>);
    return { ...task };
  }

  /**
   * Stops a task that isn't running and isn't over: queued, proposed, waiting or interrupted. Used for the council's
   * own tasks, which go ahead without a review that stalled rather than wait for the owner. Unknown or finished tasks
   * are left alone.
   */
  withdraw(id: string, note: string, now: string): Task | undefined {
    const task = this.get(id);
    if (!task || !['queued', 'proposed', 'waiting', 'interrupted'].includes(task.status)) {
      return undefined;
    }
    Object.assign(task, { status: 'stopped', note, finishedAt: now, updatedAt: now } satisfies Partial<Task>);
    return { ...task };
  }

  /** On start-up: anything still "in_progress" was cut off when VS Code closed. */
  markInterrupted(now: string): Task[] {
    const changed: Task[] = [];
    for (const task of this.tasks) {
      if (task.status === 'in_progress') {
        Object.assign(task, {
          status: 'interrupted',
          note: 'VS Code closed while this task was running.',
          updatedAt: now,
        } satisfies Partial<Task>);
        changed.push({ ...task });
      }
    }
    return changed;
  }

  /** Removes all but the newest `keep` closed tasks (by task number) and returns the removed ones for archiving. */
  prune(keep: number = KEEP_CLOSED_TASKS): Task[] {
    // Always keep at least one so the highest task number survives and ids are never reused.
    const keepCount = Math.max(1, keep);
    const closed = this.tasks
      .filter((t) => CLOSED_STATUSES.includes(t.status))
      .sort((a, b) => taskNumber(b.id) - taskNumber(a.id));
    const archiveIds = new Set(closed.slice(keepCount).map((t) => t.id));
    if (archiveIds.size === 0) {
      return [];
    }
    const archived = this.tasks.filter((t) => archiveIds.has(t.id));
    this.tasks = this.tasks.filter((t) => !archiveIds.has(t.id));
    return archived;
  }

  toJSON(): Task[] {
    return this.tasks.map((t) => ({ ...t }));
  }
}
