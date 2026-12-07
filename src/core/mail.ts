// Pito's post: emails fetched from Outlook, kept under .teddy-office/mail/ so the bears can read them.
// Pure logic, no I/O: the mail index, digests for the post round, and email text for the model.
import { isRecord, truncate } from './util';

export interface MailAddress {
  name: string;
  address: string;
}

export interface MailAttachment {
  name: string;
  size: number;
  kind: string;
  /** Extracted text, or null when it wasn't read (see note). */
  text: string | null;
  note: string | null;
}

/** One email as the bridge returns it, plus our short id. */
export interface MailMessage {
  id: string;
  entryId: string;
  storeId: string;
  conversationId: string | null;
  receivedAt: string;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  subject: string;
  body: string;
  history: string;
  importance: 'low' | 'normal' | 'high';
  unread: boolean;
  flagged: boolean;
  categories: string;
  meeting: boolean;
  attachments: MailAttachment[];
  /** What has happened in its thread since it arrived, as last checked (mail.thread). */
  thread?: ThreadNews | null;
}

/** One message in an email's thread after it arrived: one the owner sent (to), or someone else's (from). */
export interface ThreadMessage {
  at: string | null;
  subject: string;
  preview: string;
  attachments: string[];
  to?: string;
  from?: MailAddress;
}

/** What has happened since an email arrived, from Sent Items and the mail folders. */
export interface ThreadNews {
  /** the owner's replies and forwards in the thread. */
  replies: ThreadMessage[];
  /** Later messages from anyone else in the thread. */
  later: ThreadMessage[];
  /** Other emails the owner has sent the sender since (the answer may have gone in another thread). */
  toSender: ThreadMessage[];
  checkedAt: string;
}

export type FetchedMail = Omit<MailMessage, 'id'>;

export interface MailIndexEntry {
  id: string;
  entryId: string;
  storeId: string;
  receivedAt: string;
  from: string;
  subject: string;
  attachments: number;
  status: 'new' | 'sorted';
  /** What Pito did with it, for the briefing: "task T-0012 for Barnaby", "draft saved", "filed in Inbox/Clients". */
  actions: string[];
  /** The folder the office last filed it into, and when (an empty folder: it went from there by other hands). */
  filed?: { folder: string; at: string };
}

export interface MailIndex {
  version: 1;
  nextNumber: number;
  lastCheckedAt: string | null;
  /** The newest receivedAt seen: the next check fetches from here. */
  lastReceivedAt: string | null;
  lastError: string | null;
  /** New emails since local midnight, for the post box. */
  today: { date: string; count: number };
  messages: MailIndexEntry[];
}

export const MAIL_ID_RE = /^M-\d+$/;
const DIGEST_BODY = 1_500;
const DIGEST_ATTACHMENT = 240;

export function emptyMailIndex(): MailIndex {
  return { version: 1, nextNumber: 1, lastCheckedAt: null, lastReceivedAt: null, lastError: null, today: { date: '', count: 0 }, messages: [] };
}

const s = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);

export function parseMailIndex(raw: unknown): MailIndex {
  if (!isRecord(raw)) {
    return emptyMailIndex();
  }
  const messages: MailIndexEntry[] = Array.isArray(raw.messages)
    ? raw.messages.filter(isRecord).flatMap((m) =>
        MAIL_ID_RE.test(s(m.id)) && s(m.entryId)
          ? [
              {
                id: s(m.id),
                entryId: s(m.entryId),
                storeId: s(m.storeId),
                receivedAt: s(m.receivedAt),
                from: s(m.from),
                subject: s(m.subject),
                attachments: typeof m.attachments === 'number' ? m.attachments : 0,
                status: m.status === 'sorted' ? 'sorted' : 'new',
                actions: Array.isArray(m.actions) ? m.actions.filter((a): a is string => typeof a === 'string') : [],
                ...(isRecord(m.filed) && typeof m.filed.folder === 'string' && typeof m.filed.at === 'string' ? { filed: { folder: m.filed.folder, at: m.filed.at } } : {}),
              } satisfies MailIndexEntry,
            ]
          : [],
      )
    : [];
  const highest = messages.reduce((max, m) => Math.max(max, Number(m.id.slice(2))), 0);
  const today = isRecord(raw.today) ? { date: s(raw.today.date), count: typeof raw.today.count === 'number' ? raw.today.count : 0 } : { date: '', count: 0 };
  return {
    version: 1,
    nextNumber: Math.max(typeof raw.nextNumber === 'number' ? raw.nextNumber : 1, highest + 1),
    lastCheckedAt: typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : null,
    lastReceivedAt: typeof raw.lastReceivedAt === 'string' ? raw.lastReceivedAt : null,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    today,
    messages,
  };
}

