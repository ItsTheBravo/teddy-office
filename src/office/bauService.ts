import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Approval } from '../core/approvals';
import {
  addImprovement,
  addMark,
  applyStatuses,
  AUTOMATION_WORDS,
  BauImprovement,
  BauPiece,
  BauRegister,
  BauState,
  CADENCE_WORDS,
  CheckAnswer,
  checkRequests,
  checksText,
  discoveryBrief,
  dueText,
  emptyBauState,
  evaluate,
  evaluateAll,
  EvidenceRow,
  expand,
  headline,
  ImprovementStatus,
  improvementBrief,
  improvementCandidates,
  improvementsThisWeek,
  localIso,
  matchDiscovery,
  mayStart,
  morningBrief,
  morningNeedsYou,
  parseBauState,
  parseRegister,
  periodOf,
  pieceTokens,
  PieceStatus,
  removeMarks,
  setImprovementStatus,
  STATUS_WORDS,
  weekKey,
  when,
} from '../core/bau';
import { isWorkingDay, minutesOf } from '../core/hours';
import { BauRound, BearConfig, Task, USER_ID } from '../core/types';
import { errorMessage, isRecord, localDate, Mutex, nowIso, oneLine, truncate } from '../core/util';
import { WorkBauView } from '../core/work';
import { OFFICE_FILES } from '../store/officeStore';
import { ApprovalService } from './approvalService';
import { MailService } from './mailService';
import { every, ServiceHost } from './serviceHost';

const SOP_EXCERPT = 2_500;
const ALERTS_PER_CHECK = 5;
const RETRY_DRAFT_MS = 2 * 60 * 60_000;
const DISCOVERY_PREFIX = 'bau/discovery-';

/** What a proposed new piece looks like to the tool. */
export interface PieceProposal {
  name: string;
  client: string;
  area: string;
  kind: string;
  cadence: string;
  weekday?: number;
  day?: number;
  time: string;
  what: string;
  evidence: string;
  check?: { kind: string; pattern?: string; folder?: string };
}

/**
 * Bearistotle's routine-work desk. The register (.teddy-office/bau.json) lists the owner's daily, weekly and monthly
 * work; every hour the office checks it (sent email, arrived email, saved files, scheduled tasks) without a model,
 * tells the in-tray once when something goes late or breaks, saves routine emails as drafts when they're due, and
 * offers to re-run a scheduled task that failed. Bearistotle's rounds (a task each) add judgement: the morning
 * round, Friday's improvements through the council, and the monthly look for routine work that isn't listed yet.
 */
export class BauService {
  private register: BauRegister = { version: 1, updatedAt: '', pieces: [] };
  private problems: string[] = [];
  private state: BauState = emptyBauState();
  private timer: { dispose(): void } | undefined;
  private checking: Promise<string> | null = null;
  private starting: Promise<string> | null = null;
  private readonly mutex = new Mutex();
  private lastError: string | null = null;
  private lastCheckMs = 0;
  private checkedOn = '';
  private readonly draftTried = new Map<string, number>();
  /** When the clock last started each scheduled job (ms), so one that fails waits an hour before the next try. */
  private readonly started = new Map<'morning' | 'improve' | 'export' | 'discover', number>();

  constructor(
    private readonly host: ServiceHost,
    private readonly approvals: ApprovalService,
    private readonly mail: MailService,
  ) {
    approvals.handle('bau.rerun', (a) => this.carryOutRerun(a));
    approvals.handle('bau.improvement', (a) => this.takeImprovement(a));
    approvals.handle('bau.piece', (a) => this.addPiece(a));
    approvals.onDismiss('bau.improvement', (a) => this.setImprovement(a.id, 'passed'));
  }

  async load(): Promise<void> {
    const { register, problems } = parseRegister(await this.host.store.readJson(OFFICE_FILES.bau));
    this.register = register;
    this.problems = problems;
    for (const p of problems) {
      this.host.log.warn(`BAU register: ${p}`);
    }
    this.state = parseBauState(await this.host.store.readJson(OFFICE_FILES.bauState));
  }

  /** The register was edited by hand. */
  async reload(): Promise<void> {
    await this.load();
    this.host.log.info(`BAU register reloaded: ${this.register.pieces.length} piece(s)${this.problems.length ? `, ${this.problems.length} problem(s)` : ''}.`);
    this.lastCheckMs = 0;
    this.host.refresh();
  }

  start(): void {
    this.timer = every(() => this.tick(), 40_000);
  }

  dispose(): void {
    this.timer?.dispose();
  }

  /** The BAU bear (teddyOffice.bau.bear): Bearistotle in the default office. */
  bear(): BearConfig | undefined {
    const wanted = this.host.settings().bau.bear.toLowerCase();
    return this.host.roster().find((b) => b.name.toLowerCase() === wanted || b.id === wanted);
  }

  isBear(bear: Pick<BearConfig, 'id'>): boolean {
    return this.bear()?.id === bear.id;
  }

  /** Switched on, with a BAU bear and a register. */
  active(): boolean {
    return this.host.settings().bau.enabled && !!this.bear() && this.register.pieces.length > 0;
  }

  pieces(): readonly BauPiece[] {
    return this.register.pieces;
  }

