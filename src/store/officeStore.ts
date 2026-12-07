import * as fs from 'fs/promises';
import * as path from 'path';
import { LayoutItem, parseLayout, serializeLayout } from '../core/layout';
import { notesTemplate } from '../core/memory';
import { defaultState, normalizeState } from '../core/state';
import { KEEP_CLOSED_TASKS, TaskQueue } from '../core/taskQueue';
import { BearConfig, BearState, BoardKind, BoardMessage, LogEntry, LogType } from '../core/types';
import { errorMessage, isRecord, localDate, Mutex, randomId } from '../core/util';

export const OFFICE_DIR = '.teddy-office';
const LOG_MAX_BYTES = 1024 * 1024;
const LOG_KEEP_LINES = 2000;
const TAIL_BYTES = 256 * 1024;
const BOARD_KINDS: readonly BoardKind[] = ['handoff', 'post', 'done', 'system'];

export type BearFile = 'persona.md' | 'notes.md' | 'state.json' | 'log.jsonl';

export type StoreChange =
  | { kind: 'state'; bearId: string }
  | { kind: 'notes'; bearId: string }
  | { kind: 'log'; bearId: string }
  | { kind: 'persona'; bearId: string }
  | { kind: 'tasks' }
  | { kind: 'board' }
  | { kind: 'layout' }
  | { kind: 'mail' }
  | { kind: 'approvals' }
  | { kind: 'plan' }
  | { kind: 'briefing' }
  | { kind: 'datadesk' }
  | { kind: 'council' }
  | { kind: 'bau' };

/** Phase 2 files (relative to .teddy-office/) and the change each one raises. */
export const OFFICE_FILES = {
  mailIndex: 'mail/index.json',
  approvals: 'approvals.json',
  plan: 'plan.json',
  briefing: 'briefing.jsonl',
  tickets: 'datadesk/tickets.json',
  researchState: 'research/state.json',
  researchRounds: 'research/rounds.json',
  researchFeedback: 'research/feedback.jsonl',
  council: 'council.json',
  planner: 'planner.jsonl',
  /** The BAU register (yours to edit) and what Bearistotle has seen of it. */
  bau: 'bau.json',
  bauState: 'bau/state.json',
  /** Written every half minute while the office runs, so the morning start script knows it's open. */
  heartbeat: 'heartbeat.json',
  /** When the summary email last went, and which of today's times it has been sent for. */
  summary: 'summary.json',
} as const;

const FILE_CHANGES: Record<string, StoreChange> = {
  [OFFICE_FILES.mailIndex]: { kind: 'mail' },
  [OFFICE_FILES.approvals]: { kind: 'approvals' },
  [OFFICE_FILES.plan]: { kind: 'plan' },
  [OFFICE_FILES.briefing]: { kind: 'briefing' },
  [OFFICE_FILES.tickets]: { kind: 'datadesk' },
  [OFFICE_FILES.council]: { kind: 'council' },
  [OFFICE_FILES.bau]: { kind: 'bau' },
};

/** Email, Data Desk, research, BAU checks, trial-report copies and the bears' data work stay out of git: they hold other people's messages, requests and figures. */
const OFFICE_GITIGNORE =
  '# Written by Teddy Office: cached email, Data Desk tickets, research, BAU checks, trial reports and the bears\' query results and workbooks stay on this PC.\nmail/\ndatadesk/\nresearch/\nbau/\ntrials/\ndev/\nwork/\noutputs/\nheartbeat.json\n';
/** Earlier versions of that file, replaced when the office opens (an edited one is left alone). */
const OLD_GITIGNORES = [
  '# Written by Teddy Office: cached email and Data Desk tickets stay on this PC.\nmail/\ndatadesk/\n',
  '# Written by Teddy Office: cached email, Data Desk tickets and trial reports stay on this PC.\nmail/\ndatadesk/\ntrials/\ndev/\n',
  '# Written by Teddy Office: cached email, Data Desk tickets, research and trial reports stay on this PC.\nmail/\ndatadesk/\nresearch/\ntrials/\ndev/\n',
  '# Written by Teddy Office: cached email, Data Desk tickets, research, BAU checks and trial reports stay on this PC.\nmail/\ndatadesk/\nresearch/\nbau/\ntrials/\ndev/\nheartbeat.json\n',
];

