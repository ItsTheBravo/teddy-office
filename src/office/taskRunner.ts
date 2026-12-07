import * as vscode from 'vscode';
import { AgentOutcome, AgentResult, runAgent, summarizeWithModel } from '../agent/bearAgent';
import { ModelService } from '../agent/models';
import { runTool, ToolEnv, ToolOutcome } from '../agent/tools';
import { Settings } from '../config';
import { hasDailyBudget, taskLimits } from '../core/budget';
import { lastWordFor } from '../core/council';
import { quotesSender } from '../core/filing';
import { handoffEmails } from '../core/mail';
import { wantsWorkbook } from '../core/outputs';
import { appendNoteEntry, applySummary, compactionPrompt, estimateTokens, fallbackCompact, needsCompaction } from '../core/memory';
import { WorkspaceRoot } from '../core/paths';
import { buildPrompt, buildToolSpecs, formatBoardLine } from '../core/prompt';
import { isOfflineError, offlineMessage } from '../core/state';
import { BearConfig, BearState, resultIsYours, Task, USER_ID } from '../core/types';
import { errorMessage, localDate, localStamp, nowIso, oneLine, truncate } from '../core/util';
import { OfficeStore } from '../store/officeStore';
import { buildExtraTools, ExtraTools, Phase2, runExtra } from './officeTools';
import { OfficeEvent } from './protocol';
import { ServiceLogger } from './serviceHost';

/** What the runner needs from the office. */
export interface RunnerHost {
  readonly store: OfficeStore;
  readonly log: ServiceLogger;
  readonly models: ModelService;
  readonly access: vscode.LanguageModelAccessInformation;
  readonly jsonOnlyModels: Set<string>;
  settings(): Settings;
  roster(): readonly BearConfig[];
  nameOf(id: string | null): string;
  dailyUsed(): number;
  setBear(id: string, patch: Partial<BearState>): Promise<void>;
  progress(bearId: string, steps: number, tokens: number): void;
  roots(): WorkspaceRoot[];
  findFiles(glob: string, maxResults: number): Promise<string[]>;
  /** A bear created a task for another bear: time to look at the queue again. */
  queueChanged(): void;
  /** VS Code is closing: leave running tasks "in_progress" so they show as interrupted next time. */
  shuttingDown(): boolean;
  /** Something the bears should act out in the office view. */
  event(e: OfficeEvent): void;
  /** Email, the Data Desk, approvals and the plan, once the office is open. */
  phase2(): Phase2 | null;
  /** A task ended (after its status is saved). */
  taskFinished(task: Task, outcome: AgentOutcome['kind']): Promise<void>;
  /** This task, once done, goes to the council rather than the in-tray. */
  councilTakes(task: Task): boolean;
}

const NO_EXTRAS: ExtraTools = { specs: [], handlers: new Map(), context: [], handoffEmail: false };

/** Who a task is "from" in the briefing. */
function fromWhom(task: Task, nameOf: (id: string) => string): string {
  if (task.kind === 'mail') {
    return 'your standing duty: the post round';
  }
  if (task.kind === 'research') {
    return 'your standing duty: the research round';
  }
  if (task.kind === 'review') {
    return `the council (case ${task.refs?.council ?? '?'}): this is council work, and it goes to ${nameOf(task.createdBy)}, the Adjudicator, not to the owner`;
  }
  if (task.refs?.council) {
    return `the council (case ${task.refs.council}), which sent this back for changes: your new version goes back to the council before the owner sees it`;
  }
  if (task.kind === 'ticket') {
    return "the Data Desk (a ticket assigned to the owner; your result goes to his in-tray)";
  }
  return task.createdBy === USER_ID ? 'you (the user)' : nameOf(task.createdBy);
}

