// The summary email: at set times on working days (09:30, 13:00 and 16:30 by default) the office emails the owner,
// and nobody else, what needs him, the drafts the bears saved, what they finished since the last summary, the routine
// work and the post. It's built from the in-tray (core/summary.ts) and sent through the bridge's mail.notify, which
// only ever sends to the mailbox's own address.

import { when } from '../core/bau';
import { MailIndexEntry } from '../core/mail';
import { buildSummary, dueSummary, SummaryInput, SummaryLine, SummaryResult } from '../core/summary';
import { WorkBauView } from '../core/work';
import { errorMessage, isRecord, localDate, oneLine, truncate } from '../core/util';
import { OFFICE_FILES } from '../store/officeStore';
import { InTrayItem } from './protocol';
import { every, ServiceHost } from './serviceHost';

/** A summary that couldn't be sent is tried again after this long. */
const RETRY_MS = 10 * 60_000;
const NOTIFY_TIMEOUT_MS = 180_000;
const PENDING_KEEP = 10;

/** What the bridge's mail.notify answers: where it went, or that an earlier try had gone after all. */
interface NotifyAnswer {
  to?: string;
  outbox?: string;
  already?: boolean;
  subject?: string;
  sentAt?: string | null;
  where?: string;
  unchecked?: string;
}

/** What the summary is built from: the office's in-tray, Bearistotle's register view and Pito's post. */
export interface SummarySources {
  inTray(): InTrayItem[];
  routine(): WorkBauView | null;
  sortedSince(since: string | null): MailIndexEntry[];
}

/**
 * A try at sending, written down before it starts. A try the office gives up on (the PC slept mid-send, or Outlook
 * was slow) may have sent its email all the same, so the next try asks the bridge to look for it before sending.
 */
interface PendingTry {
  slot: string;
  /** When its contents were gathered. */
  at: string;
  subject: string;
  told: string[];
}

interface SummaryState {
  /** The local date the times in `sent` are for. */
  date: string;
  sent: string[];
  lastSentAt: string | null;
  /**
   * Results already in a summary (task ids, the newest TOLD_KEEP). A result is told once, in the first summary after
   * it reaches the in-tray: work the council reviews finishes before it's delivered, so the finishing time won't do.
   */
  told: string[];
  /** Tries not yet known to have gone or not: cleared once one summary is known to have gone. */
  pending: PendingTry[];
}

const TOLD_KEEP = 500;

function parseState(raw: unknown): SummaryState {
  if (!isRecord(raw)) {
    return { date: '', sent: [], lastSentAt: null, told: [], pending: [] };
  }
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);
  const pending = Array.isArray(raw.pending)
    ? raw.pending.flatMap((p): PendingTry[] =>
        isRecord(p) && typeof p.slot === 'string' && typeof p.at === 'string' && typeof p.subject === 'string'
          ? [{ slot: p.slot, at: p.at, subject: p.subject, told: strings(p.told) }]
          : [],
      )
    : [];
  return {
    date: typeof raw.date === 'string' ? raw.date : '',
    sent: strings(raw.sent),
    lastSentAt: typeof raw.lastSentAt === 'string' ? raw.lastSentAt : null,
    told: strings(raw.told).slice(-TOLD_KEEP),
    pending: pending.slice(-PENDING_KEEP),
  };
}

const sameSubject = (a: string, b: string) => a.split(/\s+/).join(' ').trim().toLowerCase() === b.split(/\s+/).join(' ').trim().toLowerCase();

