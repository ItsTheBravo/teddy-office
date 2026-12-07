// The council: before work, messages and ideas reach the owner, four council bears review them side by side and the
// Adjudicator gives the verdict. It follows the agent-council quality gate: each reviewer says whether its findings
// would block the work and whether the problem is irreducible, and the verdict follows the rule (no blocks: SHIP;
// one or two, nothing irreducible: REVISE; three or more, or anything irreducible: HOLD). REVISE goes back to the bear
// who made it, with a revision brief, and the council reviews it again, up to the round limit.
// Cases are kept in .teddy-office/council.json. Pure logic, no I/O.
import { isRecord, truncate } from './util';

export type Verdict = 'SHIP' | 'REVISE' | 'HOLD';
export const VERDICTS: readonly Verdict[] = ['SHIP', 'REVISE', 'HOLD'];
export type CaseKind = 'work' | 'message' | 'idea';
/** shipped, held, revise (still wanted changes at the round limit), failed (couldn't finish), skipped (council off). */
export type CaseOutcome = 'shipped' | 'held' | 'revise' | 'failed' | 'skipped';

export interface ReviewFlags {
  /** 1 (fatal) to 5 (survives a hostile reading). */
  score: number | null;
  wouldBlock: boolean;
  irreducible: boolean;
  /** The top issues, as short headlines, most important first. */
  issues: string[];
  /** Concrete changes, each saying where. */
  changes: string[];
  /** For work: whether it gives the requester what they asked for (the file, the numbers, the answer). false blocks. */
  delivered?: boolean | null;
}

export interface CouncilReview {
  bearId: string;
  taskId: string;
  /** pending: with the reviewer. done: in. missing: it didn't come in (failed, stopped, or hit a limit). */
  status: 'pending' | 'done' | 'missing';
  /** From submit_review, or read from the review's text; null when neither says. */
  flags: ReviewFlags | null;
  /** The review itself, kept for the report. */
  text: string;
}

export interface CouncilDecision {
  verdict: Verdict;
  /** Up to three sentences: the verdict, who blocked, the root issue. */
  reasoning: string;
  /** The revision brief: concrete changes, in order. */
  brief: string[];
  /** For HOLD: why not REVISE, and what would have to change. */
  dissent: string;
  /** Where two or more reviewers caught the same issue. */
  convergence: string;
  /** policy: the council's rule, from the reviewers' flags. adjudicator: her call (too few flags for the rule). */
  basis: 'policy' | 'adjudicator';
  /** The Adjudicator's own verdict, when the rule overruled it. */
  overruled?: Verdict | null;
}

export interface CouncilRound {
  n: number;
  /** For work: the task reviewed this round (the original, then each revision). */
  subjectTaskId: string | null;
  reviews: CouncilReview[];
  verdictTaskId: string | null;
  /** What the Adjudicator said with give_verdict, before the rule is applied. */
  given?: Omit<CouncilDecision, 'basis' | 'overruled'> | null;
  /** The decision that stands. */
  decision: CouncilDecision | null;
  revisionTaskId: string | null;
  /** The bear's notes on what its revision changed: for the next round's reviewers, never in what the owner gets. */
  changes?: string;
}

export interface CouncilCase {
  id: string;
  kind: CaseKind;
  /** For messages and ideas: the in-tray item (A-0042). */
  approvalId: string | null;
  title: string;
  /** Whose work it is (who revises it). */
  bearId: string;
  status: 'open' | 'closed';
  outcome: CaseOutcome | null;
  /** For work: the version that went to the owner's in-tray. */
  deliveredTaskId: string | null;
  note: string | null;
  rounds: CouncilRound[];
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

const ID_RE = /^C-(\d+)$/;
const KEEP_CLOSED = 200;
export const SUBJECT_CHARS = 14_000;
export const REVIEW_CHARS = 6_000;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strings = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\r?\n/) : [])
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    .filter(Boolean);

function parseFlags(raw: unknown): ReviewFlags | null {
  if (!isRecord(raw) || typeof raw.wouldBlock !== 'boolean') {
    return null;
  }
  return {
    score: typeof raw.score === 'number' ? raw.score : null,
    wouldBlock: raw.wouldBlock,
    irreducible: raw.irreducible === true,
    issues: strings(raw.issues),
    changes: strings(raw.changes),
    ...(typeof raw.delivered === 'boolean' ? { delivered: raw.delivered } : {}),
  };
}