const MAX_HANDOFFS_PER_ATTEMPT = 3;
const MAX_HANDOFFS_PER_ROUND = 8;
/** Files (or folder listings) a bear may read outside the workspace in one task: the SOPs and data folders. */
const OUTSIDE_READS = { review: 3, other: 10 };
const BOARD_CONTEXT = 8;
/** Routines and council work don't need the general tools, and every tool is re-sent with each step. */
const ROUND_OMIT: Partial<Record<NonNullable<Task['kind']>, readonly string[]>> = {
  mail: ['read_file', 'list_files', 'write_notes', 'post_to_board'],
  research: ['read_file', 'list_files', 'write_notes', 'post_to_board', 'handoff'],
  review: ['write_notes', 'post_to_board', 'handoff'],
  revision: ['list_files', 'write_notes', 'post_to_board', 'handoff'],
};

/** Runs one task for one bear: briefing, agent loop, then task status, board reply, notes and compaction. */
export class TaskRunner {
  constructor(private readonly host: RunnerHost) {}

  async run(bear: BearConfig, taskId: string, token: vscode.CancellationToken): Promise<void> {
    const { store, log } = this.host;
    const queued = store.tasks.get(taskId);
    if (!queued || queued.status !== 'queued') {
      return;
    }
    const previousAttempt = queued.attempts > 0 ? queued.note : null;
    const task = await store.mutateTasks((q) => q.start(taskId, nowIso()));
    await this.host.setBear(bear.id, {
      status: 'thinking',
      statusText: `Starting “${truncate(task.title, 60)}”…`,
      currentTask: task.id,
      waitReason: null,
    });
    await store.appendLog(bear.id, {
      type: 'task_start',
      text: `Started ${task.id}: ${task.title}${task.attempts > 1 ? ` (attempt ${task.attempts})` : ''}`,
      taskId: task.id,
    });
    log.info(`${bear.name} started ${task.id}: ${task.title}`);
    this.host.event({ kind: 'taskStarted', bearId: bear.id, taskId: task.id, title: task.title, createdBy: task.createdBy });

    let result: AgentResult = { outcome: { kind: 'stopped' }, steps: 0, tokens: 0, protocol: 'native' };
    let model: vscode.LanguageModelChat | undefined;
    // A review has a time limit, so one slow review can't hold up the council, and the work queued behind it.
    const minutes = task.kind === 'review' ? this.host.settings().council.reviewMinutes : 0;
    const clock = minutes > 0 ? new vscode.CancellationTokenSource() : null;
    const linked = clock ? token.onCancellationRequested(() => clock.cancel()) : null;
    let outOfTime = false;
    const timer = clock
      ? setTimeout(() => {
          outOfTime = true;
          clock.cancel();
        }, minutes * 60_000)
      : null;
    try {
      const settings = this.host.settings();
      const pick = await this.host.models.pick(bear.model, settings.defaultModel);
      model = pick.model;
      if (pick.note) {
        log.warn(`${bear.name}: ${pick.note}`);
        await store.appendLog(bear.id, { type: 'model', text: pick.note, taskId: task.id });
      }
      if (!model) {
        result.outcome = { kind: 'waiting', cause: 'no_model', message: pick.note ?? 'No Copilot model is available.' };
      } else {
        await store.appendLog(bear.id, { type: 'model', text: `Using ${model.name} (${model.id})`, taskId: task.id });
        result = await this.runWithModel(bear, task, previousAttempt, model, settings, clock?.token ?? token);
      }
    } catch (err) {
      const message = errorMessage(err);
      if (isOfflineError(message)) {
        result.outcome = { kind: 'waiting', cause: 'offline', message: offlineMessage(message) };
      } else {
        result.outcome = { kind: 'failed', error: message };
        log.error(`${bear.name} failed on ${task.id}: ${message}`);
      }
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
      linked?.dispose();
      clock?.dispose();
    }
    const timedOut = outOfTime && !token.isCancellationRequested && result.outcome.kind === 'stopped';
    const took = `${minutes} minute${minutes === 1 ? '' : 's'}`;
    if (timedOut) {
      log.info(`${bear.name} ran out of time on ${task.id} (${took}): the council goes ahead without it.`);
    }
    await this.finish(bear, task, result, model, token, timedOut ? `Out of time after ${took}: the council went ahead without it.` : null);
  }

