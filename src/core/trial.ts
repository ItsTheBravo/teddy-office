// A trial post round: Pito sorts stored emails with a real model, but nothing he does reaches Outlook, the office
// or the Data Desk. This file picks the emails and turns what he would have done into a report. Pure logic, no I/O.
import { localTime, MailIndex } from './mail';
import { formatTokens, oneLine, truncate } from './util';

export interface TrialEmail {
  id: string;
  receivedAt: string;
  from: string;
  subject: string;
  /** What he did with it, as the mail index records it: "marked read", "task T-0003 for Barnaby"… */
  actions: string[];
  /** His briefing notes about it. */
  notes: string[];
}

export interface TrialHandoff {
  id: string;
  to: string;
  title: string;
  body: string;
  email: string | null;
  /** It would wait for your OK (not today's plan yet, or out of hours). */
  waits: boolean;
}

export interface TrialTicket {
  id: string;
  title: string;
  text: string;
}

export interface TrialDraft {
  email: string | null;
  body: string;
  replyAll: boolean;
}

/** An email he'd ask the owner about replying to, and what the reply would cover. */
export interface TrialReply {
  id: string;
  email: string | null;
  about: string;
}

/** A task he would have added to the owner's Planner. */
export interface TrialPlannerTask {
  title: string;
  due: string | null;
  notes: string;
}

export interface TrialFindings {
  /** Local date and time the trial ran, "2026-11-05 18:52". */
  at: string;
  bear: string;
  /** "Claude Haiku 5.5 (claude-haiku-5.5)", or "no model" if it never started. */
  model: string;
  /** "done", or what stopped it. */
  outcome: string;
  result: string | null;
  steps: number;
  tokens: number;
  emails: TrialEmail[];
  handoffs: TrialHandoff[];
  tickets: TrialTicket[];
  drafts: TrialDraft[];
  /** Emails he'd ask the owner about replying to (propose_reply). */
  replies?: TrialReply[];
  planner?: TrialPlannerTask[];
  /** Briefing notes not tied to one of the emails. */
  otherNotes: string[];
  stepLog: string[];
}

/** The newest `max` stored emails, oldest first (the order a post round reads them in). */
export function pickTrialEmails(index: MailIndex, max: number): string[] {
  return [...index.messages]
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
    .slice(0, Math.max(1, max))
    .reverse()
    .map((m) => m.id);
}

/** One action, in words for the report: hand-offs, tickets and reply questions get their titles. */
export function describeAction(action: string, handoffs: readonly TrialHandoff[], tickets: readonly TrialTicket[], replies: readonly TrialReply[] = []): string {
  const task = /^task (T-\d+) for (.+)$/.exec(action);
  if (task) {
    const h = handoffs.find((x) => x.id === task[1]);
    return `Hand to ${task[2]}: “${h ? truncate(h.title, 70) : task[1]}”${h?.waits ? ' (waits for your OK)' : ''}`;
  }
  const ticket = /^Data Desk ticket proposed \((A-\d+)\)$/.exec(action);
  if (ticket) {
    const t = tickets.find((x) => x.id === ticket[1]);
    return `Data Desk ticket: “${t ? truncate(t.title, 80) : ticket[1]}”`;
  }
  const reply = /^reply question asked \((A-\d+)\)$/.exec(action);
  if (reply) {
    const r = replies.find((x) => x.id === reply[1]);
    return `Ask you about a reply${r ? `: “${truncate(r.about, 90)}”` : ''}`;
  }
  if (action === 'marked read') {
    return 'Mark read';
  }
  if (action === 'flagged') {
    return 'Flag';
  }
  if (action.startsWith('reply draft saved')) {
    return action.includes('reply all') ? 'Reply draft (reply all)' : 'Reply draft';
  }
  const filed = /^filed in (.+)$/.exec(action);
  if (filed) {
    return `File in ${filed[1]}`;
  }
  const planner = /^Planner task added: (.+)$/.exec(action);
  if (planner) {
    return `Add to your Planner: “${truncate(planner[1], 90)}”`;
  }
  return action;
}

export interface TrialCounts {
  emails: number;
  notes: number;
  flagged: number;
  read: number;
  filed: number;
  drafts: number;
  replies: number;
  handoffs: number;
  tickets: number;
  planner: number;
  untouched: number;
}

