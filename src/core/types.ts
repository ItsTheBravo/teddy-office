// Shared data shapes. Everything here is persisted as JSON under .teddy-office/, so keep it plain data.

export const BEAR_STATUSES = ['idle', 'thinking', 'working', 'waiting', 'error', 'sleeping'] as const;
export type BearStatus = (typeof BEAR_STATUSES)[number];

export const TASK_STATUSES = ['proposed', 'queued', 'in_progress', 'done', 'failed', 'stopped', 'interrupted', 'waiting'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Special kinds of task: Pito's post round, work on a Data Desk ticket, Beartholemew's research round, the council's
 * reviews and revisions, Bearistotle's BAU rounds, a question the owner asks (ask), a reply draft he asked for (draft)
 * and a council bear's check of an answer (check). Ordinary tasks (jobs) have none. */
export const TASK_KINDS = ['mail', 'ticket', 'research', 'review', 'revision', 'bau', 'ask', 'draft', 'check'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/** Bearistotle's rounds: the morning BAU round, Friday's improvements, and the monthly look for new routine work. */
export const BAU_ROUNDS = ['morning', 'improve', 'discover'] as const;
export type BauRound = (typeof BAU_ROUNDS)[number];

/** What a task came from: emails (M-0042), a Data Desk ticket (DD-0042), the council's case (C-0001), a BAU round,
 * or the answer a check is for (T-0042). A reply draft the owner OK'd with files carries them (attach). */
export interface TaskRefs {
  mail?: string[];
  ticket?: string | null;
  council?: string | null;
  bau?: BauRound | null;
  checks?: string | null;
  attach?: string[] | null;
}

/** A file a bear made for a task: in the office's own folder until the owner OKs it, then in the client's folder. */
export interface TaskFile {
  path: string;
  name: string;
  /** The client folder it goes to on his OK. */
  client: string;
  sheets: { name: string; rows: number }[];
  at: string;
  /** When it was filed in the client's folder (path is then the new one). */
  filedAt?: string | null;
}

/** A council bear's check of an answer, after the owner has it: fine, or what looks wrong. */
export interface AnswerCheck {
  by: string;
  ok: boolean;
  note: string;
  at: string;
}

export const ACCESSORIES = [
  'none',
  'glasses',
  'roundGlasses',
  'bow',
  'bowtie',
  'headset',
  'headphones',
  'scarf',
  'mortarboard',
  'wig',
  'monocle',
  'quill',
  'clipboard',
  'chess',
] as const;
export type Accessory = (typeof ACCESSORIES)[number];

/** Where a bear works in the pixel office: an open-plan desk, the PA desk, the research corner or the council room. */
export const BEAR_HOMES = ['desk', 'pa', 'research', 'council'] as const;
export type BearHome = (typeof BEAR_HOMES)[number];

/** Why a bear is holding in "waiting". Lets the office release it automatically when the cause clears. */
export const WAIT_REASONS = ['limit', 'budget', 'consent', 'no_model', 'blocked', 'interrupted', 'offline'] as const;
export type WaitReason = (typeof WAIT_REASONS)[number];

/** Who created a task when it wasn't a bear. */
export const USER_ID = 'you';

/** The result goes to you (your in-tray): tasks you gave, and work a bear found for you (in your email, say). */
export function resultIsYours(task: { createdBy: string; deliverTo?: 'you' | null }): boolean {
  return task.createdBy === USER_ID || task.deliverTo === 'you';
}

export interface BearConfig {
  /** Folder name under .teddy-office/bears/, derived from the name. */
  id: string;
  name: string;
  role: string;
  /** Copilot model ids or families, in order of preference ("gpt-6-astra, claude-opus-5.5"); empty = office default. */
  model: string;
  fur: string;
  accessory: Accessory;
  home: BearHome;
  /** Stays in the office outside working hours (the night shift). */
  nightShift: boolean;
  /** Sash colour (council bears), or null. */
  sash: string | null;
}

export interface BearState {
  status: BearStatus;
  statusText: string;
  currentTask: string | null;
  lastActive: string;
  tokensUsedToday: number;
  /** Local date (YYYY-MM-DD) that tokensUsedToday belongs to. */
  tokensDate: string;
  waitReason: WaitReason | null;
}

export interface Task {
  id: string;
  assignee: string;
  title: string;
  body: string;
  status: TaskStatus;
  /** "you" or a bear id. */
  createdBy: string;
  result: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** The task this one was handed off from. */
  parentId: string | null;
  /** How many handoffs deep this task is (0 = created by you). */
  depth: number;
  attempts: number;
  /** Model requests used by the latest attempt. */
  steps: number;
  /** Tokens used across all attempts (estimated). */
  tokensUsed: number;
  /** Why the task stopped, failed or is waiting. */
  note: string | null;
  /** When you opened the result; null while it's still new in your in-tray. */
  resultReadAt: string | null;
  /** Pito's post round ("mail"), Data Desk work ("ticket"), a research round, or the council's work ("review", and
   * "revision" of a message or idea); absent for ordinary tasks. */
  kind?: TaskKind | null;
  /** The emails or ticket the task came from. */
  refs?: TaskRefs | null;
  /** "you": the result is yours (your in-tray) even though a bear created the task, e.g. work Pito found in your email. */
  deliverTo?: 'you' | null;
  /** For a question you asked: a council bear's check of the answer, once it's done. */
  check?: AnswerCheck | null;
  /** Files the bear made for it (workbooks). */
  files?: TaskFile[] | null;
  /** What it must hand back: "workbook" when the requester needs an Excel file; absent for a written answer. */
  deliver?: Deliverable | null;
  /** The bear couldn't deliver without the owner: its question to him (the result says what it has so far). */
  needs?: string | null;
}

export const DELIVERABLES = ['workbook'] as const;
export type Deliverable = (typeof DELIVERABLES)[number];

export type BoardKind = 'handoff' | 'post' | 'done' | 'system';

export interface BoardMessage {
  id: string;
  ts: string;
  /** Bear id, or "you". */
  from: string;
  /** Bear id, "you", or null for everyone. */
  to: string | null;
  text: string;
  kind: BoardKind;
  taskId: string | null;
}

export type LogType =
  | 'task_start'
  | 'task_end'
  | 'status'
  | 'model'
  | 'tool'
  | 'notes'
  | 'handoff'
  | 'board'
  | 'error'
  | 'system';

export interface LogEntry {
  ts: string;
  type: LogType;
  text: string;
  taskId?: string | null;
  tokens?: number;
}

export interface Limits {
  maxSteps: number;
  maxTaskTokens: number;
  dailyBudget: number;
  maxHandoffDepth: number;
}

export const DEFAULT_LIMITS: Limits = {
  maxSteps: 8,
  // 20,000 in the build brief; raised to 100,000 by the owner on 6 Nov 2026, when a task stopped at 20,000.
  maxTaskTokens: 100_000,
  // 1,000,000 from 6 Nov 2026; 2,000,000 from 7 Nov 2026 with the council on the strongest models; none (0) from
  // 12 Nov 2026, when the bears had real data work to do (the owner). Each task keeps its own allowance.
  dailyBudget: 0,
  maxHandoffDepth: 3,
};
