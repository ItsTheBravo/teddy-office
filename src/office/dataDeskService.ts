import { isOpenAt } from '../core/hours';
import { bearForTicket, emptySnapshot, parseSnapshot, parseTicket, screenTickets, shareKey, Ticket, ticketBrief, TicketSnapshot, ticketTitle, toShare } from '../core/dataDesk';
import { USER_ID } from '../core/types';
import { errorMessage, nowIso } from '../core/util';
import { OFFICE_FILES } from '../store/officeStore';
import { DataDeskView } from './protocol';
import { every, ServiceHost } from './serviceHost';

interface TicketsAnswer {
  mode: string;
  owner: string;
  tickets: unknown[];
  checkedAt: string;
}

export interface TicketOptions {
  requestTypes: string[];
  neededBy: string[];
  clients: { id: string; name: string; aliases?: string[] }[];
  effort: string[];
}

export interface TicketDetail {
  mode: string;
  ticket: Ticket;
  timeline: { type: string; by: string; at: string | null; message: string; value: string }[];
}

/**
 * The Data Desk tickets assigned to you, on the meeting-room screen. Checked every few minutes in your hours:
 * a ticket with work to do is shared out to the bear whose role fits, after a quick stand-up at the screen.
 * Bears act on tickets only through proposals you OK in your in-tray (see ApprovalService).
 */
export class DataDeskService {
  private snapshot: TicketSnapshot = emptySnapshot();
  private polling: Promise<void> | null = null;
  private options: TicketOptions | null = null;
  private timer: { dispose(): void } | undefined;
  private startedWork: ((ticket: Ticket) => string[]) | null = null;

  constructor(private readonly host: ServiceHost) {}

  /** Finds the tasks already working on a ticket the office logged itself (from the email it came from). */
  linkStartedWork(find: (ticket: Ticket) => string[]): void {
    this.startedWork = find;
  }

  async load(): Promise<void> {
    this.snapshot = parseSnapshot(await this.host.store.readJson(OFFICE_FILES.tickets));
  }

  start(): void {
    this.timer = every(() => this.tick(), 25_000);
  }

  dispose(): void {
    this.timer?.dispose();
  }

  mode(): string {
    return this.snapshot.mode;
  }

  view(): DataDeskView {
    const s = this.host.settings().dataDesk;
    const bearOf = (ticketId: string): string | null => {
      const task = this.host.store.tasks
        .all()
        .filter((t) => t.refs?.ticket === ticketId && t.status !== 'stopped')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      return task ? this.host.nameOf(task.assignee) : null;
    };
    return {
      enabled: s.enabled,
      mode: this.snapshot.mode,
      checking: this.polling !== null,
      checkedAt: this.snapshot.checkedAt,
      lastError: s.enabled && !s.folder ? 'Set teddyOffice.dataDesk.folder to the Data Desk project folder.' : this.snapshot.lastError,
      tickets: screenTickets(this.snapshot, bearOf),
    };
  }

  /** Checks now whether the screen is due an update (settings changed, or the office just opened). */
  poke(): Promise<void> {
    return this.tick();
  }

  private async tick(): Promise<void> {
    const s = this.host.settings().dataDesk;
    if (!s.enabled || !s.folder || this.polling || this.host.paused()) {
      return;
    }
    const now = this.host.now();
    const last = Date.parse(this.snapshot.checkedAt ?? '') || 0;
    const stale = now.getTime() - last >= s.checkEveryMinutes * 60_000;
    // In your hours on the timer; outside them only if the screen is more than half a day out of date.
    if (stale && (isOpenAt(now, this.host.settings().hours) || now.getTime() - last > 12 * 3_600_000)) {
      await this.checkNow();
    }
  }

  checkNow(): Promise<void> {
    if (!this.polling) {
      this.polling = this.poll().finally(() => {
        this.polling = null;
        this.host.refresh('dataDesk');
      });
      this.host.refresh('dataDesk');
    }
    return this.polling;
  }