  piece(id: string): BauPiece | undefined {
    const wanted = id.trim().toUpperCase();
    return this.register.pieces.find((p) => p.id === wanted);
  }

  statusOf(id: string): PieceStatus | undefined {
    return this.state.statuses[id.trim().toUpperCase()];
  }

  private async update<T>(fn: (s: BauState) => { state: BauState; value: T }): Promise<T> {
    return this.mutex.run(async () => {
      const { state, value } = fn(this.state);
      this.state = state;
      await this.host.store.writeJson(OFFICE_FILES.bauState, state);
      return value;
    });
  }

  // ---- the clock -------------------------------------------------------------------------------------------------

  private async tick(): Promise<void> {
    const settings = this.host.settings();
    const s = settings.bau;
    if (!this.active() || this.host.paused()) {
      return;
    }
    const now = this.host.now();
    const workingDay = isWorkingDay(now, settings.hours);
    const minutes = minutesOf(now);
    const today = localDate(now);
    const checkDue = Date.now() - this.lastCheckMs >= s.checkEveryMinutes * 60_000;
    // Checks run at start-up, then hourly from 07:00 to 19:00 on working days.
    if (checkDue && (this.lastCheckMs === 0 || (workingDay && minutes >= 7 * 60 && minutes < 19 * 60))) {
      await this.checkNow();
    }
    if (!workingDay || this.hasOpenRound()) {
      return;
    }
    if (minutes >= s.morningAt && (this.state.rounds.morning ?? '').slice(0, 10) !== today && this.claim('morning')) {
      await this.startRound('morning');
      return;
    }
    const improvementDay = now.getDay() === s.improvementDay;
    if (s.improvementsPerWeek > 0 && improvementDay && minutes >= s.improvementAt && (this.state.rounds.improvements ?? '').slice(0, 10) !== today && improvementsThisWeek(this.state, now).length < s.improvementsPerWeek && this.claim('improve')) {
      await this.startRound('improve');
      return;
    }
    if (minutes >= s.morningAt && this.checkedOn === today && (this.state.rounds.exported ?? '').slice(0, 10) !== today && this.claim('export')) {
      await this.exportRegister().catch((err) => this.host.log.warn(`BAU register export: ${errorMessage(err)} (tried again in an hour)`));
    }
    // The monthly look for new routine work: the first working day of the month, after lunch.
    const month = today.slice(0, 7);
    if (s.discoverMonthly && minutes >= 13 * 60 + 30 && (this.state.rounds.discovery ?? '').slice(0, 7) !== month && isFirstWorkingDay(now, settings.hours.days) && this.claim('discover')) {
      await this.startRound('discover');
    }
  }

  /** Claims a scheduled job for this tick, unless the clock started it within the last hour. */
  private claim(job: 'morning' | 'improve' | 'export' | 'discover'): boolean {
    if (!mayStart(this.started.get(job), Date.now())) {
      return false;
    }
    this.started.set(job, Date.now());
    return true;
  }

  private hasOpenRound(): boolean {
    const bear = this.bear();
    return !!bear && this.host.store.tasks.all().some((t) => t.assignee === bear.id && t.kind === 'bau' && (t.status === 'queued' || t.status === 'in_progress' || t.status === 'waiting'));
  }

  // ---- checks ----------------------------------------------------------------------------------------------------

  /** Checks every piece now (one bridge call); returns a one-line summary. One check at a time. */
  checkNow(): Promise<string> {
    this.checking ??= this.doCheck()
      .catch((err) => {
        this.lastError = errorMessage(err);
        this.host.log.warn(`BAU check failed: ${this.lastError}`);
        return `The BAU check failed: ${this.lastError}`;
      })
      .finally(() => {
        this.checking = null;
        this.host.refresh();
      });
    this.host.refresh();
    return this.checking;
  }

  private async doCheck(): Promise<string> {
    this.lastCheckMs = Date.now();
    const now = this.host.now();
    const requests = checkRequests(this.register, now);
    let answers: Record<string, CheckAnswer> = {};
    if (requests.length) {
      try {
        const got = await this.host.bridge.call<{ answers?: unknown }>('bau.status', { checks: requests }, 240_000);
        answers = isRecord(got?.answers) ? (got.answers as Record<string, CheckAnswer>) : {};
        this.lastError = null;
      } catch (err) {
        // Without answers every checkable piece would read "couldn't check": keep the last statuses instead.
        this.lastError = errorMessage(err);
        this.host.log.warn(`BAU check couldn't reach the bridge: ${this.lastError}`);
        return `Couldn't check the BAU register: ${this.lastError}`;
      }
    }
    // Evaluated inside the update, so a mark made while the bridge was answering is honoured.
    const { statuses, alerts } = await this.update((s) => {
      const evaluated = evaluateAll(this.register, s, answers, now);
      const r = applyStatuses(s, evaluated, nowIso());
      return { state: r.state, value: { statuses: evaluated, alerts: r.alerts } };
    });
    this.checkedOn = localDate(now);
    await this.tellAlerts(alerts);
    await this.clearSettled(statuses);
    const s = this.host.settings().bau;
    if (s.drafts) {
      await this.autoDrafts(statuses, now);
    }
    if (s.reruns) {
      await this.offerReruns(statuses);
    }
    const line = headline(statuses.filter((x) => this.piece(x.pieceId)?.kind !== 'meeting'), now);
    this.host.log.info(`BAU check: ${line}${alerts.length ? `; ${alerts.length} new alert(s)` : ''}.`);
    return line;
  }

