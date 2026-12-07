// The Data Desk tickets assigned to you, as the office sees them: the snapshot shown on the meeting-room screen,
// which tickets still need sharing out, which bear gets each one, and what that bear is told. Pure logic, no I/O.
import { BearHome } from './types';
import { isRecord, truncate } from './util';

export interface Ticket {
  ticketId: string;
  itemId: number;
  title: string;
  summary: string;
  details: string;
  status: string;
  priority: string;
  priorityReason: string;
  neededBy: string | null;
  neededByChoice: string;
  requestType: string;
  requestKind: string;
  client: string;
  product: string;
  requesterName: string;
  requesterEmail: string;
  requesterTitle: string;
  requesterDept: string;
  created: string | null;
  lastActivityAt: string | null;
  reopenCount: number;
}

export interface TicketSnapshot {
  version: 1;
  /** "test" while the Data Desk is in test mode: nothing reaches anyone but you. */
  mode: string;
  owner: string;
  checkedAt: string | null;
  lastError: string | null;
  tickets: Ticket[];
  /** Tickets already shared out to a bear ("DD-0042#0": id and reopen count). */
  shared: string[];
}

/** Statuses where there's work to do now. Waiting on the requester or on Kai, on hold or done: not yet. */
export const WORK_STATUSES = new Set(['New', 'Accepted', 'Scheduled', 'In progress']);

/** What a bear may propose doing on a ticket, and the owner event it becomes once you OK it. */
export const TICKET_ACTIONS = { question: 'QuestionAsked', update: 'UpdatePosted', start: 'Started', done: 'MarkedDone' } as const;
export type TicketAction = keyof typeof TICKET_ACTIONS;
export const EFFORT = ['Under 30 minutes', 'Half a day', '1 day', 'More than a day', 'More than a week'];
export const NEEDED_BY = ['today', 'within_2_days', 'this_week', 'next_week_or_later', 'no_date'];

const s = (v: unknown): string => (typeof v === 'string' ? v : '');

export function parseTicket(raw: unknown): Ticket | null {
  if (!isRecord(raw) || !/^[A-Z]{1,6}-\d+$/.test(s(raw.ticketId))) {
    return null;
  }
  return {
    ticketId: s(raw.ticketId),
    itemId: typeof raw.itemId === 'number' ? raw.itemId : Number(raw.itemId) || 0,
    title: s(raw.title),
    summary: s(raw.summary),
    details: s(raw.details),
    status: s(raw.status),
    priority: s(raw.priority),
    priorityReason: s(raw.priorityReason),
    neededBy: s(raw.neededBy) || null,
    neededByChoice: s(raw.neededByChoice),
    requestType: s(raw.requestType),
    requestKind: s(raw.requestKind),
    client: s(raw.client),
    product: s(raw.product),
    requesterName: s(raw.requesterName),
    requesterEmail: s(raw.requesterEmail),
    requesterTitle: s(raw.requesterTitle),
    requesterDept: s(raw.requesterDept),
    created: s(raw.created) || null,
    lastActivityAt: s(raw.lastActivityAt) || null,
    reopenCount: typeof raw.reopenCount === 'number' ? raw.reopenCount : 0,
  };
}

export function emptySnapshot(): TicketSnapshot {
  return { version: 1, mode: '', owner: '', checkedAt: null, lastError: null, tickets: [], shared: [] };
}

export function parseSnapshot(raw: unknown): TicketSnapshot {
  if (!isRecord(raw)) {
    return emptySnapshot();
  }
  return {
    version: 1,
    mode: s(raw.mode),
    owner: s(raw.owner),
    checkedAt: s(raw.checkedAt) || null,
    lastError: s(raw.lastError) || null,
    tickets: Array.isArray(raw.tickets) ? raw.tickets.map(parseTicket).filter((t): t is Ticket => t !== null) : [],
    shared: Array.isArray(raw.shared) ? raw.shared.filter((k): k is string => typeof k === 'string') : [],
  };
}

/** A reopened ticket counts as new work again. */
export function shareKey(t: Ticket): string {
  return `${t.ticketId}#${t.reopenCount}`;
}

/** Tickets with work to do that haven't been given to a bear yet. */
export function toShare(snapshot: TicketSnapshot): Ticket[] {
  const shared = new Set(snapshot.shared);
  return snapshot.tickets.filter((t) => WORK_STATUSES.has(t.status) && !shared.has(shareKey(t)));
}

type Need = 'data' | 'deck' | 'code' | 'pa';

/** Which kind of bear each Data Desk request type needs (the request types in the Data Desk's config). */
const TYPE_NEEDS: Record<string, Need> = {
  "Something's broken or wrong": 'data',
  'Access to a dashboard, report or folder': 'pa',
  'Change to something that exists': 'data',
  'New dashboard or report': 'data',
  'Data pull or analysis': 'data',
  'Deck or Excel support': 'deck',
  'Data source or pipeline': 'code',
  'Question about the data': 'data',
  'Something else': 'pa',
};

const ROLE_WORDS: Record<Exclude<Need, 'pa'>, RegExp> = {
  data: /power bi|dax|power query|data analyst/i,
  deck: /presentation|deck|slide|powerpoint/i,
  code: /code|review|pipeline|python|engineer/i,
};

export interface RosterBear {
  id: string;
  role: string;
  home: BearHome;
}

