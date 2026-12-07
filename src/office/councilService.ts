import { CouncilScope } from '../config';
import { Approval, ApprovalKind, CouncilNote } from '../core/approvals';
import {
  answerCheckBrief,
  answerCheckFrom,
  CaseOutcome,
  councilReport,
  CouncilBook,
  CouncilCase,
  CouncilDecision,
  currentRound,
  flagsFromText,
  nextStep,
  outcomeWords,
  policyVerdict,
  ReviewFlags,
  reviewBrief,
  revisionBrief,
  settleDecision,
  SubjectView,
  verdictBrief,
  verdictFromText,
  verdictLine,
} from '../core/council';
import { waitsForYou } from '../core/state';
import { BearConfig, resultIsYours, Task, USER_ID } from '../core/types';
import { tableText } from '../core/outputs';
import { errorMessage, localDate, nowIso, oneLine, truncate } from '../core/util';
import { WorkCouncilView } from '../core/work';
import { OFFICE_FILES } from '../store/officeStore';
import { ApprovalService } from './approvalService';
import { MailService } from './mailService';
import { ServiceHost } from './serviceHost';

/** Kinds of task the council never reviews: routines, and its own work. */
const NOT_WORK = new Set(['mail', 'research', 'review', 'revision', 'bau', 'ask', 'draft', 'check']);
const QUEUE_LINES = 8;
/** How much of the files the council sees: files, sheets per file, rows per sheet, characters per sheet and in all. */
const FILES_SHOWN = { files: 3, sheets: 3, rows: 14, chars: 2_500, total: 8_000 };

/**
 * The council (bears with home "council"): every piece of finished work for the owner, and the messages and ideas
 * he would otherwise OK straight away, are reviewed first. Four reviewers work side by side, then the Adjudicator
 * gives the verdict by the council's rule. SHIP goes to the in-tray; REVISE, and a HOLD that editing can fix, go back
 * to the bear with a brief and are reviewed again, up to the round limit; an unfixable HOLD comes to the in-tray with
 * the reasons. Nothing is lost: a review that stalls is dropped, and a case that can't finish delivers the work as it
 * is, saying why.
 */
export class CouncilService {
  private book = new CouncilBook();
  private held = new Set<string>();
  /** Every change to the book runs in turn, so a sweep and a finishing task never both act on one case. */
  private chain: Promise<unknown> = Promise.resolve();
  /** Work the council passed (SHIP), once it's in the in-tray: the office drafts the reply with its files attached. */
  shipped: ((taskId: string) => Promise<void>) | null = null;

  constructor(
    private readonly host: ServiceHost,
    private readonly approvals: ApprovalService,
    private readonly mail: MailService,
  ) {}

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  async load(): Promise<void> {
    this.book = CouncilBook.parse(await this.host.store.readJson(OFFICE_FILES.council));
    this.held = this.book.heldTasks();
  }

  /** council.json edited by hand. */
  reload(): Promise<void> {
    return this.serial(async () => {
      await this.load();
      this.host.refresh('inTray');
    });
  }

  private async save(): Promise<void> {
    this.book.prune();
    await this.host.store.writeJson(OFFICE_FILES.council, this.book.toJSON());
    this.held = this.book.heldTasks();
    this.host.refresh('inTray');
  }

  // ---- who sits on it, and what it takes ---------------------------------------------------------------------------

  members(): { adjudicator: BearConfig | undefined; reviewers: BearConfig[] } {
    const council = this.host.roster().filter((b) => b.home === 'council');
    const wanted = this.host.settings().council.adjudicator.toLowerCase();
    const adjudicator = council.find((b) => b.name.toLowerCase() === wanted || b.id === wanted) ?? council.find((b) => /adjudicator/i.test(b.role));
    return { adjudicator, reviewers: council.filter((b) => b !== adjudicator) };
  }

  /** Switched on, reviewing this kind of thing, and with an Adjudicator and at least two reviewers on the roster. */
  takes(scope: CouncilScope): boolean {
    const s = this.host.settings().council;
    const { adjudicator, reviewers } = this.members();
    return s.enabled && s.review.includes(scope) && !!adjudicator && reviewers.length >= 2;
  }

  takesApproval(kind: ApprovalKind): boolean {
    return kind === 'research.idea' || kind === 'bau.improvement' ? this.takes('ideas') : kind === 'dd.event' || kind === 'dd.ticket' ? this.takes('messages') : false;
  }

  private isMember(bearId: string): boolean {
    return this.host.roster().some((b) => b.id === bearId && b.home === 'council');
  }

  /** Finished work for the owner that the council hasn't seen: everything but routines, the council's own work, and a
   * bear's question to him (that comes straight to his in-tray). */
  private isNewWork(task: Task): boolean {
    return this.takes('work') && resultIsYours(task) && !task.needs && !NOT_WORK.has(task.kind ?? '') && !task.refs?.council && !this.isMember(task.assignee) && !this.book.byTask(task.id);
  }

  /** Whether a task that has just finished goes to the council (new work, or a revision it will look at again). */
  takesTask(task: Task): boolean {
    if (task.refs?.council) {
      const c = this.book.get(task.refs.council);
      return !!c && c.status === 'open' && c.kind === 'work' && currentRound(c).revisionTaskId === task.id;
    }
    return this.isNewWork(task);
  }