  /**
   * A routine email that has gone (or a piece marked done or skipped): its draft and overdue notices for that period
   * leave the in-tray, so the in-tray and the summary email don't keep asking about it.
   */
  private async clearSettled(statuses: readonly PieceStatus[]): Promise<void> {
    const settled = new Set(statuses.filter((s) => s.status === 'done' || s.status === 'skipped').map((s) => `${s.pieceId}|${s.period}`));
    const gone = this.approvals
      .openItems()
      .filter((a) => (a.kind === 'mail.draft' || a.kind === 'bau.alert') && settled.has(`${String(a.payload.pieceId)}|${String(a.payload.period)}`));
    for (const a of gone) {
      // A routine draft still sitting unsent in Drafts after the period's email went (or was skipped) isn't needed.
      if (a.kind === 'mail.draft' && typeof a.payload.draftId === 'string' && a.payload.draftId) {
        const done = await this.host.bridge
          .call<{ cleared: boolean; reason?: string }>('mail.clearDraft', { draftId: a.payload.draftId })
          .catch((err: unknown) => ({ cleared: false, reason: errorMessage(err) }));
        if (done.cleared) {
          this.host.log.info(`BAU: the unsent ${String(a.payload.pieceId)} draft was cleared from Drafts (moved to Deleted Items): the period's email has gone.`);
        }
      }
      await this.approvals.dismiss(a.id);
    }
    if (gone.length) {
      this.host.log.info(`BAU: ${gone.length} notice(s) left the in-tray because the work is done: ${[...new Set(gone.map((a) => String(a.payload.pieceId)))].join(', ')}.`);
    }
  }

  private async tellAlerts(alerts: readonly PieceStatus[]): Promise<void> {
    const bear = this.bear();
    if (!bear || alerts.length === 0) {
      return;
    }
    for (const status of alerts.slice(0, ALERTS_PER_CHECK)) {
      const piece = this.piece(status.pieceId);
      if (!piece || piece.kind === 'meeting') {
        continue;
      }
      const what = status.status === 'problem' ? 'Problem' : 'Overdue';
      const due = status.dueAt ? ` (due ${when(new Date(status.dueAt))})` : '';
      await this.approvals.create({
        kind: 'bau.alert',
        bearId: bear.id,
        taskId: null,
        title: truncate(`${what}: ${piece.name}${due}`, 140),
        text: [status.evidence, piece.what, piece.sops.length ? `SOP: ${piece.sops[0]}` : '', `${bear.name} looks at it in his next round.`].filter(Boolean).join('\n\n'),
        payload: { pieceId: piece.id, period: status.period, status: status.status },
      });
      await this.host.store.appendLog(bear.id, { type: 'system', text: `${piece.id} ${piece.name}: ${STATUS_WORDS[status.status].toLowerCase()} (${truncate(status.evidence, 160)})` });
    }
    if (alerts.length > ALERTS_PER_CHECK) {
      this.host.log.info(`BAU: ${alerts.length - ALERTS_PER_CHECK} more piece(s) went late; they're on the Work board.`);
    }
    this.host.event({ kind: 'post', bearId: bear.id, otherId: USER_ID, title: `${alerts.length} BAU piece(s) need a look` });
  }

  /** Routine emails due now: saved as drafts with their attachments, once a period (never sent). */
  private async autoDrafts(statuses: readonly PieceStatus[], now: Date): Promise<void> {
    const bear = this.bear();
    if (!bear) {
      return;
    }
    for (const status of statuses) {
      const piece = this.piece(status.pieceId);
      if (!piece?.draft || (status.status !== 'due' && status.status !== 'overdue')) {
        continue;
      }
      const key = `${piece.id}|${status.period}`;
      if (this.state.drafted[key] || Date.now() - (this.draftTried.get(key) ?? 0) < RETRY_DRAFT_MS) {
        continue;
      }
      this.draftTried.set(key, Date.now());
      try {
        const line = await this.composeDraft(piece, '', bear, null, now);
        this.host.log.info(`BAU: ${line}`);
      } catch (err) {
        // Most often the period's files aren't there yet: it's tried again in a couple of hours.
        this.host.log.info(`BAU: no draft yet for ${piece.id} ${piece.name}: ${errorMessage(err)}`);
      }
    }
  }