export interface StoreLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export type TaskView = Pick<TaskQueue, 'all' | 'get' | 'nextQueuedFor' | 'queuedFor' | 'recentFor'>;

const OFFICE_README = `# Teddy Office

This folder is where the bears in Teddy Office keep their things. It's safe to read and to edit by hand: the office picks up changes straight away.

| File | What it holds |
|---|---|
| \`tasks.json\` | The task queue: id, assignee, title, body, status, createdBy, result and timestamps for each task. To add a task by hand, an \`assignee\` (bear folder name) and a \`title\` are enough; the rest is filled in. |
| \`tasks-archive.jsonl\` | Older finished tasks, moved out of tasks.json to keep it small. |
| \`board.jsonl\` | The message board: handoffs and posts between bears, one JSON object per line. |
| \`office.json\` | Where the movable furniture stands in the pixel office (written by build mode). Delete it to go back to the default office. |
| \`bears/<name>/persona.md\` | The bear's role and instructions (its system prompt). Edit freely. |
| \`bears/<name>/notes.md\` | The bear's long-term memory, read before every task. Compacted automatically when it grows past about 2,000 tokens; the "## Pinned" section is never compacted. |
| \`bears/<name>/state.json\` | Status, current task, last active time and tokens used today. |
| \`bears/<name>/log.jsonl\` | Everything the bear did, one event per line. |

Task statuses: queued, in_progress, done, failed, stopped, interrupted (VS Code closed mid-task) and waiting (hit a limit, or needs you).
`;

/**
 * Reads and writes everything under .teddy-office/. Keeps bear states and the task queue in memory,
 * writes through to disk, and tells listeners about changes, including hand edits picked up by the
 * file watcher (which calls handleFileEvent).
 */
export class OfficeStore {
  readonly root: string;
  private readonly states = new Map<string, BearState>();
  private queue = new TaskQueue();
  private readonly recentWrites = new Map<string, string[]>();
  private readonly tasksLock = new Mutex();
  private readonly fileLocks = new Map<string, Mutex>();
  private readonly listeners = new Set<(change: StoreChange) => void>();

  constructor(
    workspaceRoot: string,
    private readonly logger: StoreLogger,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.root = path.join(workspaceRoot, OFFICE_DIR);
  }

  get tasksPath(): string {
    return path.join(this.root, 'tasks.json');
  }

  get boardPath(): string {
    return path.join(this.root, 'board.jsonl');
  }

  get archivePath(): string {
    return path.join(this.root, 'tasks-archive.jsonl');
  }

  get layoutPath(): string {
    return path.join(this.root, 'office.json');
  }

  /** The saved furniture layout, or null for the default office (no file, or nothing usable in it). */
  async readLayout(): Promise<LayoutItem[] | null> {
    const text = await readText(this.layoutPath);
    if (text === null || !text.trim()) {
      return null;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      this.logger.warn(`office.json isn't valid JSON (${errorMessage(err)}); using the default furniture until it's fixed.`);
      return null;
    }
    const { items, problems } = parseLayout(raw);
    for (const problem of problems) {
      this.logger.warn(problem);
    }
    return items;
  }

  async writeLayout(items: readonly LayoutItem[]): Promise<void> {
    await this.writeTracked(this.layoutPath, serializeLayout(items));
    this.emit({ kind: 'layout' });
  }

