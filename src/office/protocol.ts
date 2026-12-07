// Messages between the extension and the office webview. media/office.js mirrors these shapes.
import { LayoutItem } from '../core/layout';
import { Accessory, BearHome, BearStatus, BoardKind, LogType, TaskStatus } from '../core/types';
import { WorkView } from '../core/work';

export type { LayoutItem, WorkView };

export interface BearView {
  id: string;
  name: string;
  role: string;
  /** The model the bear uses: its name once the list of models is in (e.g. "Claude Sonnet 5.5"), else the setting. */
  model: string;
  /** "claude-sonnet-5.5 isn't available" when another model stands in; "automatic" when none is set. */
  modelNote: string | null;
  fur: string;
  accessory: Accessory;
  home: BearHome;
  nightShift: boolean;
  sash: string | null;
  status: BearStatus;
  statusText: string;
  currentTask: { id: string; title: string } | null;
  queued: number;
  tokensToday: number;
  /** Progress of the running attempt, if any. */
  run: { steps: number; maxSteps: number; tokens: number; maxTokens: number } | null;
  /** waiting or error: needs you before it picks up more work. */
  held: boolean;
  /** The task it's waiting on, when Continue or Retry would start it again. */
  heldTask: { id: string; title: string; status: TaskStatus } | null;
}

export interface TaskItemView {
  id: string;
  title: string;
  body: string;
  status: TaskStatus;
  createdBy: string;
  result: string | null;
  resultTruncated: boolean;
  note: string | null;
  steps: number;
  tokensUsed: number;
  updatedAt: string;
  canRetry: boolean;
  canCancel: boolean;
  /** You can reply: on a task that hasn't finished (it carries on with your reply) or a done one (a follow-up). */
  canReply: boolean;
}

export interface DetailView {
  bearId: string;
  notes: string;
  notesTokens: number;
  log: { ts: string; type: LogType; text: string; tokens: number | null }[];
  current: TaskItemView | null;
  queued: TaskItemView[];
  recent: TaskItemView[];
}

export interface PartyView {
  id: string;
  name: string;
  fur: string | null;
}

export interface BoardItemView {
  id: string;
  ts: string;
  from: PartyView;
  to: PartyView | null;
  text: string;
  kind: BoardKind;
  taskId: string | null;
}

export interface UsageView {
  used: number;
  budget: number;
  date: string;
}

export interface HoursView {
  /** 0 = Sunday ... 6 = Saturday. */
  days: number[];
  /** Minutes after midnight. */
  start: number;
  end: number;
}

export interface OfficeView {
  paused: boolean;
  demo: boolean;
  hasWorkspace: boolean;
  notice: string | null;
  hours: HoursView;
  sound: boolean;
  /** Colours of the HD-2D look; with HD off the office is always pastel. */
  palette: 'rich' | 'pastel';
  /** The camera's short cinematic moves. */
  cinematic: boolean;
}

/** Pito's post box: whether email is on, when he last looked, and how today has gone. */
export interface MailView {
  enabled: boolean;
  checking: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
  /** New emails since midnight. */
  today: number;
  tidy: boolean;
}

export interface ScreenTicketView {
  ticketId: string;
  title: string;
  status: string;
  priority: string;
  neededBy: string;
  requester: string;
  /** The bear working on it, if it's been shared out. */
  bear: string | null;
}

/** The meeting-room screen: your Data Desk tickets. */
export interface DataDeskView {
  enabled: boolean;
  /** "test" while the Data Desk is in test mode. */
  mode: string;
  checking: boolean;
  checkedAt: string | null;
  lastError: string | null;
  tickets: ScreenTicketView[];
}

export interface PlanItemView {
  taskId: string;
  bearId: string;
  bearName: string;
  title: string;
  source: 'email' | 'datadesk' | 'bear' | 'you' | 'carryover';
  status: TaskStatus;
}

export interface PlanView {
  date: string;
  /** waiting: needs your OK. ok: OK'd today. none: no plan for today (a weekend, or before your hours). */
  status: 'waiting' | 'ok' | 'none';
  items: PlanItemView[];
  briefing: { ts: string; text: string; emailId: string | null }[];
}