  private async poll(): Promise<void> {
    const { bridge, log, store } = this.host;
    const folder = this.host.settings().dataDesk.folder;
    let answer: TicketsAnswer;
    try {
      answer = await bridge.call<TicketsAnswer>('dd.tickets', { folder }, 180_000);
    } catch (err) {
      this.snapshot = { ...this.snapshot, checkedAt: nowIso(), lastError: errorMessage(err) };
      await store.writeJson(OFFICE_FILES.tickets, this.snapshot);
      log.warn(`Couldn't read the Data Desk: ${errorMessage(err)}`);
      return;
    }
    const tickets = answer.tickets.map(parseTicket).filter((t): t is Ticket => t !== null);
    this.snapshot = { ...this.snapshot, mode: answer.mode, owner: answer.owner, checkedAt: nowIso(), lastError: null, tickets };
    const fresh = toShare(this.snapshot);
    if (fresh.length > 0) {
      await this.shareOut(fresh);
    }
    await store.writeJson(OFFICE_FILES.tickets, this.snapshot);
    log.info(`Data Desk (${answer.mode} mode): ${tickets.length} open ticket(s) assigned to you; ${fresh.length} shared out.`);
  }

  /** Each new ticket becomes a task for the bear whose role fits, after a stand-up at the screen; one the office logged
   * for work a bear already has is linked to that work instead. */
  private async shareOut(fresh: Ticket[]): Promise<void> {
    const roster = this.host.roster();
    const status = this.host.newWorkStatus();
    const now = nowIso();
    const shared: string[] = [];
    const assigned: { ticket: Ticket; bearId: string }[] = [];
    const linked: { ticket: Ticket; taskIds: string[] }[] = [];
    for (const ticket of fresh) {
      shared.push(shareKey(ticket));
      const started = this.startedWork?.(ticket) ?? [];
      if (started.length > 0) {
        linked.push({ ticket, taskIds: started });
        continue;
      }
      const bearId = bearForTicket(ticket, roster);
      if (bearId) {
        assigned.push({ ticket, bearId });
      }
    }
    if (linked.length > 0) {
      await this.host.store.mutateTasks((q) => {
        for (const { ticket, taskIds } of linked) {
          for (const id of taskIds) {
            q.linkTicket(id, ticket.ticketId, now);
          }
        }
      });
      for (const { ticket, taskIds } of linked) {
        this.host.log.info(`Data Desk ${ticket.ticketId} is the request already with ${taskIds.join(', ')}: linked, not shared out again.`);
      }
    }
    if (assigned.length > 0) {
      const lead = roster.find((b) => b.home === 'pa')?.id ?? assigned[0].bearId;
      this.host.event({ kind: 'standup', bearId: lead, where: 'screen', title: assigned.map((a) => a.ticket.ticketId).join(', ') });
      await this.host.store.mutateTasks((q) => {
        for (const { ticket, bearId } of assigned) {
          q.create(
            { assignee: bearId, title: ticketTitle(ticket), body: ticketBrief(ticket, this.snapshot.mode, this.host.settings().dataDesk.requesterMessages), createdBy: USER_ID, kind: 'ticket', refs: { ticket: ticket.ticketId }, status },
            now,
          );
        }
      });
      for (const { ticket, bearId } of assigned) {
        await this.host.store.appendBoard({
          from: lead,
          to: bearId,
          kind: 'handoff',
          text: `Data Desk ${ticket.ticketId}: ${ticket.title}${status === 'proposed' ? ' (waiting for your OK)' : ''}`,
          taskId: null,
        });
      }
      this.host.queueChanged();
    }
    this.snapshot = { ...this.snapshot, shared: [...this.snapshot.shared, ...shared].slice(-500) };
  }

  /** One ticket and its timeline, for read_ticket. */
  async ticket(ticketId: string): Promise<TicketDetail> {
    const folder = this.host.settings().dataDesk.folder;
    const found = await this.host.bridge.call<{ mode: string; ticket: unknown; timeline: TicketDetail['timeline'] }>('dd.ticket', { folder, ticketId });
    const ticket = parseTicket(found.ticket);
    if (!ticket) {
      throw new Error(`The Data Desk didn't return ${ticketId}.`);
    }
    return { mode: found.mode, ticket, timeline: found.timeline };
  }

  /** Request types, needed-by choices and clients for new tickets (read from the Data Desk's config). */
  async ticketOptions(): Promise<TicketOptions | null> {
    if (this.options) {
      return this.options;
    }
    const s = this.host.settings().dataDesk;
    if (!s.enabled || !s.folder) {
      return null;
    }
    try {
      this.options = await this.host.bridge.call<TicketOptions>('dd.options', { folder: s.folder }, 60_000);
    } catch (err) {
      this.host.log.warn(`Couldn't read the Data Desk's request types: ${errorMessage(err)}`);
    }
    return this.options;
  }

  async reload(): Promise<void> {
    await this.load();
    this.host.refresh('dataDesk');
  }
}
