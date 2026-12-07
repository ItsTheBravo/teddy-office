// Things in your in-tray that need a decision: Data Desk replies and tickets waiting for your OK, Beartholemew's
// ideas, Bearistotle's BAU improvements, re-runs and new register pieces, and notices such as "Pito saved a draft in
// your Outlook Drafts" or "a BAU piece is overdue". Kept in .teddy-office/approvals.json. Pure logic, no I/O.
import { isRecord } from './util';

export const APPROVAL_KINDS = ['dd.event', 'dd.ticket', 'mail.draft', 'mail.reply', 'research.idea', 'bau.alert', 'bau.rerun', 'bau.improvement', 'bau.piece'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

/**
 * waiting: needs you. reviewing: with the council, not in your in-tray yet. sending: OK'd and being carried out.
 * done/failed/discarded: over.
 */
export type ApprovalStatus = 'waiting' | 'reviewing' | 'sending' | 'done' | 'failed' | 'discarded';
const STATUSES: readonly ApprovalStatus[] = ['waiting', 'reviewing', 'sending', 'done', 'failed', 'discarded'];

/** What the council made of it, for the in-tray card. */
export interface CouncilNote {
  caseId: string;
  verdict: string;
  /** The verdict's reasoning, in a sentence or three. */
  summary: string;
  rounds: number;
}

export interface Approval {
  id: string;
  kind: ApprovalKind;
  bearId: string;
  taskId: string | null;
  createdAt: string;
  status: ApprovalStatus;
  decidedAt: string | null;
  /** One line for the in-tray, e.g. "Ask the requester on DD-0042". */
  title: string;
  /** What will be sent, or what was saved, word for word. */
  text: string;
  /** What the bridge needs to carry it out (for notices, what was done). */
  payload: Record<string, unknown>;
  result: string | null;
  error: string | null;
  /** Set once the council has reviewed it. */
  council?: CouncilNote | null;
}

/** Notices need no OK, only "seen"; the others are carried out when you OK them. */
export function isNotice(kind: ApprovalKind): boolean {
  return kind === 'mail.draft' || kind === 'bau.alert';
}

/** One of Bearistotle's improvements to a BAU piece as it reads in the in-tray. */
export function improvementText(p: { idea: string; why: string; firstStep: string }, forName: string, piece: string): string {
  return `${p.idea}\n\nWhy it matters: ${p.why}\n\nFirst step, for ${forName}: ${p.firstStep}\n\nFor: ${piece}`;
}

function parseCouncilNote(raw: unknown): CouncilNote | null {
  if (!isRecord(raw) || typeof raw.caseId !== 'string' || typeof raw.verdict !== 'string') {
    return null;
  }
  return { caseId: raw.caseId, verdict: raw.verdict, summary: typeof raw.summary === 'string' ? raw.summary : '', rounds: typeof raw.rounds === 'number' ? raw.rounds : 1 };
}

/** A Data Desk ticket proposal as it reads in the in-tray. */
export function ticketText(p: { requestType: string; neededByChoice: string; clientId: string; details: string }): string {
  return `${p.requestType}; needed ${p.neededByChoice.replace(/_/g, ' ')}${p.clientId ? `; client ${p.clientId}` : ''}.\n\n${p.details}`;
}

/** A proposed Data Desk action as it reads in the in-tray: what the requester would read. */
export function eventText(eventType: string, message: string, effort: string): string {
  return eventType === 'MarkedDone' ? `${message}\n\nEffort: ${effort}` : message || 'Moves the ticket to Executing on the board.';
}

/** One of Beartholemew's ideas as it reads in the in-tray. */
export function ideaText(p: { idea: string; why: string; firstStep: string }, forName: string, source: { title: string; name: string; url: string }): string {
  return `${p.idea}\n\nWhy it matters: ${p.why}\n\nFirst step, for ${forName}: ${p.firstStep}\n\nSource: ${source.title} (${source.name}) ${source.url}`;
}

const ID_RE = /^A-(\d+)$/;
const KEEP_CLOSED = 100;

export class ApprovalBook {
  private items: Approval[];

  constructor(items: readonly Approval[] = []) {
    this.items = items.map((a) => ({ ...a }));
  }

  static parse(raw: unknown): ApprovalBook {
    const list = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.items) ? raw.items : [];
    const items: Approval[] = [];
    const seen = new Set<string>();
    for (const a of list) {
      if (!isRecord(a) || typeof a.id !== 'string' || !ID_RE.test(a.id) || seen.has(a.id)) {
        continue;
      }
      if (!APPROVAL_KINDS.includes(a.kind as ApprovalKind)) {
        continue;
      }
      seen.add(a.id);
      const status = STATUSES.includes(a.status as ApprovalStatus) ? (a.status as ApprovalStatus) : 'waiting';
      const council = parseCouncilNote(a.council);
      items.push({
        id: a.id,
        kind: a.kind as ApprovalKind,
        bearId: typeof a.bearId === 'string' ? a.bearId : '',
        taskId: typeof a.taskId === 'string' ? a.taskId : null,
        createdAt: typeof a.createdAt === 'string' ? a.createdAt : '',
        // Something left "sending" when VS Code closed may or may not have gone: show it as needing you again.
        status: status === 'sending' ? 'failed' : status,
        decidedAt: typeof a.decidedAt === 'string' ? a.decidedAt : null,
        title: typeof a.title === 'string' ? a.title : '(untitled)',
        text: typeof a.text === 'string' ? a.text : '',
        payload: isRecord(a.payload) ? a.payload : {},
        result: typeof a.result === 'string' ? a.result : null,
        error: status === 'sending' ? 'VS Code closed while this was being sent. Check before trying again.' : typeof a.error === 'string' ? a.error : null,
        ...(council ? { council } : {}),
      });
    }
    return new ApprovalBook(items);
  }

  all(): readonly Approval[] {
    return this.items;
  }

  get(id: string): Approval | undefined {
    return this.items.find((a) => a.id === id);
  }

  /** Waiting for you (and failed ones, which you can retry or discard), oldest first. Not what the council still has. */
  open(): Approval[] {
    return this.items.filter((a) => a.status === 'waiting' || a.status === 'failed');
  }

  create(input: Pick<Approval, 'kind' | 'bearId' | 'taskId' | 'title' | 'text' | 'payload'>, now: string, status: 'waiting' | 'reviewing' = 'waiting'): Approval {
    const next = this.items.reduce((max, a) => Math.max(max, Number(ID_RE.exec(a.id)?.[1] ?? 0)), 0) + 1;
    const approval: Approval = {
      ...input,
      id: `A-${String(next).padStart(4, '0')}`,
      createdAt: now,
      status,
      decidedAt: null,
      result: null,
      error: null,
    };
    this.items.push(approval);
    return { ...approval };
  }

  /** The council has finished with it: into your in-tray, with its note. */
  release(id: string, note: CouncilNote | null): Approval | undefined {
    const a = this.get(id);
    if (!a || a.status !== 'reviewing') {
      return undefined;
    }
    Object.assign(a, { status: 'waiting', ...(note ? { council: note } : {}) } satisfies Partial<Approval>);
    return { ...a };
  }

  /** A bear's revision, at the council's request: new wording, same item. Only while the council has it. */
  revise(id: string, change: Pick<Approval, 'title' | 'text' | 'payload'>): Approval | undefined {
    const a = this.get(id);
    if (!a || a.status !== 'reviewing') {
      return undefined;
    }
    Object.assign(a, change);
    return { ...a };
  }

  /** Your OK: waiting (or failed) becomes sending. Returns undefined if it can't be sent now. */
  approve(id: string, now: string): Approval | undefined {
    const a = this.get(id);
    if (!a || isNotice(a.kind) || (a.status !== 'waiting' && a.status !== 'failed')) {
      return undefined;
    }
    Object.assign(a, { status: 'sending', decidedAt: now, error: null } satisfies Partial<Approval>);
    return { ...a };
  }

  /** Discard (or, for a notice, "seen"). */
  dismiss(id: string, now: string): Approval | undefined {
    const a = this.get(id);
    if (!a || (a.status !== 'waiting' && a.status !== 'failed')) {
      return undefined;
    }
    Object.assign(a, { status: isNotice(a.kind) ? 'done' : 'discarded', decidedAt: now } satisfies Partial<Approval>);
    return { ...a };
  }

  /** Carried out (with anything learned doing it, such as the new ticket's item id, added to the payload), or failed. */
  finish(id: string, outcome: { ok: true; result: string; payload?: Record<string, unknown> } | { ok: false; error: string }): Approval | undefined {
    const a = this.get(id);
    if (!a) {
      return undefined;
    }
    Object.assign(
      a,
      outcome.ok ? { status: 'done', result: outcome.result, error: null, payload: { ...a.payload, ...(outcome.payload ?? {}) } } : { status: 'failed', error: outcome.error },
    );
    return { ...a };
  }

  /** Keeps every open item and the newest closed ones. */
  prune(): void {
    const closed = this.items.filter((a) => a.status === 'done' || a.status === 'discarded');
    if (closed.length <= KEEP_CLOSED) {
      return;
    }
    const drop = new Set(closed.slice(0, closed.length - KEEP_CLOSED).map((a) => a.id));
    this.items = this.items.filter((a) => !drop.has(a.id));
  }

  toJSON(): Approval[] {
    return this.items.map((a) => ({ ...a }));
  }
}