  /** Saves a piece's routine email as an Outlook draft (recipients copied from the last one); tells the in-tray. */
  async composeDraft(piece: BauPiece, body: string, bear: BearConfig, taskId: string | null, now = this.host.now()): Promise<string> {
    const d = piece.draft;
    if (!d) {
      throw new Error(`${piece.id} has no routine email in the register.`);
    }
    const period = periodOf(piece, now);
    const key = `${piece.id}|${period.key}`;
    if (this.state.drafted[key]) {
      throw new Error(`A draft for ${piece.id} was already saved this period (${this.state.drafted[key].slice(0, 16).replace('T', ' ')}).`);
    }
    const tokens = pieceTokens(piece, now);
    const text = expand(body.trim() || d.body, now, tokens);
    const request = {
      likeLast: d.likeLast,
      subject: expand(d.subject, now, tokens),
      body: text,
      attach: d.attach.map((a) => ({ folder: expand(a.folder, now, tokens), pattern: expand(a.pattern, now, tokens), since: localIso(period.start) })),
    };
    const saved = await this.host.bridge.call<{
      draftId: string;
      subject: string;
      to: string;
      cc?: string;
      attachments?: string[];
      copiedFrom?: { subject?: string; sentOn?: string };
      /** A draft with this subject was already in Drafts (saved by hand or an earlier try): no second copy. */
      existing?: boolean;
    }>('mail.compose', request, 120_000);
    await this.update((s) => ({ state: { ...s, drafted: { ...s.drafted, [key]: nowIso() } }, value: null }));
    const attached = saved.attachments?.length ? saved.attachments.join(', ') : 'nothing';
    const already = saved.existing ? '\n\nIt was already in your Drafts, so no second copy was saved.' : '';
    await this.approvals.create({
      kind: 'mail.draft',
      bearId: bear.id,
      taskId,
      title: truncate(`Draft in your Outlook Drafts: ${saved.subject} (${saved.attachments?.length ?? 0} attached)`, 140),
      text: `${text}\n\nTo: ${saved.to}${saved.cc ? `\nCc: ${saved.cc}` : ''}\nAttached: ${attached}${
        saved.copiedFrom?.subject ? `\nRecipients copied from “${saved.copiedFrom.subject}” (${(saved.copiedFrom.sentOn ?? '').replace('T', ' ')}).` : ''
      }${already}`,
      payload: { pieceId: piece.id, period: period.key, draftId: saved.draftId, to: saved.to },
    });
    if (saved.existing) {
      await this.host.store.appendLog(bear.id, { type: 'system', text: `Found “${saved.subject}” for ${piece.id} already in Drafts (${attached}); no second copy saved.`, taskId });
      this.host.refresh('inTray');
      return `“${saved.subject}” was already in the owner's Drafts with ${attached}, so no second copy was saved; he checks it and sends it.`;
    }
    await this.host.store.appendLog(bear.id, { type: 'system', text: `Saved a draft for ${piece.id}: “${saved.subject}” with ${attached}. Not sent.`, taskId });
    this.host.refresh('inTray');
    return `Saved “${saved.subject}” in the owner's Drafts with ${attached}; he checks it and sends it.`;
  }

  /** A scheduled task that failed or didn't run: offered to you for a re-run, once a period. */
  private async offerReruns(statuses: readonly PieceStatus[]): Promise<void> {
    const bear = this.bear();
    for (const status of statuses) {
      const piece = this.piece(status.pieceId);
      if (!bear || !piece?.rerun || (status.status !== 'problem' && status.status !== 'overdue')) {
        continue;
      }
      const key = `${piece.id}|${status.period}`;
      if (this.state.reruns[key]) {
        continue;
      }
      await this.proposeRerun(piece, status.evidence, bear, null);
    }
  }

  /** Puts a re-run in the in-tray for your OK. */
  async proposeRerun(piece: BauPiece, why: string, bear: BearConfig, taskId: string | null): Promise<string> {
    if (!piece.rerun) {
      throw new Error(`${piece.id} has no scheduled task the register lets the office re-run.`);
    }
    const period = periodOf(piece, this.host.now());
    const key = `${piece.id}|${period.key}`;
    if (this.state.reruns[key]) {
      return `A re-run of ${piece.rerun} is already in the owner's in-tray for this period.`;
    }
    const approval = await this.approvals.create({
      kind: 'bau.rerun',
      bearId: bear.id,
      taskId,
      title: truncate(`Run ${piece.name} again? (${piece.rerun})`, 140),
      text: [why, `OK runs the scheduled task ${piece.rerun} now, on this PC, the way it runs on its schedule.`, piece.notes].filter(Boolean).join('\n\n'),
      payload: { pieceId: piece.id, period: period.key, task: piece.rerun },
    });
    await this.update((s) => ({ state: { ...s, reruns: { ...s.reruns, [key]: nowIso() } }, value: null }));
    return `Put “${approval.title}” in the owner's in-tray (${approval.id}); it runs only when he OKs it.`;
  }

  private async carryOutRerun(approval: Approval): Promise<string> {
    const piece = this.piece(String(approval.payload.pieceId ?? ''));
    const task = String(approval.payload.task ?? '');
    const same = (a: string, b: string) => a.toLowerCase().replace(/^\\/, '') === b.toLowerCase().replace(/^\\/, '');
    if (!piece?.rerun || !same(piece.rerun, task)) {
      throw new Error("The BAU register doesn't list that task as re-runnable any more.");
    }
    const allowed = this.register.pieces.map((p) => p.rerun).filter((t): t is string => !!t);
    const got = await this.host.bridge.call<{ started: boolean; alreadyRunning: boolean }>('bau.runTask', { task, allowed }, 60_000);
    setTimeout(() => void this.checkNow(), 4 * 60_000).unref();
    return got.alreadyRunning ? `${task} was already running.` : `Started ${task}; the office checks it again in a few minutes.`;
  }

