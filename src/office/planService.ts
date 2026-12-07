import { BriefingNote, DayPlan, newWorkStatus, notesSince, parsePlan, planDue, planItems } from '../core/plan';
import { isRecord, localDate, nowIso, truncate } from '../core/util';
import { OFFICE_FILES } from '../store/officeStore';
import { PlanView } from './protocol';
import { every, ServiceHost } from './serviceHost';

const NOTE_MAX = 300;

/**
 * The morning plan. At the start of your working day the bears gather in the meeting room and Pito walks the
 * plan to your in-tray: what came in by email and from the Data Desk, your own tasks, work cut off when VS Code
 * closed, and his briefing. By default (teddyOffice.plan.newWork "goAhead") new work doesn't wait for it; with
 * "afterMorningOk" one OK lets it all go ahead and lets the rest of the day's new work go straight to the bears.
 */
export class PlanService {
  private plan: DayPlan | null = null;
  private notes: BriefingNote[] = [];
  private timer: { dispose(): void } | undefined;

  constructor(private readonly host: ServiceHost) {}

  async load(): Promise<void> {
    this.plan = parsePlan(await this.host.store.readJson(OFFICE_FILES.plan));
    this.notes = (await this.host.store.readJsonl(OFFICE_FILES.briefing, 400)).flatMap((n) =>
      isRecord(n) && typeof n.ts === 'string' && typeof n.text === 'string'
        ? [{ ts: n.ts, text: n.text, emailId: typeof n.emailId === 'string' ? n.emailId : null }]
        : [],
    );
  }

  async reload(): Promise<void> {
    await this.load();
    this.host.refresh('inTray');
  }

  start(): void {
    this.timer = every(() => this.tick(), 8_000);
  }

  dispose(): void {
    this.timer?.dispose();
  }

  /** The plan only matters when email or the Data Desk can bring in work on their own. */
  private active(): boolean {
    const s = this.host.settings();
    return s.plan.enabled && (s.mail.enabled || s.dataDesk.enabled);
  }

  newWorkStatus(): 'queued' | 'proposed' {
    if (!this.active()) {
      return 'queued';
    }
    const s = this.host.settings();
    return newWorkStatus(this.host.now(), s.hours, this.plan, s.plan.newWork);
  }

  /** Checks now whether today's stand-up is due (settings changed, or the office just opened). */
  poke(): Promise<void> {
    return this.tick();
  }

  private async tick(): Promise<void> {
    if (this.active() && !this.host.paused() && planDue(this.host.now(), this.host.settings().hours, this.plan)) {
      await this.makePlan();
    }
  }

  /** Today's stand-up: the plan goes to your in-tray. */
  async makePlan(): Promise<void> {
    const now = this.host.now();
    const plan: DayPlan = { version: 1, date: localDate(now), status: 'waiting', createdAt: nowIso(), okAt: null, since: this.plan?.createdAt ?? null };
    this.plan = plan;
    await this.host.store.writeJson(OFFICE_FILES.plan, plan);
    const pa = this.host.roster().find((b) => b.home === 'pa') ?? this.host.roster()[0];
    if (pa) {
      // The bears gather round the meeting table, then the PA walks the plan to your in-tray.
      this.host.event({ kind: 'planReady', bearId: pa.id, where: 'meeting' });
    }
    this.host.log.info(`Morning stand-up: today's plan is in your in-tray (${this.view().items.length} item(s)).`);
    this.host.refresh('inTray');
  }

  /** Pito's briefing notes about one email, oldest first. */
  notesFor(emailId: string): string[] {
    return this.notes.filter((n) => n.emailId === emailId).map((n) => n.text);
  }

  /** Every briefing note (the last 400), oldest first. */
  allNotes(): readonly BriefingNote[] {
    return this.notes;
  }

  async addNote(text: string, emailId: string | null): Promise<string> {
    const clean = truncate(text.replace(/\s+/g, ' ').trim(), NOTE_MAX);
    if (!clean) {
      return 'Error: a briefing note needs some text.';
    }
    const note: BriefingNote = { ts: nowIso(), text: clean, emailId };
    await this.host.store.appendJsonl(OFFICE_FILES.briefing, note);
    this.notes = [...this.notes, note].slice(-400);
    return 'Noted for the briefing.';
  }

  /** What the in-tray shows: today's plan, or (on days with no plan yet) whatever is waiting for your OK. */
  view(): PlanView {
    const now = this.host.now();
    const roster = this.host.roster();
    const onRoster = new Set(roster.map((b) => b.id));
    const items = planItems(this.host.store.tasks.all(), onRoster).map((i) => ({ ...i, bearName: this.host.nameOf(i.bearId) }));
    const today = this.plan?.date === localDate(now) ? this.plan : null;
    const briefing = notesSince(this.notes, today ? today.since : (this.plan?.createdAt ?? null), now);
    return { date: localDate(now), status: today ? today.status : 'none', items, briefing };
  }

  /**
   * Whether the in-tray should show a plan card: today's plan not yet seen, or proposals waiting on any day.
   * With nothing to OK it's just the briefing, and a "Seen" puts it away.
   */
  needsYou(): boolean {
    if (!this.active()) {
      return false;
    }
    const view = this.view();
    return view.status === 'waiting' || view.items.some((i) => i.status === 'proposed');
  }

  /** Something in the plan waits for your OK (as opposed to a briefing to read). */
  waitingForOk(): boolean {
    return this.active() && this.view().items.some((i) => i.status === 'proposed' || i.status === 'interrupted');
  }

  /** Your OK for the listed tasks (the ones you saw). Carry-over tasks are retried; proposals join the queue. */
  async ok(taskIds: readonly string[]): Promise<number> {
    const changed = await this.approveTasks(taskIds);
    const date = localDate(this.host.now());
    // An OK on a day without a stand-up (a weekend, say) covers what you saw, not the rest of the day.
    if (this.plan?.date === date) {
      this.plan = { ...this.plan, status: 'ok', okAt: nowIso() };
      await this.host.store.writeJson(OFFICE_FILES.plan, this.plan);
    }
    const pa = this.host.roster().find((b) => b.home === 'pa') ?? this.host.roster()[0];
    if (pa) {
      this.host.event({ kind: 'planOk', bearId: pa.id, count: changed });
    }
    this.host.log.info(`You OK'd the plan: ${changed} task(s) go ahead.`);
    this.host.refresh('inTray');
    return changed;
  }

  /** OKs particular tasks (from the Work board) without OK-ing the day's plan. */
  async approveTasks(taskIds: readonly string[]): Promise<number> {
    const now = nowIso();
    const ids = new Set(taskIds);
    const changed = await this.host.store.mutateTasks((q) => {
      const proposed = q.approve([...ids], now);
      const retried = q
        .all()
        .filter((t) => ids.has(t.id) && t.status === 'interrupted')
        .map((t) => q.requeue(t.id, now));
      return proposed.length + retried.length;
    });
    this.host.queueChanged();
    this.host.refresh('inTray');
    return changed;
  }

  /** Drops one proposed task from the plan (it's kept in tasks.json, marked stopped). */
  async drop(taskId: string): Promise<void> {
    await this.host.store.mutateTasks((q) => {
      const task = q.get(taskId);
      if (task && task.status === 'proposed') {
        q.cancel(taskId, 'Left out of the plan by you.', nowIso());
      }
    });
    this.host.refresh('inTray');
  }
}
