// The summary email: what the bears have done and what needs the owner, sent to him alone at set times on working days
// (summaryService.ts). Pure: no vscode, no clock of its own, so it's unit tested.

import { truncate } from './util';

/**
 * The start of every summary's subject. The post round recognises the office's own summary by it (and that it's from
 * the owner to the owner only) and never gives it to Pito.
 */
export const SUMMARY_PREFIX = 'Teddy Office summary';

/** What the post round records against the office's own summary when it comes in: it isn't post for Pito. */
export const OWN_SUMMARY_ACTION = "the office's own summary (not sorted)";

export const DEFAULT_SUMMARY_TIMES: readonly string[] = ['09:30', '13:00', '16:30'];

/** Results with their text in one summary at most; any more are listed by title. */
const MAX_RESULTS_IN_FULL = 12;
/** Each result's text is cut at about this many characters (the rest is in the office). */
const RESULT_CHARS = 1800;

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** Summary times from the settings: valid HH:MM, sorted, without repeats; the default when there are none. */
export function parseSummaryTimes(raw: unknown): string[] {
  const times = new Set<string>();
  for (const item of Array.isArray(raw) ? raw : []) {
    const m = typeof item === 'string' ? TIME_RE.exec(item.trim()) : null;
    if (m) {
      times.add(`${m[1].padStart(2, '0')}:${m[2]}`);
    }
  }
  return times.size ? [...times].sort() : [...DEFAULT_SUMMARY_TIMES];
}

function minutesOf(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

/**
 * The summary time to send now: the latest of today's times that has passed and hasn't been sent, as long as it passed
 * less than `catchUpMinutes` ago (the office may have been closed at the time). Earlier ones that weren't sent are
 * skipped: the later summary covers them. Null when there's nothing to send.
 */
export function dueSummary(times: readonly string[], sentToday: readonly string[], now: Date, catchUpMinutes = 180): string | null {
  const minute = now.getHours() * 60 + now.getMinutes();
  const passed = times.filter((t) => minutesOf(t) <= minute);
  const latest = passed[passed.length - 1];
  if (!latest || sentToday.includes(latest)) {
    return null;
  }
  return minute - minutesOf(latest) <= catchUpMinutes ? latest : null;
}

interface Address {
  name?: string;
  address: string;
}

/** The office's own summary in the post: the summary's subject, from someone to themselves and nobody else. */
export function isOwnSummary(mail: { subject: string; from: Address; to: readonly Address[]; cc?: readonly Address[] }): boolean {
  if (!mail.subject.startsWith(SUMMARY_PREFIX) || mail.to.length !== 1 || (mail.cc ?? []).length > 0) {
    return false;
  }
  const same = (a: string | undefined, b: string | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
  return same(mail.from.address, mail.to[0].address) || same(mail.from.name, mail.to[0].name);
}

export interface SummaryLine {
  bear: string;
  text: string;
  note?: string | null;
}

export interface SummaryResult {
  /** The task it's the result of, so it's told in one summary only. */
  taskId?: string;
  bear: string;
  title: string;
  /** The result as the bear wrote it (Markdown). */
  text: string;
  /** When it finished (ISO). */
  at: string;
  /** The council's verdict, in a line, when it reviewed the work first. */
  council?: string | null;
}

export interface SummaryRoutine {
  name: string;
  /** "Overdue (due Thu 5 Nov 17:00)", "Due 14:00"… */
  word: string;
}

export interface SummaryInput {
  /** The summary time it's for ("13:00"), or "now" when asked for. */
  slot: string;
  /** When it's sent ("13:02"), for the subject: a summary that catches up after the office was closed says when it went. */
  time: string;
  /** When the last summary went (local "Tue 10 Nov 09:30"), or null for the first. */
  sinceLabel: string | null;
  /** Today's plan or briefing, when it needs a look. */
  plan: SummaryLine | null;
  /** Things to OK or decide. */
  decisions: SummaryLine[];
  /** Bears waiting for an answer from you. */
  waiting: SummaryLine[];
  /** Late or broken routine work the office has told you about. */
  alerts: SummaryLine[];
  /** Drafts the bears saved in your Outlook Drafts, for you to check and send. */
  drafts: SummaryLine[];
  /** Work finished for you since the last summary. */
  results: SummaryResult[];
  /** Bearistotle's routine work today. */
  routine: { late: SummaryRoutine[]; dueToday: SummaryRoutine[]; doneCount: number } | null;
  /** Pito's post since the last summary. */
  post: { emails: number; handedOut: number; planner: number; drafts: number; briefing: number } | null;
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const PATH_RE = /[A-Za-z]:\\|\\\\[A-Za-z0-9]|[\w .()-]+\\[\w .()-]+\\/;
const URL_RE = /\bhttps?:\/\/\S+/g;

/**
 * A bear's text for the email: lines that name a folder or file location are left out, and links are taken out,
 * because a summary is no place for them (the owner's rule for report emails).
 */
export function withoutPaths(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !PATH_RE.test(line))
    .map((line) => line.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(URL_RE, '').replace(/\s+$/, ''))
    .join('\n');
}

function inline(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '$1');
}

/** The few kinds of Markdown the bears write (headings, bullets, numbered lists, bold), as plain email HTML. */
export function markdownToHtml(markdown: string): string {
  const out: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  const close = () => {
    if (list) {
      out.push(`</${list}>`);
      list = null;
    }
  };
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (heading) {
      close();
      out.push(`<p style="margin:8px 0 2px"><b>${inline(heading[1])}</b></p>`);
    } else if (bullet || numbered) {
      const kind = bullet ? 'ul' : 'ol';
      if (list !== kind) {
        close();
        out.push(`<${kind} style="margin:2px 0 6px 20px;padding:0">`);
        list = kind;
      }
      out.push(`<li style="margin:1px 0">${inline((bullet ?? numbered)![1])}</li>`);
    } else if (!line.trim()) {
      close();
    } else {
      close();
      out.push(`<p style="margin:2px 0 6px">${inline(line)}</p>`);
    }
  }
  close();
  return out.join('');
}