  /** Bearistotle's (or your) mark on this period of a piece. */
  async mark(pieceId: string, status: 'done' | 'skipped', note: string, by: string): Promise<string> {
    const piece = this.piece(pieceId);
    if (!piece) {
      throw new Error(`There's no piece ${pieceId} in the BAU register.`);
    }
    const now = this.host.now();
    const period = periodOf(piece, now);
    const mark = { period: period.key, status, note: truncate(oneLine(note), 300), by, at: nowIso() };
    await this.update((s) => {
      const marked = addMark(s, piece.id, mark);
      const next = evaluate(piece, period, {}, marked.marks[piece.id] ?? [], now);
      return { state: { ...marked, statuses: { ...marked.statuses, [piece.id]: next } }, value: null };
    });
    this.host.refresh();
    return `${piece.id} ${piece.name} marked ${status} for ${period.key}.`;
  }

  /** Takes back this period's mark on a piece (one made by mistake), then checks the register again. */
  async unmark(pieceId: string): Promise<string> {
    const piece = this.piece(pieceId);
    if (!piece) {
      throw new Error(`There's no piece ${pieceId} in the BAU register.`);
    }
    const period = periodOf(piece, this.host.now());
    await this.update((s) => ({ state: removeMarks(s, piece.id, period.key), value: null }));
    // A check already under way may have read the old mark: check again once it's done.
    void (this.checking ?? Promise.resolve('')).then(() => this.checkNow());
    return `${piece.id} ${piece.name}: the mark for ${period.key} is taken back; checking it again.`;
  }

  // ---- rounds ----------------------------------------------------------------------------------------------------

  /** Starts one of Bearistotle's rounds (one at a time); the reply says what happened. */
  startRound(kind: BauRound): Promise<string> {
    this.starting ??= this.doStartRound(kind)
      .catch((err) => {
        this.host.log.warn(`BAU ${kind} round couldn't start: ${errorMessage(err)}`);
        return `The BAU ${kind} round couldn't start: ${errorMessage(err)}`;
      })
      .finally(() => {
        this.starting = null;
      });
    return this.starting;
  }

  private async doStartRound(kind: BauRound): Promise<string> {
    const bear = this.bear();
    const settings = this.host.settings();
    if (!settings.bau.enabled) {
      return 'BAU is switched off (teddyOffice.bau.enabled).';
    }
    if (!bear) {
      return `There's no bear called ${settings.bau.bear} on the roster (teddyOffice.bau.bear).`;
    }
    if (this.register.pieces.length === 0) {
      return 'The BAU register (.teddy-office/bau.json) is empty.';
    }
    if (this.hasOpenRound()) {
      return `${bear.name} is already on a BAU round.`;
    }
    const now = this.host.now();
    let title: string;
    let body: string;
    let deliverTo: 'you' | null = null;
    if (kind === 'morning') {
      if (!this.state.checkedAt || Date.now() - Date.parse(this.state.checkedAt) > 30 * 60_000) {
        await this.checkNow();
      }
      title = `BAU round: ${when(now).slice(0, -6)}`;
      const lines = this.register.pieces.filter((p) => p.active).map((piece) => ({ piece, status: this.state.statuses[piece.id] }));
      // His summary comes to your in-tray when something is late, broken or due today; otherwise it's on the Work board.
      deliverTo = morningNeedsYou(lines) ? 'you' : null;
      body = morningBrief({
        now,
        lines,
        triggers: this.triggerLines(),
        plannerOn: settings.planner.enabled,
        prepared: this.preparedLines(now),
        takers: this.takers(bear),
      });
    } else if (kind === 'improve') {
      const wanted = settings.bau.improvementsPerWeek - improvementsThisWeek(this.state, now).length;
      if (wanted <= 0) {
        return `${bear.name} already has ${settings.bau.improvementsPerWeek} improvement(s) this week.`;
      }
      const candidates = improvementCandidates(this.register, this.state, now, Math.min(8, wanted + 3));
      if (candidates.length === 0) {
        return 'Every piece has had an improvement in the last four weeks.';
      }
      title = `BAU improvements: week ${weekKey(now).slice(6)}`;
      body = improvementBrief({
        now,
        candidates: await Promise.all(
          candidates.map(async (piece) => ({ piece, status: this.state.statuses[piece.id], history: this.state.history.filter((h) => h.pieceId === piece.id), sop: await sopExcerpt(piece.sops) })),
        ),
        wanted,
        earlier: this.state.improvements,
        takers: this.takers(bear),
      });
    } else {
      const rows = await this.discover();
      title = `Look for new BAU: ${when(now).slice(0, -6)}`;
      body = discoveryBrief(now, rows);
    }
    const task = await this.host.store.mutateTasks((q) => q.create({ assignee: bear.id, title, body, createdBy: bear.id, kind: 'bau', refs: { bau: kind }, deliverTo }, nowIso()));
    const key = ({ morning: 'morning', improve: 'improvements', discover: 'discovery' } as const)[kind];
    await this.update((s) => ({ state: { ...s, rounds: { ...s.rounds, [key]: localIso(now) } }, value: null }));
    this.host.log.info(`BAU: ${bear.name}'s ${kind} round is ${task.id}.`);
    this.host.queueChanged();
    return `${bear.name} is on it (${task.id}: ${title}).`;
  }