  bearDir(id: string): string {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
      throw new Error(`"${id}" isn't a valid bear folder name.`);
    }
    return path.join(this.root, 'bears', id);
  }

  bearFile(id: string, file: BearFile): string {
    return path.join(this.bearDir(id), file);
  }

  onChange(listener: (change: StoreChange) => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  private emit(change: StoreChange): void {
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch (err) {
        this.logger.error(`Change listener failed: ${errorMessage(err)}`);
      }
    }
  }

  private iso(): string {
    return this.clock().toISOString();
  }

  private today(): string {
    return localDate(this.clock());
  }

  /** Creates the folder layout and any missing files. Existing files are never overwritten. */
  async ensureLayout(bears: readonly BearConfig[], personaFor: (bear: BearConfig) => string): Promise<void> {
    await fs.mkdir(path.join(this.root, 'bears'), { recursive: true });
    await writeIfMissing(path.join(this.root, 'README.md'), OFFICE_README);
    const gitignore = path.join(this.root, '.gitignore');
    const ignored = await readText(gitignore);
    if (ignored === null || OLD_GITIGNORES.includes(ignored.replace(/\r\n/g, '\n'))) {
      await fs.writeFile(gitignore, OFFICE_GITIGNORE, 'utf8');
    }
    await writeIfMissing(this.tasksPath, '[]\n');
    await writeIfMissing(this.boardPath, '');
    for (const bear of bears) {
      await fs.mkdir(this.bearDir(bear.id), { recursive: true });
      await writeIfMissing(this.bearFile(bear.id, 'persona.md'), personaFor(bear));
      await writeIfMissing(this.bearFile(bear.id, 'notes.md'), notesTemplate(bear.name));
      await writeIfMissing(this.bearFile(bear.id, 'log.jsonl'), '');
      await writeIfMissing(
        this.bearFile(bear.id, 'state.json'),
        JSON.stringify(defaultState(this.iso(), this.today()), null, 2) + '\n',
      );
    }
  }

  /** Loads state for these bears (forgetting any others) and the task queue. Returns problems found in tasks.json. */
  async load(bearIds: readonly string[]): Promise<string[]> {
    for (const id of [...this.states.keys()]) {
      if (!bearIds.includes(id)) {
        this.states.delete(id);
      }
    }
    for (const id of bearIds) {
      this.states.set(id, await this.readStateFile(id));
    }
    return this.tasksLock.run(() => this.reloadTasks('load'));
  }

  private async readStateFile(id: string): Promise<BearState> {
    const text = await readText(this.bearFile(id, 'state.json'));
    let raw: unknown;
    if (text !== null) {
      try {
        raw = JSON.parse(text);
      } catch {
        this.logger.warn(`bears/${id}/state.json isn't valid JSON; using defaults.`);
      }
    }
    return normalizeState(raw, this.iso(), this.today());
  }

  // ---- bear state ---------------------------------------------------------------------------

  getState(id: string): BearState {
    return this.states.get(id) ?? defaultState(this.iso(), this.today());
  }

  allStates(): BearState[] {
    return [...this.states.values()];
  }

  async patchState(id: string, patch: Partial<BearState>): Promise<BearState> {
    const next: BearState = { ...this.getState(id), ...patch };
    this.states.set(id, next);
    await this.writeTracked(this.bearFile(id, 'state.json'), JSON.stringify(next, null, 2) + '\n');
    this.emit({ kind: 'state', bearId: id });
    return next;
  }

  /** Adds to the bear's tokens for today, starting a fresh count on a new day. */
  async addTokens(id: string, tokens: number): Promise<BearState> {
    const today = this.today();
    const state = this.getState(id);
    const base = state.tokensDate === today ? state.tokensUsedToday : 0;
    return this.patchState(id, { tokensUsedToday: base + Math.max(0, Math.round(tokens)), tokensDate: today });
  }

  // ---- tasks --------------------------------------------------------------------------------

  /** Read-only view of the queue. Change tasks only through mutateTasks(). */
  get tasks(): TaskView {
    return this.queue;
  }

  /** Runs fn against the latest queue (picking up hand edits first), then saves. Calls are serialised. */
  async mutateTasks<T>(fn: (queue: TaskQueue) => T): Promise<T> {
    return this.tasksLock.run(async () => {
      await this.reloadTasks('mutate');
      const result = fn(this.queue);
      const archived = this.queue.prune(KEEP_CLOSED_TASKS);
      if (archived.length > 0) {
        await fs.appendFile(this.archivePath, archived.map((t) => JSON.stringify(t)).join('\n') + '\n', 'utf8');
        this.logger.info(`Moved ${archived.length} old task(s) to tasks-archive.jsonl.`);
      }
      await this.writeTasks();
      this.emit({ kind: 'tasks' });
      return result;
    });
  }

  private async writeTasks(): Promise<void> {
    await this.writeTracked(this.tasksPath, JSON.stringify(this.queue.toJSON(), null, 2) + '\n');
  }

  /**
   * Re-reads tasks.json when it differs from what we last wrote (a hand edit).
   * From the watcher, invalid JSON is reported and ignored: you may be half way through an edit.
   * Before a write, invalid JSON is copied aside first, because the write replaces it.
   */
  private async reloadTasks(reason: 'load' | 'watch' | 'mutate'): Promise<string[]> {
    const text = await readText(this.tasksPath);
    if (text === null) {
      if (this.queue.all().length > 0) {
        this.logger.warn('tasks.json was deleted; starting an empty queue.');
      }
      this.queue = new TaskQueue();
      if (reason === 'watch') {
        this.emit({ kind: 'tasks' });
      }
      return [];
    }
    if (this.isOwnWrite(this.tasksPath, text)) {
      return [];
    }
    let raw: unknown;
    try {
      raw = text.trim() ? JSON.parse(text) : [];
    } catch (err) {
      const problem = `tasks.json isn't valid JSON (${errorMessage(err)}).`;
      if (reason === 'watch') {
        this.logger.warn(`${problem} Ignoring the change until it's fixed.`);
        return [problem];
      }
      const backup = `${this.tasksPath}.bad-${this.iso().replace(/[:.]/g, '-')}`;
      await fs.copyFile(this.tasksPath, backup);
      this.logger.warn(`${problem} Saved a copy as ${path.basename(backup)} and carried on with the last good queue.`);
      return [`${problem} A copy was saved as ${path.basename(backup)}.`];
    }
    const parsed = TaskQueue.parse(raw, this.iso());
    this.queue = parsed.queue;
    for (const problem of parsed.problems) {
      this.logger.warn(problem);
    }
    if (reason !== 'mutate') {
      if (parsed.repaired) {
        await this.writeTasks();
      }
      this.emit({ kind: 'tasks' });
    }
    return parsed.problems;
  }

  // ---- notes and persona --------------------------------------------------------------------

  async readNotes(id: string): Promise<string> {
    return (await readText(this.bearFile(id, 'notes.md'))) ?? '';
  }

  async writeNotes(id: string, text: string): Promise<void> {
    await this.writeTracked(this.bearFile(id, 'notes.md'), text.endsWith('\n') ? text : `${text}\n`);
    this.emit({ kind: 'notes', bearId: id });
  }

  async resetNotes(id: string, name: string): Promise<void> {
    await this.writeNotes(id, notesTemplate(name));
  }

  async readPersona(id: string): Promise<string> {
    return (await readText(this.bearFile(id, 'persona.md'))) ?? '';
  }

  async writePersona(id: string, text: string): Promise<void> {
    await this.writeTracked(this.bearFile(id, 'persona.md'), text);
  }

  // ---- log and board ------------------------------------------------------------------------

  async appendLog(id: string, entry: { type: LogType; text: string; taskId?: string | null; tokens?: number }): Promise<void> {
    const file = this.bearFile(id, 'log.jsonl');
    const line = JSON.stringify({ ts: this.iso(), ...entry }) + '\n';
    await this.lockFor(file).run(async () => {
      await fs.appendFile(file, line, 'utf8');
      await trimIfLarge(file);
    });
    this.emit({ kind: 'log', bearId: id });
  }

  async readLog(id: string, limit: number): Promise<LogEntry[]> {
    const rows = await readJsonlTail(this.bearFile(id, 'log.jsonl'), limit);
    return rows.filter(
      (r): r is LogEntry => isRecord(r) && typeof r.ts === 'string' && typeof r.type === 'string' && typeof r.text === 'string',
    );
  }

  async appendBoard(message: Omit<BoardMessage, 'id' | 'ts'>): Promise<BoardMessage> {
    const full: BoardMessage = { id: randomId(), ts: this.iso(), ...message };
    await this.lockFor(this.boardPath).run(async () => {
      await fs.appendFile(this.boardPath, JSON.stringify(full) + '\n', 'utf8');
      await trimIfLarge(this.boardPath);
    });
    this.emit({ kind: 'board' });
    return full;
  }

  /** The latest board messages, oldest first. Malformed lines (hand edits) are skipped. */
  async readBoard(limit: number): Promise<BoardMessage[]> {
    const rows = await readJsonlTail(this.boardPath, limit);
    const out: BoardMessage[] = [];
    rows.forEach((r, i) => {
      if (!isRecord(r) || typeof r.from !== 'string' || typeof r.text !== 'string') {
        return;
      }
      out.push({
        id: typeof r.id === 'string' ? r.id : `line-${i}`,
        ts: typeof r.ts === 'string' ? r.ts : '',
        from: r.from,
        to: typeof r.to === 'string' ? r.to : null,
        text: r.text,
        kind: BOARD_KINDS.includes(r.kind as BoardKind) ? (r.kind as BoardKind) : 'post',
        taskId: typeof r.taskId === 'string' ? r.taskId : null,
      });
    });
    return out;
  }

  // ---- phase 2 files: mail, approvals, the plan, the briefing, Data Desk tickets ----------------------------

  private officePath(rel: string): string {
    const abs = path.join(this.root, rel);
    if (!isInsideDir(this.root, abs)) {
      throw new Error(`"${rel}" isn't inside .teddy-office/.`);
    }
    return abs;
  }

  /** Parsed JSON from a file under .teddy-office/, or null when it's missing or (with a warning) invalid. */
  async readJson(rel: string): Promise<unknown | null> {
    const text = await readText(this.officePath(rel));
    if (text === null || !text.trim()) {
      return null;
    }
    try {
      return JSON.parse(text);
    } catch (err) {
      this.logger.warn(`${rel} isn't valid JSON (${errorMessage(err)}); ignoring it until it's fixed.`);
      return null;
    }
  }

  /** Writes JSON atomically, creating folders. No change event: the services refresh the view themselves, and hand edits come through the watcher. */
  async writeJson(rel: string, data: unknown): Promise<void> {
    const file = this.officePath(rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await this.writeTracked(file, JSON.stringify(data, null, 2) + '\n');
  }

  async appendJsonl(rel: string, entry: unknown): Promise<void> {
    const file = this.officePath(rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await this.lockFor(file).run(() => fs.appendFile(file, JSON.stringify(entry) + '\n', 'utf8'));
  }

  /** The last `limit` parsed lines of a .jsonl file (bad lines are skipped). */
  async readJsonl(rel: string, limit = 500): Promise<unknown[]> {
    const text = await readText(this.officePath(rel));
    if (!text) {
      return [];
    }
    const out: unknown[] = [];
    for (const line of text.split('\n').slice(-limit)) {
      if (line.trim()) {
        try {
          out.push(JSON.parse(line));
        } catch {
          // a half-written or hand-broken line: skip it
        }
      }
    }
    return out;
  }

  async removeFile(rel: string): Promise<void> {
    await fs.rm(this.officePath(rel), { force: true });
  }

  /** Serialises read-modify-write on one file (the mail index, approvals). */
  async withFileLock<T>(rel: string, fn: () => Promise<T>): Promise<T> {
    return this.lockFor(this.officePath(rel) + '#rmw').run(fn);
  }

  // ---- file watcher -------------------------------------------------------------------------

  /** Called for every change the file watcher sees under .teddy-office/. Our own writes are ignored. */
  async handleFileEvent(absPath: string): Promise<void> {
    const rel = path.relative(this.root, absPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes('.tmp-')) {
      return;
    }
    const known = FILE_CHANGES[rel.split(path.sep).join('/')];
    if (known) {
      const text = await readText(absPath);
      if (text === null || !this.isOwnWrite(absPath, text)) {
        this.emit(known);
      }
      return;
    }
    const parts = rel.split(path.sep);
    if (parts.length === 1) {
      if (parts[0] === 'tasks.json') {
        await this.tasksLock.run(() => this.reloadTasks('watch'));
      } else if (parts[0] === 'board.jsonl') {
        this.emit({ kind: 'board' });
      } else if (parts[0] === 'office.json') {
        const text = await readText(this.layoutPath);
        if (text === null || !this.isOwnWrite(this.layoutPath, text)) {
          this.emit({ kind: 'layout' });
        }
      }
      return;
    }
    if (parts.length !== 3 || parts[0] !== 'bears' || !this.states.has(parts[1])) {
      return;
    }
    const [, id, file] = parts;
    switch (file) {
      case 'state.json':
        await this.reloadStateFromDisk(id);
        break;
      case 'notes.md':
        this.emit({ kind: 'notes', bearId: id });
        break;
      case 'log.jsonl':
        this.emit({ kind: 'log', bearId: id });
        break;
      case 'persona.md':
        this.emit({ kind: 'persona', bearId: id });
        break;
    }
  }

  private async reloadStateFromDisk(id: string): Promise<void> {
    const file = this.bearFile(id, 'state.json');
    const text = await readText(file);
    if (text === null || this.isOwnWrite(file, text)) {
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      this.logger.warn(`bears/${id}/state.json isn't valid JSON; ignoring the edit until it's fixed.`);
      return;
    }
    this.states.set(id, normalizeState(raw, this.iso(), this.today()));
    this.emit({ kind: 'state', bearId: id });
  }

  // ---- write helpers ------------------------------------------------------------------------

  private lockFor(file: string): Mutex {
    let lock = this.fileLocks.get(file);
    if (!lock) {
      lock = new Mutex();
      this.fileLocks.set(file, lock);
    }
    return lock;
  }

  private async writeTracked(file: string, content: string): Promise<void> {
    const recent = this.recentWrites.get(file) ?? [];
    recent.push(content);
    if (recent.length > 8) {
      recent.shift();
    }
    this.recentWrites.set(file, recent);
    await this.lockFor(file).run(() => writeFileAtomic(file, content));
  }

  /** True when the content on disk is something we wrote recently (the watcher reporting our own write). */
  private isOwnWrite(file: string, content: string): boolean {
    return this.recentWrites.get(file)?.includes(content) ?? false;
  }
}

function isNodeError(err: unknown, code: string): boolean {
  return isRecord(err) && err.code === code;
}

function isInsideDir(dir: string, candidate: string): boolean {
  const rel = path.relative(dir, candidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function readText(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (err) {
    if (isNodeError(err, 'ENOENT')) {
      return null;
    }
    throw err;
  }
}

async function writeIfMissing(file: string, content: string): Promise<void> {
  try {
    await fs.writeFile(file, content, { encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    if (!isNodeError(err, 'EEXIST')) {
      throw err;
    }
  }
}

/** Write to a temp file and rename over the target, so readers never see half a file. */
async function writeFileAtomic(file: string, content: string): Promise<void> {
  const tmp = `${file}.tmp-${process.pid}-${randomId(3)}`;
  await fs.writeFile(tmp, content, 'utf8');
  try {
    await fs.rename(tmp, file);
  } catch {
    // Windows can refuse to replace a file another process has open; fall back to a plain write.
    await fs.writeFile(file, content, 'utf8');
    await fs.rm(tmp, { force: true });
  }
}

async function trimIfLarge(file: string): Promise<void> {
  const { size } = await fs.stat(file);
  if (size <= LOG_MAX_BYTES) {
    return;
  }
  const lines = (await fs.readFile(file, 'utf8')).split('\n').filter((l) => l.trim() !== '');
  await writeFileAtomic(file, lines.slice(-LOG_KEEP_LINES).join('\n') + '\n');
}

/** Parses the last `limit` JSON lines of a .jsonl file, reading at most the final 256 KB. */
async function readJsonlTail(file: string, limit: number): Promise<unknown[]> {
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(file, 'r');
  } catch (err) {
    if (isNodeError(err, 'ENOENT')) {
      return [];
    }
    throw err;
  }
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    let lines = buffer.toString('utf8').split('\n');
    if (start > 0) {
      lines = lines.slice(1);
    }
    const out: unknown[] = [];
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      const line = lines[i].trim();
      if (!line) {
        continue;
      }
      try {
        out.unshift(JSON.parse(line));
      } catch {
        // Skip lines that aren't JSON (half-written or hand-edited).
      }
    }
    return out;
  } finally {
    await handle.close();
  }
}