  private async runWithModel(
    bear: BearConfig,
    task: Task,
    previousAttempt: string | null,
    model: vscode.LanguageModelChat,
    settings: Settings,
    token: vscode.CancellationToken,
  ): Promise<AgentResult> {
    const { store } = this.host;
    const [persona, notes, board] = await Promise.all([
      store.readPersona(bear.id),
      store.readNotes(bear.id),
      store.readBoard(BOARD_CONTEXT),
    ]);
    const others = this.host
      .roster()
      .filter((b) => b.id !== bear.id)
      .map((b) => ({ name: b.name, role: b.role }));
    const phase2 = this.host.phase2();
    const extra = phase2 ? await buildExtraTools(phase2, bear, task) : NO_EXTRAS;
    // In a post round every hand-off comes from an email, so the bear it goes to must be told which.
    const handoffEmail = extra.handoffEmail ? (task.kind === 'mail' ? 'required' : true) : false;
    const tools = buildToolSpecs(others, { extra: extra.specs, handoffEmail, omit: task.kind ? ROUND_OMIT[task.kind] : undefined });
    const createdByName = fromWhom(task, (id) => this.host.nameOf(id));
    const boardLines = board.map((m) => formatBoardLine(m, (id) => this.host.nameOf(id)));
    const limits = taskLimits(task, settings);
    const extraHandlers = new Map<string, (input: unknown) => Promise<ToolOutcome>>(
      [...extra.handlers].map(([name, handler]) => [name, (input: unknown) => runExtra(handler, input)]),
    );

    let handoffs = 0;
    let runTokens = 0;
    const env: ToolEnv = {
      roots: this.host.roots(),
      // Reading outside the workspace (the SOP and data folders) is capped per task: reviewers stay on the case in
      // front of them instead of wandering through folders until their allowance runs out.
      outsideReads: { used: 0, max: task.kind === 'review' ? OUTSIDE_READS.review : OUTSIDE_READS.other },
      findFiles: (glob, max) => this.host.findFiles(glob, max),
      readNotes: () => store.readNotes(bear.id),
      writeNotes: async (text) => {
        await store.writeNotes(bear.id, text);
        await store.appendLog(bear.id, { type: 'notes', text: 'Updated notes.md', taskId: task.id });
      },
      handoff: async (to, title, body, email, deliverable) => {
        const max = task.kind === 'mail' ? MAX_HANDOFFS_PER_ROUND : MAX_HANDOFFS_PER_ATTEMPT;
        if (handoffs >= max) {
          return `Error: you've already handed off ${max} tasks from this one. Finish the rest yourself.`;
        }
        const reply = await this.handoff(bear, task, to, title, body, email, deliverable);
        if (!reply.startsWith('Error:')) {
          handoffs++;
        }
        return reply;
      },
      postToBoard: (message, to) => this.post(bear, task, message, to),
      stamp: () => localStamp(),
      extra: extraHandlers,
      beforeComplete: extra.beforeComplete,
      hideOffice: task.kind === 'review' || task.kind === 'check',
    };

    return runAgent({
      model,
      tools,
      limits,
      toolMode: settings.toolMode,
      jsonOnlyModels: this.host.jsonOnlyModels,
      canSendRequest: () => this.host.access.canSendRequest(model),
      taskTitle: task.title,
      token,
      lastWord: lastWordFor(task, bear),
      buildPrompt: (protocol) =>
        buildPrompt({
          bear: { name: bear.name, role: bear.role },
          persona,
          notes,
          task,
          createdByName,
          previousAttempt,
          boardLines,
          others,
          limits,
          protocol,
          tools,
          // With the weekday, so "by Friday" can become a date.
          today: `${localDate()}, a ${new Date().toLocaleDateString('en-IE', { weekday: 'long' })}`,
          extraContext: extra.context,
        }),
      hooks: {
        setStatus: (status, text) => this.host.setBear(bear.id, { status, statusText: text }),
        log: (type, text, tokens) => store.appendLog(bear.id, { type, text, taskId: task.id, tokens }),
        charge: async (cost, step) => {
          runTokens += cost;
          await store.addTokens(bear.id, cost);
          await store.mutateTasks((q) => q.recordUsage(task.id, step, cost, nowIso()));
          this.host.progress(bear.id, step, runTokens);
        },
        dailyUsed: () => this.host.dailyUsed(),
        runTool: (name, input) => runTool(name, input, env),
      },
    });
  }