function parseDecision(raw: unknown): CouncilDecision | null {
  if (!isRecord(raw) || !VERDICTS.includes(raw.verdict as Verdict)) {
    return null;
  }
  return {
    verdict: raw.verdict as Verdict,
    reasoning: str(raw.reasoning),
    brief: strings(raw.brief),
    dissent: str(raw.dissent),
    convergence: str(raw.convergence),
    basis: raw.basis === 'adjudicator' ? 'adjudicator' : 'policy',
    overruled: VERDICTS.includes(raw.overruled as Verdict) ? (raw.overruled as Verdict) : null,
  };
}

function parseRound(raw: unknown, i: number): CouncilRound | null {
  if (!isRecord(raw)) {
    return null;
  }
  const reviews = (Array.isArray(raw.reviews) ? raw.reviews : []).flatMap((r): CouncilReview[] =>
    isRecord(r) && typeof r.bearId === 'string' && typeof r.taskId === 'string'
      ? [
          {
            bearId: r.bearId,
            taskId: r.taskId,
            status: r.status === 'done' || r.status === 'missing' ? r.status : 'pending',
            flags: parseFlags(r.flags),
            text: str(r.text),
          },
        ]
      : [],
  );
  const given = parseDecision(raw.given);
  return {
    n: typeof raw.n === 'number' ? raw.n : i + 1,
    subjectTaskId: typeof raw.subjectTaskId === 'string' ? raw.subjectTaskId : null,
    reviews,
    verdictTaskId: typeof raw.verdictTaskId === 'string' ? raw.verdictTaskId : null,
    ...(given ? { given: { verdict: given.verdict, reasoning: given.reasoning, brief: given.brief, dissent: given.dissent, convergence: given.convergence } } : {}),
    decision: parseDecision(raw.decision),
    revisionTaskId: typeof raw.revisionTaskId === 'string' ? raw.revisionTaskId : null,
    ...(typeof raw.changes === 'string' && raw.changes.trim() ? { changes: raw.changes } : {}),
  };
}

const OUTCOMES: readonly CaseOutcome[] = ['shipped', 'held', 'revise', 'failed', 'skipped'];

export class CouncilBook {
  private cases: CouncilCase[];

  constructor(cases: readonly CouncilCase[] = []) {
    this.cases = cases.map((c) => structuredClone(c));
  }

  static parse(raw: unknown): CouncilBook {
    const list = Array.isArray(raw) ? raw : [];
    const cases: CouncilCase[] = [];
    const seen = new Set<string>();
    for (const c of list) {
      if (!isRecord(c) || typeof c.id !== 'string' || !ID_RE.test(c.id) || seen.has(c.id)) {
        continue;
      }
      const kind = c.kind === 'message' || c.kind === 'idea' ? c.kind : 'work';
      const rounds = (Array.isArray(c.rounds) ? c.rounds : []).map(parseRound).filter((r): r is CouncilRound => r !== null);
      if (rounds.length === 0) {
        continue;
      }
      seen.add(c.id);
      cases.push({
        id: c.id,
        kind,
        approvalId: typeof c.approvalId === 'string' ? c.approvalId : null,
        title: str(c.title) || '(untitled)',
        bearId: str(c.bearId),
        status: c.status === 'closed' ? 'closed' : 'open',
        outcome: OUTCOMES.includes(c.outcome as CaseOutcome) ? (c.outcome as CaseOutcome) : null,
        deliveredTaskId: typeof c.deliveredTaskId === 'string' ? c.deliveredTaskId : null,
        note: typeof c.note === 'string' ? c.note : null,
        rounds,
        createdAt: str(c.createdAt),
        updatedAt: str(c.updatedAt),
        closedAt: typeof c.closedAt === 'string' ? c.closedAt : null,
      });
    }
    return new CouncilBook(cases);
  }

  all(): readonly CouncilCase[] {
    return this.cases;
  }

  get(id: string): CouncilCase | undefined {
    return this.cases.find((c) => c.id === id);
  }

