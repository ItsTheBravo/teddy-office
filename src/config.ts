import * as vscode from 'vscode';
import { parseHours, WorkingHours } from './core/hours';
import { parsePileFolders, PileFolders } from './core/piles';
import { NewWorkMode } from './core/plan';
import { normalizeRoster, RosterResult } from './core/roster';
import { parseSummaryTimes } from './core/summary';
import { DEFAULT_LIMITS, Limits } from './core/types';

export { parseHours };
export type { NewWorkMode, WorkingHours };

export type ToolMode = 'auto' | 'native' | 'json';

/** The HD-2D look's colours: warm and deeper after Dragon Quest's HD-2D remakes, or the original pastels. */
export type Palette = 'rich' | 'pastel';

export interface MailSettings {
  enabled: boolean;
  checkEveryMinutes: number;
  firstLookbackHours: number;
  maxPerRound: number;
  attachmentText: boolean;
  tidy: boolean;
  /** Where each pile of sorted email goes (needs tidy); "" leaves that pile in the Inbox. */
  sortFolders: PileFolders;
  keepDays: number;
  maxStepsPerRound: number;
  maxTokensPerRound: number;
}

export interface DataDeskSettings {
  enabled: boolean;
  folder: string;
  checkEveryMinutes: number;
  /** Ticket proposals are logged by themselves once the council has checked them (only while the Data Desk is in test mode). */
  autoLog: boolean;
  /** Bears may propose messages to a ticket's requester (for the owner's OK). Off: requesters see nothing from the office. */
  requesterMessages: boolean;
}

export interface ResearchSettings {
  enabled: boolean;
  everyMinutes: number;
  workingHoursOnly: boolean;
  maxPerDay: number;
  maxStepsPerRound: number;
  maxTokensPerRound: number;
  extraFeeds: string[];
}

export type CouncilScope = 'work' | 'messages' | 'ideas' | 'answers';

export interface CouncilSettings {
  enabled: boolean;
  review: CouncilScope[];
  maxRounds: number;
  adjudicator: string;
  /** The council bear who checks answers to the owner's questions after he has them. */
  answerChecker: string;
  maxStepsPerReview: number;
  maxTokensPerReview: number;
  /** Minutes a review or verdict may run before the council goes ahead without it (0: no limit). */
  reviewMinutes: number;
  /** A HOLD where nobody found anything unfixable: back to the bear to fix (revise), or to the in-tray (inTray). */
  fixableHold: 'revise' | 'inTray';
}

export interface PlannerSettings {
  enabled: boolean;
  plan: string;
  bucket: string;
}

export interface BauSettings {
  enabled: boolean;
  /** The bear who looks after the routine work (name or id). */
  bear: string;
  /** Minutes after midnight for the morning round (working days). */
  morningAt: number;
  checkEveryMinutes: number;
  improvementsPerWeek: number;
  /** 1 Monday … 5 Friday. */
  improvementDay: number;
  improvementAt: number;
  /** Save the routine emails as drafts in Outlook when they're due (never sent). */
  drafts: boolean;
  /** Offer to run a scheduled task again when it failed or didn't run (you OK it). */
  reruns: boolean;
  /** The monthly look through email, calendar and files for routine work that isn't in the register. */
  discoverMonthly: boolean;
  /** Where the register workbook goes ("" = Documents\Teddy Office). */
  exportFolder: string;
  maxStepsPerRound: number;
  maxTokensPerRound: number;
}

export interface Settings {
  limits: Limits;
  /** Tokens for a task that came from email or the Data Desk (it reads emails and attachments). */
  emailTaskTokens: number;
  defaultModel: string;
  toolMode: ToolMode;
  resumeOnStartup: boolean;
  sleepAfterMinutes: number;
  compactAtTokens: number;
  hours: WorkingHours;
  sound: boolean;
  /** Colours of the HD-2D look (with HD off the office is always pastel). */
  palette: Palette;
  /** The camera's short cinematic moves (finished work to the in-tray). */
  cinematicCamera: boolean;
  python: string[];
  mail: MailSettings;
  dataDesk: DataDeskSettings;
  plan: { enabled: boolean; newWork: NewWorkMode };
  research: ResearchSettings;
  council: CouncilSettings;
  planner: PlannerSettings;
  bau: BauSettings;
  /** The summary email to the owner (only) at set times on working days. */
  summary: { enabled: boolean; times: string[] };
  /** Folders outside the workspace the bears may read (never change): SOPs and data. */
  readFolders: string[];
  /** The bears' data: the owner's published Power BI models, read-only, through his KPI tools' silent sign-in. */
  data: DataSettings;
  /** Where the files the bears make go once the owner OKs them. */
  outputs: OutputSettings;
}