  private takers(bear: BearConfig): string[] {
    return this.host
      .roster()
      .filter((b) => b.home !== 'council' && b.id !== bear.id)
      .map((b) => b.name);
  }

  /** Emails from the last day or so that start or feed a piece. */
  private triggerLines(): string[] {
    const lines: string[] = [];
    const recent = this.mail.recent(30);
    for (const piece of this.register.pieces) {
      const patterns = [piece.trigger, ...piece.checks.filter((c) => c.kind === 'received').map((c) => c.pattern)].filter((p): p is string => !!p);
      const res = patterns.map((p) => safe(p)).filter((r): r is RegExp => !!r);
      for (const e of recent) {
        if (res.some((r) => r.test(e.subject))) {
          lines.push(`${piece.id} ${piece.name} ← ${e.id} “${truncate(e.subject, 90)}” from ${truncate(e.from, 50)} (${when(new Date(e.receivedAt))})`);
        }
      }
    }
    return lines.slice(0, 25);
  }

  private preparedLines(now: Date): string[] {
    const out: string[] = [];
    for (const piece of this.register.pieces) {
      const key = `${piece.id}|${periodOf(piece, now).key}`;
      if (this.state.drafted[key]) {
        out.push(`${piece.id} ${piece.name}: draft saved in the owner's Outlook Drafts.`);
      }
      if (this.state.reruns[key]) {
        out.push(`${piece.id} ${piece.name}: a re-run of ${piece.rerun} is in his in-tray for his OK.`);
      }
    }
    return out;
  }

  // ---- improvements ----------------------------------------------------------------------------------------------

  /** Can Bearistotle propose an improvement for this piece now? Returns the piece, or why not. */
  checkImprovement(pieceId: string): BauPiece | string {
    const piece = this.piece(pieceId);
    const now = this.host.now();
    const perWeek = this.host.settings().bau.improvementsPerWeek;
    const week = improvementsThisWeek(this.state, now);
    if (!piece) {
      return `There's no piece ${pieceId} in the register.`;
    }
    if (week.length >= perWeek) {
      return `That's ${perWeek} improvement(s) this week already; keep the rest for next week.`;
    }
    if (week.some((i) => i.pieceId === piece.id)) {
      return `${piece.id} already has an improvement this week.`;
    }
    return piece;
  }

  /** The piece in a few lines, for the council. */
  pieceSummary(piece: BauPiece): string {
    const status = this.state.statuses[piece.id];
    const history = this.state.history.filter((h) => h.pieceId === piece.id).slice(-6);
    return [
      `${piece.id} ${piece.name} (${piece.client}). ${CADENCE_WORDS[piece.cadence]}, due ${dueText(piece)}.`,
      piece.what,
      `${AUTOMATION_WORDS[piece.automation]}${piece.automationNote ? `: ${piece.automationNote}` : ''}.`,
      `How the office checks it: ${checksText(piece)}.`,
      status ? `This period: ${STATUS_WORDS[status.status]}. ${status.evidence}` : '',
      history.length ? `Recent periods: ${history.map((h) => `${h.period} ${STATUS_WORDS[h.status]}`).join(', ')}.` : '',
      piece.sops.length ? `SOP: ${piece.sops.join('; ')}` : 'No SOP.',
    ]
      .filter(Boolean)
      .join('\n');
  }

  async recordImprovement(input: Omit<BauImprovement, 'id' | 'status' | 'at' | 'approvalId' | 'week'>, approval: Approval): Promise<BauImprovement> {
    const now = this.host.now();
    return this.update((s) => {
      const r = addImprovement(s, { ...input, week: weekKey(now) }, approval.id, approval.status === 'reviewing' ? 'reviewing' : 'waiting', nowIso());
      return { state: r.state, value: r.improvement };
    });
  }

  private async setImprovement(approvalId: string, status: ImprovementStatus): Promise<void> {
    await this.update((s) => ({ state: setImprovementStatus(s, approvalId, status), value: null }));
  }

  /** Your OK on an improvement: a task for the bear Bearistotle named, with its result for you. */
  private async takeImprovement(approval: Approval): Promise<string> {
    const p = approval.payload;
    const text = (key: string) => (typeof p[key] === 'string' ? (p[key] as string) : '');
    const target = this.host.roster().find((b) => b.id === p.bear);
    if (!target) {
      throw new Error(`${String(p.bear)} isn't on the roster any more.`);
    }
    const piece = this.piece(text('pieceId'));
    const body = [
      `${this.host.nameOf(approval.bearId)}'s improvement to the owner's routine work, which he wants made: ${text('title')}`,
      '',
      text('idea'),
      '',
      `Why it matters: ${text('why')}`,
      `First step: ${text('firstStep')}`,
      '',
      `The piece of routine work it's for:\n${piece ? this.pieceSummary(piece) : text('pieceSummary')}`,
      '',
      "Take the first step as far as you can from here: you can read the SOP and the files in the folders you're allowed to read. Write up exactly what you changed or what the owner should change (file, step, setting), and how he'll know it worked. If it needs something you can't do from here (run a script, change Power BI, install a scheduled task), give him the exact steps.",
    ].join('\n');
    const task = await this.host.store.mutateTasks((q) => q.create({ assignee: target.id, title: truncate(`Improve: ${text('title')}`, 120), body, createdBy: USER_ID }, nowIso()));
    await this.setImprovement(approval.id, 'taken');
    this.host.queueChanged();
    return `Given to ${target.name} as ${task.id}.`;
  }