  private async handoff(from: BearConfig, task: Task, toName: string, title: string, body: string, email?: string, deliverable?: string): Promise<string> {
    const { store } = this.host;
    const roster = this.host.roster();
    const wanted = toName.trim().toLowerCase();
    const target = roster.find((b) => b.name.toLowerCase() === wanted || b.id === wanted);
    const colleagues = roster.filter((b) => b.id !== from.id).map((b) => b.name);
    if (!target) {
      return `Error: there's no bear called "${toName}". Your colleagues are ${colleagues.join(', ') || 'nobody yet'}.`;
    }
    if (target.id === from.id) {
      return "Error: you can't hand a task to yourself.";
    }
    if (task.createdBy === target.id) {
      return `Error: ${target.name} gave you this task. Answer in your result instead of handing it back.`;
    }
    const { maxHandoffDepth } = this.host.settings().limits;
    if (task.depth + 1 > maxHandoffDepth) {
      return `Error: this work has already been handed on ${task.depth} time(s) and the limit is ${maxHandoffDepth}. Finish it yourself and say what's left in your result.`;
    }
    const mail = this.host.phase2()?.mail;
    // Work from a post round is new work: it waits for your OK unless today's plan says go ahead.
    // Handing on part of work that's already going ahead stays part of it.
    const fromMail = task.kind === 'mail';
    const roundEmails = fromMail ? (task.refs?.mail ?? []) : null;
    const pick = handoffEmails(email, `${title}\n${body}`, roundEmails);
    if (pick.bad) {
      return `Error: "${pick.bad}" isn't an email id. Use the id from your list, for example "M-0042".`;
    }
    const unknown = pick.emails.filter((id) => !mail?.entry(id));
    if (pick.how === 'named' && unknown.length) {
      return `Error: there's no email ${unknown[0]}.`;
    }
    const emails = pick.emails.filter((id) => !unknown.includes(id));
    if (fromMail && emails.length === 0) {
      return `Error: say which email this work came from (email: one of ${roundEmails?.join(', ') || 'this round\'s emails'}), so ${target.name} can read it.`;
    }
    for (const id of emails) {
      const already = mail?.handedTo(id, target.name);
      if (already) {
        return `Error: ${id} is already with ${target.name} as ${already}. Don't hand the same work out twice.`;
      }
    }
    // Data files sent in as routine (a weekly EPOS file) are filed by the office: only an ask in the sender's words is work.
    for (const id of emails) {
      if (mail?.isDataDrop(id)) {
        const message = await mail.message(id);
        if (!quotesSender(`${title}\n${body}`, message ? `${message.subject}\n${message.body}` : '')) {
          return `Error: ${id} is routine data, and the office has already filed its files where they belong. It needs no task, summary or check. If the sender also asked for something, hand out only that, with the sender's own words in quotes in the body.`;
        }
      }
    }
    const status = fromMail ? this.host.phase2()?.host.newWorkStatus() ?? 'queued' : 'queued';
    const refs = {
      mail: emails.length ? emails : fromMail ? [] : (task.refs?.mail ?? []),
      ticket: fromMail ? null : (task.refs?.ticket ?? null),
    };
    // Work Pito finds in your email is yours: its result comes to your in-tray, not back to him.
    const deliverTo = fromMail ? 'you' : null;
    // A request for a file (named by the bear handing it out, or plain from its words) can't finish without one.
    const deliver = deliverable === 'workbook' || (deliverable !== 'answer' && wantsWorkbook(`${title}\n${body}`)) ? 'workbook' : null;
    const created = await store.mutateTasks((q) =>
      q.create(
        { assignee: target.id, title, body, createdBy: from.id, parentId: task.id, depth: task.depth + 1, status, refs, deliverTo, deliver },
        nowIso(),
      ),
    );
    const waits = created.status === 'proposed';
    await store.appendBoard({ from: from.id, to: target.id, kind: 'handoff', text: `${created.title}${waits ? ' (waiting for your OK)' : ''}`, taskId: created.id });
    await store.appendLog(from.id, { type: 'handoff', text: `Handed ${created.id} “${created.title}” to ${target.name}${waits ? ' (proposed)' : ''}`, taskId: task.id });
    await store.appendLog(target.id, { type: 'handoff', text: `New task ${created.id} from ${from.name}: ${created.title}`, taskId: created.id });
    for (const id of emails) {
      await mail?.record(id, `task ${created.id} for ${target.name}`);
    }
    this.host.log.info(`${from.name} handed ${created.id} to ${target.name}: ${created.title}${waits ? ' (waits for your OK)' : ''}`);
    this.host.event({ kind: 'handoff', bearId: from.id, otherId: target.id, taskId: created.id, title: created.title });
    this.host.queueChanged();
    const owes = created.deliver === 'workbook' ? ' They owe an Excel workbook: they can\'t finish without one.' : '';
    return waits
      ? `Created ${created.id} for ${target.name}. It waits for the owner's OK in his plan before ${target.name} starts it.${owes}`
      : `Created ${created.id} for ${target.name}. They'll pick it up from their queue and post on the board when it's done.${owes}`;
  }