  open(): CouncilCase[] {
    return this.cases.filter((c) => c.status === 'open');
  }

  /** The case a task belongs to: as the work under review, a review, the verdict or a revision. */
  byTask(taskId: string): CouncilCase | undefined {
    return this.cases.find((c) =>
      c.rounds.some((r) => r.subjectTaskId === taskId || r.verdictTaskId === taskId || r.revisionTaskId === taskId || r.reviews.some((v) => v.taskId === taskId)),
    );
  }

  byApproval(approvalId: string): CouncilCase | undefined {
    return this.cases.find((c) => c.approvalId === approvalId);
  }

  create(input: { kind: CaseKind; approvalId: string | null; subjectTaskId: string | null; title: string; bearId: string }, now: string): CouncilCase {
    const next = this.cases.reduce((max, c) => Math.max(max, Number(ID_RE.exec(c.id)?.[1] ?? 0)), 0) + 1;
    const c: CouncilCase = {
      id: `C-${String(next).padStart(4, '0')}`,
      kind: input.kind,
      approvalId: input.approvalId,
      title: input.title,
      bearId: input.bearId,
      status: 'open',
      outcome: null,
      deliveredTaskId: null,
      note: null,
      rounds: [{ n: 1, subjectTaskId: input.subjectTaskId, reviews: [], verdictTaskId: null, decision: null, revisionTaskId: null }],
      createdAt: now,
      updatedAt: now,
      closedAt: null,
    };
    this.cases.push(c);
    return c;
  }

  /** Work that's with the council, or was replaced by a revision, stays out of the in-tray. */
  heldTasks(): Set<string> {
    const held = new Set<string>();
    for (const c of this.cases) {
      for (const r of c.rounds) {
        if (r.subjectTaskId && (c.status === 'open' || r.subjectTaskId !== c.deliveredTaskId)) {
          held.add(r.subjectTaskId);
        }
        if (r.revisionTaskId && (c.status === 'open' || r.revisionTaskId !== c.deliveredTaskId)) {
          held.add(r.revisionTaskId);
        }
      }
    }
    return held;
  }

  /** The closed case that delivered this task to the in-tray. */
  deliveredBy(taskId: string): CouncilCase | undefined {
    return this.cases.find((c) => c.status === 'closed' && c.deliveredTaskId === taskId);
  }

  /** Keeps every open case and the newest closed ones. */
  prune(): void {
    const closed = this.cases.filter((c) => c.status === 'closed');
    if (closed.length <= KEEP_CLOSED) {
      return;
    }
    const drop = new Set(closed.slice(0, closed.length - KEEP_CLOSED).map((c) => c.id));
    this.cases = this.cases.filter((c) => !drop.has(c.id));
  }

  toJSON(): CouncilCase[] {
    return this.cases.map((c) => structuredClone(c));
  }
}

export function currentRound(c: CouncilCase): CouncilRound {
  return c.rounds[c.rounds.length - 1];
}

// ---- the verdict ---------------------------------------------------------------------------------------------

export interface PolicyResult {
  /** INCOMPLETE: fewer than two reviews said whether they'd block. */
  verdict: Verdict | 'INCOMPLETE';
  blocks: number;
  irreducible: number;
  /** Reviews in with their flags. */
  counted: number;
}

/** A review blocks when the reviewer says so, or when it found the work doesn't deliver what was asked. */
export function reviewBlocks(flags: ReviewFlags | null | undefined): boolean {
  return !!flags && (flags.wouldBlock || flags.delivered === false);
}

/**
 * The council's rule: no blocks, SHIP; one or two and nothing irreducible, REVISE; three or more or anything
 * irreducible, HOLD. Work that doesn't deliver what was asked counts as a block, however well it's written.
 */
export function policyVerdict(reviews: readonly CouncilReview[]): PolicyResult {
  const counted = reviews.filter((r) => r.status === 'done' && r.flags);
  const blocks = counted.filter((r) => reviewBlocks(r.flags)).length;
  const irreducible = counted.filter((r) => r.flags?.irreducible).length;
  if (counted.length < 2) {
    return { verdict: 'INCOMPLETE', blocks, irreducible, counted: counted.length };
  }
  const verdict: Verdict = irreducible > 0 || blocks >= 3 ? 'HOLD' : blocks >= 1 ? 'REVISE' : 'SHIP';
  return { verdict, blocks, irreducible, counted: counted.length };
}