export function formatMailId(n: number): string {
  return `M-${String(n).padStart(4, '0')}`;
}

export function addressLine(a: MailAddress): string {
  return a.name && a.address && a.name !== a.address ? `${a.name} <${a.address}>` : a.address || a.name || '(unknown)';
}

/** Adds fetched emails the index doesn't have yet. Returns the new messages with their ids. */
export function addFetched(index: MailIndex, fetched: readonly FetchedMail[], localDate: string): { index: MailIndex; added: MailMessage[] } {
  const known = new Set(index.messages.map((m) => m.entryId));
  const next: MailIndex = { ...index, messages: [...index.messages], today: index.today.date === localDate ? { ...index.today } : { date: localDate, count: 0 } };
  const added: MailMessage[] = [];
  for (const mail of fetched) {
    if (!mail.entryId || known.has(mail.entryId)) {
      continue;
    }
    known.add(mail.entryId);
    const message: MailMessage = { ...mail, id: formatMailId(next.nextNumber++) };
    added.push(message);
    next.messages.push({
      id: message.id,
      entryId: message.entryId,
      storeId: message.storeId,
      receivedAt: message.receivedAt,
      from: addressLine(message.from),
      subject: message.subject,
      attachments: message.attachments.length,
      status: 'new',
      actions: [],
    });
    if (!next.lastReceivedAt || message.receivedAt > next.lastReceivedAt) {
      next.lastReceivedAt = message.receivedAt;
    }
  }
  next.today.count += added.length;
  return { index: next, added };
}

/** Every check looks back at least this far, so mail that reaches Outlook late (after newer mail) still comes in. */
export const CATCH_UP_MS = 24 * 3_600_000;

/**
 * Where the next check starts: a day back, or half an hour before the newest email seen if that's earlier (VS
 * Code was closed for a while). Emails already in the index are skipped, so looking back costs nothing extra.
 */
export function fetchFrom(index: MailIndex, now: Date, catchUpMs = CATCH_UP_MS): string | null {
  if (!index.lastReceivedAt) {
    return null;
  }
  const fromNewest = Date.parse(index.lastReceivedAt) - 30 * 60_000;
  return new Date(Math.min(Number.isNaN(fromNewest) ? Infinity : fromNewest, now.getTime() - catchUpMs)).toISOString();
}

/** Entry ids of the emails already fetched from `since` on (with an hour's margin), so a check skips them. */
export function knownSince(index: MailIndex, since: string | null): string[] {
  const from = since ? new Date(Date.parse(since) - 3_600_000).toISOString() : '';
  return index.messages.filter((m) => !from || !m.receivedAt || m.receivedAt >= from).map((m) => m.entryId);
}

/** Forgets emails older than keepDays. Returns the ids removed, so their files can be deleted. */
export function pruneMail(index: MailIndex, keepDays: number, now: Date): { index: MailIndex; removed: string[] } {
  const cutoff = new Date(now.getTime() - keepDays * 86_400_000).toISOString();
  const removed = index.messages.filter((m) => m.receivedAt && m.receivedAt < cutoff).map((m) => m.id);
  if (removed.length === 0) {
    return { index, removed };
  }
  const gone = new Set(removed);
  return { index: { ...index, messages: index.messages.filter((m) => !gone.has(m.id)) }, removed };
}