/** The bear whose role fits the request type; the PA when nobody fits (or for access and "something else"). */
export function bearForTicket(ticket: Ticket, roster: readonly RosterBear[]): string | null {
  const need = TYPE_NEEDS[ticket.requestType] ?? 'pa';
  const pa = roster.find((b) => b.home === 'pa');
  if (need !== 'pa') {
    const fit = roster.find((b) => b.home === 'desk' && ROLE_WORDS[need].test(b.role));
    if (fit) {
      return fit.id;
    }
  }
  return pa?.id ?? roster.find((b) => b.home === 'desk')?.id ?? null;
}

export function ticketTitle(t: Ticket): string {
  return truncate(`${t.ticketId}: ${t.title || t.summary || 'Data Desk ticket'}`, 120);
}

function neededWords(t: Ticket): string {
  const words: Record<string, string> = {
    today: 'today',
    within_2_days: 'within 2 working days',
    this_week: 'this week',
    next_week_or_later: 'next week or later',
    no_date: 'whenever suits',
  };
  const date = t.neededBy ? ` (${t.neededBy.slice(0, 10)})` : '';
  return `${words[t.neededByChoice] ?? (t.neededByChoice || 'not given')}${date}`;
}

/** The task body a bear gets for a ticket. With requester messages off, nothing reaches the requester yet. */
export function ticketBrief(t: Ticket, mode: string, requesterMessages = false): string {
  const requester = [t.requesterName, t.requesterTitle, t.requesterDept].filter(Boolean).join(', ');
  const lines = [
    `Data Desk ticket ${t.ticketId}${mode === 'test' ? ' (TEST mode: anything sent goes only to the owner)' : ''}.`,
    '',
    `Title: ${t.title}`,
    `Requester: ${requester || '(unknown)'}${t.requesterEmail ? ` <${t.requesterEmail}>` : ''}`,
    `Type: ${t.requestType || '(not given)'}${t.requestKind ? ` (${t.requestKind})` : ''}`,
    `Client: ${t.client || '(not given)'}${t.product ? `; report: ${t.product}` : ''}`,
    `Priority: ${t.priority || '(not set)'}${t.priorityReason ? ` (${t.priorityReason})` : ''}`,
    `Needed by: ${neededWords(t)}`,
    `Status: ${t.status}`,
    '',
    'What they asked:',
    t.details || t.summary || '(no details)',
    '',
    requesterMessages
      ? 'Work on it, then put your answer in your result for the owner. To ask the requester something, send them an update, ' +
        'mark the ticket started or mark it done, use propose_ticket_action: the owner OKs it in his in-tray before anything reaches them. ' +
        'read_ticket shows the questions and answers so far.'
      : "Work on it, then put your answer in your result for the owner. The requester doesn't see Data Desk tickets yet, so don't write to them: " +
        'if you need something from them, say what in your result and the owner will ask. read_ticket shows the ticket so far.',
  ];
  return lines.join('\n');
}

/** A client on the Data Desk (its config's clients.csv): the code, its name and the other names people use. */
export interface DeskClient {
  id: string;
  name: string;
  aliases?: string[];
}

const clientWords = (text: string): string =>
  text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[_\-./]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The Data Desk's code for a client, from its code, name or any of its other names (any case). A name that
 * starts more than one client's ("Client": Client ROI and Client NI) has to be said in full; an empty one means
 * no client.
 */
export function resolveClient(input: string, clients: readonly DeskClient[]): { id: string } | { error: string } {
  const want = clientWords(input);
  if (!want) {
    return { id: '' };
  }
  const names = (c: DeskClient) => [c.id, c.name, ...(c.aliases ?? [])].map(clientWords);
  const exact = clients.filter((c) => names(c).includes(want));
  if (exact.length === 1) {
    return { id: exact[0].id };
  }
  const starts = (exact.length > 1 ? exact : clients).filter((c) => names(c).some((n) => n === want || n.startsWith(`${want} `)));
  if (starts.length === 1) {
    return { id: starts[0].id };
  }
  if (starts.length > 1) {
    return { error: `"${input.trim()}" could be ${starts.map((c) => `${c.id} (${c.name})`).join(' or ')}: give the one the email is about.` };
  }
  return { error: `There's no client "${input.trim()}" on the Data Desk. Its clients: ${clientList(clients)}.` };
}

/** "OTHERCLIENT (Otherclient), CLIENT_ROI (Client ROI: Client Republic of Ireland, Client Ireland), …" for the model. */
export function clientList(clients: readonly DeskClient[]): string {
  return clients.map((c) => `${c.id} (${c.name}${c.aliases?.some((a) => a !== c.name) ? `: ${c.aliases.filter((a) => a !== c.name).join(', ')}` : ''})`).join(', ');
}

export interface ScreenTicket {
  ticketId: string;
  title: string;
  status: string;
  priority: string;
  neededBy: string;
  requester: string;
  bear: string | null;
}

/** For the meeting-room screen and the Data Desk overlay: most pressing first. */
export function screenTickets(snapshot: TicketSnapshot, bearOf: (ticketId: string) => string | null): ScreenTicket[] {
  return snapshot.tickets.map((t) => ({
    ticketId: t.ticketId,
    title: t.title || t.summary,
    status: t.status,
    priority: t.priority,
    neededBy: neededWords(t),
    requester: t.requesterName || t.requesterEmail,
    bear: bearOf(t.ticketId),
  }));
}