/** A reviewer's flags read from its text, for when it didn't use submit_review: a JSON block, "would_block: true", or a recommendation. */
export function flagsFromText(text: string): ReviewFlags | null {
  for (const block of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) {
    try {
      const j: unknown = JSON.parse(block[1]);
      if (isRecord(j) && typeof (j.would_block ?? j.wouldBlock) === 'boolean') {
        return {
          score: typeof j.score === 'number' ? j.score : null,
          wouldBlock: (j.would_block ?? j.wouldBlock) === true,
          irreducible: (j.irreducible ?? false) === true,
          issues: strings(j.top_3_issues ?? j.issues),
          changes: strings(j.changes),
        };
      }
    } catch {
      // not JSON: try the words instead
    }
  }
  const yes = (m: RegExpMatchArray | null) => (m ? /^(true|yes)$/i.test(m[1]) : null);
  const block = yes(text.match(/would[ _-]?block\W{0,6}(true|false|yes|no)\b/i));
  const irreducible = yes(text.match(/irreducible\W{0,6}(true|false|yes|no)\b/i)) ?? false;
  const score = text.match(/\bscore\W{0,6}([1-5])\b/i);
  if (block !== null) {
    return { score: score ? Number(score[1]) : null, wouldBlock: block, irreducible, issues: [], changes: [] };
  }
  const rec = text.match(/recommend(?:ation)?\W{0,6}(SHIP|REVISE|HOLD)\b/i);
  if (rec) {
    return { score: score ? Number(score[1]) : null, wouldBlock: rec[1].toUpperCase() !== 'SHIP', irreducible, issues: [], changes: [] };
  }
  return null;
}

/** The Adjudicator's verdict read from her text, for when she didn't use give_verdict. */
export function verdictFromText(text: string): Verdict | null {
  const m = text.match(/\bverdict\W{0,6}(SHIP|REVISE|HOLD)\b/i) ?? text.trim().match(/^\W*(SHIP|REVISE|HOLD)\b/i);
  return m ? (m[1].toUpperCase() as Verdict) : null;
}

/**
 * The decision that stands. With two or more reviewers' flags, the rule decides and the Adjudicator's write-up
 * explains it (if she said otherwise, that's kept as `overruled`). Without them, her verdict stands. Without a
 * verdict at all, the rule's verdict with the reviewers' own issues as the brief; or null if nothing can decide.
 */
export function settleDecision(
  given: Omit<CouncilDecision, 'basis' | 'overruled'> | null,
  policy: PolicyResult,
  reviews: readonly CouncilReview[],
  nameOf: (bearId: string) => string,
): CouncilDecision | null {
  if (policy.verdict !== 'INCOMPLETE') {
    if (given) {
      return { ...given, verdict: policy.verdict, basis: 'policy', overruled: given.verdict !== policy.verdict ? given.verdict : null };
    }
    return { ...fallbackDecision(policy.verdict, policy, reviews, nameOf), basis: 'policy', overruled: null };
  }
  return given ? { ...given, basis: 'adjudicator', overruled: null } : null;
}

function fallbackDecision(verdict: Verdict, policy: PolicyResult, reviews: readonly CouncilReview[], nameOf: (id: string) => string): Omit<CouncilDecision, 'basis' | 'overruled'> {
  const blocking = reviews.filter((r) => reviewBlocks(r.flags));
  const brief = blocking.flatMap((r) => (r.flags?.changes.length ? r.flags.changes : (r.flags?.issues ?? [])).slice(0, 3).map((x) => `${nameOf(r.bearId)}: ${x}`));
  return {
    verdict,
    reasoning: `By the council's rule: ${policy.blocks} of ${policy.counted} reviewers would block${policy.irreducible ? `, ${policy.irreducible} called it irreducible` : ''}. The Adjudicator didn't write her decision, so the reviewers' own points stand.`,
    brief: verdict === 'SHIP' ? [] : brief.slice(0, 8),
    dissent: verdict === 'HOLD' ? 'See the reviews below.' : '',
    convergence: '',
  };
}