export interface DataSettings {
  /** The folder with the KPI tools' auth.py (an MSAL cache); empty: no model queries. */
  signInFolder: string;
  /** Workspace name prefixes the bears may query (read-only). */
  workspaces: string[];
}

export interface OutputSettings {
  /** The folder with a folder per client (the team site's General); empty: files stay in the office. */
  adHocRoot: string;
  /** Other names for client folders ("Client": "Vendor"). */
  clientFolders: Record<string, string>;
}

function int(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback;
}

/** "HH:MM" as minutes after midnight, or the fallback. */
function clockMinutes(value: unknown, fallback: number): number {
  const m = typeof value === 'string' ? /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim()) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : fallback;
}

const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

export function readSettings(): Settings {
  const c = vscode.workspace.getConfiguration('teddyOffice');
  const toolMode = c.get<string>('toolMode');
  const python = c.get<unknown>('python');
  return {
    limits: {
      maxSteps: int(c.get('limits.maxStepsPerTask'), 1, 50, DEFAULT_LIMITS.maxSteps),
      maxTaskTokens: int(c.get('limits.maxTokensPerTask'), 1000, 10_000_000, DEFAULT_LIMITS.maxTaskTokens),
      dailyBudget: int(c.get('limits.dailyTokenBudget'), 0, 1_000_000_000, DEFAULT_LIMITS.dailyBudget),
      maxHandoffDepth: int(c.get('limits.maxHandoffDepth'), 0, 10, DEFAULT_LIMITS.maxHandoffDepth),
    },
    emailTaskTokens: int(c.get('limits.maxTokensPerEmailTask'), 1000, 10_000_000, 100_000),
    defaultModel: (c.get<string>('defaultModel') ?? '').trim(),
    toolMode: toolMode === 'native' || toolMode === 'json' ? toolMode : 'auto',
    resumeOnStartup: c.get<boolean>('resumeOnStartup') !== false,
    sleepAfterMinutes: int(c.get('sleepAfterMinutes'), 1, 24 * 60, 10),
    compactAtTokens: int(c.get('notes.compactAtTokens'), 500, 100_000, 2000),
    hours: parseHours(c.get('workingHours')),
    sound: c.get<boolean>('sound') === true,
    palette: c.get<string>('palette') === 'pastel' ? 'pastel' : 'rich',
    cinematicCamera: c.get<boolean>('cinematicCamera') !== false,
    python: Array.isArray(python) ? python.filter((p): p is string => typeof p === 'string') : [],
    mail: {
      enabled: c.get<boolean>('mail.enabled') === true,
      checkEveryMinutes: int(c.get('mail.checkEveryMinutes'), 5, 24 * 60, 15),
      firstLookbackHours: int(c.get('mail.firstLookbackHours'), 1, 24 * 14, 24),
      maxPerRound: int(c.get('mail.maxPerRound'), 1, 30, 8),
      attachmentText: c.get<boolean>('mail.attachmentText') !== false,
      tidy: c.get<boolean>('mail.tidy') === true,
      sortFolders: parsePileFolders(c.get('mail.sortFolders')),
      keepDays: int(c.get('mail.keepDays'), 1, 365, 14),
      maxStepsPerRound: int(c.get('mail.maxStepsPerRound'), 2, 50, 12),
      maxTokensPerRound: int(c.get('mail.maxTokensPerRound'), 5000, 1_000_000, 60_000),
    },
    dataDesk: {
      enabled: c.get<boolean>('dataDesk.enabled') === true,
      folder: (c.get<string>('dataDesk.folder') ?? '').trim(),
      checkEveryMinutes: int(c.get('dataDesk.checkEveryMinutes'), 5, 24 * 60, 15),
      autoLog: c.get<boolean>('dataDesk.autoLog') !== false,
      requesterMessages: c.get<boolean>('dataDesk.requesterMessages') === true,
    },
    plan: {
      enabled: c.get<boolean>('plan.enabled') !== false,
      newWork: newWorkMode(c.get('plan.newWork')),
    },
    research: {
      enabled: c.get<boolean>('research.enabled') !== false,
      everyMinutes: int(c.get('research.everyMinutes'), 15, 24 * 60, 60),
      workingHoursOnly: c.get<boolean>('research.workingHoursOnly') !== false,
      maxPerDay: int(c.get('research.maxPerDay'), 0, 96, 8),
      maxStepsPerRound: int(c.get('research.maxStepsPerRound'), 2, 30, 6),
      maxTokensPerRound: int(c.get('research.maxTokensPerRound'), 5000, 500_000, 30_000),
      extraFeeds: stringList(c.get('research.extraFeeds')).filter((u) => /^https?:\/\//i.test(u)),
    },
    council: {
      enabled: c.get<boolean>('council.enabled') !== false,
      review: councilScope(c.get('council.review')),
      maxRounds: int(c.get('council.maxRounds'), 1, 3, 2),
      adjudicator: (c.get<string>('council.adjudicator') ?? '').trim() || 'Ruth Bear Ginsburg',
      answerChecker: (c.get<string>('council.answerChecker') ?? '').trim() || 'Furlock Holmes',
      maxStepsPerReview: int(c.get('council.maxStepsPerReview'), 2, 30, 6),
      maxTokensPerReview: int(c.get('council.maxTokensPerReview'), 5000, 1_000_000, 80_000),
      reviewMinutes: int(c.get('council.reviewMinutes'), 0, 240, 20),
      fixableHold: c.get<string>('council.fixableHold') === 'inTray' ? 'inTray' : 'revise',
    },
    planner: {
      enabled: c.get<boolean>('planner.enabled') === true,
      plan: (c.get<string>('planner.plan') ?? '').trim() || 'Project Plan',
      bucket: (c.get<string>('planner.bucket') ?? '').trim() || 'Backlog',
    },
    bau: {
      enabled: c.get<boolean>('bau.enabled') === true,
      bear: (c.get<string>('bau.bear') ?? '').trim() || 'Bearistotle',
      morningAt: clockMinutes(c.get('bau.morningRoundAt'), 8 * 60 + 40),
      checkEveryMinutes: int(c.get('bau.checkEveryMinutes'), 15, 24 * 60, 60),
      improvementsPerWeek: int(c.get('bau.improvementsPerWeek'), 0, 10, 3),
      improvementDay: WEEKDAY_NAMES.indexOf(c.get<string>('bau.improvementDay') ?? 'Fri') + 1 || 5,
      improvementAt: clockMinutes(c.get('bau.improvementRoundAt'), 11 * 60 + 45),
      drafts: c.get<boolean>('bau.drafts') === true,
      reruns: c.get<boolean>('bau.reruns') !== false,
      discoverMonthly: c.get<boolean>('bau.discoverMonthly') === true,
      exportFolder: (c.get<string>('bau.exportFolder') ?? '').trim(),
      maxStepsPerRound: int(c.get('bau.maxStepsPerRound'), 2, 40, 14),
      maxTokensPerRound: int(c.get('bau.maxTokensPerRound'), 5000, 1_000_000, 90_000),
    },
    summary: {
      enabled: c.get<boolean>('summary.enabled') === true,
      times: parseSummaryTimes(c.get('summary.times')),
    },
    readFolders: stringList(c.get('readFolders')),
    data: {
      signInFolder: (c.get<string>('data.signInFolder') ?? '').trim(),
      workspaces: Array.isArray(c.get('data.workspaces')) ? stringList(c.get('data.workspaces')) : ['Workspace'],
    },
    outputs: {
      adHocRoot: (c.get<string>('outputs.adHocRoot') ?? '').trim(),
      clientFolders: stringMap(c.get('outputs.clientFolders')),
    },
  };
}

/** A setting of names to names, with anything that isn't a non-empty string left out. */
function stringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].trim() !== '' && e[0].trim() !== '')
      .map(([k, v]) => [k.trim(), v.trim()]),
  );
}