export function trialCounts(f: TrialFindings): TrialCounts {
  const has = (prefix: string) => f.emails.reduce((n, e) => n + e.actions.filter((a) => a.startsWith(prefix)).length, 0);
  return {
    emails: f.emails.length,
    notes: f.emails.reduce((n, e) => n + e.notes.length, 0) + f.otherNotes.length,
    flagged: has('flagged'),
    read: has('marked read'),
    filed: has('filed in'),
    drafts: f.drafts.length,
    replies: f.replies?.length ?? 0,
    handoffs: f.handoffs.length,
    tickets: f.tickets.length,
    planner: f.planner?.length ?? 0,
    untouched: f.emails.filter((e) => e.actions.length === 0 && e.notes.length === 0).length,
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function countParts(c: TrialCounts): string[] {
  return [
    plural(c.notes, 'briefing note'),
    `${c.flagged} flagged`,
    `${c.read} marked read`,
    ...(c.filed ? [`${c.filed} filed`] : []),
    plural(c.drafts, 'reply draft'),
    ...(c.replies ? [plural(c.replies, 'reply question')] : []),
    plural(c.handoffs, 'hand-off'),
    plural(c.tickets, 'Data Desk ticket'),
    ...(c.planner ? [plural(c.planner, 'Planner task')] : []),
    `${c.untouched} left alone`,
  ];
}

/** One line for the log and the notification. */
export function trialSummary(f: TrialFindings): string {
  const c = trialCounts(f);
  return `${plural(c.emails, 'email')}: ${countParts(c).join(', ')}. ${plural(f.steps, 'step')}, about ${formatTokens(f.tokens)} tokens, ${f.model}; ${f.outcome}.`;
}

/** Table cells: one line, no pipes. */
function cell(text: string): string {
  return oneLine(text).replace(/\|/g, '/');
}

function quote(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');
}

/** The trial report, in Markdown. */
export function trialMarkdown(f: TrialFindings): string {
  const c = trialCounts(f);
  const out: string[] = [
    `# Trial post round: ${f.at}`,
    '',
    `**${f.bear}** sorted **${plural(c.emails, 'email')}** with **${f.model}**: ${plural(f.steps, 'step')}, about ${formatTokens(f.tokens)} tokens. Outcome: ${f.outcome}.`,
    '',
    'Nothing was changed. No drafts were saved, and nothing was marked, flagged or filed in Outlook. No tasks, tickets or briefing notes were added to the office, and nothing was added to Planner. This is what he would have done.',
    '',
    `**In short:** ${countParts(c).join(' · ')}.`,
    '',
    '| Email | Received | From | Subject | What he would do |',
    '|---|---|---|---|---|',
  ];
  for (const e of f.emails) {
    const did = [...e.notes.map((n) => `Note: “${truncate(n, 160)}”`), ...e.actions.map((a) => describeAction(a, f.handoffs, f.tickets, f.replies ?? []))];
    out.push(`| ${e.id} | ${localTime(e.receivedAt)} | ${cell(truncate(e.from, 40))} | ${cell(truncate(e.subject, 80))} | ${cell(did.join(' · ') || 'Nothing: left as it is')} |`);
  }
  if (f.handoffs.length) {
    out.push('', `## Hand-offs (${f.handoffs.length})`);
    for (const h of f.handoffs) {
      out.push('', `### ${h.id} for ${h.to}: ${oneLine(h.title)}`, '', `From ${h.email ?? 'no particular email'}.${h.waits ? ' Would wait for your OK.' : ''}`, '', quote(h.body || '(no brief)'));
    }
  }
  if (f.tickets.length) {
    out.push('', `## Data Desk tickets he'd propose (${f.tickets.length})`);
    for (const t of f.tickets) {
      out.push('', `### ${oneLine(t.title)}`, '', quote(t.text || '(no details)'));
    }
  }
  if (f.drafts.length) {
    out.push('', `## Reply drafts (${f.drafts.length})`);
    for (const d of f.drafts) {
      out.push('', `### Reply to ${d.email ?? 'an email'}${d.replyAll ? ' (reply all)' : ''}`, '', quote(d.body));
    }
  }
  if (f.replies?.length) {
    out.push('', `## Replies he'd ask you about (${f.replies.length})`, '');
    for (const r of f.replies) {
      out.push(`- **${r.email ?? 'An email'}**: ${oneLine(r.about)}`);
    }
  }
  if (f.planner?.length) {
    out.push('', `## Planner tasks he'd add for you (${f.planner.length})`, '');
    for (const p of f.planner) {
      out.push(`- **${oneLine(p.title)}**${p.due ? `, due ${p.due}` : ''}${p.notes ? `: ${oneLine(p.notes)}` : ''}`);
    }
  }
  if (f.otherNotes.length) {
    out.push('', '## Other briefing notes', '', ...f.otherNotes.map((n) => `- ${oneLine(n)}`));
  }
  out.push('', '## His summary', '', f.result ? quote(f.result) : '_He finished without a summary._');
  if (f.stepLog.length) {
    out.push('', '## Step by step', '', ...f.stepLog.map((line) => `- ${oneLine(line)}`));
  }
  return out.join('\n') + '\n';
}