/** What the council does with a decision: deliver the work (closing the case), or send it back to be fixed. */
export type NextStep = { kind: 'revise' } | { kind: 'close'; outcome: 'shipped' | 'held' | 'revise' };

/**
 * SHIP is delivered. REVISE goes back to the bear while rounds remain. A HOLD comes to the owner when something in it
 * can't be fixed by editing (a reviewer called it irreducible), in the last round, or when he wants every HOLD
 * himself; otherwise it goes back to the bear like a REVISE ("Send it back to the bear to fix,
 * and review again"). Work that doesn't deliver what was asked goes back to be done while rounds remain, even if a
 * reviewer called it irreducible: the fix is to deliver it (12 Nov 2026).
 */
export function nextStep(decision: CouncilDecision, reviews: readonly CouncilReview[], round: number, maxRounds: number, fixableHold: 'revise' | 'inTray'): NextStep {
  if (decision.verdict === 'SHIP') {
    return { kind: 'close', outcome: 'shipped' };
  }
  const last = round >= maxRounds;
  if (decision.verdict === 'HOLD') {
    const undelivered = reviews.some((r) => r.status === 'done' && r.flags?.delivered === false);
    const unfixable = !undelivered && reviews.some((r) => r.status === 'done' && r.flags?.irreducible);
    return unfixable || last || (fixableHold === 'inTray' && !undelivered) ? { kind: 'close', outcome: 'held' } : { kind: 'revise' };
  }
  return last ? { kind: 'close', outcome: 'revise' } : { kind: 'revise' };
}

// ---- what the bears are told -----------------------------------------------------------------------------

/** What's under review, as the council reads it. */
export interface SubjectView {
  kind: CaseKind;
  /** "T-0030 from Barnaby", "A-0042, Barnaby's proposed question on DD-0042"… */
  label: string;
  /** For work: what was asked (title and details). For a message: where it goes. For an idea: its source. */
  context: string;
  /** For work: the result. For a message: the exact words. For an idea: the idea. */
  content: string;
  /** For work: what the requester needs back ("an Excel workbook"), when the request says. */
  owes?: string | null;
  /** For work: the files it delivers, each sheet with its rows and first lines. */
  files?: string | null;
}

export function subjectText(s: SubjectView): string {
  const what = { work: 'The work', message: 'The message', idea: 'The idea' }[s.kind];
  const body = { work: 'What was delivered', message: 'The exact words that would go out', idea: 'The idea as it would reach the owner' }[s.kind];
  return [
    `## ${what}: ${s.label}`,
    '',
    s.context.trim(),
    ...(s.owes ? ['', `What the requester needs back: ${s.owes}.`] : []),
    '',
    `### ${body}`,
    '',
    truncate(s.content.trim() || '(empty)', SUBJECT_CHARS),
    ...(s.kind === 'work' ? ['', '### The files it delivers', '', s.files?.trim() || 'None: no file came with it.'] : []),
  ].join('\n');
}

const AUDIENCE: Record<CaseKind, string> = {
  work: 'the owner, who will use it with his team, his manager or a client',
  message: 'the requester on the Data Desk (a colleague who asked the data team for something)',
  idea: 'the owner, deciding whether a bear should spend time on it',
};