/** "14:03". */
function clock(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** "09:30" for earlier today, "Mon 9 Nov 16:30" for another day. */
function sinceLabel(iso: string | null, now: Date): string | null {
  if (!iso) {
    return null;
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return null;
  }
  const label = when(d);
  return localDate(d) === localDate(now) ? label.slice(-5) : label;
}

export class SummaryService {
  private state: SummaryState = { date: '', sent: [], lastSentAt: null, told: [], pending: [] };
  private timer?: { dispose(): void };
  private sending: Promise<string> | null = null;
  private failedAt = 0;

  constructor(
    private readonly host: ServiceHost,
    private readonly sources: SummarySources,
  ) {}

  async load(): Promise<void> {
    this.state = parseState(await this.host.store.readJson(OFFICE_FILES.summary));
  }

  start(): void {
    this.timer = every(() => this.tick(), 75_000);
  }

  dispose(): void {
    this.timer?.dispose();
  }

  /** When the last summary went, and today's times already sent: for the log and the SOP's checks. */
  view(): { lastSentAt: string | null; sentToday: string[] } {
    return { lastSentAt: this.state.lastSentAt, sentToday: this.state.date === localDate(this.host.now()) ? [...this.state.sent] : [] };
  }

  private async tick(): Promise<void> {
    const s = this.host.settings();
    const now = this.host.now();
    if (!s.summary.enabled || this.sending || !s.hours.days.includes(now.getDay()) || Date.now() - this.failedAt < RETRY_MS) {
      return;
    }
    const slot = dueSummary(s.summary.times, this.state.date === localDate(now) ? this.state.sent : [], now);
    if (slot) {
      await this.send(slot).catch(() => undefined);
    }
  }

  /** Sends the summary for a time ("13:00"), or "now" when asked for. Resolves to a line saying what happened. */
  send(slot: string): Promise<string> {
    this.sending ??= this.sendNow(slot).finally(() => {
      this.sending = null;
    });
    return this.sending;
  }

  private async sendNow(slot: string): Promise<string> {
    const now = this.host.now();
    const input = this.input(slot, now);
    const summary = buildSummary(input);
    const log = this.host.log;
    if (summary.empty && slot !== 'now') {
      await this.record(slot, now, [], null);
      log.info(`The ${slot} summary: nothing to tell since ${input.sinceLabel ?? 'this morning'}, so nothing was sent.`);
      return 'nothing to tell, so nothing was sent';
    }
    // Tries from an earlier day can't be checked any more: if one went after all, its results just come round again.
    const today = localDate(now);
    const earlier = this.state.pending.filter((p) => localDate(new Date(p.at)) === today);
    const attempt: PendingTry = { slot, at: now.toISOString(), subject: summary.subject, told: input.results.flatMap((r) => (r.taskId ? [r.taskId] : [])) };
    const request: Record<string, unknown> = { subject: summary.subject, html: summary.html };
    if (earlier.length > 0) {
      request.earlier = { since: earlier[0].at, subjects: earlier.map((p) => p.subject) };
    }
    let wentEarlier: string;
    try {
      this.state = { ...this.state, pending: [...earlier, attempt].slice(-PENDING_KEEP) };
      await this.host.store.writeJson(OFFICE_FILES.summary, this.state);
      const got = await this.host.bridge.call<NotifyAnswer>('mail.notify', request, NOTIFY_TIMEOUT_MS);
      this.failedAt = 0;
      if (!got.already || earlier.length === 0) {
        await this.record(slot, now, attempt.told, attempt.at);
        const line = `“${summary.subject}” sent to ${got.to ?? 'you'}${got.outbox && got.outbox !== 'empty' ? ` (${got.outbox})` : ''}`;
        log.info(`Summary: ${line}.`);
        if (got.unchecked) {
          log.warn(`Summary: ${got.unchecked.replace(/\.+$/, '')}. If that one went after all, you have it twice.`);
        }
        return line;
      }
      // An earlier try went after all: it's recorded as sent, with the results it told, and isn't sent again.
      const went = [...earlier].reverse().find((p) => sameSubject(p.subject, got.subject ?? '')) ?? earlier[earlier.length - 1];
      await this.record(went.slot, new Date(went.at), went.told, went.at);
      const sentAt = got.sentAt ? new Date(got.sentAt) : null;
      wentEarlier = `“${went.subject}” ${
        sentAt && !Number.isNaN(sentAt.getTime()) ? `had gone after all, at ${clock(sentAt)}` : 'is in your Outbox and goes when Outlook connects'
      }, so it wasn't sent again`;
      log.info(`Summary: ${wentEarlier}.`);
    } catch (err) {
      this.failedAt = Date.now();
      const what = slot === 'now' ? 'The summary you asked for' : `The ${slot} summary`;
      log.warn(`${what} couldn't be sent: ${errorMessage(err).replace(/\.+$/, '')}.${slot === 'now' ? '' : ` Trying again in ${RETRY_MS / 60_000} minutes.`}`);
      throw err;
    }
    // A scheduled time is covered by the one that went. One asked for now still goes, with what's new since that one.
    return slot === 'now' ? `${wentEarlier}; ${await this.sendNow(slot)}` : wentEarlier;
  }

  /**
   * Records a summary that went (`sentAt`: when its contents were gathered), or a time with nothing to tell (`sentAt`
   * null). A summary that went covers every time up to its own, and no earlier try is in doubt any more.
   */
  private async record(slot: string, at: Date, told: readonly string[], sentAt: string | null): Promise<void> {
    const today = localDate(at);
    const times = this.host.settings().summary.times;
    // A summary covers every time up to now: earlier ones that weren't sent are done with too.
    const covered = times.filter((t) => t <= (slot === 'now' ? clock(at) : slot));
    const already = this.state.date === today ? this.state.sent : [];
    const fresh = new Set(told);
    this.state = {
      date: today,
      sent: [...new Set([...already, ...covered])].sort(),
      lastSentAt: sentAt ?? this.state.lastSentAt,
      told: [...this.state.told.filter((id) => !fresh.has(id)), ...told].slice(-TOLD_KEEP),
      pending: sentAt ? [] : this.state.pending,
    };
    await this.host.store.writeJson(OFFICE_FILES.summary, this.state);
  }

  /** Everything the summary says: the in-tray, the results not told before, the routine work and the post since the last one. */
  input(slot: string, now: Date): SummaryInput {
    const since = this.state.lastSentAt ?? new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
    const items = this.sources.inTray();
    const line = (i: InTrayItem, note?: string | null): SummaryLine => ({ bear: i.bearName, text: oneLine(i.title), note: note ? truncate(oneLine(note), 200) : null });
    const plan = items.find((i) => i.kind === 'plan');
    const told = new Set(this.state.told);
    const results: SummaryResult[] = [];
    for (const i of items) {
      if (i.kind !== 'result' || !i.taskId || told.has(i.taskId)) {
        continue;
      }
      const task = this.host.store.tasks.get(i.taskId);
      if (!task?.result) {
        continue;
      }
      const c = i.council;
      results.push({
        taskId: i.taskId,
        bear: i.bearName,
        title: task.title,
        text: task.result,
        at: task.finishedAt ?? task.updatedAt ?? i.updatedAt,
        council: c ? `The council: ${c.verdict}${c.rounds > 1 ? ` after ${c.rounds} rounds` : ''}${c.summary ? `. ${c.summary}` : ''}` : null,
      });
    }
    const routine = this.sources.routine();
    const today = localDate(now);
    const post = this.sources.sortedSince(since);
    const actions = post.flatMap((m) => m.actions);
    return {
      slot,
      time: clock(now),
      sinceLabel: sinceLabel(this.state.lastSentAt, now),
      plan: plan ? line(plan) : null,
      decisions: items.filter((i) => i.kind === 'approval' && i.approval?.status === 'waiting').map((i) => line(i)),
      waiting: items.filter((i) => i.kind === 'needsYou').map((i) => line(i, i.question ? `Asks: ${i.question}` : i.note)),
      alerts: items.filter((i) => i.kind === 'notice' && i.approval?.kind === 'bau.alert').map((i) => line(i)),
      drafts: items
        .filter((i) => i.kind === 'notice' && i.approval?.kind === 'mail.draft')
        .map((i) => ({ bear: i.bearName, text: oneLine(i.title.replace(/^Draft in your Outlook Drafts:\s*/i, '')) })),
      results,
      routine: routine
        ? {
            late: routine.items.filter((r) => r.status === 'problem' || r.status === 'overdue').map((r) => ({ name: r.name, word: r.statusWord })),
            dueToday: routine.items.filter((r) => r.status === 'due' && (r.dueAt ?? '').startsWith(today)).map((r) => ({ name: r.name, word: r.statusWord })),
            doneCount: routine.items.filter((r) => r.status === 'done' || r.status === 'ok').length,
          }
        : null,
      post: {
        emails: post.length,
        handedOut: actions.filter((a) => a.startsWith('task ')).length,
        planner: actions.filter((a) => a.startsWith('Planner task added')).length,
        drafts: actions.filter((a) => a.startsWith('reply draft saved')).length,
        briefing: actions.filter((a) => /briefing/i.test(a)).length,
      },
    };
  }
}