  /** Work the council has (or replaced with a revision): kept out of the in-tray. */
  holdsTask(taskId: string): boolean {
    return this.held.has(taskId);
  }

  /** The case that delivered this task to the in-tray, as one line and its id. */
  noteFor(taskId: string): CouncilNote | null {
    const c = this.book.deliveredBy(taskId);
    return c ? this.note(c) : null;
  }

  caseOf(id: string): CouncilCase | undefined {
    return this.book.get(id);
  }

  caseForTask(taskId: string): CouncilCase | undefined {
    return this.book.byTask(taskId);
  }

  /** The whole case as Markdown, for "The council's review". */
  report(caseId: string): string | null {
    const c = this.book.get(caseId);
    return c ? `# ${c.id}: ${c.title}\n\n${councilReport(c, (id) => this.who(id))}` : null;
  }

  /** For the Work board: what's with the council now, and today's verdicts. */
  workView(today: string): WorkCouncilView {
    const tasks = this.host.store.tasks;
    const open = this.book.open().map((c) => {
      const r = currentRound(c);
      const reviewsIn = r.reviews.filter((v) => v.status !== 'pending').length;
      const stage = r.revisionTaskId
        ? `with ${this.host.nameOf(c.bearId)} for changes (${tasks.get(r.revisionTaskId)?.status ?? 'queued'})`
        : r.verdictTaskId
          ? `${this.host.nameOf(this.members().adjudicator?.id ?? '')} is deciding`
          : `${reviewsIn} of ${r.reviews.length} reviews in`;
      return { id: c.id, title: c.title, kind: c.kind, round: r.n, stage, bearName: this.host.nameOf(c.bearId) };
    });
    const closedToday = this.book
      .all()
      .filter((c) => c.status === 'closed' && c.closedAt && localDate(new Date(c.closedAt)) === today)
      .sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? ''))
      .map((c) => ({ id: c.id, title: c.title, kind: c.kind, line: truncate(verdictLine(c), 240), outcome: c.outcome ?? '', at: c.closedAt ?? '' }));
    return { open, today: closedToday };
  }

  /** "With the council (round 1: 2 of 4 reviews in)" or "Council: SHIP", for a task on the Work board. */
  labelFor(taskId: string): string | null {
    const c = this.book.byTask(taskId);
    if (!c) {
      return null;
    }
    const r = c.rounds.find((x) => x.subjectTaskId === taskId || x.revisionTaskId === taskId);
    if (!r) {
      return null;
    }
    if (c.status === 'open') {
      return r === currentRound(c) && r.subjectTaskId === taskId ? `With the council (round ${r.n})` : r.revisionTaskId === taskId ? 'Revising for the council' : 'Revised for the council';
    }
    return c.deliveredTaskId === taskId ? `Council: ${outcomeWords(c.outcome)}` : 'Replaced by a revision';
  }

  // ---- starting a case ---------------------------------------------------------------------------------------

  private async openWork(task: Task): Promise<string[]> {
    const c = this.book.create({ kind: 'work', approvalId: null, subjectTaskId: task.id, title: task.title, bearId: task.assignee }, nowIso());
    this.host.log.info(`${task.id} goes to the council as ${c.id}.`);
    await this.host.store.appendLog(task.assignee, { type: 'system', text: `${task.id} went to the council (${c.id}) before the owner's in-tray.`, taskId: task.id });
    await this.save();
    return this.advance(c.id);
  }

  /** "Send Finished Work to the Council": a finished piece of work, reviewed on request. Empty when it went. */
  send(taskId: string): Promise<string> {
    return this.serial(async () => {
      const t = this.host.store.tasks.get(taskId);
      const s = this.host.settings().council;
      const { adjudicator, reviewers } = this.members();
      if (!t || t.status !== 'done' || !(t.result ?? '').trim()) {
        return 'Only finished work with a result can go to the council.';
      }
      if (this.book.byTask(t.id)) {
        return `${t.id} has been to the council already.`;
      }
      if (!s.enabled) {
        return 'The council is switched off (teddyOffice.council.enabled).';
      }
      if (!adjudicator || reviewers.length < 2) {
        return 'The council needs an Adjudicator and at least two reviewers on the roster.';
      }
      if (NOT_WORK.has(t.kind ?? '') || this.isMember(t.assignee)) {
        return "The council doesn't review the bears' routines or its own work.";
      }
      await this.openWork(t);
      return '';
    });
  }

  /** A message or idea, created as "reviewing": the council looks at it before it reaches the in-tray. */
  startApproval(approval: Approval): Promise<void> {
    return this.serial(async () => {
      const kind = approval.kind === 'research.idea' || approval.kind === 'bau.improvement' ? 'idea' : 'message';
      const c = this.book.create({ kind, approvalId: approval.id, subjectTaskId: null, title: approval.title, bearId: approval.bearId }, nowIso());
      this.host.log.info(`${approval.id} goes to the council as ${c.id}.`);
      await this.save();
      await this.advance(c.id);
    });
  }

  // ---- what the council bears record with their tools ------------------------------------------------------------

  recordReview(taskId: string, flags: ReviewFlags): Promise<string> {
    return this.serial(async () => {
      const c = this.book.byTask(taskId);
      const review = c ? currentRound(c).reviews.find((v) => v.taskId === taskId) : undefined;
      if (!c || !review) {
        return "Error: this task isn't a council review.";
      }
      review.flags = flags;
      c.updatedAt = nowIso();
      await this.save();
      return `Review recorded: ${flags.delivered === false ? "doesn't deliver what was asked, so it " : ''}${flags.wouldBlock ? 'would block' : "wouldn't block"}${flags.irreducible ? ', irreducible' : ''}. Now finish with complete_task and your review.`;
    });
  }

  recordDecision(taskId: string, given: Omit<CouncilDecision, 'basis' | 'overruled'>): Promise<string> {
    return this.serial(async () => {
      const c = this.book.byTask(taskId);
      const r = c ? currentRound(c) : undefined;
      if (!c || !r || r.verdictTaskId !== taskId) {
        return "Error: this task isn't the council's verdict.";
      }
      if (given.verdict !== 'SHIP' && given.brief.length === 0) {
        return `Error: a ${given.verdict} needs a revision brief: the concrete changes, one per line.`;
      }
      r.given = given;
      c.updatedAt = nowIso();
      await this.save();
      const policy = policyVerdict(r.reviews);
      const rule = policy.verdict !== 'INCOMPLETE' && policy.verdict !== given.verdict ? ` By the council's rule it's ${policy.verdict}, and that's what will stand.` : '';
      return `Verdict recorded: ${given.verdict}.${rule} Now finish with complete_task.`;
    });
  }

  /** A bear's own notes on what its revision changed, for the next round's reviewers. */
  recordChanges(taskId: string, text: string): Promise<string> {
    return this.serial(async () => {
      const c = this.book.byTask(taskId);
      const r = c?.rounds.find((x) => x.revisionTaskId === taskId);
      if (!c || !r) {
        return "Error: this task isn't a revision the council asked for.";
      }
      r.changes = truncate(text.trim(), 2000);
      c.updatedAt = nowIso();
      await this.save();
      return 'Noted for the council. Now finish with complete_task and the whole revised result, without these notes.';
    });
  }

  /** A bear's new wording for a message or idea the council sent back. */
  reviseApproval(taskId: string, change: Pick<Approval, 'title' | 'text' | 'payload'>): Promise<string> {
    return this.serial(async () => {
      const c = this.book.byTask(taskId);
      if (!c?.approvalId || currentRound(c).revisionTaskId !== taskId) {
        return "Error: this task isn't a revision the council asked for.";
      }
      const revised = await this.approvals.revise(c.approvalId, change);
      if (!revised) {
        return `Error: ${c.approvalId} can't be changed now.`;
      }
      c.title = revised.title;
      c.updatedAt = nowIso();
      await this.save();
      return `Revised ${c.approvalId}. Finish with complete_task: the council will look at it again.`;
    });
  }

  // ---- moving cases along -------------------------------------------------------------------------------------

  /** A council task, a revision or new work has finished. Returns bears to release from waiting. */
  onTaskFinished(task: Task, outcome: string): Promise<string[]> {
    return this.serial(async () => {
      if (task.refs?.council) {
        return this.book.get(task.refs.council) ? this.advance(task.refs.council) : [];
      }
      const stored = this.host.store.tasks.get(task.id) ?? task;
      if (outcome === 'done' && stored.kind === 'ask' && (stored.result ?? '').trim()) {
        await this.checkAnswer(stored);
        return [];
      }
      if (stored.kind === 'check' && stored.refs?.checks) {
        await this.recordCheck(stored, outcome === 'done');
        return [];
      }
      if (outcome === 'done' && stored.status === 'done' && (stored.result ?? '').trim() && this.isNewWork(stored)) {
        return this.openWork(stored);
      }
      return [];
    });
  }

  /** The bear who checks answers to the owner's questions: the one named in settings, else the first reviewer. */
  answerChecker(): BearConfig | undefined {
    const { reviewers } = this.members();
    const wanted = this.host.settings().council.answerChecker.toLowerCase();
    return reviewers.find((b) => b.name.toLowerCase() === wanted || b.id === wanted) ?? reviewers[0];
  }

  /** A question the owner asked has its answer, already in his in-tray: one council bear checks it afterwards. */
  private async checkAnswer(task: Task): Promise<void> {
    const checker = this.answerChecker();
    if (!this.takes('answers') || !checker || checker.id === task.assignee) {
      return;
    }
    const emails = task.refs?.mail ?? [];
    const created = await this.host.store.mutateTasks((q) =>
      q.create(
        {
          assignee: checker.id,
          title: `Check: ${truncate(task.title, 100)}`,
          body: answerCheckBrief({ askedOf: this.host.nameOf(task.assignee), question: [task.title, task.body].filter((t) => t.trim()).join('\n\n'), answer: task.result ?? '', emails }),
          createdBy: task.assignee,
          kind: 'check',
          refs: { checks: task.id, ...(emails.length ? { mail: emails } : {}) },
        },
        nowIso(),
      ),
    );
    this.host.log.info(`${checker.name} checks ${this.host.nameOf(task.assignee)}'s answer to "${truncate(task.title, 60)}" (${created.id}).`);
    this.host.queueChanged();
  }

  /** The check is in: the answer's card says it's fine, or what looks wrong. A check that couldn't finish says so. */
  private async recordCheck(check: Task, done: boolean): Promise<void> {
    const answerId = check.refs?.checks;
    if (!answerId || !this.host.store.tasks.get(answerId)) {
      return;
    }
    const found = done && check.result?.trim() ? answerCheckFrom(check.result) : { ok: false, note: `The check didn't finish (${check.note ?? check.status}).` };
    if (!done && found.ok === false && !check.result) {
      // A check that stopped at its allowance or failed: say nothing rather than a false alarm.
      this.host.log.info(`${this.host.nameOf(check.assignee)}'s check of ${answerId} didn't finish (${check.note ?? check.status}).`);
      return;
    }
    await this.host.store.mutateTasks((q) => q.setCheck(answerId, { by: check.assignee, ok: found.ok, note: found.note, at: nowIso() }, nowIso()));
    this.host.log.info(`${this.host.nameOf(check.assignee)} checked ${answerId}: ${found.ok ? 'OK' : `flagged: ${found.note}`}`);
    this.host.refresh('inTray', 'board');
  }

  /** Looks at every open case again (after a restart, a cancelled review, a hand edit). Returns bears to release. */
  sweep(): Promise<string[]> {
    return this.serial(async () => {
      const s = this.host.settings().council;
      const { adjudicator, reviewers } = this.members();
      if (!s.enabled || !adjudicator || reviewers.length < 2) {
        return this.standDown(s.enabled ? 'The council needs an Adjudicator and at least two reviewers on the roster.' : 'The council was switched off.');
      }
      const release: string[] = [];
      for (const c of this.book.open()) {
        release.push(...(await this.advance(c.id)));
      }
      return release;
    });
  }

  /** Closes every open case, delivering what it had, and withdraws the council's queued tasks. */
  private async standDown(reason: string): Promise<string[]> {
    const open = this.book.open();
    if (open.length === 0) {
      return [];
    }
    const release: string[] = [];
    for (const c of open) {
      const r = currentRound(c);
      const ids = [...r.reviews.map((v) => v.taskId), r.verdictTaskId].filter((id): id is string => !!id);
      const stopped = await this.host.store.mutateTasks((q) => ids.map((id) => q.withdraw(id, reason, nowIso())).filter((t): t is Task => !!t));
      release.push(...stopped.map((t) => t.assignee));
      await this.close(c, 'skipped', reason);
    }
    return release;
  }

  private async advance(id: string): Promise<string[]> {
    const release: string[] = [];
    for (let i = 0; i < 8 && (await this.step(id, release)); i++) {
      // each step makes one change; keep going until the case waits on a bear
    }
    return release;
  }

  /** One change to a case, if one is due. True when something changed. */
  private async step(id: string, release: string[]): Promise<boolean> {
    const c = this.book.get(id);
    if (!c || c.status === 'closed') {
      return false;
    }
    const r = currentRound(c);
    const tasks = this.host.store.tasks;

    if (r.reviews.length === 0) {
      await this.createReviews(c);
      return true;
    }

    // Reviews that are over, one way or another.
    let settled = false;
    for (const v of r.reviews.filter((x) => x.status === 'pending')) {
      const t = tasks.get(v.taskId);
      if (t?.status === 'done') {
        Object.assign(v, { status: 'done', text: truncate((t.result ?? '').trim(), 8000), flags: v.flags ?? flagsFromText(t.result ?? '') });
        settled = true;
      } else if (!t || t.status === 'failed' || t.status === 'stopped') {
        v.status = 'missing';
        settled = true;
      } else if (t.status === 'waiting') {
        // A limit or a Copilot refusal: the council doesn't wait on the owner, so it goes ahead without this review.
        // (A review cut off by a restart is "interrupted" and carries on when he resumes, like any other task.)
        await this.withdraw(t, release, `The council went ahead without this review (${t.note ?? t.status}).`);
        v.status = 'missing';
        settled = true;
      } else if (t.status === 'queued' && this.stuck(t.assignee)) {
        // Nor on a reviewer stopped by an error or held for him: its review never started, so the bear is left as it
        // is, with its message on screen.
        await this.withdraw(t, [], `The council went ahead without this review (${this.stuck(t.assignee)}).`);
        v.status = 'missing';
        settled = true;
      }
    }
    if (settled) {
      c.updatedAt = nowIso();
      await this.save();
      return true;
    }
    if (r.reviews.some((v) => v.status === 'pending')) {
      return false;
    }

    // The verdict.
    if (!r.verdictTaskId && !r.decision) {
      const done = r.reviews.filter((v) => v.status === 'done').length;
      if (done < 2) {
        await this.close(c, 'failed', `Only ${done} of ${r.reviews.length} reviews came in, so the council couldn't decide.`);
        return true;
      }
      await this.createVerdict(c);
      return true;
    }
    if (!r.decision) {
      const t = r.verdictTaskId ? tasks.get(r.verdictTaskId) : undefined;
      const adjudicatorStuck = t?.status === 'queued' ? this.stuck(t.assignee) : null;
      if (t && !adjudicatorStuck && (t.status === 'queued' || t.status === 'in_progress' || t.status === 'proposed' || t.status === 'interrupted')) {
        return false;
      }
      if (t && adjudicatorStuck) {
        await this.withdraw(t, [], `The council went ahead by its rule (${adjudicatorStuck}).`);
      }
      if (t?.status === 'waiting') {
        await this.withdraw(t, release, `The council went ahead by its rule (${t.note ?? t.status}).`);
      }
      const given = r.given ?? (t?.status === 'done' ? this.decisionFromText(t.result ?? '') : null);
      const decision = settleDecision(given, policyVerdict(r.reviews), r.reviews, (b) => this.host.nameOf(b));
      if (!decision) {
        await this.close(c, 'failed', "The Adjudicator didn't reach a verdict, and the reviews didn't say enough to decide.");
        return true;
      }
      r.decision = decision;
      c.updatedAt = nowIso();
      await this.save();
      return true;
    }

    // Acting on it.
    const d = r.decision;
    const s = this.host.settings().council;
    const next = nextStep(d, r.reviews, r.n, s.maxRounds, s.fixableHold);
    if (next.kind === 'close') {
      const note =
        next.outcome === 'revise' ? `After ${r.n} round${r.n === 1 ? '' : 's'} the council still wants changes; its brief is below.` : next.outcome === 'held' && r.n > 1 ? `Still held after ${r.n} rounds; the brief is below.` : null;
      await this.close(c, next.outcome, note);
      return true;
    }
    if (!r.revisionTaskId) {
      await this.createRevision(c);
      return true;
    }
    const rt = tasks.get(r.revisionTaskId);
    if (rt?.status === 'done') {
      // A revision that only changed the words keeps the workbook the last version made.
      const before = r.subjectTaskId ? tasks.get(r.subjectTaskId) : undefined;
      if (c.kind === 'work' && !rt.files?.length && before?.files?.length) {
        await this.host.store.mutateTasks((q) => q.setFiles(rt.id, before.files ?? [], nowIso()));
      }
      c.rounds.push({ n: r.n + 1, subjectTaskId: c.kind === 'work' ? rt.id : null, reviews: [], verdictTaskId: null, decision: null, revisionTaskId: null });
      c.updatedAt = nowIso();
      await this.save();
      return true;
    }
    if (!rt || rt.status === 'failed' || rt.status === 'stopped') {
      await this.close(c, 'failed', `${this.host.nameOf(c.bearId)}'s revision didn't finish${rt?.note ? ` (${rt.note})` : ''}, so this is the last version, with the council's brief.`);
      return true;
    }
    // Queued, running, or waiting for the owner (a limit): the bear finishes it first.
    return false;
  }

  private decisionFromText(text: string): Omit<CouncilDecision, 'basis' | 'overruled'> | null {
    const verdict = verdictFromText(text);
    if (!verdict) {
      return null;
    }
    const brief = text
      .split(/\r?\n/)
      .filter((l) => /^\s*\d+[.)]\s+/.test(l))
      .map((l) => l.replace(/^\s*\d+[.)]\s+/, '').trim());
    return { verdict, reasoning: truncate(oneLine(text.replace(/^\W*(SHIP|REVISE|HOLD)\W*/i, '')), 400), brief, dissent: '', convergence: '' };
  }

  private async withdraw(t: Task, release: string[], note: string): Promise<void> {
    const stopped = await this.host.store.mutateTasks((q) => q.withdraw(t.id, note, nowIso()));
    if (stopped) {
      release.push(stopped.assignee);
      await this.host.store.appendLog(stopped.assignee, { type: 'system', text: `${stopped.id}: ${note}`, taskId: stopped.id });
    }
  }

  /** Why a council bear can't take its queued task until the owner does something, or null when it can. */
  private stuck(bearId: string): string | null {
    const state = this.host.store.getState(bearId);
    if (!waitsForYou(state)) {
      return null;
    }
    return `${this.host.nameOf(bearId)} is ${state.status === 'error' ? 'stopped by an error' : 'waiting for you'}`;
  }

  // ---- the council's tasks -------------------------------------------------------------------------------------

  private async createReviews(c: CouncilCase): Promise<void> {
    const { adjudicator, reviewers } = this.members();
    const r = currentRound(c);
    if (!adjudicator || reviewers.length < 2) {
      await this.close(c, 'skipped', 'The council needs an Adjudicator and at least two reviewers on the roster.');
      return;
    }
    const subject = await this.subjectView(c);
    const previous = c.rounds.length > 1 ? c.rounds[c.rounds.length - 2] : null;
    // A message or idea is rewritten with revise_proposal, so the bear's line on what it changed is its result.
    const changes = previous ? (previous.changes ?? (c.kind !== 'work' && previous.revisionTaskId ? this.host.store.tasks.get(previous.revisionTaskId)?.result : null) ?? null) : null;
    const mail = await this.mailRefs(c);
    const parentId = c.kind === 'work' ? r.subjectTaskId : (this.approvals.get(c.approvalId ?? '')?.taskId ?? null);
    const queue = this.queueLines();
    const created = await this.host.store.mutateTasks((q) =>
      reviewers.map((b) =>
        q.create(
          {
            assignee: b.id,
            title: truncate(`${r.n > 1 ? 'Review again' : 'Review'}: ${c.title}`, 120),
            body: reviewBrief({
              roleName: b.role.replace(/^Council:\s*/i, '').replace(/^the\s+/i, ''),
              round: r.n,
              maxRounds: this.host.settings().council.maxRounds,
              subject,
              previous: previous?.decision ? { decision: previous.decision, ownReview: previous.reviews.find((v) => v.bearId === b.id)?.text || null, changes } : null,
              queue: /strateg|stake/i.test(b.role) ? queue : undefined,
            }),
            createdBy: adjudicator.id,
            kind: 'review',
            parentId,
            refs: { council: c.id, ...(mail.length ? { mail } : {}) },
          },
          nowIso(),
        ),
      ),
    );
    r.reviews = created.map((t) => ({ bearId: t.assignee, taskId: t.id, status: 'pending', flags: null, text: '' }));
    c.updatedAt = nowIso();
    await this.save();
    if (r.n === 1) {
      await this.host.store.appendBoard({ from: adjudicator.id, to: null, kind: 'post', text: truncate(`⚖️ The council is reviewing ${c.title}.`, 300), taskId: r.subjectTaskId });
      this.host.refresh('board');
    }
    this.host.queueChanged();
  }

  private async createVerdict(c: CouncilCase): Promise<void> {
    const { adjudicator } = this.members();
    const r = currentRound(c);
    const policy = policyVerdict(r.reviews);
    if (!adjudicator) {
      const decision = settleDecision(null, policy, r.reviews, (b) => this.host.nameOf(b));
      if (decision) {
        r.decision = decision;
        await this.save();
      } else {
        await this.close(c, 'failed', 'There is no Adjudicator to decide.');
      }
      return;
    }
    const subject = await this.subjectView(c);
    const mail = await this.mailRefs(c);
    const reviews = r.reviews.map((v) => ({ ...this.who(v.bearId), status: v.status, flags: v.flags, text: v.text }));
    const task = await this.host.store.mutateTasks((q) =>
      q.create(
        {
          assignee: adjudicator.id,
          title: truncate(`Verdict: ${c.title}`, 120),
          body: verdictBrief({ round: r.n, maxRounds: this.host.settings().council.maxRounds, subject, reviews, policy }),
          createdBy: adjudicator.id,
          kind: 'review',
          parentId: r.subjectTaskId,
          refs: { council: c.id, ...(mail.length ? { mail } : {}) },
        },
        nowIso(),
      ),
    );
    r.verdictTaskId = task.id;
    c.updatedAt = nowIso();
    await this.save();
    this.host.queueChanged();
  }

  private async createRevision(c: CouncilCase): Promise<void> {
    const { adjudicator } = this.members();
    const r = currentRound(c);
    const decision = r.decision;
    if (!decision) {
      return;
    }
    const subject = await this.subjectView(c);
    const from = adjudicator?.id ?? USER_ID;
    const base = c.kind === 'work' && r.subjectTaskId ? this.host.store.tasks.get(r.subjectTaskId) : undefined;
    const original = c.kind === 'work' && c.rounds[0].subjectTaskId ? this.host.store.tasks.get(c.rounds[0].subjectTaskId) : undefined;
    const mail = await this.mailRefs(c);
    const title = truncate(`Revise: ${(original?.title ?? c.title).replace(/^(Revise: )+/, '')}`, 120);
    const task = await this.host.store.mutateTasks((q) =>
      q.create(
        c.kind === 'work'
          ? {
              assignee: c.bearId,
              title,
              body: revisionBrief({ kind: 'work', round: r.n, subject, decision }),
              createdBy: from,
              deliverTo: 'you',
              kind: base?.kind === 'ticket' ? 'ticket' : null,
              parentId: r.subjectTaskId,
              depth: base?.depth ?? 0,
              refs: { council: c.id, ...(mail.length ? { mail } : {}), ...(base?.refs?.ticket ? { ticket: base.refs.ticket } : {}) },
              deliver: original?.deliver ?? base?.deliver ?? null,
            }
          : {
              assignee: c.bearId,
              title,
              body: revisionBrief({ kind: c.kind, round: r.n, subject, decision }),
              createdBy: from,
              kind: 'revision',
              parentId: this.approvals.get(c.approvalId ?? '')?.taskId ?? null,
              refs: { council: c.id, ...(mail.length ? { mail } : {}) },
            },
        nowIso(),
      ),
    );
    r.revisionTaskId = task.id;
    c.updatedAt = nowIso();
    await this.save();
    if (adjudicator) {
      await this.host.store.appendBoard({ from: adjudicator.id, to: c.bearId, kind: 'handoff', text: truncate(`⚖️ ${decision.verdict}: ${c.title}. ${decision.reasoning}`, 300), taskId: task.id });
      this.host.event({ kind: 'handoff', bearId: adjudicator.id, otherId: c.bearId, taskId: task.id, title: task.title });
      this.host.refresh('board');
    }
    this.host.log.info(`${c.id}: ${decision.verdict}, back to ${this.host.nameOf(c.bearId)} as ${task.id} to fix.`);
    this.host.queueChanged();
  }

  // ---- closing -----------------------------------------------------------------------------------------------

  private note(c: CouncilCase): CouncilNote {
    const decision = [...c.rounds].reverse().find((x) => x.decision)?.decision;
    return {
      caseId: c.id,
      verdict: c.outcome === 'shipped' ? 'SHIP' : c.outcome === 'held' ? 'HOLD' : c.outcome === 'revise' ? 'REVISE' : (c.outcome ?? 'reviewing'),
      summary: truncate(c.outcome === 'failed' || c.outcome === 'skipped' ? (c.note ?? '') : (decision?.reasoning ?? c.note ?? ''), 400),
      rounds: c.rounds.length,
    };
  }

  /** The case is over: the work (its latest version) or the item goes to the in-tray, with the council's note. */
  private async close(c: CouncilCase, outcome: CaseOutcome, note: string | null): Promise<void> {
    const r = currentRound(c);
    Object.assign(c, { status: 'closed', outcome, note, closedAt: nowIso(), updatedAt: nowIso() } satisfies Partial<CouncilCase>);
    if (c.kind === 'work') {
      c.deliveredTaskId = r.subjectTaskId;
    }
    const delivered = c.deliveredTaskId;
    if (delivered && this.host.store.tasks.get(delivered)?.resultReadAt) {
      // Work sent to the council after it was read comes back to the in-tray with the verdict.
      await this.host.store.mutateTasks((q) => q.markUnread(delivered));
    }
    await this.save();
    const { adjudicator } = this.members();
    const line = verdictLine(c);
    if (c.approvalId) {
      const released = await this.approvals.release(c.approvalId, this.note(c));
      if ((released?.kind === 'research.idea' || released?.kind === 'bau.improvement') && outcome === 'shipped') {
        // Passed ideas and improvements are pinned on the corkboard, as the spec has it.
        const p = released.payload;
        const text =
          released.kind === 'research.idea'
            ? truncate(oneLine(`💡 ${String(p.title ?? '')}: ${String(p.idea ?? '')} (${String(p.sourceName ?? '')})`), 300)
            : truncate(oneLine(`🔧 ${String(p.title ?? '')}: ${String(p.idea ?? '')} (${String(p.pieceName ?? '')})`), 300);
        await this.host.store.appendBoard({ from: released.bearId, to: USER_ID, kind: 'post', text, taskId: released.taskId });
        this.host.event({ kind: 'post', bearId: released.bearId, otherId: USER_ID, taskId: released.taskId ?? undefined, title: text });
      }
    }
    const speaker = adjudicator?.id ?? c.bearId;
    await this.host.store.appendBoard({ from: speaker, to: USER_ID, kind: 'post', text: truncate(`⚖️ ${line} (${c.title})`, 400), taskId: c.deliveredTaskId });
    await this.host.store.appendLog(speaker, { type: 'system', text: truncate(`${c.id} ${c.title}: ${line}`, 300), taskId: c.deliveredTaskId });
    if (c.kind === 'work' && c.deliveredTaskId) {
      await this.host.store.appendLog(c.bearId, { type: 'system', text: `${c.deliveredTaskId} went to the owner's in-tray: council ${outcomeWords(outcome)}.`, taskId: c.deliveredTaskId });
    }
    if (adjudicator) {
      // The Adjudicator takes it to the in-tray.
      const words: Partial<Record<CaseOutcome, string>> = { shipped: 'Passed! For your in-tray. ⚖️', held: 'Held, with our reasons. For your in-tray. ⚖️', revise: 'Still wants changes: for your in-tray. ⚖️' };
      const say = words[outcome] ?? 'For your in-tray, as it is. ⚖️';
      this.host.event({ kind: 'taskEnded', bearId: adjudicator.id, taskId: c.deliveredTaskId ?? undefined, title: c.title, outcome: 'done', createdBy: USER_ID, note: say });
    }
    this.host.log.info(`${c.id} (${c.title}): ${line}`);
    this.host.refresh('board', 'inTray');
    const passed = outcome === 'shipped' && c.kind === 'work' ? c.deliveredTaskId : null;
    if (passed && this.shipped) {
      // Outside the council's chain: drafting the reply never holds up the next case.
      const hook = this.shipped;
      setTimeout(() => {
        hook(passed).catch((err: unknown) => this.host.log.warn(`${passed} passed the council, but its reply couldn't be started: ${String(err)}`));
      }, 0);
    }
  }

  // ---- what the council reads ----------------------------------------------------------------------------------

  private who(bearId: string): { name: string; role: string } {
    const b = this.host.roster().find((x) => x.id === bearId);
    return { name: b?.name ?? bearId, role: (b?.role ?? 'council').replace(/^Council:\s*/i, '') };
  }

  private async subjectView(c: CouncilCase): Promise<SubjectView> {
    const tasks = this.host.store.tasks;
    if (c.kind === 'work') {
      const r = currentRound(c);
      const t = r.subjectTaskId ? tasks.get(r.subjectTaskId) : undefined;
      const first = c.rounds[0].subjectTaskId ? tasks.get(c.rounds[0].subjectTaskId) : undefined;
      const asked = first ?? t;
      const source = asked?.refs?.mail?.length
        ? `It came from the owner's email (${asked.refs.mail.map((id) => this.mail.describe(id)).join('; ')}).`
        : asked?.refs?.ticket
          ? `It came from Data Desk ticket ${asked.refs.ticket}.`
          : asked?.createdBy === USER_ID
            ? 'the owner asked for it himself.'
            : '';
      return {
        kind: 'work',
        label: `${t?.id ?? r.subjectTaskId} from ${this.host.nameOf(t?.assignee ?? c.bearId)}${r.n > 1 ? ' (revised)' : ''}`,
        context: [`What was asked: ${asked?.title ?? c.title}`, asked?.body.trim() ? truncate(asked.body.trim(), 3000) : '', source].filter(Boolean).join('\n\n'),
        content: t?.result ?? '',
        owes: (asked?.deliver ?? t?.deliver) === 'workbook' ? 'an Excel workbook (a file they can open), not a description' : null,
        files: await this.filesView(t),
      };
    }
    const a = this.approvals.get(c.approvalId ?? '');
    if (!a) {
      return { kind: c.kind, label: c.approvalId ?? c.title, context: '', content: '(it has gone)' };
    }
    if (a.kind === 'research.idea') {
      const p = a.payload;
      return {
        kind: 'idea',
        label: `${a.id}, ${this.host.nameOf(a.bearId)}'s idea`,
        context: `Source: ${String(p.sourceTitle ?? '')} (${String(p.sourceName ?? '')}) ${String(p.url ?? '')}${p.summary ? `\nWhat the source says, in short: ${String(p.summary)}` : ''}`,
        content: `${a.title}\n\n${a.text}`,
      };
    }
    if (a.kind === 'bau.improvement') {
      return {
        kind: 'idea',
        label: `${a.id}, ${this.host.nameOf(a.bearId)}'s improvement to the owner's routine work`,
        context: `${this.host.nameOf(a.bearId)} looks after the owner's routine (BAU) work and proposes improvements to it each week. The piece it's for, as the BAU register has it:\n${String(a.payload.pieceSummary ?? '')}`,
        content: `${a.title}\n\n${a.text}`,
      };
    }
    const proposing = a.taskId ? tasks.get(a.taskId) : undefined;
    const email = this.approvalEmail(a);
    const logging = this.host.settings().dataDesk.autoLog
      ? "A bear already has the work. If the council passes it, the office logs it by itself while the Data Desk is in TEST mode, where its cards and receipt go to the owner alone; in live mode it waits for his OK, because logging sends the requester the Data Desk's receipt."
      : "Once the owner OKs it, the requester gets the Data Desk's receipt.";
    const context =
      a.kind === 'dd.ticket'
        ? `${this.host.nameOf(a.bearId)} proposes logging a request on the Data Desk${email ? `, from ${this.mail.describe(email)} (read_email shows it)` : ''}. ${logging} Check the ticket against the email: who asked, the client, what they asked for and by when.`
        : `${this.host.nameOf(a.bearId)} proposes this on the Data Desk. Once the owner OKs it, the requester reads it.${proposing ? `\n\nThe task it came from: ${proposing.title}\n${truncate(proposing.body.trim(), 2500)}` : ''}`;
    return { kind: 'message', label: `${a.id}: ${a.title}`, context, content: a.text };
  }

  /**
   * The files the work delivers, as the council reads them: each workbook's sheets and row counts, and the first lines
   * of each sheet, so a reviewer can check the deliverable itself without going through the office's own files.
   */
  private async filesView(t: Task | undefined): Promise<string | null> {
    const files = t?.files ?? [];
    if (!files.length) {
      return null;
    }
    const out: string[] = [];
    for (const f of files.slice(0, FILES_SHOWN.files)) {
      out.push(`📎 ${f.name} (for ${f.client}): ${f.sheets.map((s) => `"${s.name}", ${s.rows.toLocaleString('en-IE')} rows`).join('; ')}`);
      for (const s of f.sheets.slice(0, FILES_SHOWN.sheets)) {
        try {
          const r = await this.host.bridge.call<{ rows: unknown[][] }>('files.readTable', { path: f.path, sheet: s.name, startRow: 1, maxRows: FILES_SHOWN.rows }, 60_000);
          out.push('', `"${s.name}", its first rows:`, tableText((r.rows[0] ?? []).map((v) => String(v ?? '')), r.rows.slice(1), FILES_SHOWN.chars));
        } catch (err) {
          out.push('', `("${s.name}" couldn't be read: ${truncate(errorMessage(err), 160)})`);
        }
      }
      out.push('');
    }
    return truncate(out.join('\n').trim(), FILES_SHOWN.total);
  }
  /** The email a proposal came from: named on it (tickets and reply questions), or in the email's own record. */
  private approvalEmail(a: Approval): string | null {
    // The email's record of a proposal is written only after the council has started on it.
    return typeof a.payload.email === 'string' && a.payload.email ? a.payload.email : this.emailFor(a.id);
  }

  /** The emails behind it, so the reviewers can check claims against the source. */
  private async mailRefs(c: CouncilCase): Promise<string[]> {
    if (c.kind === 'work') {
      const first = c.rounds[0].subjectTaskId ? this.host.store.tasks.get(c.rounds[0].subjectTaskId) : undefined;
      return first?.refs?.mail ?? [];
    }
    const a = this.approvals.get(c.approvalId ?? '');
    const email = a ? this.approvalEmail(a) : null;
    if (email) {
      return [email];
    }
    const proposing = a?.taskId ? this.host.store.tasks.get(a.taskId) : undefined;
    return proposing?.kind === 'mail' ? [] : (proposing?.refs?.mail ?? []);
  }

  private emailFor(approvalId: string): string | null {
    return this.mail.all().find((e) => e.actions.some((x) => x.includes(`(${approvalId})`)))?.id ?? null;
  }

  private queueLines(): string[] {
    return this.host.store.tasks
      .all()
      .filter((t) => (t.status === 'queued' || t.status === 'proposed') && !NOT_WORK.has(t.kind ?? ''))
      .slice(0, QUEUE_LINES)
      .map((t) => `${t.id} for ${this.host.nameOf(t.assignee)}: ${truncate(t.title, 100)}`);
  }
}