export function reviewBrief(input: {
  roleName: string;
  round: number;
  maxRounds: number;
  subject: SubjectView;
  /** Round 2 on: what the council asked for, what the bear says it changed, and this reviewer's own last review. */
  previous?: { decision: CouncilDecision; ownReview: string | null; changes?: string | null } | null;
  /** Other work waiting in the office (for the opportunity cost). */
  queue?: readonly string[];
}): string {
  const lines = [
    `The council is reviewing this before it reaches the owner. You are the ${input.roleName}. Round ${input.round} of at most ${input.maxRounds}.`,
    `The reader: ${AUDIENCE[input.subject.kind]}.`,
    '',
    subjectText(input.subject),
  ];
  if (input.previous) {
    lines.push(
      '',
      '## The last round',
      '',
      `The council said ${input.previous.decision.verdict}: ${input.previous.decision.reasoning}`,
      ...(input.previous.decision.brief.length ? ['', 'Revision brief:', ...input.previous.decision.brief.map((b, i) => `${i + 1}. ${b}`)] : []),
      ...(input.previous.changes ? ['', 'What the bear says it changed:', truncate(input.previous.changes, 2000)] : []),
      ...(input.previous.ownReview ? ['', 'Your review last round:', truncate(input.previous.ownReview, 3000)] : []),
      '',
      `The work above is the revised version. Check whether your blocking points were fixed: concede what was, and say plainly what still blocks.${input.previous.changes ? " A change the bear claims but didn't make is a finding." : ''}`,
    );
  }
  if (input.queue) {
    lines.push('', '## Other work waiting in the office', '', ...(input.queue.length ? input.queue.map((q) => `- ${q}`) : ['Nothing else is waiting right now.']));
  }
  const work = input.subject.kind === 'work';
  if (work) {
    lines.push(
      '',
      '## First: does it deliver?',
      '',
      `Before anything else, decide whether this gives the requester what they asked for: the file, the numbers, the list or the explanation.${input.subject.owes ? ` They need ${input.subject.owes} back.` : ''} Check the files it delivers against the ask (the sheets, the columns, the period, the totals). If what was asked for is missing or partial, or the result says it couldn't be found out ("unconfirmed", "I can't", "I don't know why"), it doesn't deliver: set delivered to false. That blocks it however honest or well written it is. Say exactly what's missing and how the bear could get it.`,
    );
  }
  lines.push(
    '',
    '## How to answer',
    '',
    '- Review it from your angle only, as your persona describes. Be specific: quote the words, say what is wrong and what would fix it.',
    `- Call submit_review once: ${work ? 'whether it delivers what was asked (delivered), ' : ''}your score (1 to 5), whether your findings would block it (wouldBlock), whether the problem can't be fixed by editing (irreducible: rare), your top three issues, and the concrete changes you want, each saying where.`,
    '- Then call complete_task with your review in a few short paragraphs or bullets. Do both in the same step if you can.',
    "- You can read the emails this came from, and workspace files, if you need to check something. Don't rewrite the work yourself, and don't go looking through the office's own files (.teddy-office): what you need is above.",
  );
  return lines.join('\n');
}

export interface ReviewForVerdict {
  name: string;
  role: string;
  status: CouncilReview['status'];
  flags: ReviewFlags | null;
  text: string;
}

export function verdictBrief(input: { round: number; maxRounds: number; subject: SubjectView; reviews: readonly ReviewForVerdict[]; policy: PolicyResult }): string {
  const rule =
    input.policy.verdict === 'INCOMPLETE'
      ? `Fewer than two reviewers said whether they'd block, so the rule can't decide: give your own verdict, SHIP, REVISE or HOLD.`
      : `By the council's rule the verdict is ${input.policy.verdict}: ${input.policy.blocks} of ${input.policy.counted} reviewers would block${input.policy.irreducible ? ` and ${input.policy.irreducible} called it irreducible` : ''}. Apply the rule; don't soften it.`;
  const reviews = input.reviews.map((r) => {
    const flags = r.flags
      ? `${r.flags.delivered === false ? "doesn't deliver what was asked; " : ''}would block: ${reviewBlocks(r.flags) ? 'yes' : 'no'}; irreducible: ${r.flags.irreducible ? 'yes' : 'no'}${r.flags.score ? `; score ${r.flags.score}/5` : ''}`
      : r.status === 'done'
        ? "didn't say whether it would block"
        : "didn't come in";
    return [
      `### ${r.name} (${r.role}): ${flags}`,
      ...(r.flags?.issues.length ? ['Top issues:', ...r.flags.issues.map((x) => `- ${x}`)] : []),
      ...(r.flags?.changes.length ? ['Changes asked for:', ...r.flags.changes.map((x) => `- ${x}`)] : []),
      '',
      truncate(r.text || '(no review)', REVIEW_CHARS),
    ].join('\n');
  });
  return [
    `You are the council's Adjudicator. Round ${input.round} of at most ${input.maxRounds}${input.round >= input.maxRounds ? ': the last, so a REVISE or HOLD now goes to the owner with your brief instead of back to the bear' : ''}.`,
    '',
    rule,
    '',
    subjectText(input.subject),
    '',
    '## The reviews',
    '',
    ...reviews,
    '',
    '## How to answer',
    '',
    '- Call give_verdict: the verdict, your reasoning (at most three sentences: who blocked and the root issue), and for REVISE or HOLD a numbered revision brief of four to eight concrete changes, each naming the reviewer who raised it and where it applies. For HOLD, also the dissent: why not REVISE, and what would have to change. Note any convergence: where two reviewers caught the same issue.',
    '- The brief goes to the bear who made it, so it must be doable without reading the reviews.',
    '- Then call complete_task with your decision in a few lines. Do both in the same step if you can.',
  ].join('\n');
}