/** A result's text, without locations, cut at a line near RESULT_CHARS. */
function resultText(text: string): { markdown: string; cut: boolean } {
  const clean = withoutPaths(text).trim();
  if (clean.length <= RESULT_CHARS) {
    return { markdown: clean, cut: false };
  }
  const end = clean.lastIndexOf('\n', RESULT_CHARS);
  return { markdown: clean.slice(0, end > RESULT_CHARS / 2 ? end : RESULT_CHARS).trimEnd(), cut: true };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The summary's subject and HTML. `empty` when there's nothing at all to tell. */
export function buildSummary(input: SummaryInput): { subject: string; html: string; empty: boolean } {
  const needs = input.decisions.length + input.waiting.length + input.alerts.length + (input.plan ? 1 : 0);
  const done = input.results.length;
  const counts = [`${needs} need${needs === 1 ? 's' : ''} you`];
  if (input.drafts.length) {
    counts.push(`${plural(input.drafts.length, 'draft')} to check`);
  }
  counts.push(`${done} done`);
  const subject = `${SUMMARY_PREFIX}, ${input.time}: ${counts.join(', ')}`;

  const ink = '#2B2A28';
  const accent = '#B5532A';
  const muted = '#7A736A';
  const section = (title: string, body: string) =>
    `<p style="margin:16px 0 4px;color:${accent};font-size:12pt"><b>${escapeHtml(title)}</b></p>${body}`;
  const lines = (items: readonly SummaryLine[]) =>
    `<ul style="margin:2px 0 6px 20px;padding:0">${items
      .map((i) => `<li style="margin:2px 0"><b>${escapeHtml(i.bear)}</b>: ${inline(withoutPaths(i.text))}${i.note ? ` <span style="color:${muted}">(${inline(withoutPaths(i.note))})</span>` : ''}</li>`)
      .join('')}</ul>`;

  const parts: string[] = [];
  parts.push(`<p style="margin:0 0 8px;color:${muted}">${escapeHtml(input.sinceLabel ? `Since ${input.sinceLabel}.` : 'Today so far.')}</p>`);

  const needItems: SummaryLine[] = [...(input.plan ? [input.plan] : []), ...input.decisions, ...input.waiting, ...input.alerts];
  if (needItems.length) {
    parts.push(section('Needs you', lines(needItems)));
  }
  if (input.drafts.length) {
    parts.push(section('Drafts in your Outlook to check and send', lines(input.drafts)));
  }
  if (input.results.length) {
    // Newest first, like the in-tray: the latest work is given in full, anything older past the first twelve by title.
    const ordered = [...input.results].sort((a, b) => b.at.localeCompare(a.at));
    const full = ordered.slice(0, MAX_RESULTS_IN_FULL);
    const rest = ordered.slice(MAX_RESULTS_IN_FULL);
    const blocks = full.map((r) => {
      const { markdown, cut } = resultText(r.text);
      return (
        `<div style="margin:10px 0;padding:6px 0 6px 10px;border-left:3px solid #E6DED2">` +
        `<p style="margin:0 0 4px"><b>${escapeHtml(r.bear)}: ${inline(withoutPaths(r.title))}</b></p>` +
        (r.council ? `<p style="margin:0 0 4px;color:${muted}">${inline(r.council)}</p>` : '') +
        markdownToHtml(markdown) +
        (cut ? `<p style="margin:2px 0;color:${muted}"><i>The rest is in the office's in-tray.</i></p>` : '') +
        `</div>`
      );
    });
    const more = rest.length
      ?       `<p style="margin:6px 0">Also done, earlier: ${rest.map((r) => `${escapeHtml(r.bear)}: ${inline(withoutPaths(r.title))}`).join('; ')}.</p>`
      : '';
    parts.push(section('Done', blocks.join('') + more));
  }
  const routine = input.routine;
  if (routine && (routine.late.length || routine.dueToday.length || routine.doneCount)) {
    const rows = [
      ...routine.late.map((r) => `<li style="margin:2px 0"><b>${escapeHtml(r.name)}</b>: ${escapeHtml(r.word)}</li>`),
      ...routine.dueToday.map((r) => `<li style="margin:2px 0">${escapeHtml(r.name)}: ${escapeHtml(r.word)}</li>`),
    ];
    parts.push(
      section(
        'Routine work today',
        (rows.length ? `<ul style="margin:2px 0 6px 20px;padding:0">${rows.join('')}</ul>` : '') +
          `<p style="margin:2px 0 6px">${escapeHtml(`${plural(routine.doneCount, 'piece')} done or fine so far.`)}</p>`,
      ),
    );
  }
  if (input.post && input.post.emails > 0) {
    const p = input.post;
    const bits = [
      p.handedOut ? `${p.handedOut} handed to the bears` : '',
      p.planner ? `${p.planner} put on your Planner` : '',
      p.drafts ? `${plural(p.drafts, 'reply', 'replies')} drafted` : '',
      p.briefing ? `${p.briefing} noted for your briefing` : '',
    ].filter(Boolean);
    parts.push(section('Your email', `<p style="margin:2px 0 6px">${escapeHtml(`Pito sorted ${plural(p.emails, 'email')}${bits.length ? `: ${bits.join(', ')}` : ''}.`)}</p>`));
  }
  parts.push(
    `<p style="margin:18px 0 0;color:${muted};font-size:9pt">${escapeHtml(
      'From Teddy Office, to you only. Everything is in the office: the in-tray, and the Work board for each bear.',
    )}</p>`,
  );
  const html = `<div style="font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt;color:${ink}">${parts.join('')}</div>`;
  const empty = needs === 0 && done === 0 && input.drafts.length === 0 && !(input.post && input.post.emails > 0);
  return { subject: truncate(subject, 200), html, empty };
}