  // ---- new pieces --------------------------------------------------------------------------------------------------

  /** A new piece Bearistotle proposes for the register, as raw register JSON, or why it can't be. */
  buildPiece(input: PieceProposal): { raw: Record<string, unknown>; piece: BauPiece } | string {
    const next = this.register.pieces.reduce((max, p) => Math.max(max, Number(/^BAU-(\d+)$/.exec(p.id)?.[1] ?? 0)), 0) + 1;
    const id = `BAU-${String(Math.max(next, 100)).padStart(3, '0')}`;
    const checks = input.check && input.check.kind ? [{ id: input.check.kind, role: 'done', ...input.check }] : [];
    const raw: Record<string, unknown> = {
      id,
      name: input.name,
      client: input.client,
      area: input.area,
      kind: input.kind,
      cadence: input.cadence,
      due: { time: input.time, ...(input.weekday ? { weekday: input.weekday } : {}), ...(input.day ? { day: input.day } : {}) },
      what: input.what,
      checks,
      owner: 'you',
      automation: 'manual',
      active: true,
      notes: truncate(`Proposed by ${this.bear()?.name ?? 'the BAU bear'} on ${localDate(this.host.now())}: ${input.evidence}`, 400),
    };
    const parsed = parseRegister({ pieces: [raw] });
    if (parsed.problems.length || parsed.register.pieces.length !== 1) {
      return parsed.problems.join(' ') || "That piece can't be read.";
    }
    return { raw, piece: parsed.register.pieces[0] };
  }

  /** Your OK on a new piece: it's added to the register. */
  private async addPiece(approval: Approval): Promise<string> {
    const raw = approval.payload.piece;
    if (!isRecord(raw)) {
      throw new Error('The proposal has no piece in it.');
    }
    return this.host.store.withFileLock(OFFICE_FILES.bau, async () => {
      const current = await this.host.store.readJson(OFFICE_FILES.bau);
      const pieces = isRecord(current) && Array.isArray(current.pieces) ? [...current.pieces] : [];
      const taken = new Set(pieces.filter(isRecord).map((p) => String(p.id)));
      let id = String(raw.id);
      for (let n = 100; taken.has(id); n++) {
        id = `BAU-${String(n).padStart(3, '0')}`;
      }
      const piece: Record<string, unknown> = { ...raw, id };
      const check = parseRegister({ pieces: [piece] });
      if (check.problems.length) {
        throw new Error(check.problems.join(' '));
      }
      await this.host.store.writeJson(OFFICE_FILES.bau, { version: 1, updatedAt: localIso(this.host.now()), pieces: [...pieces, piece] });
      await this.load();
      this.lastCheckMs = 0;
      return `Added ${id} ${String(piece.name)} to the BAU register.`;
    });
  }

  // ---- discovery and the workbook --------------------------------------------------------------------------------------

  /** Runs bau.discover (read-only) over the last four months and keeps the report; returns what it found. */
  async discover(): Promise<EvidenceRow[]> {
    const settings = this.host.settings();
    const folders = [...settings.readFolders, path.join(os.homedir(), 'Downloads')];
    const report = await this.host.bridge.call<unknown>(
      'bau.discover',
      { lookbackDays: 120, sources: ['mail', 'calendar', 'files', 'tasks'], folders, mailSeconds: 150, calendarSeconds: 60, filesSeconds: 180 },
      600_000,
    );
    await this.host.store.writeJson(`${DISCOVERY_PREFIX}${localDate(this.host.now())}.json`, report);
    return matchDiscovery(this.register, report, this.host.now());
  }