export function revisionBrief(input: { kind: CaseKind; round: number; subject: SubjectView; decision: CouncilDecision }): string {
  const ask =
    input.kind === 'work'
      ? "Make every change in the brief. If it says the work doesn't deliver what was asked, deliver it this time (the workbook with make_workbook, the numbers, the answer), not a better explanation of why it isn't there. Then call describe_changes with two or three lines on what you changed (the council reads them; the owner doesn't), and complete_task with the whole revised result: it replaces your last version and goes to the owner as it is, so leave any notes about the changes out of it."
      : `Make every change in the brief with revise_proposal: the new wording replaces the old ${input.kind === 'message' ? 'message' : 'idea'}. Then call complete_task with a line on what you changed.`;
  return [
    `The council reviewed your ${input.kind === 'work' ? 'work' : input.kind === 'message' ? 'proposed message' : 'idea'} and asked for changes before it reaches the owner. It will look at it again.`,
    '',
    `Verdict: ${input.decision.verdict}. ${input.decision.reasoning}`,
    '',
    '## The revision brief',
    '',
    ...input.decision.brief.map((b, i) => `${i + 1}. ${b}`),
    '',
    subjectText(input.subject),
    '',
    '## What to do',
    '',
    ask,
    "If an item can't be done (it needs something you can't get), say so plainly in your result rather than guessing.",
  ].join('\n');
}

// ---- the last word ---------------------------------------------------------------------------------------

/** One last request at a limit, with only these tools (see runAgent); fallback is the result when a tool was used but
 * complete_task wasn't. */
export interface LastWord {
  tools: readonly string[];
  message: string;
  fallback: string;
}

/**
 * The council's tasks always end with their say: at a step or token limit a reviewer gets one last request to file its
 * review (the Adjudicator her verdict, a checker its check) from what it has seen, instead of being dropped.
 */
export function lastWordFor(task: { kind?: string | null; createdBy: string }, bear: { id: string }): LastWord | null {
  if (task.kind === 'review') {
    return task.createdBy === bear.id
      ? {
          tools: ['give_verdict', 'complete_task'],
          message: "You've reached the limit for this verdict. Don't read anything more: call give_verdict now from the reviews you have, then complete_task with your decision.",
          fallback: '(Verdict recorded at the limit.)',
        }
      : {
          tools: ['submit_review', 'complete_task'],
          message: "You've reached the limit for this review. Don't read anything more: call submit_review now from what you've seen (put anything you couldn't check in your issues), then complete_task with your review.",
          fallback: '(Review filed at the limit: see its flags.)',
        };
  }
  if (task.kind === 'check') {
    return { tools: ['complete_task'], message: "You've reached the limit for this check. Finish now with complete_task: say whether the answer looks right from what you've seen.", fallback: '' };
  }
  return null;
}
// ---- the report --------------------------------------------------------------------------------------------

const OUTCOME_WORDS: Record<CaseOutcome, string> = {
  shipped: 'SHIP',
  held: 'HOLD',
  revise: 'REVISE (still wanted changes after the last round)',
  failed: "couldn't finish",
  skipped: 'not reviewed',
};

export function outcomeWords(outcome: CaseOutcome | null): string {
  return outcome ? OUTCOME_WORDS[outcome] : 'reviewing';
}

/**
 * What a council bear checks when the owner asks a question: the question and the answer he already has. A quick
 * check, not a review: anything wrong in a line, or OK.
 */