const COUNCIL_SCOPES: readonly CouncilScope[] = ['work', 'messages', 'ideas', 'answers'];

function councilScope(value: unknown): CouncilScope[] {
  return Array.isArray(value) ? COUNCIL_SCOPES.filter((s) => value.includes(s)) : [...COUNCIL_SCOPES];
}

function newWorkMode(value: unknown): NewWorkMode {
  return value === 'afterMorningOk' || value === 'ask' ? value : 'goAhead';
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean) : [];
}

export function readRoster(): RosterResult {
  return normalizeRoster(vscode.workspace.getConfiguration('teddyOffice').get('bears'));
}

/** Raw roster entries as stored in settings, for commands that add or change a bear. */
export function rawRoster(): Record<string, unknown>[] {
  const raw = vscode.workspace.getConfiguration('teddyOffice').get<unknown[]>('bears');
  return Array.isArray(raw) ? raw.filter((b): b is Record<string, unknown> => typeof b === 'object' && b !== null).map((b) => ({ ...b })) : [];
}

/** Saves the roster where it is already defined (workspace folder, workspace or user settings); workspace by default. */
export async function saveRoster(bears: Record<string, unknown>[]): Promise<void> {
  const c = vscode.workspace.getConfiguration('teddyOffice');
  const info = c.inspect('bears');
  const target =
    info?.workspaceFolderValue !== undefined
      ? vscode.ConfigurationTarget.WorkspaceFolder
      : info?.workspaceValue !== undefined
        ? vscode.ConfigurationTarget.Workspace
        : info?.globalValue !== undefined || !vscode.workspace.workspaceFolders?.length
          ? vscode.ConfigurationTarget.Global
          : vscode.ConfigurationTarget.Workspace;
  await c.update('bears', bears, target);
}