/**
 * Records what was done with an email, and that it's been sorted. An email that was moved gets its new entry id;
 * one the office filed remembers the folder and when.
 */
export function recordAction(index: MailIndex, id: string, action: string, moved?: { entryId: string; storeId: string; folder?: string; at?: string }): MailIndex {
  return {
    ...index,
    messages: index.messages.map((m) =>
      m.id === id
        ? {
            ...m,
            actions: [...m.actions, action].slice(-12),
            ...(moved ? { entryId: moved.entryId, storeId: moved.storeId } : {}),
            ...(moved?.folder !== undefined && moved.at ? { filed: { folder: moved.folder, at: moved.at } } : {}),
          }
        : m,
    ),
  };
}

export function markSorted(index: MailIndex, ids: readonly string[]): MailIndex {
  const set = new Set(ids);
  return { ...index, messages: index.messages.map((m) => (set.has(m.id) ? { ...m, status: 'sorted' } : m)) };
}

/** Every email id ("M-0042") in a piece of text, upper-cased, first mention first. */
export function mailIdsIn(text: string): string[] {
  return [...new Set((text.match(/\bM-\d{4,}\b/gi) ?? []).map((id) => id.toUpperCase()))];
}

/**
 * Which emails a hand-off is about, so the bear it goes to can read them. The ids in its email argument; else the
 * ids its title and body mention (in a post round, only that round's emails); else the only email of a one-email
 * round. On 6 Nov 2026 Pito named "Email M-0027" in a hand-off's text but left the email argument empty, so
 * Barnaby couldn't read it and got the allowance for typed tasks.
 */
export function handoffEmails(named: string | undefined, text: string, roundEmails: readonly string[] | null): { emails: string[]; how: 'named' | 'mentioned' | 'only' | 'none'; bad: string | null } {
  const given = (named ?? '').trim();
  if (given) {
    const ids = mailIdsIn(given);
    return ids.length ? { emails: ids, how: 'named', bad: null } : { emails: [], how: 'named', bad: given };
  }
  const mentioned = mailIdsIn(text).filter((id) => !roundEmails || roundEmails.includes(id));
  if (mentioned.length) {
    return { emails: mentioned, how: 'mentioned', bad: null };
  }
  if (roundEmails?.length === 1) {
    return { emails: [roundEmails[0]], how: 'only', bad: null };
  }
  return { emails: [], how: 'none', bad: null };
}

/** "05/11 09:42" in local time, for digests and reports. */
export function localTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return '--:--';
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * "Since it arrived": what the owner and others have sent in the thread since, so nothing already done is handed out
 * again. Error text when the check couldn't be made; empty when there was no check.
 */
export function threadText(news: ThreadNews | string | null | undefined): string {
  if (!news) {
    return '';
  }
  if (typeof news === 'string') {
    return `Since it arrived: couldn't check Sent Items (${truncate(news, 160)}). Treat it as not yet done.`;
  }
  const quote = (m: ThreadMessage) => (m.preview ? `: “${truncate(m.preview, 220)}”` : '');
  const files = (m: ThreadMessage) => (m.attachments.length ? ` (attached: ${m.attachments.join(', ')})` : '');
  const when = (m: ThreadMessage) => (m.at ? localTime(m.at) : 'later');
  const lines = [
    ...news.replies.map((m) => `- You replied ${when(m)}${m.to ? ` to ${truncate(m.to, 80)}` : ''}${files(m)}${quote(m)}`),
    ...news.later.map((m) => `- ${m.from ? m.from.name || m.from.address : 'Someone'} wrote ${when(m)}${files(m)}${quote(m)}`),
    ...news.toSender.map((m) => `- You also emailed them ${when(m)}, “${truncate(m.subject, 80)}”${files(m)}${quote(m)}`),
  ];
  return lines.length ? `Since it arrived:\n${lines.join('\n')}` : 'Since it arrived: no reply from the owner in Sent Items, and nothing new in the thread.';
}