  private async post(from: BearConfig, task: Task, message: string, to: string | null): Promise<string> {
    const { store } = this.host;
    let toId: string | null = null;
    if (to) {
      const wanted = to.trim().toLowerCase();
      if (['you', 'user', 'the user'].includes(wanted)) {
        toId = USER_ID;
      } else {
        const target = this.host.roster().find((b) => b.name.toLowerCase() === wanted || b.id === wanted);
        if (!target) {
          return `Error: there's no bear called "${to}".`;
        }
        toId = target.id;
      }
    }
    const text = truncate(oneLine(message), 500);
    await store.appendBoard({ from: from.id, to: toId, kind: 'post', text, taskId: task.id });
    await store.appendLog(from.id, { type: 'board', text: `Posted: ${truncate(text, 200)}`, taskId: task.id });
    this.host.event({ kind: 'post', bearId: from.id, otherId: toId, taskId: task.id, title: text });
    return 'Posted on the board.';
  }

  private async finish(
    bear: BearConfig,
    task: Task,
    result: AgentResult,
    model: vscode.LanguageModelChat | undefined,
    token: vscode.CancellationToken,
    stopNote: string | null = null,
  ): Promise<void> {
    const { store, log } = this.host;
    const { outcome, steps, tokens } = result;
    if (this.host.shuttingDown()) {
      log.info(`${bear.name} was cut off on ${task.id} because VS Code is closing; it will show as interrupted next time.`);
      return;
    }
    const now = nowIso();
    const title = truncate(task.title, 60);
    let entry: string | null = null;
    let state: Partial<BearState> = { status: 'idle', statusText: '', waitReason: null };
    try {
      switch (outcome.kind) {
        case 'done':
          await store.mutateTasks((q) => q.finish(task.id, 'done', { result: outcome.result, note: null, needs: outcome.needs ?? null }, now));
          // A post round is a routine and a review is council work: no notes line (the post round's summary goes on
          // the corkboard; the council posts its own verdicts).
          entry = task.kind === 'mail' || task.kind === 'review' ? null : `${task.id} done: ${task.title}. ${truncate(oneLine(outcome.result), 160)}`;
          state = { status: 'idle', statusText: outcome.needs ? `Asked the owner: ${truncate(outcome.needs, 120)}` : `Finished “${title}”.`, waitReason: null };
          if (outcome.needs) {
            // The question goes to the top of his in-tray (not to the council); the board says who's asking.
            await store.appendBoard({ from: bear.id, to: USER_ID, kind: 'post', text: truncate(`❓ ${bear.name} needs you on ${task.id}: ${oneLine(outcome.needs)}`, 400), taskId: task.id });
          } else if (task.kind === 'mail') {
            await store.appendBoard({ from: bear.id, to: USER_ID, kind: 'post', text: truncate(`Post round: ${oneLine(outcome.result)}`, 400), taskId: task.id });
          } else if (!resultIsYours(task) && task.createdBy !== bear.id && task.kind !== 'review') {
            await store.appendBoard({
              from: bear.id,
              to: task.createdBy,
              kind: 'done',
              text: `Done: ${task.title}. ${truncate(oneLine(outcome.result), 140)}`,
              taskId: task.id,
            });
          }
          break;
        case 'limit':
          await store.mutateTasks((q) => q.finish(task.id, 'waiting', { note: outcome.hit.message }, now));
          entry = `${task.id} paused at a limit: ${task.title}.`;
          state = { status: 'waiting', statusText: outcome.hit.message, waitReason: outcome.hit.kind === 'daily' ? 'budget' : 'limit' };
          break;
        case 'stopped':
          await store.mutateTasks((q) => q.finish(task.id, 'stopped', { note: stopNote ?? 'Stopped by you.' }, now));
          entry = steps > 0 && !stopNote ? `${task.id} stopped by you: ${task.title}.` : null;
          state = { status: 'idle', statusText: stopNote ? truncate(stopNote, 140) : `Stopped “${title}”.`, waitReason: null };
          break;
        case 'waiting':
          // Consent, a missing model and Copilot out of reach clear up on their own, so the task goes back in the
          // queue; a Copilot refusal (quota) needs you, so the task waits.
          if (outcome.cause === 'blocked') {
            await store.mutateTasks((q) => q.finish(task.id, 'waiting', { note: outcome.message }, now));
          } else {
            await store.mutateTasks((q) => q.returnToQueue(task.id, outcome.message, now));
          }
          state = { status: 'waiting', statusText: outcome.message, waitReason: outcome.cause };
          break;
        case 'failed':
          await store.mutateTasks((q) => q.finish(task.id, 'failed', { note: outcome.error }, now));
          entry = steps > 0 ? `${task.id} failed: ${task.title} (${truncate(outcome.error, 100)}).` : null;
          state = { status: 'error', statusText: `That went wrong: ${truncate(outcome.error, 140)}`, waitReason: null };
          break;
      }
    } catch (err) {
      // Usually the task was deleted from tasks.json by hand while it ran.
      log.warn(`Couldn't update ${task.id} after ${bear.name} finished: ${errorMessage(err)}`);
    }

    await store.appendLog(bear.id, {
      type: 'task_end',
      text: `${task.id} ${describeOutcome(outcome)} (${steps} step${steps === 1 ? '' : 's'})`,
      taskId: task.id,
      tokens,
    });
    log.info(`${bear.name} ${describeOutcome(outcome)} on ${task.id} after ${steps} step(s), about ${tokens} tokens.`);
    const toCouncil = outcome.kind === 'done' && this.host.councilTakes(store.tasks.get(task.id) ?? task);
    const verdict = outcome.kind === 'done' && task.kind === 'review' && task.createdBy === bear.id;
    this.host.event({
      kind: 'taskEnded',
      bearId: bear.id,
      taskId: task.id,
      title: task.title,
      outcome: outcome.kind,
      // Results that are yours are walked to your in-tray, or to the council table when it reviews them first.
      createdBy: toCouncil ? 'council' : resultIsYours(task) ? USER_ID : task.createdBy,
      ...(verdict ? { note: 'Verdict reached! ⚖️' } : {}),
    });
    try {
      await this.host.taskFinished(task, outcome.kind);
    } catch (err) {
      log.warn(`After ${task.id}: ${errorMessage(err)}`);
    }
    if (state.status === 'waiting' && state.waitReason !== 'budget' && (outcome.kind === 'limit' || (outcome.kind === 'waiting' && outcome.cause === 'blocked'))) {
      const after = store.tasks.get(task.id);
      if (after && after.status !== 'waiting') {
        // Withdrawn meanwhile (the council went ahead without it): there's nothing to Continue.
        state = { status: 'idle', statusText: truncate(after.note ?? '', 140), waitReason: null };
      }
    }
    if (entry) {
      await this.remember(bear, entry, model, token);
    }
    await this.host.setBear(bear.id, { ...state, currentTask: null });
  }