export function answerCheckBrief(input: { askedOf: string; question: string; answer: string; emails: readonly string[] }): string {
  return [
    `the owner asked ${input.askedOf} a question and already has the answer below. Check it quickly for anything wrong: a fact, number, date or status that doesn't match the emails, tickets or files it's about, or a claim nothing shows. Don't rewrite it, and don't review its style.`,
    input.emails.length ? `It's about ${input.emails.join(', ')}: read_email shows them.` : '',
    'Finish with complete_task. The result\'s first line is OK (nothing wrong) or CHECK: and what looks wrong, in a sentence or two. Any detail goes after it.',
    '',
    '## The question',
    '',
    truncate(input.question.trim(), 2_000),
    '',
    `## ${input.askedOf}'s answer`,
    '',
    truncate(input.answer.trim(), SUBJECT_CHARS),
  ]
    .filter((line, i, all) => line !== '' || all[i - 1] !== '')
    .join('\n');
}

/** A checker's result as the in-tray shows it: fine, or what looks wrong (first line OK, or CHECK: …). */
export function answerCheckFrom(result: string): { ok: boolean; note: string } {
  const lines = result.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const first = (lines[0] ?? '').replace(/[*_`#>]/g, '').trim();
  if (/^OK\b/i.test(first) && !/^OK\s*,?\s*but\b/i.test(first)) {
    return { ok: true, note: truncate(first.replace(/^OK\b[\s.:!-]*/i, ''), 300) };
  }
  const note = first.replace(/^(CHECK|WRONG|FLAG)\b[\s:.-]*/i, '') || lines.slice(1).join(' ');
  return { ok: false, note: truncate(note || 'The checker had doubts: open the answer to see.', 300) };
}

/** One line for the in-tray: "SHIP after 2 rounds: the October totals now match the attachments." */
export function verdictLine(c: CouncilCase): string {
  const decision = [...c.rounds].reverse().find((r) => r.decision)?.decision;
  const rounds = c.rounds.length > 1 ? ` after ${c.rounds.length} rounds` : '';
  if (c.outcome === 'failed' || c.outcome === 'skipped') {
    return `${outcomeWords(c.outcome)}${c.note ? `: ${c.note}` : ''}`;
  }
  return `${decision?.verdict ?? outcomeWords(c.outcome)}${rounds}${decision?.reasoning ? `: ${decision.reasoning}` : ''}`;
}

/** The council's whole case as Markdown: each round's verdict, brief and reviews. */
export function councilReport(c: CouncilCase, who: (bearId: string) => { name: string; role: string }): string {
  const lines = [`## The council: ${verdictLine(c)}`, ''];
  if (c.note && c.outcome !== 'failed' && c.outcome !== 'skipped') {
    lines.push(`_${c.note}_`, '');
  }
  for (const r of c.rounds) {
    lines.push(`### Round ${r.n}${r.subjectTaskId ? ` (${r.subjectTaskId})` : ''}`, '');
    const d = r.decision;
    if (d) {
      lines.push(
        `**${d.verdict}**${d.basis === 'policy' ? " (the council's rule)" : " (the Adjudicator's call)"}. ${d.reasoning}`,
        ...(d.overruled ? [`_The Adjudicator said ${d.overruled}; the rule gives ${d.verdict}._`] : []),
        '',
      );
      if (d.brief.length) {
        lines.push('Revision brief:', '', ...d.brief.map((b, i) => `${i + 1}. ${b}`), '');
      }
      if (r.changes) {
        lines.push(`What ${who(c.bearId).name} changed: ${r.changes.trim()}`, '');
      }
      if (d.dissent) {
        lines.push(`Why not REVISE: ${d.dissent}`, '');
      }
      if (d.convergence) {
        lines.push(`Where they agreed: ${d.convergence}`, '');
      }
    }
    for (const v of r.reviews) {
      const { name, role } = who(v.bearId);
      const flags = v.flags ? ` · ${v.flags.delivered === false ? "doesn't deliver what was asked · " : ''}${reviewBlocks(v.flags) ? 'would block' : "wouldn't block"}${v.flags.irreducible ? ', irreducible' : ''}${v.flags.score ? ` · ${v.flags.score}/5` : ''}` : v.status === 'missing' ? " · didn't come in" : '';
      lines.push(`#### ${name}, ${role}${flags}`, '', v.text.trim() || '_(no review)_', '');
    }
  }
  return lines.join('\n').trimEnd() + '\n';
}
