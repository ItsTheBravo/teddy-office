import * as fs from 'fs/promises';
import { constants as fsConstants, existsSync, writeFileSync } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { checkModel, ModelCheck } from '../agent/modelCheck';
import { ModelService } from '../agent/models';
import { Bridge, PythonBridge, pythonCommand } from '../bridge/bridge';
import { rawRoster, readRoster, readSettings, saveRoster } from '../config';
import { Approval } from '../core/approvals';
import { checkCanStart, dailyUsed, hasDailyBudget, taskLimits, tokensToday } from '../core/budget';
import { Ticket } from '../core/dataDesk';
import { parseLayout } from '../core/layout';
import { filingRules } from '../core/filing';
import { localTime, MailIndex, parseMailIndex } from '../core/mail';
import { adHocFolderName, freeName, wantsWorkbook } from '../core/outputs';
import { answeredSince } from '../core/piles';
import { estimateTokens } from '../core/memory';
import { firstChoice } from '../core/modelMatch';
import { WorkspaceRoot } from '../core/paths';
import { defaultPersona, upgradedPersona } from '../core/personas';
import { defaultState, isHeld, offlineRetryDue } from '../core/state';
import { followUpTask, NewTaskInput, NOTE_STATUSES, RETRYABLE_STATUSES } from '../core/taskQueue';
import { pickTrialEmails, trialMarkdown, trialSummary } from '../core/trial';
import { ACCESSORIES, BearConfig, BearState, LogEntry, resultIsYours, Task, TaskFile, USER_ID, WaitReason } from '../core/types';
import { errorMessage, formatTokens, isHexColor, isRecord, localDate, localStamp, nowIso, oneLine, slugify, truncate } from '../core/util';
import { buildWorkView, WorkView } from '../core/work';
import { OFFICE_FILES, OfficeStore, StoreChange } from '../store/officeStore';
import { ApprovalService } from './approvalService';
import { BauService } from './bauService';
import { CouncilService } from './councilService';
import { DataDeskService } from './dataDeskService';
import { DemoDriver } from './demo';
import { MailService } from './mailService';
import { OfficePanel } from './officePanel';
import { Phase2 } from './officeTools';
import { PlannerService } from './plannerService';
import { PlanService } from './planService';
import { ResearchService } from './researchService';
import { SummaryService } from './summaryService';
import {
  BearView,
  BoardItemView,
  DetailView,
  InTrayItem,
  LayoutItem,
  OfficeEvent,
  OfficeView,
  PartyView,
  TaskItemView,
  UsageView,
  WEBVIEW_COMMANDS,
} from './protocol';
import { ServiceHost } from './serviceHost';
import { RunnerHost, TaskRunner } from './taskRunner';
import { runTrialRound, TrialDeps } from './trialRound';

type UiPart = 'bears' | 'board' | 'usage' | 'office' | 'detail' | 'layout' | 'inTray' | 'mail' | 'dataDesk';

export const BAU_ACTIONS = ['check', 'morning', 'improve', 'discover', 'export', 'open'] as const;
export type BauAction = (typeof BAU_ACTIONS)[number];

interface RunHandle {
  cts: vscode.CancellationTokenSource;
  taskId: string;
  steps: number;
  tokens: number;
}

const BOARD_ITEMS = 30;

/** The names of a folder's subfolders or files; none if it doesn't exist yet. */
async function folderNames(dir: string, kind: 'dirs' | 'files'): Promise<string[]> {
  try {
    return (await fs.readdir(dir, { withFileTypes: true })).filter((d) => (kind === 'dirs' ? d.isDirectory() : d.isFile())).map((d) => d.name);
  } catch {
    return [];
  }
}