/** Something in your in-tray: a result, a task that needs you, the day's plan, or a Data Desk action to OK. */
export interface InTrayItem {
  /** Unique: task:T-0001, approval:A-0001 or plan:2026-11-06. */
  key: string;
  kind: 'result' | 'needsYou' | 'plan' | 'approval' | 'notice';
  title: string;
  bearId: string | null;
  bearName: string;
  note: string | null;
  updatedAt: string;
  taskId?: string;
  status?: TaskStatus;
  /** The council reviewed it first: its verdict, in a line, and the case to open. */
  council?: { caseId: string; verdict: string; summary: string; rounds: number };
  /** A question the owner asked (ask), a job, or another kind of task. */
  taskKind?: string | null;
  /** For an answer: a council bear's check of it, once done (by is the bear's name). */
  check?: { by: string; ok: boolean; note: string } | null;
  /** Files the bear made (workbooks): open them; on the owner's OK they go to the client's folder. */
  files?: { name: string; path: string; client: string; rows: number; filed: boolean }[];
  /** The email the work came from, if any: filing the files also drafts the reply to it. */
  email?: string | null;
  /** The reply to that email, with the files attached: being drafted, or in his Outlook Drafts (never sent). */
  drafted?: 'drafting' | 'done';
  /** A bear's question to the owner (ask_john_paul): his Reply is the answer, and the bear carries on. */
  question?: string | null;
  approval?: {
    id: string;
    kind: string;
    text: string;
    status: string;
    error: string | null;
    mode: string | null;
    icon?: string;
    /** The button that carries it out ("OK and send", "Give it to Barnaby") and the one that drops it. */
    okLabel?: string;
    noLabel?: string;
  };
  plan?: PlanView;
}

export type OfficeEventKind = 'taskStarted' | 'taskEnded' | 'handoff' | 'post' | 'mailCheck' | 'mailBack' | 'standup' | 'planReady' | 'planOk';

/** Something that happened, so the bears can act it out (walk a handoff over, fetch the post, gather for a stand-up). */
export interface OfficeEvent {
  kind: OfficeEventKind;
  bearId: string;
  otherId?: string | null;
  taskId?: string | null;
  title?: string;
  outcome?: 'done' | 'limit' | 'stopped' | 'waiting' | 'failed';
  createdBy?: string;
  /** mailBack: how many new emails. */
  count?: number;
  /** mailBack: the post box couldn't be read. */
  error?: boolean;
  /** standup: at the Data Desk screen (new tickets) or around the meeting table (the morning plan). */
  where?: 'screen' | 'meeting';
  /** taskEnded: what the bear says when it's done (instead of the usual line). */
  note?: string;
}

export type ToWebview =
  | {
      type: 'snapshot';
      bears: BearView[];
      board: BoardItemView[];
      usage: UsageView;
      office: OfficeView;
      layout: LayoutItem[] | null;
      inTray: InTrayItem[];
      mail: MailView;
      dataDesk: DataDeskView;
    }
  | { type: 'bears'; bears: BearView[] }
  | { type: 'board'; board: BoardItemView[] }
  | { type: 'usage'; usage: UsageView }
  | { type: 'office'; office: OfficeView }
  | { type: 'detail'; detail: DetailView }
  | { type: 'sent'; bearId: string; taskId: string; replyTo?: string; followUp?: boolean; continued?: boolean }
  | { type: 'layout'; layout: LayoutItem[] | null }
  | { type: 'inTray'; items: InTrayItem[] }
  | { type: 'mail'; mail: MailView }
  | { type: 'dataDesk'; dataDesk: DataDeskView }
  | { type: 'work'; work: WorkView }
  /** Open an overlay (from a command such as Show the Work Board). */
  | { type: 'show'; overlay: 'work' | 'tray' | 'board' }
  | { type: 'event'; event: OfficeEvent };

export const WEBVIEW_COMMANDS = ['newTask', 'stopAll', 'resume', 'addBear', 'toggleDemo', 'exportAgents', 'showLog', 'checkMail', 'checkDataDesk', 'resortMail', 'sortInbox', 'researchNow', 'bauCheck', 'bauMorning', 'bauExport', 'bauOpen'] as const;
export type WebviewCommand = (typeof WEBVIEW_COMMANDS)[number];