/**
 * One block per email for the post round: the headers, the newest message (up to DIGEST_BODY characters), a
 * preview of each attachment's text, and what has happened in its thread since. Enough to sort most emails
 * without reading them again.
 */
export function digest(message: MailMessage, news?: ThreadNews | string | null): string {
  const flags = [message.importance === 'high' ? 'high importance' : '', message.meeting ? 'meeting invitation' : '', message.flagged ? 'flagged' : '']
    .filter(Boolean)
    .join(', ');
  const attachments = message.attachments.length
    ? `\nAttachments:${message.attachments
        .map((a, i) => {
          const preview = a.text ? truncate(a.text.replace(/\s+/g, ' ').trim(), DIGEST_ATTACHMENT) : '';
          return `\n  ${i + 1}. ${a.name} (${a.kind})${preview ? `: ${preview}` : a.note ? ` (${a.note})` : ''}`;
        })
        .join('')}`
    : '';
  const cc = message.cc.length ? `\nCc: ${message.cc.map(addressLine).join('; ')}` : '';
  const body = message.body.replace(/\s+/g, ' ').trim();
  const text = !body ? '(no text)' : body.length > DIGEST_BODY ? `${truncate(body, DIGEST_BODY)} [cut short: read_email for the rest]` : body;
  const since = threadText(news === undefined ? message.thread : news);
  return `${message.id} · ${localTime(message.receivedAt)}${flags ? ` · ${flags}` : ''}\nFrom: ${addressLine(message.from)}${cc}\nSubject: ${message.subject || '(no subject)'}${attachments}\nText: ${text}${since ? `\n${since}` : ''}`;
}

/** The whole email for read_email: headers, the newest message, optionally the thread, and attachment text. */
export function emailForModel(message: MailMessage, opts: { attachment?: number; includeThread?: boolean; maxChars: number }): string {
  const header = [
    `Email ${message.id}, received ${localTime(message.receivedAt)}`,
    `From: ${addressLine(message.from)}`,
    `To: ${message.to.map(addressLine).join('; ') || '(none)'}`,
    ...(message.cc.length ? [`Cc: ${message.cc.map(addressLine).join('; ')}`] : []),
    `Subject: ${message.subject || '(no subject)'}`,
    ...(message.importance === 'high' ? ['Importance: high'] : []),
  ].join('\n');
  if (opts.attachment !== undefined) {
    const att = message.attachments[opts.attachment - 1];
    if (!att) {
      return `Error: ${message.id} has ${message.attachments.length} attachment(s); there's no number ${opts.attachment}.`;
    }
    const text = att.text === null ? `(Not read: ${att.note ?? 'no text'})` : truncate(att.text, opts.maxChars);
    return `${header}\n\nAttachment ${opts.attachment}: ${att.name}${att.note ? ` (${att.note})` : ''}\n\n${text}`;
  }
  const since = threadText(message.thread);
  const parts = [header, ...(since ? ['', since] : []), '', message.body || '(no text)'];
  if (opts.includeThread && message.history) {
    parts.push('', '--- Earlier in the thread ---', message.history);
  } else if (message.history) {
    parts.push('', `[The earlier thread (${message.history.length.toLocaleString('en-GB')} characters) is left out: pass includeThread to read it.]`);
  }
  if (message.attachments.length) {
    parts.push('', 'Attachments:');
    message.attachments.forEach((a, i) => {
      const preview = a.text ? `: ${truncate(a.text.replace(/\s+/g, ' '), 400)}` : '';
      parts.push(`${i + 1}. ${a.name} (${a.kind}${a.note ? `, ${a.note}` : ''})${preview}`);
    });
    parts.push('[For an attachment\'s full text, call read_email with attachment: <number>.]');
  }
  return truncate(parts.join('\n'), opts.maxChars);
}

export function parseMailMessage(raw: unknown): MailMessage | null {
  if (!isRecord(raw) || !MAIL_ID_RE.test(s(raw.id)) || !s(raw.entryId)) {
    return null;
  }
  return raw as unknown as MailMessage;
}
