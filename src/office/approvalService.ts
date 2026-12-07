import { Approval, ApprovalBook, ApprovalKind, ApprovalStatus, CouncilNote, isNotice } from '../core/approvals';
import { USER_ID } from '../core/types';
import { errorMessage, nowIso, truncate } from '../core/util';
import { OFFICE_FILES } from '../store/officeStore';
import { ServiceHost } from './serviceHost';

type Handler = (approval: Approval, who: string) => Promise<string>;

/**
 * Your in-tray's decisions. Bears never reach another person directly: a Data Desk reply or a new ticket is
 * written here as "waiting", and only your OK sends it, through the bridge. Notices (a draft saved in
 * Outlook, a BAU piece gone overdue) just need a "seen". Other services carry out their own kinds (handle).
 */
export class ApprovalService {
  private open: Approval[] = [];
  private statuses = new Map<string, ApprovalStatus>();
  private items = new Map<string, Approval>();
  private readonly handlers = new Map<ApprovalKind, Handler>();
  private readonly dismissed = new Map<ApprovalKind, (approval: Approval) => Promise<void>>();

  constructor(private readonly host: ServiceHost) {}

  /** Who carries out an OK'd item of this kind (the BAU service for re-runs, improvements and new pieces). */
  handle(kind: ApprovalKind, fn: Handler): void {
    this.handlers.set(kind, fn);
  }

  /** Told when you discard an item of this kind. */
  onDismiss(kind: ApprovalKind, fn: (approval: Approval) => Promise<void>): void {
    this.dismissed.set(kind, fn);
  }

  async load(): Promise<void> {
    const book = ApprovalBook.parse(await this.host.store.readJson(OFFICE_FILES.approvals));
    this.open = book.open();
    this.statuses = new Map(book.all().map((a) => [a.id, a.status]));
    this.items = new Map(book.all().map((a) => [a.id, a]));
  }

  /** Waiting and failed items, for the in-tray. */
  openItems(): readonly Approval[] {
    return this.open;
  }

  /** Where an item stands (waiting, done, discarded…), or null if it's unknown. */
  statusOf(id: string): ApprovalStatus | null {
    return this.statuses.get(id) ?? null;
  }

  async reload(): Promise<void> {
    await this.load();
    this.host.refresh('inTray');
  }

  private async mutate<T>(fn: (book: ApprovalBook) => T): Promise<T> {
    const { store } = this.host;
    return store.withFileLock(OFFICE_FILES.approvals, async () => {
      const book = ApprovalBook.parse(await store.readJson(OFFICE_FILES.approvals));
      const result = fn(book);
      book.prune();
      await store.writeJson(OFFICE_FILES.approvals, book.toJSON());
      this.open = book.open();
      this.statuses = new Map(book.all().map((a) => [a.id, a.status]));
      this.items = new Map(book.all().map((a) => [a.id, a]));
      this.host.refresh('inTray');
      return result;
    });
  }

  /**
   * A new decision for the in-tray. "reviewing": the council has it first, and it reaches the in-tray when the
   * council releases it.
   */
  create(input: { kind: ApprovalKind; bearId: string; taskId: string | null; title: string; text: string; payload: Record<string, unknown> }, status: 'waiting' | 'reviewing' = 'waiting'): Promise<Approval> {
    return this.mutate((book) => book.create(input, nowIso(), status));
  }

  /** Any item, by id (as last read). */
  get(id: string): Approval | undefined {
    return this.items.get(id);
  }

  /** The new-ticket proposal the office logged as this Data Desk item, if it was one of its own. */
  loggedTicket(itemId: number): Approval | undefined {
    return [...this.items.values()].find((a) => a.kind === 'dd.ticket' && a.status === 'done' && a.payload.ticketItemId === itemId);
  }

  /**
   * The council is done with it: into the in-tray, with the council's note. A new Data Desk ticket is logged by itself
   * instead, when autoLog is on, whatever the verdict: that only happens in TEST mode, where its cards and receipt go to
   * the owner alone, and the council's notes stay on it. In live mode the bridge refuses, and it waits for his OK.
   */
  async release(id: string, note: CouncilNote | null): Promise<Approval | undefined> {
    const released = await this.mutate((book) => book.release(id, note));
    if (released?.kind === 'dd.ticket') {
      void this.autoLog(released.id);
    }
    return released;
  }

  /** Tickets still waiting for an OK that the office can log by itself now (held by the council's old rule, say). */
  async logWaitingTickets(): Promise<number> {
    if (!this.host.settings().dataDesk.autoLog) {
      return 0;
    }
    const waiting = this.open.filter((a) => a.kind === 'dd.ticket' && a.status === 'waiting');
    for (const a of waiting) {
      await this.autoLog(a.id);
    }
    return waiting.length;
  }

  /**
   * A new Data Desk ticket logged without the owner's OK: only when autoLog is on, and only while the Data Desk is in
   * test mode, where nothing reaches the requester (the bridge checks the mode as it writes). Otherwise it waits.
   */
  async autoLog(id: string): Promise<void> {
    if (this.host.settings().dataDesk.autoLog) {
      await this.approve(id, true);
    }
  }

  /** New wording from the bear, at the council's request. */
  revise(id: string, change: Pick<Approval, 'title' | 'text' | 'payload'>): Promise<Approval | undefined> {
    return this.mutate((book) => book.revise(id, change));
  }