  private async latestDiscovery(): Promise<unknown> {
    const folder = path.join(this.host.store.root, 'bau');
    const files = (await fs.readdir(folder).catch(() => [] as string[])).filter((f) => /^discovery-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
    return files.length ? this.host.store.readJson(`bau/${files[files.length - 1]}`) : null;
  }

  /** Where the register workbook goes. */
  exportPath(): string {
    const folder = this.host.settings().bau.exportFolder || path.join(process.env.OneDriveCommercial || process.env.OneDrive || os.homedir(), 'Documents', 'Teddy Office');
    return path.join(folder, 'BAU register.xlsx');
  }

  /** Where an improvement is now, in words (live from the in-tray while it's there). */
  private improvementWord(i: BauImprovement): string {
    const live = i.approvalId ? this.approvals.statusOf(i.approvalId) : null;
    const status: ImprovementStatus =
      live === 'reviewing' ? 'reviewing' : live === 'waiting' || live === 'failed' ? 'waiting' : live === 'done' ? 'taken' : live === 'discarded' ? 'passed' : i.status;
    return { reviewing: 'With the council', waiting: 'Waiting for you', taken: 'Taken', passed: 'Passed', failed: 'Failed' }[status];
  }

  /** Writes the register workbook (house style) through the bridge. */
  async exportRegister(): Promise<string> {
    const now = this.host.now();
    const discovery = await this.latestDiscovery();
    const improvementStatus = (i: BauImprovement): string => this.improvementWord(i);
    const got = await this.host.bridge.call<{ path: string; pieces: number }>(
      'bau.export',
      {
        path: this.exportPath(),
        generatedAt: when(now),
        pieces: this.register.pieces.map((p) => {
          const s = this.state.statuses[p.id];
          return {
            id: p.id,
            name: p.name,
            client: p.client,
            area: p.area,
            cadence: CADENCE_WORDS[p.cadence],
            due: dueText(p),
            check: checksText(p),
            automation: AUTOMATION_WORDS[p.automation],
            automationNote: p.automationNote,
            owner: p.owner === 'you' ? 'You' : p.owner === 'automatic' ? 'Automatic' : p.owner,
            planner: p.planner,
            status: p.active ? (s ? statusWord(s) : 'Not checked') : 'Not active',
            evidence: s?.evidence ?? '',
            sop: p.sops.map((x) => path.basename(x)).join('; '),
            notes: [p.what, p.notes].filter(Boolean).join(' '),
            active: p.active,
          };
        }),
        history: [...this.state.history].reverse().map((h) => ({ ...h, piece: this.piece(h.pieceId)?.name ?? '', status: STATUS_WORDS[h.status] })),
        improvements: [...this.state.improvements].reverse().map((i) => ({ ...i, piece: this.piece(i.pieceId)?.name ?? '', forBear: this.host.nameOf(i.forBear), status: improvementStatus(i) })),
        evidence: matchDiscovery(this.register, discovery, now).map((e) => ({ ...e, active: e.active ? 'Yes' : 'No' })),
      },
      180_000,
    );
    await this.update((s) => ({ state: { ...s, rounds: { ...s.rounds, exported: localIso(now) } }, value: null }));
    this.host.log.info(`BAU register workbook written: ${got.path} (${got.pieces} pieces).`);
    return got.path;
  }

  // ---- the Work board ---------------------------------------------------------------------------------------------

  view(): WorkBauView | null {
    const bear = this.bear();
    if (!this.host.settings().bau.enabled || !bear) {
      return null;
    }
    const now = this.host.now();
    const perWeek = this.host.settings().bau.improvementsPerWeek;
    const order: Record<string, number> = { problem: 0, overdue: 1, unknown: 2, due: 3, started: 4, unconfirmed: 5, upcoming: 6, done: 7, ok: 8, skipped: 9, off: 10 };
    const items = this.register.pieces
      .filter((p) => p.active)
      .map((p) => {
        const s = this.state.statuses[p.id];
        const key = `${p.id}|${s?.period ?? ''}`;
        return {
          id: p.id,
          name: p.name,
          client: p.client,
          area: p.area,
          cadence: CADENCE_WORDS[p.cadence],
          due: dueText(p),
          status: s?.status ?? 'unknown',
          statusWord: s ? statusWord(s) : 'Not checked',
          evidence: s?.evidence ?? '',
          dueAt: s?.dueAt ?? null,
          automation: AUTOMATION_WORDS[p.automation],
          prepared: this.state.drafted[key] ? 'Draft saved' : this.state.reruns[key] ? 'Re-run offered' : null,
          marked: !!s && (this.state.marks[p.id] ?? []).some((m) => m.period === s.period),
        };
      })
      .sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || (a.dueAt ?? '9').localeCompare(b.dueAt ?? '9'));
    const week = improvementsThisWeek(this.state, now);
    const round = this.host.store.tasks
      .all()
      .filter((t: Task) => t.assignee === bear.id && t.kind === 'bau')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const statuses = Object.values(this.state.statuses).filter((s) => this.piece(s.pieceId)?.kind !== 'meeting' && this.piece(s.pieceId)?.active);
    return {
      bearName: bear.name,
      checkedAt: this.state.checkedAt,
      checking: this.checking !== null,
      lastError: this.lastError,
      headline: statuses.length ? headline(statuses, now) : 'Not checked yet',
      problems: this.problems,
      items,
      improvements: {
        week: weekKey(now),
        perWeek,
        items: week.map((i) => ({ id: i.id, pieceId: i.pieceId, title: i.title, status: this.improvementWord(i), forBear: this.host.nameOf(i.forBear) })),
      },
      round: round ? { taskId: round.id, title: round.title, status: round.status, at: round.updatedAt, result: round.result ? truncate(round.result, 1500) : null } : null,
    };
  }
}

function statusWord(s: PieceStatus): string {
  return STATUS_WORDS[s.status];
}

function safe(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

function isFirstWorkingDay(now: Date, days: readonly number[]): boolean {
  for (let d = 1; d < now.getDate(); d++) {
    if (days.includes(new Date(now.getFullYear(), now.getMonth(), d).getDay())) {
      return false;
    }
  }
  return days.includes(now.getDay());
}

/** The start of the first readable SOP (Markdown or text), for the improvement round. */
async function sopExcerpt(sops: readonly string[]): Promise<string | null> {
  for (const file of sops) {
    if (!/\.(md|txt)$/i.test(file)) {
      continue;
    }
    try {
      const text = await fs.readFile(file, 'utf8');
      return truncate(text.replace(/\r\n/g, '\n').trim(), SOP_EXCERPT);
    } catch {
      continue;
    }
  }
  return null;
}