  /** Appends the after-task line to notes.md, then compacts the notes if they've grown too long. */
  private async remember(bear: BearConfig, entry: string, model: vscode.LanguageModelChat | undefined, token: vscode.CancellationToken): Promise<void> {
    const { store, log } = this.host;
    try {
      const notes = appendNoteEntry(await store.readNotes(bear.id), entry, localStamp());
      await store.writeNotes(bear.id, notes);
      await this.compactIfNeeded(bear, notes, model, token);
    } catch (err) {
      log.warn(`Couldn't update ${bear.name}'s notes: ${errorMessage(err)}`);
    }
  }

  private async compactIfNeeded(
    bear: BearConfig,
    notes: string,
    model: vscode.LanguageModelChat | undefined,
    token: vscode.CancellationToken,
  ): Promise<void> {
    const { store, log } = this.host;
    const settings = this.host.settings();
    const limit = settings.compactAtTokens;
    if (!needsCompaction(notes, limit)) {
      return;
    }
    const target = Math.floor(limit / 2);
    const stamp = localStamp();
    const before = estimateTokens(notes);
    let next: string | null = null;
    let how = 'trimmed the oldest entries';
    const affordable = !hasDailyBudget(settings.limits) || this.host.dailyUsed() + before * 2 < settings.limits.dailyBudget;
    if (model && affordable && !token.isCancellationRequested) {
      await this.host.setBear(bear.id, { status: 'thinking', statusText: 'Tidying up my notes…' });
      try {
        const summary = await summarizeWithModel(model, compactionPrompt(bear.name, notes, target), token);
        await store.addTokens(bear.id, summary.tokens);
        next = applySummary(notes, summary.text, stamp, target);
        if (next && needsCompaction(next, limit)) {
          next = fallbackCompact(next, target, stamp);
        }
        how = `summarised by ${model.name}`;
      } catch (err) {
        log.warn(`${bear.name} couldn't summarise notes with ${model.name} (${errorMessage(err)}); trimming instead.`);
        next = null;
      }
    }
    if (!next) {
      next = fallbackCompact(notes, target, stamp);
      how = 'trimmed the oldest entries';
    }
    await store.writeNotes(bear.id, next);
    const after = estimateTokens(next);
    await store.appendLog(bear.id, { type: 'notes', text: `Compacted notes.md (${how}): about ${before} → ${after} tokens.` });
    log.info(`${bear.name} compacted notes.md (${how}): about ${before} → ${after} tokens.`);
  }
}

function describeOutcome(outcome: AgentOutcome): string {
  switch (outcome.kind) {
    case 'done':
      return 'done';
    case 'limit':
      return `paused at the ${outcome.hit.kind.replace('_', ' ')} limit`;
    case 'stopped':
      return 'stopped';
    case 'waiting':
      return `waiting (${outcome.cause})`;
    case 'failed':
      return `failed: ${truncate(outcome.error, 120)}`;
  }
}