  /** Discard, or "seen" for a notice. */
  async dismiss(id: string): Promise<void> {
    const gone = await this.mutate((book) => book.dismiss(id, nowIso()));
    if (gone && !isNotice(gone.kind)) {
      await this.host.store.appendLog(gone.bearId, { type: 'system', text: `You discarded ${gone.id}: ${gone.title}`, taskId: gone.taskId });
    }
    if (gone?.kind === 'research.idea') {
      // Beartholemew sees what you passed on in his next rounds.
      await this.host.store.appendJsonl(OFFICE_FILES.researchFeedback, { ts: nowIso(), title: String(gone.payload.title ?? gone.title), verdict: 'passed' });
    }
    const hook = gone ? this.dismissed.get(gone.kind) : undefined;
    if (gone && hook) {
      await hook(gone).catch((err) => this.host.log.warn(`After discarding ${gone.id}: ${errorMessage(err)}`));
    }
  }

  /** Your OK (or, for a new ticket, the office's own when auto): carries it out now. Failures stay in the in-tray with the reason, so you can try again. */
  async approve(id: string, auto = false): Promise<void> {
    const approval = await this.mutate((book) => book.approve(id, nowIso()));
    if (!approval) {
      return;
    }
    const { store, log } = this.host;
    const who = this.host.nameOf(approval.bearId);
    try {
      const done = await this.carryOut(approval, who, auto);
      const { result, payload } = typeof done === 'string' ? { result: done, payload: undefined } : done;
      await this.mutate((book) => book.finish(id, { ok: true, result, payload }));
      await store.appendLog(approval.bearId, { type: 'system', text: `${approval.id} ${auto ? 'done by itself' : "OK'd by you"}: ${approval.title}. ${result}`, taskId: approval.taskId });
      const said =
        approval.kind === 'research.idea'
          ? `You took ${who}'s idea: ${approval.title.replace(/^Idea: /, '')}.`
          : approval.kind === 'bau.improvement'
            ? `You took ${who}'s improvement: ${approval.title.replace(/^Improve [^:]+: /, '')}.`
            : auto
              ? `${approval.title}: done${approval.council ? " after the council's check" : ''}.`
              : approval.kind.startsWith('dd.')
                ? `Sent with your OK: ${approval.title}.`
                : `Done with your OK: ${approval.title}.`;
      await store.appendBoard({ from: approval.bearId, to: null, kind: 'post', text: truncate(`${said} ${result}`, 300), taskId: approval.taskId });
      log.info(`${approval.id} (${approval.kind}) done${auto ? ' by itself' : ''}: ${result}`);
    } catch (err) {
      await this.mutate((book) => book.finish(id, { ok: false, error: errorMessage(err) }));
      log.warn(`${approval.id} (${approval.kind}) failed: ${errorMessage(err)}`);
    }
    this.host.refresh('board', 'dataDesk');
  }

  private async carryOut(approval: Approval, who: string, auto: boolean): Promise<string | { result: string; payload: Record<string, unknown> }> {
    const handler = this.handlers.get(approval.kind);
    if (handler) {
      return handler(approval, who);
    }
    const folder = this.host.settings().dataDesk.folder;
    const stamp = new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const data = `Teddy Office: ${who}'s draft, OK'd by you on ${stamp}`;
    if (approval.kind === 'dd.event') {
      const done = await this.host.bridge.call<{ mode: string; ticketId: string; eventType: string }>('dd.event', { folder, ...approval.payload, data });
      return `${done.eventType} written on ${done.ticketId}${done.mode === 'test' ? ' (TEST mode)' : ''}; the Data Desk takes it from here.`;
    }
    if (approval.kind === 'dd.ticket') {
      const done = await this.host.bridge.call<{ mode: string; itemId: number }>('dd.createTicket', { folder, ...approval.payload, ...(auto ? { requireMode: 'test' } : {}) });
      // Logged by itself in TEST mode whatever the council said: say so, with its last word.
      const note = auto && approval.council && approval.council.verdict !== 'SHIP' ? ` The council's last word was ${approval.council.verdict}: ${truncate(approval.council.summary, 200)}` : '';
      return {
        result: `Logged on the Data Desk${done.mode === 'test' ? ' (TEST mode)' : ''}${auto ? ' by itself' : ''}; it gets its DD number within a few minutes.${note}`,
        payload: { ticketItemId: done.itemId },
      };
    }
    if (approval.kind === 'research.idea') {
      return this.takeIdea(approval);
    }
    throw new Error(`${approval.kind} needs no OK.`);
  }

  /** Your OK on one of Beartholemew's ideas: it becomes a task for the bear he named, with its result for you. */
  private async takeIdea(approval: Approval): Promise<string> {
    const p = approval.payload;
    const target = this.host.roster().find((b) => b.id === p.bear);
    if (!target) {
      throw new Error(`${String(p.bear)} isn't on the roster any more.`);
    }
    const text = (key: string) => (typeof p[key] === 'string' ? (p[key] as string) : '');
    const body = [
      `${this.host.nameOf(approval.bearId)}'s idea, which the owner wants tried: ${text('title')}`,
      '',
      text('idea'),
      '',
      `Why it matters: ${text('why')}`,
      `First step: ${text('firstStep')}`,
      '',
      `Source: ${text('sourceTitle')} (${text('sourceName')}) ${text('url')}`,
      ...(text('summary') ? [`What the source says, in short: ${text('summary')}`] : []),
      '',
      "Take the first step as far as you can from here and the workspace files, and write up what you found and what the owner should do next. If it needs something you can't do here (open the link, run code, see Power BI), say exactly what he would do.",
    ].join('\n');
    const task = await this.host.store.mutateTasks((q) => q.create({ assignee: target.id, title: truncate(`Try: ${text('title')}`, 120), body, createdBy: USER_ID }, nowIso()));
    await this.host.store.appendJsonl(OFFICE_FILES.researchFeedback, { ts: nowIso(), title: text('title') || approval.title, verdict: 'taken' });
    this.host.queueChanged();
    return `Given to ${target.name} as ${task.id}.`;
  }
}