/** Moves a file; across drives (where a rename can't), by copying it and removing the original. Never over a file. */
async function moveFile(from: string, to: string): Promise<void> {
  try {
    await fs.access(to);
    throw new Error(`${path.basename(to)} is already there.`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
  try {
    await fs.rename(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') {
      throw err;
    }
    await fs.copyFile(from, to, fsConstants.COPYFILE_EXCL);
    await fs.unlink(from);
  }
}
const LOG_LINES = 20;
/** Log lines read per bear for the Work board's activity log (today's are kept). */
const WORK_LOG_LINES = 300;
const RESULT_PREVIEW = 700;
const NOTES_PREVIEW = 20_000;
const MAX_TASK_TEXT = 20_000;

/**
 * The office: owns the roster, the store, the task scheduler and the webview. Bears work in parallel,
 * one task each at a time; a bear that is waiting for you (or in error) picks up nothing new until cleared.
 */
export class OfficeController implements vscode.Disposable {
  private store: OfficeStore | undefined;
  private runner: TaskRunner | undefined;
  private roster: BearConfig[] = [];
  private readonly running = new Map<string, RunHandle>();
  private paused = false;
  private panel: OfficePanel | undefined;
  private selected: string | null = null;
  private notice: string | null = null;
  private today = localDate();
  private readonly demo: DemoDriver;
  private readonly models: ModelService;
  private readonly statusItem: vscode.StatusBarItem;
  private readonly jsonOnlyModels = new Set<string>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly pendingUi = new Set<UiPart>();
  private readonly watchQueue = new Set<string>();
  private uiTimer: ReturnType<typeof setTimeout> | undefined;
  private kickTimer: ReturnType<typeof setTimeout> | undefined;
  private watchTimer: ReturnType<typeof setTimeout> | undefined;
  private ready: Promise<void> | undefined;
  private shuttingDown = false;
  private readonly bridge: Bridge;
  private p2: Phase2 | null = null;
  private trial: vscode.CancellationTokenSource | undefined;
  /** The Work board is open in the webview, so it gets live updates. */
  private workOpen = false;
  private workTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingOverlay: 'work' | null = null;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly log: vscode.LogOutputChannel,
  ) {
    this.models = new ModelService(log);
    this.demo = new DemoDriver(
      () => this.scheduleUi('bears', 'board', 'office'),
      (e) => this.postEvent(e),
    );
    this.bridge = new PythonBridge(
      () => pythonCommand(readSettings().python),
      vscode.Uri.joinPath(context.extensionUri, 'bridge', 'teddy_bridge.py').fsPath,
      { info: (m) => log.info(m), warn: (m) => log.warn(m) },
    );
    this.statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.statusItem.command = 'teddyOffice.open';
    this.disposables.push(this.statusItem);
  }

  /** Loads the office once. Every command awaits this, so it is safe to call repeatedly. */
  init(): Promise<void> {
    this.ready ??= this.load().catch((err) => {
      this.log.error(`Couldn't open the office: ${errorMessage(err)}`);
      void vscode.window.showErrorMessage(`Teddy Office couldn't start: ${errorMessage(err)}`);
    });
    return this.ready;
  }

  private async load(): Promise<void> {
    this.applyRoster();
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('teddyOffice')) {
          void this.onConfigChanged(e).catch((err) => this.log.error(`Settings change failed: ${errorMessage(err)}`));
        }
      }),
      vscode.lm.onDidChangeChatModels(() => {
        this.models.invalidate();
        this.warmModels();
        // A missing model may be back, and Copilot finishing its start-up registers its models.
        void this.releaseHeld('no_model', 'offline');
      }),
      this.context.languageModelAccessInformation.onDidChange(() => void this.releaseHeld('consent')),
    );
    const timer = setInterval(() => void this.housekeeping(), 30_000);
    this.disposables.push({ dispose: () => clearInterval(timer) });

    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      this.notice = 'Open a folder so the bears have somewhere to keep their files (.teddy-office/). Demo mode works without one.';
      this.log.warn('No workspace folder is open; only demo mode is available.');
      return;
    }
    if (folder.uri.scheme !== 'file') {
      this.notice = `Teddy Office needs a folder on disk, and ${folder.name} is a ${folder.uri.scheme}: folder.`;
      this.log.warn(this.notice);
      return;
    }

    const store = new OfficeStore(folder.uri.fsPath, {
      info: (m) => this.log.info(m),
      warn: (m) => this.log.warn(m),
      error: (m) => this.log.error(m),
    });
    await store.ensureLayout(this.roster, defaultPersona);
    const problems = await store.load(this.roster.map((b) => b.id));
    this.store = store;
    await this.upgradePersonas(store);
    this.disposables.push(store.onChange((change) => this.onStoreChange(change)));
    this.watch(folder);
    this.log.info(`Office open at ${store.root} with ${this.roster.length} bear(s): ${this.roster.map((b) => b.name).join(', ') || 'none'}.`);
    if (problems.length > 0) {
      void vscode.window.showWarningMessage(`Teddy Office: ${problems[0]}`);
    }
    const resumeNow = await this.recover();
    try {
      await this.startPhase2(store);
    } finally {
      // No bear starts work until now: a task started before email, the data tools and the council are ready runs
      // without its tools and without the workbook gate (12 Nov 2026: Dale's job, queued while the office was
      // closed, started that way at reload and came back as "I can't").
      this.runner = new TaskRunner(this.runnerHost(store));
      this.kickSoon();
    }
    // After startPhase2, so work resumed from email or the Data Desk has its tools. Not resume(): it waits for init.
    if (resumeNow) {
      await this.resumeLoaded();
    }
    await this.housekeeping();
    this.warmModels();
    this.scheduleUi('bears', 'board', 'usage', 'office');
    // Requests written while the office was closed or starting up.
    if (this.context.extensionMode === vscode.ExtensionMode.Development) {
      void this.trialFromFile(path.join(store.root, 'dev', 'trial-request.json'));
      void this.resortFromFile(path.join(store.root, 'dev', 'resort-request.json'));
    }
  }

  /** Fetches the model list (no request is sent to a model) so each bear's panel can name the model it uses. */
  private warmModels(): void {
    void this.models.list().then(
      () => this.scheduleUi('bears'),
      (err) => this.log.warn(`Couldn't list the chat models: ${errorMessage(err)}`),
    );
  }

  /** Personas still word for word as an earlier default get today's default (Pito's, now that email is live). */
  private async upgradePersonas(store: OfficeStore): Promise<void> {
    for (const bear of this.roster) {
      const current = await store.readPersona(bear.id);
      const next = upgradedPersona(bear.id, current);
      if (next) {
        await store.writePersona(bear.id, next);
        this.log.info(`Updated ${bear.name}'s persona.md to the new default (it hadn't been edited).`);
      }
    }
  }

  /** Email, the Data Desk, approvals and the morning plan. */
  private async startPhase2(store: OfficeStore): Promise<void> {
    // The plan decides whether new work waits for your OK; the other services ask it through the host.
    const services: { plan?: PlanService } = {};
    const host: ServiceHost = {
      store,
      bridge: this.bridge,
      log: { info: (m) => this.log.info(m), warn: (m) => this.log.warn(m), error: (m) => this.log.error(m) },
      settings: () => readSettings(),
      roster: () => this.roster,
      nameOf: (id) => this.nameOf(id),
      event: (e) => this.postEvent(e),
      queueChanged: () => this.kickSoon(),
      paused: () => this.paused,
      newWorkStatus: () => services.plan?.newWorkStatus() ?? 'queued',
      refresh: (...parts) => this.scheduleUi(...parts),
      now: () => new Date(),
      roots: () => this.roots(),
    };
    const plan = new PlanService(host);
    services.plan = plan;
    const mail = new MailService(host);
    const approvals = new ApprovalService(host);
    const bau = new BauService(host, approvals, mail);
    const p2: Phase2 = {
      host,
      mail,
      dataDesk: new DataDeskService(host),
      approvals,
      plan,
      research: new ResearchService(host),
      council: new CouncilService(host, approvals, mail),
      planner: new PlannerService(host),
      bau,
      summary: new SummaryService(host, { inTray: () => this.inTrayItems(Infinity), routine: () => bau.view(), sortedSince: (since) => mail.sortedSince(since) }),
    };
    await Promise.all([
      p2.mail.load(),
      p2.dataDesk.load(),
      p2.approvals.load(),
      p2.plan.load(),
      p2.research.load(),
      p2.council.load(),
      p2.bau.load(),
      p2.summary.load(),
    ]);
    // "Draft a reply" on Pito's question: he drafts it (never sent). A ticket the office logged links to the work it
    // already started. After each look at the post, email the owner has answered moves to Done and drafts his own
    // reply made stale are cleared. Work with a workbook that the council passes gets its reply drafted, file attached.
    p2.council.shipped = (taskId) => this.draftPassedReply(taskId);
    approvals.handle('mail.reply', (a) => this.startReplyDraft(a));
    p2.dataDesk.linkStartedWork((ticket) => this.startedWorkFor(ticket));
    mail.onChecked(() => this.settleAnswered());
    // Routine data drops (the BAU register's "filing") are filed by the office as they arrive, not handed to a bear.
    mail.useFiling(() => filingRules(bau.pieces(), new Date()));
    this.p2 = p2;
    const ready = readSettings();
    if (ready.dataDesk.enabled && ready.dataDesk.folder) {
      // Tickets an earlier build held for an OK are logged now (TEST mode only: the bridge checks).
      void approvals.logWaitingTickets().then(
        (n) => n && this.log.info(`${n} Data Desk ticket(s) waiting for your OK went to be logged by themselves (TEST mode only).`),
        (err: unknown) => this.log.warn(`Logging the waiting tickets: ${errorMessage(err)}`),
      );
    }
    p2.plan.start();
    p2.mail.start();
    p2.dataDesk.start();
    p2.research.start();
    p2.bau.start();
    p2.summary.start();
    this.disposables.push(p2.plan, p2.mail, p2.dataDesk, p2.research, p2.bau, p2.summary);
    const s = readSettings();
    const bauBear = p2.bau.bear();
    this.log.info(
      `Email ${s.mail.enabled ? `on (every ${s.mail.checkEveryMinutes} min${s.mail.tidy ? ', tidying' : ''})` : 'off'}; Data Desk ${s.dataDesk.enabled ? 'on' : 'off'}; new work ${
        { goAhead: 'goes straight ahead', afterMorningOk: "waits for the morning plan's OK", ask: 'waits for your OK' }[s.plan.newWork]
      }; research ${s.research.enabled ? `every ${s.research.everyMinutes} min${s.research.workingHoursOnly ? ' in working hours' : ''}` : 'off'}; council ${
        s.council.enabled ? `reviews ${s.council.review.join(', ') || 'nothing'} (up to ${s.council.maxRounds} rounds)` : 'off'
      }; Planner ${p2.planner.enabled() ? `on (${p2.planner.where()})` : 'off'}; BAU ${
        p2.bau.active() ? `on (${bauBear?.name}, ${p2.bau.pieces().length} pieces, checked every ${s.bau.checkEveryMinutes} min)` : s.bau.enabled ? `waiting (${bauBear ? 'no register' : `no bear called ${s.bau.bear}`})` : 'off'
      }; summary email ${s.summary.enabled && s.summary.times.length ? `at ${s.summary.times.join(', ')}` : 'off'}; ${s.readFolders.length} read-only folder(s); ${
        hasDailyBudget(s.limits) ? `daily budget ${formatTokens(s.limits.dailyBudget)} tokens` : 'no daily budget'
      }.`,
    );
  }

  /** "Draft a reply" on one of Pito's reply questions: a task for him to draft it in Outlook (never sent). */
  private async startReplyDraft(a: Approval): Promise<string> {
    const p2 = this.p2;
    const store = this.store;
    const pa = this.roster.find((b) => b.home === 'pa');
    const email = typeof a.payload.email === 'string' ? a.payload.email : '';
    const entry = p2?.mail.entry(email);
    if (!p2 || !store || !pa || !entry) {
      throw new Error(pa ? `The email ${email} isn't stored any more.` : 'There is no PA bear to draft it.');
    }
    const task = await store.mutateTasks((q) =>
      q.create(
        {
          assignee: pa.id,
          title: `Draft a reply: ${truncate(entry.subject || '(no subject)', 80)}`,
          body: [
            `the owner wants a reply drafted to ${p2.mail.describe(email)}.`,
            `What it should cover: ${typeof a.payload.about === 'string' ? a.payload.about : a.text}`,
            '',
            "Read the email with read_email, then save the reply with draft_reply, in his voice. Never invent facts: if the reply needs something you don't know, say so in your result instead of guessing.",
          ].join('\n'),
          createdBy: pa.id,
          kind: 'draft',
          refs: { mail: [email] },
        },
        nowIso(),
      ),
    );
    this.kickSoon();
    return `${pa.name} is drafting it (${task.id}); it goes in your Outlook Drafts for you to check and send.`;
  }

  /** The tasks already working on a ticket the office logged itself: those handed out from the email it came from. */
  private startedWorkFor(ticket: Ticket): string[] {
    const p2 = this.p2;
    const store = this.store;
    const email = p2?.approvals.loggedTicket(ticket.itemId)?.payload.email;
    if (!p2 || !store || typeof email !== 'string') {
      return [];
    }
    return p2.mail
      .actionsOn(email)
      .map((x) => /^task (T-\d+) for /.exec(x)?.[1])
      .filter((id): id is string => !!id && !['stopped', 'failed'].includes(store.tasks.get(id)?.status ?? 'stopped'));
  }

  /**
   * After each look at the post: an email the owner has answered since it was filed for action, or since the office
   * saved a reply draft for it, moves to his "Done" folder; and a reply draft the office saved that his own reply made
   * stale is moved to Deleted Items (if it's still an unsent draft), with its notice put away.
   */
  private async settleAnswered(): Promise<void> {
    const p2 = this.p2;
    if (!p2) {
      return;
    }
    const drafts = p2.approvals.openItems().filter((a) => a.kind === 'mail.draft' && a.status === 'waiting' && typeof a.payload.email === 'string' && typeof a.payload.draftId === 'string');
    const waiting = p2.mail.sorting() ? p2.mail.awaitingAnswer() : [];
    const ids = [...new Set([...drafts.map((a) => String(a.payload.email)), ...waiting.map((m) => m.id)])];
    if (ids.length === 0) {
      return;
    }
    const news = await p2.mail.checkThreads(ids);
    for (const a of drafts) {
      const email = String(a.payload.email);
      if (!answeredSince(news.get(email), a.createdAt)) {
        continue;
      }
      const done = await this.bridge
        .call<{ cleared: boolean; reason?: string }>('mail.clearDraft', { draftId: a.payload.draftId })
        .catch((err: unknown) => ({ cleared: false, reason: errorMessage(err) }));
      await p2.approvals.dismiss(a.id);
      await p2.mail.record(email, done.cleared ? 'reply draft cleared: you replied yourself' : 'reply draft put away: you replied');
      this.log.info(
        `${a.id}: you replied to ${p2.mail.describe(email)} yourself, so ${done.cleared ? "the office's unsent draft was moved to Deleted Items" : `its notice was put away (${done.reason ?? 'the draft had gone'})`}.`,
      );
    }
    for (const m of waiting) {
      const replied = answeredSince(news.get(m.id), m.filed?.at ?? m.receivedAt);
      if (!replied) {
        continue;
      }
      const moved = await p2.mail.file(m.id, 'done').catch((err: unknown) => {
        this.log.warn(`${m.id}: you answered it, but it couldn't be moved to Done: ${errorMessage(err)}`);
        return null;
      });
      if (moved) {
        this.log.info(`${p2.mail.describe(m.id)}: you answered it (${replied.at ? localTime(replied.at) : 'just now'}), so it's ${moved}.`);
      }
    }
  }

  /** Moves the council's open cases along, and lets bears whose council task was withdrawn get on with their queue. */
  private async councilSweep(): Promise<void> {
    const council = this.p2?.council;
    if (!council) {
      return;
    }
    try {
      for (const id of await council.sweep()) {
        await this.release(id);
      }
    } catch (err) {
      this.log.warn(`The council couldn't move its cases along: ${errorMessage(err)}`);
    }
  }

  private applyRoster(): void {
    const roster = readRoster();
    for (const problem of roster.problems) {
      this.log.warn(problem);
    }
    this.roster = roster.bears;
  }

  private runnerHost(store: OfficeStore): RunnerHost {
    return {
      store,
      log: this.log,
      models: this.models,
      access: this.context.languageModelAccessInformation,
      jsonOnlyModels: this.jsonOnlyModels,
      settings: () => readSettings(),
      roster: () => this.roster,
      nameOf: (id) => this.nameOf(id),
      dailyUsed: () => this.dailyUsed(),
      setBear: (id, patch) => this.setBear(id, patch),
      progress: (bearId, steps, tokens) => {
        const run = this.running.get(bearId);
        if (run) {
          run.steps = steps;
          run.tokens = tokens;
          this.scheduleUi('bears');
        }
      },
      roots: () => this.roots(),
      findFiles: (glob, max) => this.findFiles(glob, max),
      queueChanged: () => this.kickSoon(),
      shuttingDown: () => this.shuttingDown,
      event: (e) => this.postEvent(e),
      phase2: () => this.p2,
      taskFinished: async (task, outcome) => {
        await this.p2?.mail.roundFinished(task, outcome === 'done');
        for (const id of (await this.p2?.council.onTaskFinished(task, outcome)) ?? []) {
          await this.release(id);
        }
        this.scheduleUi('inTray', 'dataDesk', 'mail');
      },
      councilTakes: (task) => this.p2?.council.takesTask(task) ?? false,
    };
  }

  // ---- start-up recovery ------------------------------------------------------------------

  /**
   * Tasks left in_progress when VS Code closed become "interrupted". Returns true when they (and any queued tasks)
   * should start again by themselves; otherwise the office is paused and you're asked.
   */
  private async recover(): Promise<boolean> {
    const store = this.store;
    if (!store) {
      return false;
    }
    const interrupted = await store.mutateTasks((q) => q.markInterrupted(nowIso()));
    for (const bear of this.roster) {
      const state = store.getState(bear.id);
      const cut = interrupted.find((t) => t.assignee === bear.id);
      if (cut) {
        await this.setBear(bear.id, {
          status: 'waiting',
          statusText: `VS Code closed while I was on “${truncate(cut.title, 60)}”. Click Retry (or Resume) to start it again.`,
          currentTask: null,
          waitReason: 'interrupted',
        });
      } else if (state.status === 'thinking' || state.status === 'working' || state.currentTask) {
        await this.setBear(bear.id, { status: 'idle', statusText: '', currentTask: null, waitReason: null });
      }
    }

    const onRoster = new Set(this.roster.map((b) => b.id));
    const queued = store.tasks.all().filter((t) => t.status === 'queued' && onRoster.has(t.assignee));
    if (interrupted.length === 0 && queued.length === 0) {
      return false;
    }
    const parts: string[] = [];
    if (interrupted.length > 0) {
      parts.push(`${interrupted.length} task${interrupted.length === 1 ? ' was' : 's were'} interrupted when VS Code closed`);
    }
    if (queued.length > 0) {
      parts.push(`${queued.length} ${queued.length === 1 ? 'is' : 'are'} still queued`);
    }
    const summary = parts.join(' and ');
    if (readSettings().resumeOnStartup) {
      this.log.info(`On start-up ${summary}; resuming (teddyOffice.resumeOnStartup is on).`);
      return true;
    }
    this.paused = true;
    this.log.info(`On start-up ${summary}; the office is paused until you resume.`);
    void vscode.window
      .showInformationMessage(`Teddy Office: ${summary}. The office is paused until you resume.`, 'Resume', 'Open Office')
      .then(async (choice) => {
        if (choice === 'Resume') {
          await this.resume();
        } else if (choice === 'Open Office') {
          await this.open();
        }
      });
    return false;
  }

  // ---- public actions (commands and the webview) ---------------------------------------

  hasWorkspace(): boolean {
    return this.store !== undefined;
  }

  bears(): readonly BearConfig[] {
    return this.roster;
  }

  stateOf(bearId: string): BearState | undefined {
    return this.store?.getState(bearId);
  }

  listModels(): Promise<vscode.LanguageModelChat[]> {
    return this.models.list();
  }

  async persona(bearId: string): Promise<string> {
    return (await this.store?.readPersona(bearId)) ?? '';
  }

  async open(): Promise<void> {
    await this.init();
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    this.attach(OfficePanel.create(this.context.extensionUri));
  }

  /** Show the Work Board: opens the office with the Work board on top. */
  async showWork(): Promise<void> {
    await this.open();
    // A new panel isn't listening yet: the overlay opens when it says it's ready.
    this.pendingOverlay = 'work';
    this.panel?.post({ type: 'show', overlay: 'work' });
  }

  /** Adopts a panel: a new one, or one VS Code restored after a reload. */
  attach(panel: OfficePanel): void {
    if (this.panel && this.panel !== panel) {
      this.panel.dispose();
    }
    this.panel = panel;
    panel.onMessage((message) => {
      void this.onWebviewMessage(message).catch((err) => this.log.error(`Office view message failed: ${errorMessage(err)}`));
    });
    panel.onDidDispose(() => {
      if (this.panel === panel) {
        this.panel = undefined;
        this.selected = null;
        this.workOpen = false;
        if (this.demo.active) {
          this.demo.stop();
        }
      }
    });
  }

  async createTask(bearId: string, title: string, body: string, extra: Pick<NewTaskInput, 'parentId' | 'refs' | 'kind' | 'deliver'> = {}): Promise<Task | undefined> {
    await this.init();
    const store = this.requireStore();
    const bear = this.bear(bearId);
    if (!store || !bear) {
      return undefined;
    }
    // Work you give that plainly asks for a file back ("…as an Excel", "the store list") owes a workbook.
    const deliver = extra.deliver ?? (!extra.kind || extra.kind === 'ticket' ? (wantsWorkbook(`${title}\n${body}`) ? 'workbook' : null) : null);
    const task = await store.mutateTasks((q) => q.create({ ...extra, deliver, assignee: bear.id, title, body, createdBy: USER_ID }, nowIso()));
    await store.appendLog(bear.id, { type: 'system', text: `New task ${task.id} from you: ${task.title}`, taskId: task.id });
    this.log.info(`You gave ${bear.name} ${task.id}: ${task.title}`);
    // Giving a bear work is your go-ahead: clear its hold and lift a pause.
    await this.release(bear.id);
    if (this.paused) {
      this.paused = false;
      this.log.info('Office resumed by your new task.');
      this.scheduleUi('office');
    }
    this.kickSoon();
    return task;
  }

  stopBear(bearId: string): void {
    const run = this.running.get(bearId);
    if (!run) {
      return;
    }
    run.cts.cancel();
    this.log.info(`Stopping ${this.nameOf(bearId)} (${run.taskId}).`);
    void this.setBear(bearId, { statusText: 'Stopping…' });
  }

  async stopAll(): Promise<void> {
    await this.init();
    const count = this.running.size;
    this.paused = true;
    for (const run of this.running.values()) {
      run.cts.cancel();
    }
    if (this.demo.active) {
      this.demo.stop();
    }
    this.log.info(`Stop All: stopped ${count} bear(s); the queue is on hold.`);
    this.scheduleUi('office', 'bears');
    const message =
      count > 0
        ? `Stopped ${count} bear${count === 1 ? '' : 's'}. Queued tasks are on hold until you resume.`
        : 'The office is paused. Queued tasks are on hold until you resume.';
    void vscode.window.showInformationMessage(message, 'Resume').then((choice) => {
      if (choice === 'Resume') {
        void this.resume();
      }
    });
  }

  /** Lifts a pause and retries anything interrupted by a restart. */
  async resume(): Promise<void> {
    await this.init();
    await this.resumeLoaded();
  }

  /** Lifts a pause and puts tasks interrupted by a restart back in the queue, once the office has loaded. */
  private async resumeLoaded(): Promise<void> {
    const store = this.store;
    if (store) {
      const interrupted = store.tasks.all().filter((t) => t.status === 'interrupted').map((t) => t.id);
      if (interrupted.length > 0) {
        await store.mutateTasks((q) => {
          for (const id of interrupted) {
            if (q.get(id)?.status === 'interrupted') {
              q.requeue(id, nowIso());
            }
          }
        });
      }
      await this.releaseHeld('interrupted');
    }
    this.paused = false;
    this.log.info('Office resumed.');
    this.scheduleUi('office', 'bears');
    this.kickSoon();
    this.pokeServices();
  }

  async retryTask(taskId: string): Promise<void> {
    const store = this.requireStore();
    if (!store) {
      return;
    }
    try {
      const task = await store.mutateTasks((q) => q.requeue(taskId, nowIso()));
      await store.appendLog(task.assignee, { type: 'system', text: `You asked for ${task.id} to be tried again.`, taskId });
      if (!this.bear(task.assignee)) {
        void vscode.window.showWarningMessage(`${task.id} is queued, but "${task.assignee}" isn't on the roster, so nobody will pick it up.`);
      }
      await this.release(task.assignee);
      if (this.paused) {
        this.paused = false;
        this.scheduleUi('office');
      }
      this.kickSoon();
    } catch (err) {
      void vscode.window.showWarningMessage(`Teddy Office: ${errorMessage(err)}`);
    }
  }

  /**
   * Your reply to a bear about one of its tasks. A task that hasn't finished gets the reply in its details, and one
   * that stopped (a limit, a restart, a failure, Stop) goes again with it. A finished task gets a follow-up task with
   * your reply and its result.
   */
  async replyToTask(taskId: string, text: string): Promise<{ taskId: string; followUp: boolean; continued: boolean } | undefined> {
    const store = this.requireStore();
    const task = store?.tasks.get(taskId);
    const reply = text.trim().slice(0, MAX_TASK_TEXT);
    if (!store || !reply) {
      return undefined;
    }
    if (!task) {
      void vscode.window.showWarningMessage(`Teddy Office: there's no task ${taskId}.`);
      return undefined;
    }
    try {
      if (task.status === 'done') {
        const follow = followUpTask(task, reply, localStamp());
        const created = await this.createTask(task.assignee, follow.title, follow.body ?? '', { parentId: follow.parentId, refs: follow.refs, kind: follow.kind, deliver: follow.deliver });
        if (created && task.needs) {
          // The bear's question is answered: it leaves the in-tray, and the bear carries on with the answer.
          await this.markRead([task.id]);
        }
        return created ? { taskId: created.id, followUp: true, continued: false } : undefined;
      }
      const updated = await store.mutateTasks((q) => q.addReply(task.id, reply, localStamp(), nowIso()));
      await store.appendLog(task.assignee, { type: 'system', text: `You replied on ${task.id}: ${truncate(oneLine(reply), 200)}`, taskId: task.id });
      this.log.info(`You replied to ${this.nameOf(task.assignee)} on ${task.id}.`);
      if (RETRYABLE_STATUSES.includes(updated.status)) {
        await this.retryTask(task.id);
        return { taskId: task.id, followUp: false, continued: true };
      }
      this.scheduleUi('detail', 'inTray');
      return { taskId: task.id, followUp: false, continued: false };
    } catch (err) {
      void vscode.window.showWarningMessage(`Teddy Office: ${errorMessage(err)}`);
      return undefined;
    }
  }

  async cancelTask(taskId: string): Promise<void> {
    const store = this.requireStore();
    if (!store) {
      return;
    }
    try {
      const task = await store.mutateTasks((q) => q.cancel(taskId, 'Cancelled by you before it started.', nowIso()));
      await store.appendLog(task.assignee, { type: 'system', text: `You cancelled ${task.id}.`, taskId });
    } catch (err) {
      void vscode.window.showWarningMessage(`Teddy Office: ${errorMessage(err)}`);
    }
  }

  async clearBear(bearId: string): Promise<void> {
    await this.release(bearId);
    this.kickSoon();
  }

  async resetMemory(bearId: string): Promise<void> {
    const store = this.requireStore();
    const bear = this.bear(bearId);
    if (!store || !bear) {
      return;
    }
    await store.resetNotes(bear.id, bear.name);
    await store.appendLog(bear.id, { type: 'notes', text: 'Memory reset by you: notes.md is back to a blank template.' });
    this.log.info(`${bear.name}'s memory was reset.`);
  }

  async toggleDemo(): Promise<void> {
    await this.init();
    if (this.demo.active) {
      this.demo.stop();
      this.log.info('Demo mode off.');
    } else {
      this.demo.start(() => this.realBearViews());
      this.log.info('Demo mode on: fake statuses, nothing is sent to Copilot.');
      await this.open();
    }
    this.scheduleUi('office', 'bears', 'board');
  }

  /** Re-reads the roster from settings, creating folders for new bears. */
  async reloadRoster(): Promise<void> {
    const before = new Set(this.roster.map((b) => b.id));
    this.applyRoster();
    const now = new Set(this.roster.map((b) => b.id));
    for (const id of before) {
      if (!now.has(id)) {
        this.running.get(id)?.cts.cancel();
      }
    }
    if (this.store) {
      await this.store.ensureLayout(this.roster, defaultPersona);
      await this.store.load(this.roster.map((b) => b.id));
    }
    if (this.selected && !now.has(this.selected)) {
      this.selected = null;
    }
    this.log.info(`Roster: ${this.roster.map((b) => `${b.name} (${b.model || 'default model'})`).join(', ') || 'empty'}.`);
    this.scheduleUi('bears', 'board', 'detail', 'usage');
    this.kickSoon();
  }

  async openBearFile(bearId: string, which: 'persona' | 'notes' | 'log'): Promise<void> {
    const store = this.requireStore();
    if (!store || !this.bear(bearId)) {
      return;
    }
    const file = store.bearFile(bearId, which === 'persona' ? 'persona.md' : which === 'notes' ? 'notes.md' : 'log.jsonl');
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false, viewColumn: vscode.ViewColumn.Beside });
  }

  async openResult(taskId: string): Promise<void> {
    const task = this.store?.tasks.get(taskId);
    if (!task?.result) {
      return;
    }
    const when = new Date(task.finishedAt ?? task.updatedAt).toLocaleString();
    const council = this.p2?.council.noteFor(taskId);
    const report = council ? this.p2?.council.report(council.caseId) : null;
    const content =
      `# ${task.id}: ${task.title}\n\n_${this.nameOf(task.assignee)} · ${task.status} · ${when}_\n\n` +
      (council ? `> **The council: ${council.verdict}** after ${council.rounds} round${council.rounds === 1 ? '' : 's'}. ${council.summary}\n\n` : '') +
      `${task.result}\n` +
      (report ? `\n---\n\n${report.replace(/^# /, '## The council: ')}\n` : '');
    const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content });
    await vscode.window.showTextDocument(doc, { preview: false, viewColumn: vscode.ViewColumn.Beside });
    await this.markRead([taskId]);
  }

  /** The council's whole case (every review, the verdict and the brief), beside the office. */
  async openCouncil(caseId: string): Promise<void> {
    const report = this.p2?.council.report(caseId);
    if (!report) {
      return;
    }
    const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: report });
    await vscode.window.showTextDocument(doc, { preview: false, viewColumn: vscode.ViewColumn.Beside });
  }

  /** Opens one of a task's files in its own program (Excel for a workbook). Only files the office has on that task. */
  private async openTaskFile(taskId: string, file: string): Promise<void> {
    const known = this.store?.tasks.get(taskId)?.files?.find((f) => f.path.toLowerCase() === file.toLowerCase());
    if (!known) {
      return;
    }
    const opened = await vscode.env.openExternal(vscode.Uri.file(known.path));
    if (!opened) {
      void vscode.window.showWarningMessage(`Teddy Office: couldn't open ${known.name}. It's at ${known.path}.`);
    }
  }

  /**
   * the owner's OK on a result with files: each file moves from the office into the client's ad-hoc folder (an
   * existing "Ad-Hoc …" folder, or AD HOC), never over another file; when the work came from an email, Pito drafts
   * the reply to it with the files attached (saved in Drafts, never sent).
   */
  async fileResult(taskId: string): Promise<string> {
    const store = this.store;
    const p2 = this.p2;
    const task = store?.tasks.get(taskId);
    if (!store || !p2 || !task?.files?.length) {
      return 'There are no files to file.';
    }
    const root = readSettings().outputs.adHocRoot;
    if (!root) {
      void vscode.window.showWarningMessage('Teddy Office: set teddyOffice.outputs.adHocRoot (the folder with a folder per client) so the bears\' files can be filed.');
      return 'No folder for client files is set.';
    }
    const now = nowIso();
    const files: TaskFile[] = [];
    const filed: TaskFile[] = [];
    for (const f of task.files) {
      if (f.filedAt) {
        files.push(f);
        continue;
      }
      try {
        const clientDir = path.join(root, f.client);
        const folder = path.join(clientDir, adHocFolderName(await folderNames(clientDir, 'dirs')));
        await fs.mkdir(folder, { recursive: true });
        const name = freeName(await folderNames(folder, 'files'), f.name);
        const dest = path.join(folder, name);
        await moveFile(f.path, dest);
        const moved = { ...f, path: dest, name, filedAt: now };
        files.push(moved);
        filed.push(moved);
      } catch (err) {
        files.push(f);
        this.log.warn(`${taskId}: couldn't file ${f.name}: ${errorMessage(err)}`);
      }
    }
    if (!filed.length) {
      void vscode.window.showWarningMessage(`Teddy Office: nothing was filed for ${taskId}. Show Log says why.`);
      return 'Nothing was filed.';
    }
    await store.mutateTasks((q) => q.setFiles(taskId, files, now));
    const where = path.dirname(filed[0].path);
    const text = `📎 Filed ${filed.map((f) => f.name).join(', ')} in ${path.relative(root, where) || where}, with your OK.`;
    await store.appendBoard({ from: task.assignee, to: USER_ID, kind: 'post', text: truncate(text, 300), taskId });
    await store.appendLog(task.assignee, { type: 'system', text: truncate(text, 300), taskId });
    this.log.info(`${taskId}: ${text}`);
    await this.markRead([taskId]);
    const email = task.refs?.mail?.[0];
    const reply = !email ? null : this.replyDraftFor(task.id) ? 'The reply with it attached is already in your Outlook Drafts.' : await this.startFileReply(task, email, filed, 'ok');
    const said = `${text}${reply ? ` ${reply}` : ''}`;
    void vscode.window.showInformationMessage(`Teddy Office: ${said}`);
    this.scheduleUi('board');
    return said;
  }

  /** The reply draft the office started for a piece of work (Pito's "draft" task), unless it failed or was stopped. */
  private replyDraftFor(taskId: string): Task | undefined {
    return this.store?.tasks.all().find((t) => t.kind === 'draft' && t.parentId === taskId && t.status !== 'failed' && t.status !== 'stopped');
  }

  /**
   * The council passed work with a workbook that came from an email: Pito drafts the reply to it straight away, with
   * the workbook attached, so it's waiting in Outlook Drafts when the owner opens the result (never sent). Filing the
   * workbook in the client's folder still waits for his OK.
   */
  private async draftPassedReply(taskId: string): Promise<void> {
    const task = this.store?.tasks.get(taskId);
    const email = task?.refs?.mail?.[0];
    const files = (task?.files ?? []).filter((f) => existsSync(f.path));
    if (!task || !email || !files.length || task.needs || this.replyDraftFor(task.id)) {
      return;
    }
    const said = await this.startFileReply(task, email, files, 'passed');
    if (said) {
      this.log.info(`${task.id} passed the council: ${said}`);
    }
  }

  /** The reply to the email the work came from, drafted by Pito with the files attached (never sent). */
  private async startFileReply(task: Task, email: string, files: readonly TaskFile[], why: 'ok' | 'passed'): Promise<string | null> {
    const p2 = this.p2;
    const store = this.store;
    const pa = this.roster.find((b) => b.home === 'pa');
    const entry = p2?.mail.entry(email);
    if (!p2 || !store || !pa || !entry || !readSettings().mail.enabled) {
      return why === 'ok' ? 'Attach it to your reply yourself: the email it came from is no longer with the office.' : null;
    }
    const names = files.map((f) => f.name).join(', ');
    const draft = await store.mutateTasks((q) =>
      q.create(
        {
          assignee: pa.id,
          title: `Draft a reply: ${truncate(entry.subject || '(no subject)', 80)}`,
          body: [
            why === 'ok'
              ? `the owner OK'd ${this.nameOf(task.assignee)}'s work for ${p2.mail.describe(email)} and wants the reply drafted with ${files.length === 1 ? 'the file' : 'the files'} attached: ${names}.`
              : `The council passed ${this.nameOf(task.assignee)}'s work for ${p2.mail.describe(email)}. Draft the reply with ${files.length === 1 ? 'the file' : 'the files'} attached, ready for the owner to check and send: ${names}.`,
            '',
            `What the work found:\n${truncate(task.result ?? '', 3000)}`,
            '',
            "Read the email with read_email, then save the reply with draft_reply, in his voice: short, saying what's attached and anything they should know about it (the period, where the numbers come from). The office attaches the file to your draft. Never invent facts, and leave out anything that's only for the owner.",
          ].join('\n'),
          createdBy: pa.id,
          kind: 'draft',
          parentId: task.id,
          refs: { mail: [email], attach: files.map((f) => f.path) },
        },
        nowIso(),
      ),
    );
    this.kickSoon();
    this.scheduleUi('inTray');
    return `${pa.name} is drafting the reply with it attached (${draft.id}); it goes in your Outlook Drafts, never sent.`;
  }

  /** Send Finished Work to the Council: pick one of today's (or recent) finished results. */
  async sendToCouncil(): Promise<void> {
    await this.init();
    const store = this.requireStore();
    const council = this.p2?.council;
    if (!store || !council) {
      return;
    }
    const recent = store.tasks
      .all()
      .filter((t) => t.status === 'done' && !!t.result?.trim() && !council.caseForTask(t.id) && !['mail', 'research', 'review', 'revision'].includes(t.kind ?? ''))
      .sort((a, b) => (b.finishedAt ?? b.updatedAt).localeCompare(a.finishedAt ?? a.updatedAt))
      .slice(0, 30);
    if (recent.length === 0) {
      void vscode.window.showInformationMessage('Teddy Office: there is no finished work the council hasn\'t seen.');
      return;
    }
    const pick = await vscode.window.showQuickPick(
      recent.map((t) => ({
        label: `${t.id}: ${t.title}`,
        description: `${this.nameOf(t.assignee)} · ${localStamp(new Date(t.finishedAt ?? t.updatedAt))}`,
        detail: truncate(oneLine(t.result ?? ''), 160),
        id: t.id,
      })),
      { title: 'Send finished work to the council', placeHolder: 'The council reviews it, and it comes back to your in-tray with the verdict' },
    );
    if (!pick) {
      return;
    }
    const problem = await council.send(pick.id);
    if (problem) {
      void vscode.window.showWarningMessage(`Teddy Office: ${problem}`);
    } else {
      void vscode.window.showInformationMessage(`Teddy Office: ${pick.id} is with the council. It comes back to your in-tray with the verdict.`);
      this.kickSoon();
    }
  }

  /** Check Bear Models: a tiny request (and a tiny tool call) to every model the roster uses. */
  async checkModels(): Promise<string> {
    await this.init();
    const settings = readSettings();
    this.models.invalidate();
    const groups = new Map<string, { model: vscode.LanguageModelChat | undefined; note: string | null; bears: string[] }>();
    for (const bear of this.roster) {
      const pick = await this.models.pick(bear.model, settings.defaultModel);
      const key = pick.model?.id ?? `none:${bear.model}`;
      const group = groups.get(key) ?? { model: pick.model, note: pick.note, bears: [] };
      group.bears.push(bear.name);
      groups.set(key, group);
    }
    const lines: string[] = [];
    const cts = new vscode.CancellationTokenSource();
    const timer = setTimeout(() => cts.cancel(), 180_000);
    try {
      const results = await Promise.all(
        [...groups.values()].map(async (g) => ({ g, check: g.model ? await checkModel(g.model, cts.token) : (null as ModelCheck | null) })),
      );
      for (const { g, check } of results) {
        const who = g.bears.join(', ');
        if (!g.model || !check) {
          lines.push(`✗ ${who}: no model (${g.note ?? 'none available'})`);
          continue;
        }
        const name = `${g.model.name} (${g.model.id})`;
        if (!check.ok) {
          lines.push(`✗ ${who}: ${name} failed: ${truncate(check.error ?? '', 200)}`);
          continue;
        }
        const tools = check.tools ? 'tools work' : `no tool calls (${truncate(check.toolError ?? '', 120)})`;
        lines.push(`✓ ${who}: ${name} answered "${check.reply}" in ${(check.ms / 1000).toFixed(1)} s; ${tools}${g.note ? `. Note: ${g.note}` : ''}`);
      }
    } finally {
      clearTimeout(timer);
      cts.dispose();
    }
    const report = lines.join('\n');
    this.log.info(`Model check:\n${report}`);
    this.warmModels();
    return report;
  }

  /** Takes results out of your in-tray. */
  async markRead(taskIds: readonly string[]): Promise<void> {
    const store = this.store;
    const unread = taskIds.filter((id) => {
      const t = store?.tasks.get(id);
      return t && t.status === 'done' && !t.resultReadAt;
    });
    if (!store || unread.length === 0) {
      return;
    }
    await store.mutateTasks((q) => {
      for (const id of unread) {
        q.markRead(id, nowIso());
      }
    });
  }

  /** Saves where the furniture stands (build mode). Anything malformed is refused whole, never half-saved. */
  async saveLayout(raw: unknown): Promise<void> {
    const store = this.requireStore();
    if (!store) {
      return;
    }
    const { items, problems } = parseLayout(raw);
    if (!items || items.length === 0 || problems.length > 0) {
      this.log.warn(`Didn't save the office layout: ${problems.join(' ') || 'it had no furniture.'}`);
      return;
    }
    await store.writeLayout(items);
    this.log.info(`Saved the office layout (${items.length} pieces of furniture).`);
  }

  /** The bear maker: saves a new fur colour or accessory to the roster. */
  async customiseBear(bearId: string, fur: unknown, accessory: unknown): Promise<void> {
    const roster = rawRoster();
    const entry = roster.find((b) => typeof b.name === 'string' && slugify(b.name) === bearId);
    if (!entry) {
      void vscode.window.showWarningMessage(`Couldn't find ${this.nameOf(bearId)} in teddyOffice.bears.`);
      return;
    }
    if (isHexColor(fur)) {
      entry.fur = fur.toUpperCase();
    }
    if (typeof accessory === 'string' && (ACCESSORIES as readonly string[]).includes(accessory)) {
      entry.accessory = accessory;
    }
    await saveRoster(roster);
    await this.reloadRoster();
  }

  /** Pito's post round now (Check Mail Now, the post box, or Pito dropped at it). */
  async checkMail(): Promise<void> {
    await this.init();
    const s = readSettings().mail;
    if (!this.p2 || !this.requireStore()) {
      return;
    }
    if (!s.enabled) {
      void vscode.window.showInformationMessage('Email is off. Turn on teddyOffice.mail.enabled to let Pito read your Inbox through classic Outlook.', 'Open Settings').then((c) => {
        if (c) {
          void vscode.commands.executeCommand('workbench.action.openSettings', 'teddyOffice.mail');
        }
      });
      return;
    }
    await this.p2.mail.checkNow();
  }

  async checkDataDesk(): Promise<void> {
    await this.init();
    const s = readSettings().dataDesk;
    if (!this.p2 || !this.requireStore()) {
      return;
    }
    if (!s.enabled || !s.folder) {
      void vscode.window.showInformationMessage('The Data Desk is off. Set teddyOffice.dataDesk.enabled and teddyOffice.dataDesk.folder.', 'Open Settings').then((c) => {
        if (c) {
          void vscode.commands.executeCommand('workbench.action.openSettings', 'teddyOffice.dataDesk');
        }
      });
      return;
    }
    await this.p2.dataDesk.checkNow();
  }

  /** Runs the bridge's check: Python, Outlook (counts only) and the Data Desk sign-in. */
  async checkConnections(): Promise<string> {
    const s = readSettings();
    const planner = this.p2?.planner.enabled() ?? false;
    type Part = { ok: boolean; error?: string; accounts?: number; inbox?: number; unread?: number; mode?: string; openTickets?: number; plan?: string; bucket?: string };
    try {
      const report = await this.bridge.call<{ python: string; outlook?: Part; dataDesk?: Part; planner?: Part }>(
        'check',
        {
          outlook: true,
          folder: s.dataDesk.enabled || planner ? s.dataDesk.folder : '',
          dataDesk: s.dataDesk.enabled,
          ...(planner ? { plan: s.planner.plan, bucket: s.planner.bucket } : {}),
        },
        180_000,
      );
      const lines = [`Python ${report.python}: OK.`];
      const o = report.outlook;
      lines.push(o?.ok ? `Outlook: OK (${o.accounts} account(s); Inbox ${o.inbox} items, ${o.unread} unread).` : `Outlook: not working (${o?.error ?? 'no answer'}).`);
      if (report.dataDesk) {
        const d = report.dataDesk;
        lines.push(d.ok ? `Data Desk: OK (${d.mode} mode, ${d.openTickets} open ticket(s) assigned to you).` : `Data Desk: not working (${d.error}).`);
      } else {
        lines.push('Data Desk: off.');
      }
      if (report.planner) {
        const p = report.planner;
        lines.push(p.ok ? `Planner: OK ("${p.plan}", bucket "${p.bucket}").` : `Planner: not working (${p.error}).`);
      } else {
        lines.push(`Planner: off${this.p2?.planner.unavailable() ? ` (${this.p2.planner.unavailable()})` : ''}.`);
      }
      this.log.info(`Connection check: ${lines.join(' ')}`);
      return lines.join(' ');
    } catch (err) {
      const message = `The bridge couldn't run: ${errorMessage(err)}`;
      this.log.warn(message);
      return message;
    }
  }

  /**
   * Trial Post Round: you pick stored emails and a model, Pito sorts them for real in a throwaway copy of the
   * office, and the report shows what he would have done. Nothing reaches Outlook, the office or the Data Desk.
   */
  async trialPostRound(): Promise<void> {
    await this.init();
    const store = this.requireStore();
    const pa = this.roster.find((b) => b.home === 'pa');
    if (!store || this.trial) {
      if (this.trial) {
        void vscode.window.showInformationMessage('Teddy Office: a trial post round is already running.');
      }
      return;
    }
    if (!pa) {
      void vscode.window.showWarningMessage('Teddy Office: no bear has "home": "pa" to sort the post.');
      return;
    }
    const index = parseMailIndex(await store.readJson(OFFICE_FILES.mailIndex));
    if (index.messages.length === 0) {
      void vscode.window.showInformationMessage(
        `Teddy Office: ${pa.name} hasn't fetched any email yet. Switch email on (teddyOffice.mail.enabled) and let him do a post round first.`,
      );
      return;
    }
    const emails = await this.askTrialEmails(index, readSettings().mail.maxPerRound);
    const model = emails ? await this.askTrialModel(pa) : undefined;
    if (!emails || model === undefined) {
      return;
    }
    try {
      const { report, summary } = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Trial post round: ${pa.name} is sorting ${emails.length} email(s); nothing will be changed`, cancellable: true },
        (_progress, token) => this.runTrial(emails, model, token),
      );
      void vscode.window.showInformationMessage(`Trial post round: ${summary}`);
      await this.showReport(report);
    } catch (err) {
      void vscode.window.showErrorMessage(`Teddy Office: the trial post round failed: ${errorMessage(err)}`);
    }
  }

  /** The Markdown preview if the built-in Markdown extension is there, else the file itself. */
  private async showReport(file: string): Promise<void> {
    const uri = vscode.Uri.file(file);
    try {
      await vscode.commands.executeCommand('markdown.showPreview', uri);
    } catch {
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri)).then(undefined, (err: unknown) =>
        this.log.warn(`Couldn't open the trial report ${file}: ${errorMessage(err)}`),
      );
    }
  }

  private async askTrialEmails(index: MailIndex, perRound: number): Promise<string[] | undefined> {
    const ticked = new Set(pickTrialEmails(index, perRound));
    const newest = [...index.messages].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)).slice(0, 60);
    const picked = await vscode.window.showQuickPick(
      newest.map((m) => ({
        label: m.subject || '(no subject)',
        description: `${m.id} · ${m.from}`,
        detail: `${localTime(m.receivedAt)}${m.actions.length ? ` · already: ${m.actions.join('; ')}` : ''}`,
        picked: ticked.has(m.id),
        id: m.id,
      })),
      { canPickMany: true, title: 'Trial post round: which emails?', placeHolder: `The newest ${ticked.size} are ticked. Nothing will be changed in Outlook or the office.` },
    );
    const max = Math.max(perRound * 2, 8);
    if (picked && picked.length > max) {
      void vscode.window.showWarningMessage(`Teddy Office: pick up to ${max} emails for one trial round.`);
      return undefined;
    }
    return picked?.length ? picked.map((p) => p.id) : undefined;
  }

  /** '' for the bear's own model, a model id, or undefined if you cancelled. */
  private async askTrialModel(pa: BearConfig): Promise<string | undefined> {
    const own = await this.models.pick(pa.model, readSettings().defaultModel);
    const models = await this.models.list();
    const picked = await vscode.window.showQuickPick(
      [
        { label: `${pa.name}'s own model`, description: own.model ? own.model.name : 'none available', value: '' },
        ...models.map((m) => ({ label: m.name, description: m.id, value: m.id })),
      ],
      { title: 'Trial post round: which model?', placeHolder: 'Try another model to compare, or keep his own.' },
    );
    return picked?.value;
  }

  /** Runs a trial, saves its report in .teddy-office/trials/ and counts its tokens against the day's budget. */
  private async runTrial(emails: readonly string[], model: string, token?: vscode.CancellationToken): Promise<{ report: string; summary: string }> {
    const store = this.store;
    const pa = this.roster.find((b) => b.home === 'pa');
    if (!store || !pa) {
      throw new Error(store ? 'no bear has "home": "pa" to sort the post.' : 'the office is still starting up.');
    }
    if (this.trial) {
      throw new Error('a trial post round is already running.');
    }
    const cts = new vscode.CancellationTokenSource();
    const hook = token?.onCancellationRequested(() => cts.cancel());
    this.trial = cts;
    try {
      const findings = await runTrialRound(this.trialDeps(store), { emails, model }, cts.token);
      // The tokens were real, so the day's budget and the usage meter count them.
      if (findings.tokens > 0) {
        await store.addTokens(pa.id, findings.tokens);
        this.scheduleUi('usage', 'bears');
      }
      const dir = path.join(store.root, 'trials');
      await fs.mkdir(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
      const report = path.join(dir, `trial-${stamp}.md`);
      await fs.writeFile(report, trialMarkdown(findings), 'utf8');
      const summary = trialSummary(findings);
      this.log.info(`Trial post round: ${summary} Report: ${report}`);
      return { report, summary };
    } finally {
      hook?.dispose();
      cts.dispose();
      this.trial = undefined;
    }
  }

  private trialDeps(store: OfficeStore): TrialDeps {
    return {
      live: store,
      bridge: this.bridge,
      log: this.log,
      models: this.models,
      access: this.context.languageModelAccessInformation,
      jsonOnlyModels: this.jsonOnlyModels,
      settings: () => readSettings(),
      roster: () => this.roster,
      nameOf: (id) => this.nameOf(id),
      dailyUsed: () => this.dailyUsed(),
      newWorkStatus: () => this.p2?.plan.newWorkStatus() ?? 'queued',
      roots: () => this.roots(),
      findFiles: (glob, max) => this.findFiles(glob, max),
      shuttingDown: () => this.shuttingDown,
    };
  }

  /**
   * Development only: requests written to .teddy-office/dev/ run without any clicks, and the outcome goes next to
   * them. trial-request.json ({"emails": [...], "model": "..."}, both optional) runs a trial post round;
   * resort-request.json ({}) runs Sort Today's Post Again; show-request.json ({}) opens the Work board;
   * continue-request.json ({"taskIds": [...]}) presses Continue; models-request.json ({}) runs Check Bear Models
   * (models-done.json); council-request.json ({"taskId": "T-0001"}) sends finished work to the council
   * (council-done.json); bau-request.json ({"action": "check"}) runs a BAU command (bau-done.json);
   * summary-request.json ({}) emails you the summary now (summary-done.json); sortinbox-request.json ({}) runs Sort My
   * Inbox (sortinbox-done.json); reply-request.json ({"replies": [{"taskId", "text"}]}) presses Reply on each task
   * (reply-done.json). Used to tune the bears against real email.
   */
  private devRequest(file: string): 'trial' | 'resort' | 'show' | 'continue' | 'models' | 'council' | 'bau' | 'summary' | 'sortinbox' | 'reply' | null {
    if (this.context.extensionMode !== vscode.ExtensionMode.Development || !this.store) {
      return null;
    }
    const rel = path.relative(this.store.root, file).toLowerCase();
    const kinds = {
      trial: 'trial-request.json',
      resort: 'resort-request.json',
      show: 'show-request.json',
      continue: 'continue-request.json',
      models: 'models-request.json',
      council: 'council-request.json',
      bau: 'bau-request.json',
      summary: 'summary-request.json',
      sortinbox: 'sortinbox-request.json',
      reply: 'reply-request.json',
    } as const;
    return (Object.keys(kinds) as (keyof typeof kinds)[]).find((k) => rel === path.join('dev', kinds[k])) ?? null;
  }

  /** Reads and removes a dev request; null if it's gone or still being written (a later change event brings it back). */
  private async takeDevRequest(file: string): Promise<unknown> {
    try {
      const request: unknown = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
      await fs.rm(file, { force: true });
      return request ?? {};
    } catch {
      return null;
    }
  }

  private async trialFromFile(file: string): Promise<void> {
    const store = this.store;
    const request = await this.takeDevRequest(file);
    if (request === null) {
      return;
    }
    const done = path.join(path.dirname(file), 'trial-done.json');
    let outcome: Record<string, unknown>;
    try {
      const asked = isRecord(request) && Array.isArray(request.emails) ? request.emails.filter((e): e is string => typeof e === 'string') : [];
      const index = parseMailIndex(store ? await store.readJson(OFFICE_FILES.mailIndex) : null);
      const emails = asked.length ? asked : pickTrialEmails(index, readSettings().mail.maxPerRound);
      const model = isRecord(request) && typeof request.model === 'string' ? request.model : '';
      outcome = { ok: true, ...(await this.runTrial(emails, model)) };
    } catch (err) {
      outcome = { ok: false, error: errorMessage(err) };
      this.log.warn(`Trial post round (from ${file}) failed: ${errorMessage(err)}`);
    }
    await fs.writeFile(done, JSON.stringify(outcome, null, 2) + '\n', 'utf8');
  }

  private async resortFromFile(file: string): Promise<void> {
    const request = await this.takeDevRequest(file);
    if (request === null) {
      return;
    }
    const emails = isRecord(request) && Array.isArray(request.emails) ? request.emails.filter((e): e is string => typeof e === 'string') : [];
    let outcome: Record<string, unknown>;
    try {
      outcome = { ok: true, emails: emails.length ? await this.resortChosen(emails) : await this.resortMail(false) };
    } catch (err) {
      outcome = { ok: false, error: errorMessage(err) };
    }
    await fs.writeFile(path.join(path.dirname(file), 'resort-done.json'), JSON.stringify(outcome, null, 2) + '\n', 'utf8');
  }

  /** What the office already did with an email, in words for Pito: a proposal that was never carried out says so. */
  private describeAction(action: string): string {
    const m = /^(Data Desk ticket proposed|reply question asked) \((A-\d+)\)/.exec(action);
    const status = m ? this.p2?.approvals.statusOf(m[2]) : null;
    return m && (status === 'discarded' || status === 'failed') ? `${action}: never carried out (${status})` : action;
  }

  /** These emails go through Pito again with his current rules: the requests that never got going, say. */
  async resortChosen(ids: readonly string[]): Promise<number> {
    await this.init();
    const p2 = this.p2;
    if (!p2 || !this.requireStore()) {
      return 0;
    }
    return p2.mail.resortEmails(
      ids,
      (id) => p2.plan.notesFor(id),
      (a) => this.describeAction(a),
      `These ${ids.length} email(s) asked for work that never got going: their Data Desk proposals were never logged and no bear started on them. Go through them again with your current rules, and start what's still needed.`,
    );
  }

  private async showFromFile(file: string): Promise<void> {
    if ((await this.takeDevRequest(file)) !== null) {
      await this.showWork();
    }
  }

  /** continue-request.json ({"taskIds": [...]}): the same as Continue on each task. */
  private async continueFromFile(file: string): Promise<void> {
    const request = await this.takeDevRequest(file);
    const ids = isRecord(request) && Array.isArray(request.taskIds) ? request.taskIds.filter((id): id is string => typeof id === 'string') : [];
    for (const id of ids) {
      await this.retryTask(id);
    }
  }

  /** reply-request.json ({"replies": [{"taskId": "T-0305", "text": "…"}]}): the same as Reply on each task. */
  private async replyFromFile(file: string): Promise<void> {
    const request = await this.takeDevRequest(file);
    const replies = isRecord(request) && Array.isArray(request.replies) ? request.replies.filter(isRecord) : [];
    const outcome: Record<string, unknown>[] = [];
    for (const r of replies) {
      const taskId = typeof r.taskId === 'string' ? r.taskId : '';
      const done = await this.replyToTask(taskId, typeof r.text === 'string' ? r.text : '');
      outcome.push({ taskId, ...(done ? { newTaskId: done.taskId, followUp: done.followUp } : { error: 'not replied to' }) });
    }
    await fs.writeFile(path.join(path.dirname(file), 'reply-done.json'), JSON.stringify(outcome, null, 2) + '\n', 'utf8');
  }

  private async modelsFromFile(file: string): Promise<void> {
    if ((await this.takeDevRequest(file)) === null) {
      return;
    }
    let outcome: Record<string, unknown>;
    try {
      outcome = { ok: true, report: (await this.checkModels()).split('\n') };
    } catch (err) {
      outcome = { ok: false, error: errorMessage(err) };
    }
    await fs.writeFile(path.join(path.dirname(file), 'models-done.json'), JSON.stringify(outcome, null, 2) + '\n', 'utf8');
  }

  private async councilFromFile(file: string): Promise<void> {
    const request = await this.takeDevRequest(file);
    const taskId = isRecord(request) && typeof request.taskId === 'string' ? request.taskId : '';
    if (request === null) {
      return;
    }
    let outcome: Record<string, unknown>;
    try {
      const problem = this.p2 ? await this.p2.council.send(taskId) : 'The office is still starting.';
      outcome = problem ? { ok: false, error: problem } : { ok: true, caseId: this.p2?.council.caseForTask(taskId)?.id ?? null };
      this.kickSoon();
    } catch (err) {
      outcome = { ok: false, error: errorMessage(err) };
    }
    await fs.writeFile(path.join(path.dirname(file), 'council-done.json'), JSON.stringify(outcome, null, 2) + '\n', 'utf8');
  }

  /** Sort Today's Post Again: Pito goes through today's emails with his current rules and hands out what's missing. */
  async resortMail(tell = true): Promise<number> {
    await this.init();
    const p2 = this.p2;
    if (!p2 || !this.requireStore()) {
      return 0;
    }
    if (!readSettings().mail.enabled) {
      if (tell) {
        void vscode.window.showInformationMessage('Teddy Office: email is off. Turn on teddyOffice.mail.enabled first.');
      }
      return 0;
    }
    const count = await p2.mail.resortToday((id) => p2.plan.notesFor(id), (a) => this.describeAction(a));
    if (tell) {
      void vscode.window.showInformationMessage(
        count ? `Teddy Office: Pito is sorting today's ${count} email(s) again, and handing out the work in them.` : 'Teddy Office: there are no emails from today to sort again.',
      );
    }
    return count;
  }

  /** Sort My Inbox: everything still sitting in the Inbox goes through Pito, who puts each email in its folder. */
  async sortInbox(tell = true): Promise<number> {
    await this.init();
    const p2 = this.p2;
    if (!p2 || !this.requireStore()) {
      return 0;
    }
    if (!p2.mail.sorting()) {
      if (tell) {
        void vscode.window.showInformationMessage('Teddy Office: sorting is off. Turn on teddyOffice.mail.enabled and teddyOffice.mail.tidy, with your folders in teddyOffice.mail.sortFolders.');
      }
      return 0;
    }
    const done = await p2.mail.sortInbox((id) => p2.plan.notesFor(id), (a) => this.describeAction(a));
    this.log.info(`Sort My Inbox: ${done.emails} email(s) for Pito to sort, ${done.summaries} earlier summar${done.summaries === 1 ? 'y' : 'ies'} filed in FYI.`);
    if (tell) {
      void vscode.window.showInformationMessage(
        done.emails ? `Teddy Office: Pito is putting the ${done.emails} email(s) in your Inbox into their folders.` : "Teddy Office: there's nothing in your Inbox for Pito to sort.",
      );
    }
    return done.emails;
  }

  private async sortInboxFromFile(file: string): Promise<void> {
    if ((await this.takeDevRequest(file)) === null) {
      return;
    }
    let outcome: Record<string, unknown>;
    try {
      outcome = { ok: true, emails: await this.sortInbox(false) };
    } catch (err) {
      outcome = { ok: false, error: errorMessage(err) };
    }
    await fs.writeFile(path.join(path.dirname(file), 'sortinbox-done.json'), JSON.stringify(outcome, null, 2) + '\n', 'utf8');
  }

  /** Stop All held the office; on Resume the post round, the screen, research and the stand-up catch up. */
  private pokeServices(): void {
    const p2 = this.p2;
    if (p2) {
      void p2.plan.poke().then(() => Promise.all([p2.mail.poke(), p2.dataDesk.poke(), p2.research.poke()]));
    }
  }

  /** Research Now: Beartholemew starts a research round straight away. */
  async researchNow(): Promise<void> {
    await this.init();
    const p2 = this.p2;
    if (!p2 || !this.requireStore()) {
      return;
    }
    const message = await p2.research.runNow();
    void vscode.window.showInformationMessage(`Teddy Office: ${message}`);
  }

  /** The BAU commands: check the register, start one of Bearistotle's rounds, write the workbook, open the register. */
  async bau(action: BauAction): Promise<string> {
    await this.init();
    const p2 = this.p2;
    const store = this.requireStore();
    if (!p2 || !store) {
      return '';
    }
    switch (action) {
      case 'check':
        return `BAU check: ${await p2.bau.checkNow()}`;
      case 'morning':
      case 'improve':
      case 'discover':
        return p2.bau.startRound(action);
      case 'export':
        return `the BAU register workbook is at ${await p2.bau.exportRegister()}`;
      case 'open': {
        const file = path.join(store.root, OFFICE_FILES.bau);
        try {
          await fs.access(file);
        } catch {
          await store.writeJson(OFFICE_FILES.bau, { version: 1, updatedAt: localStamp(), pieces: [] });
        }
        await vscode.window.showTextDocument(vscode.Uri.file(file));
        return '';
      }
    }
  }

  private async bauFromFile(file: string): Promise<void> {
    const request = await this.takeDevRequest(file);
    if (request === null) {
      return;
    }
    const action = isRecord(request) && BAU_ACTIONS.includes(request.action as BauAction) ? (request.action as BauAction) : 'check';
    let outcome: Record<string, unknown>;
    try {
      outcome = { ok: true, action, message: await this.bau(action) };
    } catch (err) {
      outcome = { ok: false, action, error: errorMessage(err) };
    }
    await fs.writeFile(path.join(path.dirname(file), 'bau-done.json'), JSON.stringify(outcome, null, 2) + '\n', 'utf8');
  }

  /** Emails you the summary now (to your own address only). Resolves to a line saying what happened. */
  async sendSummary(): Promise<string> {
    await this.init();
    const p2 = this.p2;
    if (!p2) {
      return 'the office has no workspace open, so there is nothing to summarise';
    }
    return p2.summary.send('now');
  }

  private async summaryFromFile(file: string): Promise<void> {
    if ((await this.takeDevRequest(file)) === null) {
      return;
    }
    let outcome: Record<string, unknown>;
    try {
      outcome = { ok: true, message: await this.sendSummary(), ...this.p2?.summary.view() };
    } catch (err) {
      outcome = { ok: false, error: errorMessage(err) };
    }
    await fs.writeFile(path.join(path.dirname(file), 'summary-done.json'), JSON.stringify(outcome, null, 2) + '\n', 'utf8');
  }

  private postEvent(e: OfficeEvent): void {
    this.panel?.post({ type: 'event', event: e });
  }

  // ---- scheduling -------------------------------------------------------------------------

  private kickSoon(): void {
    this.kickTimer ??= setTimeout(() => {
      this.kickTimer = undefined;
      this.kick();
    }, 50);
  }

  /** Starts the next queued task for every bear that is free, not held, and within the daily budget. */
  private kick(): void {
    const store = this.store;
    const runner = this.runner;
    if (!store || !runner || this.paused || this.shuttingDown) {
      return;
    }
    const limits = readSettings().limits;
    for (const bear of this.roster) {
      if (this.running.has(bear.id) || isHeld(store.getState(bear.id))) {
        continue;
      }
      const next = store.tasks.nextQueuedFor(bear.id);
      if (!next) {
        continue;
      }
      const hit = checkCanStart(this.dailyUsed(), limits);
      if (hit) {
        void this.setBear(bear.id, { status: 'waiting', statusText: hit.message, waitReason: 'budget' });
        continue;
      }
      this.start(bear, next.id, runner);
    }
  }

  private start(bear: BearConfig, taskId: string, runner: TaskRunner): void {
    const cts = new vscode.CancellationTokenSource();
    this.running.set(bear.id, { cts, taskId, steps: 0, tokens: 0 });
    this.scheduleUi('bears');
    void runner
      .run(bear, taskId, cts.token)
      .catch((err) => this.log.error(`${bear.name} couldn't run ${taskId}: ${errorMessage(err)}`))
      .finally(() => {
        if (this.running.get(bear.id)?.cts === cts) {
          this.running.delete(bear.id);
        }
        cts.dispose();
        this.scheduleUi('bears', 'detail');
        this.kickSoon();
      });
  }

  /** A bear holding in waiting/error goes back to idle (unless it's mid-task). */
  private async release(bearId: string): Promise<void> {
    const state = this.store?.getState(bearId);
    if (state && isHeld(state) && !this.running.has(bearId)) {
      await this.setBear(bearId, { status: 'idle', statusText: '', waitReason: null });
    }
  }

  /** Releases every bear waiting for this reason, e.g. when Copilot access is granted or a new day starts. */
  private async releaseHeld(...reasons: WaitReason[]): Promise<void> {
    const store = this.store;
    if (!store) {
      return;
    }
    for (const bear of this.roster) {
      const state = store.getState(bear.id);
      if (state.status === 'waiting' && state.waitReason !== null && reasons.includes(state.waitReason) && !this.running.has(bear.id)) {
        await this.setBear(bear.id, { status: 'idle', statusText: '', waitReason: null });
      }
    }
    this.kickSoon();
  }

  private async setBear(id: string, patch: Partial<BearState>): Promise<void> {
    if (!this.store) {
      return;
    }
    const active = patch.status !== undefined && patch.status !== 'sleeping';
    await this.store.patchState(id, active ? { ...patch, lastActive: nowIso() } : patch);
  }

  /** Every 30 seconds: start a new day's budget, let idle bears doze off, and try Copilot again for bears that couldn't reach it. */
  private async housekeeping(): Promise<void> {
    const store = this.store;
    if (!store) {
      return;
    }
    // The morning start script (scripts/start-office.py) looks at this to see whether the office is already open.
    if (!this.shuttingDown) {
      await store.writeJson(OFFICE_FILES.heartbeat, { at: nowIso(), pid: process.pid, workspace: path.dirname(store.root) }).catch(() => undefined);
    }
    const today = localDate();
    if (today !== this.today) {
      this.today = today;
      this.log.info('New day: the daily token budget has reset.');
      await this.releaseHeld('budget');
      this.scheduleUi('usage', 'bears');
    }
    const sleepAfter = readSettings().sleepAfterMinutes * 60_000;
    let retry = false;
    for (const bear of this.roster) {
      if (this.running.has(bear.id)) {
        continue;
      }
      const state = store.getState(bear.id);
      const last = Date.parse(state.lastActive);
      if (state.status === 'idle' && Number.isFinite(last) && Date.now() - last > sleepAfter) {
        await this.setBear(bear.id, { status: 'sleeping', statusText: 'Zzz… wake me with a task.' });
      } else if (offlineRetryDue(state, Date.now())) {
        await this.setBear(bear.id, { status: 'idle', statusText: '', waitReason: null });
        retry = true;
      }
    }
    if (retry) {
      this.kickSoon();
    }
    await this.councilSweep();
  }

  private async onConfigChanged(e: vscode.ConfigurationChangeEvent): Promise<void> {
    if (e.affectsConfiguration('teddyOffice.bears')) {
      await this.reloadRoster();
    }
    if (e.affectsConfiguration('teddyOffice.limits')) {
      // New limits: bears held by the budget or by a task's allowance carry on with their queue (a paused task
      // stays in the in-tray, to Continue).
      await this.releaseHeld('budget');
      await this.releaseHeld('limit');
    }
    if (e.affectsConfiguration('teddyOffice.bears') || e.affectsConfiguration('teddyOffice.defaultModel')) {
      // A bear whose model went missing tries again with the one you picked.
      await this.releaseHeld('no_model');
    }
    const p2 = this.p2;
    if (p2) {
      // The plan first, so work found straight away is proposed or queued by today's rules.
      if (['teddyOffice.plan', 'teddyOffice.workingHours', 'teddyOffice.mail', 'teddyOffice.dataDesk'].some((s) => e.affectsConfiguration(s))) {
        await p2.plan.poke();
      }
      if (e.affectsConfiguration('teddyOffice.mail')) {
        void p2.mail.poke();
      }
      if (e.affectsConfiguration('teddyOffice.dataDesk')) {
        void p2.dataDesk.poke();
      }
      if (e.affectsConfiguration('teddyOffice.research') || e.affectsConfiguration('teddyOffice.workingHours')) {
        void p2.research.poke();
      }
      if (e.affectsConfiguration('teddyOffice.council') || e.affectsConfiguration('teddyOffice.bears')) {
        // Switched off, or short of members: open cases are delivered as they are.
        await this.councilSweep();
      }
    }
    this.scheduleUi('bears', 'usage', 'office', 'detail', 'mail', 'dataDesk', 'inTray');
    this.scheduleWork();
    this.kickSoon();
  }

  // ---- store, watcher and webview -----------------------------------------------------------

  private onStoreChange(change: StoreChange): void {
    switch (change.kind) {
      case 'state':
        this.scheduleUi('bears', 'usage');
        if (change.bearId === this.selected) {
          this.scheduleUi('detail');
        }
        break;
      case 'tasks':
        this.scheduleUi('bears', 'detail', 'inTray', 'dataDesk');
        this.kickSoon();
        break;
      case 'board':
        this.scheduleUi('board');
        break;
      case 'layout':
        this.scheduleUi('layout');
        break;
      // Hand edits to the phase 2 files (the services refresh the view after their own writes).
      case 'mail':
        void this.p2?.mail.reload();
        break;
      case 'approvals':
        void this.p2?.approvals.reload();
        break;
      case 'plan':
      case 'briefing':
        void this.p2?.plan.reload();
        break;
      case 'datadesk':
        void this.p2?.dataDesk.reload();
        break;
      case 'council':
        void this.p2?.council.reload();
        this.scheduleWork();
        break;
      case 'bau':
        void this.p2?.bau.reload();
        break;
      case 'notes':
      case 'log':
        if (change.bearId === this.selected) {
          this.scheduleUi('detail');
        }
        this.scheduleWork();
        break;
      case 'persona':
        break;
    }
  }

  private watch(folder: vscode.WorkspaceFolder): void {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '.teddy-office/**'));
    const enqueue = (uri: vscode.Uri) => {
      this.watchQueue.add(uri.fsPath);
      this.watchTimer ??= setTimeout(() => void this.flushWatch(), 150);
    };
    this.disposables.push(watcher, watcher.onDidChange(enqueue), watcher.onDidCreate(enqueue), watcher.onDidDelete(enqueue));
  }

  private async flushWatch(): Promise<void> {
    this.watchTimer = undefined;
    const paths = [...this.watchQueue];
    this.watchQueue.clear();
    for (const p of paths) {
      const kind = this.devRequest(p);
      if (kind) {
        void {
          trial: () => this.trialFromFile(p),
          resort: () => this.resortFromFile(p),
          show: () => this.showFromFile(p),
          continue: () => this.continueFromFile(p),
          models: () => this.modelsFromFile(p),
          council: () => this.councilFromFile(p),
          bau: () => this.bauFromFile(p),
          summary: () => this.summaryFromFile(p),
          sortinbox: () => this.sortInboxFromFile(p),
          reply: () => this.replyFromFile(p),
        }[kind]();
        continue;
      }
      try {
        await this.store?.handleFileEvent(p);
      } catch (err) {
        this.log.warn(`Couldn't reload ${p}: ${errorMessage(err)}`);
      }
    }
  }

  private async onWebviewMessage(message: unknown): Promise<void> {
    if (!isRecord(message) || typeof message.type !== 'string') {
      return;
    }
    const bearId = typeof message.bearId === 'string' && this.bear(message.bearId) ? message.bearId : undefined;
    const taskId = typeof message.taskId === 'string' ? message.taskId : undefined;
    switch (message.type) {
      case 'ready':
        await this.init();
        await this.sendSnapshot();
        if (this.selected) {
          this.scheduleUi('detail');
        }
        if (this.pendingOverlay) {
          this.panel?.post({ type: 'show', overlay: this.pendingOverlay });
          this.pendingOverlay = null;
        }
        break;
      case 'workOpen':
        this.workOpen = message.open === true;
        this.pendingOverlay = null;
        if (this.workOpen) {
          await this.sendWork();
        }
        break;
      case 'okTasks': {
        const ids = Array.isArray(message.taskIds) ? message.taskIds.filter((id): id is string => typeof id === 'string') : [];
        await this.p2?.plan.approveTasks(ids);
        break;
      }
      case 'bauMark': {
        const p2 = this.p2;
        if (p2 && typeof message.pieceId === 'string' && (message.status === 'done' || message.status === 'skipped' || message.status === 'undo')) {
          try {
            const said = message.status === 'undo' ? await p2.bau.unmark(message.pieceId) : await p2.bau.mark(message.pieceId, message.status, '', 'the owner');
            this.log.info(`BAU: ${said}`);
          } catch (err) {
            this.log.warn(`BAU: couldn't mark ${message.pieceId}: ${errorMessage(err)}`);
            void vscode.window.showWarningMessage(`Teddy Office: couldn't mark ${message.pieceId}: ${errorMessage(err)}`);
          }
        }
        break;
      }
      case 'select':
        this.selected = bearId ?? null;
        if (this.selected) {
          this.scheduleUi('detail');
        }
        break;
      case 'sendTask': {
        const text = typeof message.text === 'string' ? message.text.trim().slice(0, MAX_TASK_TEXT) : '';
        if (!bearId || !text) {
          return;
        }
        const firstLine = text.split(/\r?\n/)[0].trim();
        const body = text === firstLine && firstLine.length <= 120 ? '' : text;
        // Ask: a question, answered straight away (a council bear checks the answer afterwards). Otherwise a job.
        const task = await this.createTask(bearId, firstLine || text, body, message.mode === 'ask' ? { kind: 'ask' } : {});
        if (task) {
          this.panel?.post({ type: 'sent', bearId, taskId: task.id });
        }
        break;
      }
      case 'stopBear':
        if (bearId) {
          this.stopBear(bearId);
        }
        break;
      case 'clearBear':
        if (bearId) {
          await this.clearBear(bearId);
        }
        break;
      case 'retryTask':
        if (taskId) {
          await this.retryTask(taskId);
        }
        break;
      case 'replyTask': {
        const text = typeof message.text === 'string' ? message.text : '';
        if (!taskId || !text.trim()) {
          return;
        }
        const outcome = await this.replyToTask(taskId, text);
        const assignee = outcome ? this.store?.tasks.get(outcome.taskId)?.assignee : undefined;
        if (outcome && assignee) {
          this.panel?.post({ type: 'sent', bearId: assignee, taskId: outcome.taskId, replyTo: taskId, followUp: outcome.followUp, continued: outcome.continued });
        }
        break;
      }
      case 'cancelTask':
        if (taskId) {
          await this.cancelTask(taskId);
        }
        break;
      case 'openResult':
        if (taskId) {
          await this.openResult(taskId);
        }
        break;
      case 'openTaskFile':
        if (taskId && typeof message.path === 'string') {
          await this.openTaskFile(taskId, message.path);
        }
        break;
      case 'fileResult':
        if (taskId) {
          await this.fileResult(taskId);
        }
        break;
      case 'openCouncil':
        if (typeof message.caseId === 'string') {
          await this.openCouncil(message.caseId);
        }
        break;
      case 'markRead':
        if (taskId) {
          await this.markRead([taskId]);
        }
        break;
      case 'markAllRead':
        await this.markRead(this.inTrayItems().flatMap((i) => (i.kind === 'result' && i.taskId ? [i.taskId] : [])));
        break;
      case 'okPlan': {
        const ids = Array.isArray(message.taskIds) ? message.taskIds.filter((id): id is string => typeof id === 'string') : [];
        await this.p2?.plan.ok(ids);
        break;
      }
      case 'dropProposal':
        if (taskId) {
          await this.p2?.plan.drop(taskId);
        }
        break;
      case 'approve':
        if (typeof message.approvalId === 'string') {
          await this.p2?.approvals.approve(message.approvalId);
        }
        break;
      case 'dismissApproval':
        if (typeof message.approvalId === 'string') {
          await this.p2?.approvals.dismiss(message.approvalId);
        }
        break;
      case 'saveLayout':
        await this.saveLayout(message.layout);
        break;
      case 'customise':
        if (bearId) {
          await this.customiseBear(bearId, message.fur, message.accessory);
        }
        break;
      case 'setSound':
        await vscode.workspace
          .getConfiguration('teddyOffice')
          .update('sound', message.on === true, vscode.ConfigurationTarget.Global);
        break;
      case 'openFile':
        if (bearId && (message.which === 'persona' || message.which === 'notes' || message.which === 'log')) {
          await this.openBearFile(bearId, message.which);
        }
        break;
      case 'command':
        if (typeof message.command === 'string' && (WEBVIEW_COMMANDS as readonly string[]).includes(message.command)) {
          await vscode.commands.executeCommand(`teddyOffice.${message.command}`);
        }
        break;
    }
  }

  private scheduleUi(...parts: UiPart[]): void {
    for (const part of parts) {
      this.pendingUi.add(part);
    }
    this.uiTimer ??= setTimeout(() => void this.flushUi(), 60);
    this.scheduleWork();
  }

  /** While the Work board is open it follows along, at most about once a second (it reads every bear's log). */
  private scheduleWork(): void {
    if (!this.workOpen || this.workTimer) {
      return;
    }
    this.workTimer = setTimeout(() => {
      this.workTimer = undefined;
      void this.sendWork();
    }, 1_000);
  }

  private async sendWork(): Promise<void> {
    try {
      const work = await this.workView();
      if (work && this.workOpen) {
        this.panel?.post({ type: 'work', work });
      }
    } catch (err) {
      this.log.warn(`Couldn't build the Work board: ${errorMessage(err)}`);
    }
  }

  private async workView(): Promise<WorkView | null> {
    const store = this.store;
    if (!store) {
      return null;
    }
    const logs = new Map<string, LogEntry[]>();
    await Promise.all(this.roster.map(async (b) => logs.set(b.id, await store.readLog(b.id, WORK_LOG_LINES))));
    const p2 = this.p2;
    const settings = readSettings();
    const council = p2?.council.workView(localDate());
    return buildWorkView({
      now: new Date(),
      roster: this.roster,
      state: (id) => store.getState(id),
      tasks: store.tasks.all(),
      mailEnabled: settings.mail.enabled,
      emails: p2?.mail.all() ?? [],
      notesFor: (id) => p2?.plan.notesFor(id) ?? [],
      approvalStatus: (id) => p2?.approvals.statusOf(id) ?? null,
      logs,
      budget: settings.limits.dailyBudget,
      nameOf: (id) => this.nameOf(id),
      council: council && (settings.council.enabled || council.open.length > 0 || council.today.length > 0) ? council : null,
      councilLabel: (id) => p2?.council.labelFor(id) ?? null,
      bau: p2?.bau.view() ?? null,
    });
  }

  /** Sends only the parts of the view that changed; the webview then diffs per bear. */
  private async flushUi(): Promise<void> {
    this.uiTimer = undefined;
    const parts = new Set(this.pendingUi);
    this.pendingUi.clear();
    this.updateStatusBar();
    const panel = this.panel;
    if (!panel) {
      return;
    }
    try {
      if (parts.has('office')) {
        panel.post({ type: 'office', office: this.officeView() });
      }
      if (parts.has('usage')) {
        panel.post({ type: 'usage', usage: this.usageView() });
      }
      if (parts.has('bears')) {
        panel.post({ type: 'bears', bears: this.bearViews() });
      }
      if (parts.has('board')) {
        panel.post({ type: 'board', board: await this.boardView() });
      }
      if (parts.has('layout')) {
        panel.post({ type: 'layout', layout: await this.layoutView() });
      }
      if (parts.has('inTray')) {
        panel.post({ type: 'inTray', items: this.inTrayItems() });
      }
      if (parts.has('mail') && this.p2) {
        panel.post({ type: 'mail', mail: this.p2.mail.view() });
      }
      if (parts.has('dataDesk') && this.p2) {
        panel.post({ type: 'dataDesk', dataDesk: this.p2.dataDesk.view() });
      }
      if (parts.has('detail') && this.selected) {
        const detail = await this.detailView(this.selected);
        if (detail) {
          panel.post({ type: 'detail', detail });
        }
      }
    } catch (err) {
      this.log.warn(`Couldn't refresh the office view: ${errorMessage(err)}`);
    }
  }

  private async sendSnapshot(): Promise<void> {
    const settings = readSettings();
    this.panel?.post({
      type: 'snapshot',
      bears: this.bearViews(),
      board: await this.boardView(),
      usage: this.usageView(),
      office: this.officeView(),
      layout: await this.layoutView(),
      inTray: this.inTrayItems(),
      mail: this.p2?.mail.view() ?? { enabled: settings.mail.enabled, checking: false, lastCheckedAt: null, lastError: null, today: 0, tidy: settings.mail.tidy },
      dataDesk: this.p2?.dataDesk.view() ?? { enabled: settings.dataDesk.enabled, mode: '', checking: false, checkedAt: null, lastError: null, tickets: [] },
    });
  }

  private async layoutView(): Promise<LayoutItem[] | null> {
    try {
      return (await this.store?.readLayout()) ?? null;
    } catch (err) {
      this.log.warn(`Couldn't read office.json: ${errorMessage(err)}`);
      return null;
    }
  }

  /** Your in-tray: the day's plan, things to OK, tasks that need you, notices, then new results, newest first. */
  /** What's in the in-tray, in its order; the tab shows the first 60 (the summary email reads them all). */
  private inTrayItems(limit = 60): InTrayItem[] {
    const store = this.store;
    if (!store) {
      return [];
    }
    const onRoster = new Set(this.roster.map((b) => b.id));
    const items: InTrayItem[] = [];
    const p2 = this.p2;
    if (p2?.plan.needsYou()) {
      const plan = p2.plan.view();
      const waiting = plan.items.filter((i) => i.status === 'proposed' || i.status === 'interrupted').length;
      const pa = this.roster.find((b) => b.home === 'pa');
      items.push({
        key: `plan:${plan.date}`,
        kind: 'plan',
        title: waiting
          ? `${plan.status === 'none' ? 'Waiting' : "Today's plan"}: ${waiting} task${waiting === 1 ? '' : 's'} waiting for your OK`
          : `Today's briefing (${plan.briefing.length} note${plan.briefing.length === 1 ? '' : 's'})`,
        bearId: pa?.id ?? null,
        bearName: pa?.name ?? 'The bears',
        note: null,
        updatedAt: nowIso(),
        plan,
      });
    }
    for (const a of p2?.approvals.openItems() ?? []) {
      const forBear = (a.kind === 'research.idea' || a.kind === 'bau.improvement') && typeof a.payload.bear === 'string' ? this.nameOf(a.payload.bear) : null;
      const notice = a.kind === 'mail.draft' || a.kind === 'bau.alert';
      const icons: Partial<Record<typeof a.kind, string>> = { 'research.idea': '💡', 'mail.draft': '📝', 'mail.reply': '✉️', 'bau.alert': '⏰', 'bau.rerun': '🔁', 'bau.improvement': '🔧', 'bau.piece': '📋' };
      const okLabels: Partial<Record<typeof a.kind, string>> = { 'bau.rerun': 'Run it now', 'bau.piece': 'Add to the register', 'mail.reply': 'Draft a reply' };
      const noLabels: Partial<Record<typeof a.kind, string>> = { 'bau.rerun': 'Leave it', 'mail.reply': 'No reply needed' };
      items.push({
        key: `approval:${a.id}`,
        kind: notice ? 'notice' : 'approval',
        title: a.title,
        bearId: a.bearId,
        bearName: this.nameOf(a.bearId),
        note: a.error,
        updatedAt: a.createdAt,
        taskId: a.taskId ?? undefined,
        ...(a.council ? { council: a.council } : {}),
        approval: {
          id: a.id,
          kind: a.kind,
          text: truncate(a.text, 3000),
          status: a.status,
          error: a.error,
          mode: a.kind.startsWith('dd.') ? (p2?.dataDesk.mode() ?? null) : null,
          icon: icons[a.kind] ?? '💬',
          okLabel: forBear ? `Give it to ${forBear}` : notice ? 'Seen' : (okLabels[a.kind] ?? 'OK and send'),
          noLabel: forBear ? 'Not for me' : (noLabels[a.kind] ?? 'Discard'),
        },
      });
    }
    for (const t of store.tasks.all()) {
      if (!onRoster.has(t.assignee)) {
        continue;
      }
      // The council deals with its own reviews that fail (the case goes on without them).
      const stuck = t.status === 'waiting' || t.status === 'interrupted' || (t.status === 'failed' && t.kind !== 'review');
      // A bear that can't deliver without the owner asked him (ask_john_paul): his answer is a Reply.
      const asks = t.status === 'done' && !!t.needs && resultIsYours(t) && !t.resultReadAt;
      const needsYou = stuck || asks;
      // Work with the council (or replaced by a revision) reaches the in-tray when the council is done with it.
      const newResult = t.status === 'done' && resultIsYours(t) && !t.resultReadAt && !p2?.council.holdsTask(t.id);
      if (needsYou || newResult) {
        const council = newResult ? p2?.council.noteFor(t.id) : null;
        const draft = t.files?.length ? this.replyDraftFor(t.id) : undefined;
        items.push({
          key: `task:${t.id}`,
          taskId: t.id,
          bearId: t.assignee,
          bearName: this.nameOf(t.assignee),
          title: t.title,
          kind: needsYou ? 'needsYou' : 'result',
          status: t.status,
          note: t.note,
          updatedAt: t.updatedAt,
          taskKind: t.kind ?? null,
          ...(asks ? { question: t.needs } : {}),
          ...(t.check ? { check: { by: this.nameOf(t.check.by), ok: t.check.ok, note: t.check.note } } : {}),
          ...(council ? { council } : {}),
          ...(t.files?.length
            ? {
                files: t.files.map((f) => ({ name: f.name, path: f.path, client: f.client, rows: f.sheets.reduce((n, s) => n + s.rows, 0), filed: !!f.filedAt })),
                email: t.refs?.mail?.[0] ?? null,
                ...(draft ? { drafted: draft.status === 'done' ? 'done' : 'drafting' } : {}),
              }
            : {}),
        });
      }
    }
    const order: Record<InTrayItem['kind'], number> = { plan: 0, approval: 1, needsYou: 2, notice: 3, result: 4 };
    return items.sort((a, b) => order[a.kind] - order[b.kind] || b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
  }

  private updateStatusBar(): void {
    const store = this.store;
    if (!store) {
      this.statusItem.hide();
      return;
    }
    const busy = this.running.size;
    const waiting = this.roster.filter((b) => isHeld(store.getState(b.id)) && !this.running.has(b.id)).length;
    const budget = readSettings().limits.dailyBudget;
    const parts = [busy > 0 ? `${busy} working` : 'Teddy Office'];
    if (waiting > 0) {
      parts.push(`${waiting} waiting`);
    }
    if (this.paused) {
      parts.push('paused');
    }
    this.statusItem.text = `\u{1F9F8} ${parts.join(' · ')}`;
    this.statusItem.tooltip = `Teddy Office: ${formatTokens(this.dailyUsed())} ${budget > 0 ? `of ${formatTokens(budget)} tokens used today` : 'tokens used today (no daily budget)'}. Click to open the office.`;
    this.statusItem.show();
  }

  // ---- views --------------------------------------------------------------------------------

  private realBearViews(): BearView[] {
    const store = this.store;
    const today = localDate();
    const settings = readSettings();
    return this.roster.map((bear) => {
      const state = store?.getState(bear.id) ?? defaultState(nowIso(), today);
      const run = this.running.get(bear.id);
      const current = run ? store?.tasks.get(run.taskId) : undefined;
      const { maxSteps, maxTaskTokens: maxTokens } = current ? taskLimits(current, settings) : settings.limits;
      const held = isHeld(state) && !run;
      const waitingOn = held ? this.heldTask(bear.id, state) : undefined;
      // A bear can list models in order; the note names the first choice when another one is in use.
      const wanted = firstChoice(bear.model || settings.defaultModel);
      const model = this.models.peek(bear.model, settings.defaultModel);
      return {
        id: bear.id,
        name: bear.name,
        role: bear.role,
        model: model?.name ?? (wanted || 'automatic'),
        modelNote: model?.note ? `${wanted} isn't available` : !wanted ? 'automatic' : null,
        fur: bear.fur,
        accessory: bear.accessory,
        home: bear.home,
        nightShift: bear.nightShift,
        sash: bear.sash,
        status: state.status,
        statusText: state.statusText,
        currentTask: current ? { id: current.id, title: current.title } : null,
        queued: store?.tasks.queuedFor(bear.id).length ?? 0,
        tokensToday: tokensToday(state, today),
        run: run ? { steps: run.steps, maxSteps, tokens: run.tokens, maxTokens } : null,
        held,
        heldTask: waitingOn ? { id: waitingOn.id, title: waitingOn.title, status: waitingOn.status } : null,
      };
    });
  }

  /**
   * The task a held bear is waiting on, when Continue or Retry would start it again: the one a limit or a Copilot
   * refusal paused, a restart interrupted or an error failed. Consent, a missing model and the daily budget clear up
   * without one.
   */
  private heldTask(bearId: string, state: BearState): Task | undefined {
    const status =
      state.waitReason === 'limit' || state.waitReason === 'blocked'
        ? 'waiting'
        : state.waitReason === 'interrupted'
          ? 'interrupted'
          : state.status === 'error'
            ? 'failed'
            : null;
    if (!status || !this.store) {
      return undefined;
    }
    return this.store.tasks
      .all()
      .filter((t) => t.assignee === bearId && t.status === status)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  }

  private bearViews(): BearView[] {
    const real = this.realBearViews();
    return this.demo.active ? real.map((view) => this.demo.applyBear(view)) : real;
  }

  private async boardView(): Promise<BoardItemView[]> {
    const messages = this.store ? await this.store.readBoard(BOARD_ITEMS) : [];
    const real: BoardItemView[] = messages.map((m) => ({
      id: m.id,
      ts: m.ts,
      from: this.party(m.from),
      to: m.to ? this.party(m.to) : null,
      text: truncate(m.text, 400),
      kind: m.kind,
      taskId: m.taskId,
    }));
    return this.demo.applyBoard(real);
  }

  private usageView(): UsageView {
    return { used: this.dailyUsed(), budget: readSettings().limits.dailyBudget, date: localDate() };
  }

  private officeView(): OfficeView {
    const settings = readSettings();
    return {
      paused: this.paused,
      demo: this.demo.active,
      hasWorkspace: this.store !== undefined,
      notice: this.notice,
      hours: settings.hours,
      sound: settings.sound,
      palette: settings.palette,
      cinematic: settings.cinematicCamera,
    };
  }

  private async detailView(bearId: string): Promise<DetailView | null> {
    const store = this.store;
    if (!store || !this.bear(bearId)) {
      return null;
    }
    const [notes, log] = await Promise.all([store.readNotes(bearId), store.readLog(bearId, LOG_LINES)]);
    const state = store.getState(bearId);
    // With nothing running, the task the bear is waiting on is its current task: Continue and Reply are right there.
    const current =
      store.tasks.all().find((t) => t.assignee === bearId && t.status === 'in_progress') ??
      (isHeld(state) && !this.running.has(bearId) ? this.heldTask(bearId, state) : undefined);
    return {
      bearId,
      notes: truncate(notes, NOTES_PREVIEW),
      notesTokens: estimateTokens(notes),
      log: log.map((e) => ({ ts: e.ts, type: e.type, text: truncate(e.text, 300), tokens: typeof e.tokens === 'number' ? e.tokens : null })),
      current: current ? this.taskItem(current) : null,
      queued: [...store.tasks.queuedFor(bearId), ...store.tasks.all().filter((t) => t.assignee === bearId && t.status === 'proposed')].map((t) => this.taskItem(t)),
      recent: store.tasks
        .recentFor(bearId, 9)
        .filter((t) => t.id !== current?.id)
        .slice(0, 8)
        .map((t) => this.taskItem(t)),
    };
  }

  private taskItem(t: Task): TaskItemView {
    return {
      id: t.id,
      title: t.title,
      body: truncate(t.body, 400),
      status: t.status,
      createdBy: this.nameOf(t.createdBy),
      result: t.result ? truncate(t.result, RESULT_PREVIEW) : null,
      resultTruncated: !!t.result && t.result.length > RESULT_PREVIEW,
      note: t.note,
      steps: t.steps,
      tokensUsed: t.tokensUsed,
      updatedAt: t.updatedAt,
      canRetry: RETRYABLE_STATUSES.includes(t.status),
      canCancel: t.status === 'queued' || t.status === 'proposed',
      canReply: t.status === 'done' || NOTE_STATUSES.includes(t.status),
    };
  }

  // ---- helpers --------------------------------------------------------------------------------

  private bear(id: string): BearConfig | undefined {
    return this.roster.find((b) => b.id === id);
  }

  private nameOf(id: string | null): string {
    if (!id) {
      return 'everyone';
    }
    if (id === USER_ID) {
      return 'you';
    }
    return this.bear(id)?.name ?? id;
  }

  private party(id: string): PartyView {
    if (id === USER_ID) {
      return { id, name: 'You', fur: null };
    }
    const bear = this.bear(id);
    return { id, name: bear?.name ?? id, fur: bear?.fur ?? null };
  }

  private dailyUsed(): number {
    return dailyUsed(this.store?.allStates() ?? [], localDate());
  }

  private requireStore(): OfficeStore | undefined {
    if (!this.store) {
      void vscode.window.showWarningMessage(`Teddy Office: ${this.notice ?? 'the office is still starting up.'}`);
    }
    return this.store;
  }

  private roots(): WorkspaceRoot[] {
    const workspace = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => ({ name: f.name, fsPath: f.uri.fsPath }));
    // Folders the bears may also read (never change): named by their full path, so a workspace-relative path
    // can never be taken for one of them.
    const read = readSettings()
      .readFolders.filter((f) => path.isAbsolute(f))
      .map((f) => ({ name: path.resolve(f), fsPath: path.resolve(f), readOnly: true }));
    return [...workspace, ...read];
  }

  private async findFiles(glob: string, maxResults: number): Promise<string[]> {
    const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file');
    const multiRoot = folders.length > 1;
    const found: string[] = [];
    for (const folder of folders) {
      if (found.length >= maxResults) {
        break;
      }
      const uris = await vscode.workspace.findFiles(
        new vscode.RelativePattern(folder, glob),
        '{**/node_modules/**,**/.git/**}',
        maxResults - found.length,
      );
      found.push(...uris.map((u) => vscode.workspace.asRelativePath(u, multiRoot)));
    }
    return found.sort((a, b) => a.localeCompare(b));
  }

  dispose(): void {
    // Running tasks are left "in_progress" on disk on purpose: next time they show as interrupted and you're offered a retry.
    this.shuttingDown = true;
    for (const run of this.running.values()) {
      run.cts.cancel();
    }
    this.trial?.cancel();
    if (this.workTimer) {
      clearTimeout(this.workTimer);
    }
    if (this.demo.active) {
      this.demo.stop();
    }
    for (const timer of [this.uiTimer, this.kickTimer, this.watchTimer]) {
      if (timer) {
        clearTimeout(timer);
      }
    }
    this.panel?.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.markClosed();
  }

  /**
   * A clean shutdown (the office's window closed, or VS Code quit) says so in the heartbeat, so the morning start
   * leaves the office closed. A crash, or a window that froze and was ended, can't: the morning start opens it again.
   * Written synchronously, because nothing waits for a promise here.
   */
  private markClosed(): void {
    const store = this.store;
    if (!store) {
      return;
    }
    try {
      const at = nowIso();
      const beat = { at, pid: process.pid, workspace: path.dirname(store.root), closedAt: at };
      writeFileSync(path.join(store.root, OFFICE_FILES.heartbeat), JSON.stringify(beat, null, 2) + '\n', 'utf8');
    } catch {
      // Best effort: without it, the morning start treats the office as having stopped and may open it again.
    }
  }
}
