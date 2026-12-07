import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApprovalBook } from '../core/approvals';
import {
  CouncilBook,
  councilReport,
  CouncilReview,
  currentRound,
  flagsFromText,
  nextStep,
  policyVerdict,
  reviewBrief,
  revisionBrief,
  settleDecision,
  verdictBrief,
  verdictFromText,
  verdictLine,
} from '../core/council';
import { chooseModel, firstChoice } from '../core/modelMatch';
import { followUpTask, parseRefs, TaskQueue } from '../core/taskQueue';

const NOW = '2026-11-07T10:00:00.000Z';
const flags = (wouldBlock: boolean, irreducible = false) => ({ score: wouldBlock ? 2 : 4, wouldBlock, irreducible, issues: [], changes: [] });
const review = (bearId: string, wouldBlock: boolean | null, irreducible = false, status: CouncilReview['status'] = 'done'): CouncilReview => ({
  bearId,
  taskId: `T-${bearId}`,
  status,
  flags: wouldBlock === null ? null : flags(wouldBlock, irreducible),
  text: `${bearId}'s review`,
});
const nameOf = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);

describe("The council's rule", () => {
  it('SHIPs with no blocks, REVISEs with one or two, HOLDs with three or anything irreducible', () => {
    assert.equal(policyVerdict([review('a', false), review('b', false), review('c', false), review('d', false)]).verdict, 'SHIP');
    assert.equal(policyVerdict([review('a', true), review('b', false), review('c', false), review('d', false)]).verdict, 'REVISE');
    assert.equal(policyVerdict([review('a', true), review('b', true), review('c', false), review('d', false)]).verdict, 'REVISE');
    assert.equal(policyVerdict([review('a', true), review('b', true), review('c', true), review('d', false)]).verdict, 'HOLD');
    assert.equal(policyVerdict([review('a', true, true), review('b', false), review('c', false)]).verdict, 'HOLD', 'one irreducible is enough');
    assert.deepEqual(policyVerdict([review('a', true), review('b', false, false, 'missing'), review('c', null), review('d', false)]), {
      verdict: 'REVISE',
      blocks: 1,
      irreducible: 0,
      counted: 2,
    });
  });

  it("can't decide with fewer than two flagged reviews", () => {
    assert.equal(policyVerdict([review('a', true), review('b', null), review('c', false, false, 'missing')]).verdict, 'INCOMPLETE');
    assert.equal(policyVerdict([]).verdict, 'INCOMPLETE');
  });

  it('reads flags from a review that skipped submit_review: JSON, words, or a recommendation', () => {
    const json = flagsFromText('Notes.\n```json\n{"role":"skeptic","score":2,"would_block":true,"irreducible":false,"top_3_issues":["No source for the total"],"changes":["- Add the source"]}\n```');
    assert.deepEqual(json, { score: 2, wouldBlock: true, irreducible: false, issues: ['No source for the total'], changes: ['Add the source'] });
    assert.deepEqual(flagsFromText('Fine overall.\n\nWould block: no. Irreducible: no. Recommendation: SHIP.'), { score: null, wouldBlock: false, irreducible: false, issues: [], changes: [] });
    assert.equal(flagsFromText('Score: 2. would_block = true')?.wouldBlock, true);
    assert.equal(flagsFromText('Recommendation: REVISE, the dates are wrong.')?.wouldBlock, true);
    assert.equal(flagsFromText('Looks fine to me.'), null);
    assert.equal(verdictFromText('REVISE: two reviewers blocked.'), 'REVISE');
    assert.equal(verdictFromText('After weighing it, my verdict: hold.'), 'HOLD');
    assert.equal(verdictFromText('No decision.'), null);
  });

  it('lets the rule stand over the Adjudicator, keeping what she said', () => {
    const reviews = [review('ursula', true), review('furlock', true), review('sun', false), review('bearyonce', false)];
    const policy = policyVerdict(reviews);
    const given = { verdict: 'SHIP' as const, reasoning: 'Close enough.', brief: [], dissent: '', convergence: '' };
    const d = settleDecision(given, policy, reviews, nameOf);
    assert.deepEqual([d?.verdict, d?.basis, d?.overruled, d?.reasoning], ['REVISE', 'policy', 'SHIP', 'Close enough.']);
    const agreed = settleDecision({ ...given, verdict: 'REVISE', brief: ['Fix the total'] }, policy, reviews, nameOf);
    assert.deepEqual([agreed?.verdict, agreed?.overruled], ['REVISE', null]);
  });

  it("follows the Adjudicator when the rule can't decide, and the reviewers' points when she says nothing", () => {
    const few = [review('ursula', true), review('furlock', null)];
    const given = { verdict: 'HOLD' as const, reasoning: 'Wrong client.', brief: ['Check who it goes to'], dissent: 'It names the wrong client.', convergence: '' };
    assert.deepEqual([settleDecision(given, policyVerdict(few), few, nameOf)?.verdict, settleDecision(given, policyVerdict(few), few, nameOf)?.basis], ['HOLD', 'adjudicator']);
    assert.equal(settleDecision(null, policyVerdict(few), few, nameOf), null, 'nothing can decide');
    const reviews = [
      { ...review('ursula', true), flags: { ...flags(true), changes: ['Paragraph 2: source the €38,915 total'] } },
      { ...review('furlock', true), flags: { ...flags(true), issues: ['The W44 figure is from W43'] } },
      review('sun', false),
    ];
    const fallback = settleDecision(null, policyVerdict(reviews), reviews, nameOf);
    assert.equal(fallback?.verdict, 'REVISE');
    assert.deepEqual(fallback?.brief, ['Ursula: Paragraph 2: source the €38,915 total', 'Furlock: The W44 figure is from W43']);
    assert.match(fallback?.reasoning ?? '', /2 of 3 reviewers would block/);
  });
});

describe('After the verdict', () => {
  const decision = (verdict: 'SHIP' | 'REVISE' | 'HOLD') => ({ verdict, reasoning: 'r', brief: ['x'], dissent: '', convergence: '', basis: 'policy' as const });
  const blocked = [review('ursula', true), review('furlock', true), review('sun', true), review('bearyonce', false)];

  it('delivers a SHIP, and sends a REVISE back while rounds remain', () => {
    assert.deepEqual(nextStep(decision('SHIP'), blocked, 1, 2, 'revise'), { kind: 'close', outcome: 'shipped' });
    assert.deepEqual(nextStep(decision('REVISE'), blocked, 1, 2, 'revise'), { kind: 'revise' });
    assert.deepEqual(nextStep(decision('REVISE'), blocked, 2, 2, 'revise'), { kind: 'close', outcome: 'revise' }, 'the last round comes to the owner');
  });

  it('sends a HOLD that editing can fix back to the bear, as the owner chose on 7 Nov', () => {
    assert.deepEqual(nextStep(decision('HOLD'), blocked, 1, 2, 'revise'), { kind: 'revise' });
    assert.deepEqual(nextStep(decision('HOLD'), blocked, 2, 2, 'revise'), { kind: 'close', outcome: 'held' }, 'not in the last round');
    assert.deepEqual(nextStep(decision('HOLD'), [...blocked.slice(0, 3), review('bearyonce', false, true)], 1, 2, 'revise'), { kind: 'close', outcome: 'held' }, 'nor when a reviewer calls it unfixable');
    assert.deepEqual(nextStep(decision('HOLD'), [review('ursula', true, true, 'missing'), ...blocked.slice(1)], 1, 2, 'revise'), { kind: 'revise' }, "a review that didn't come in doesn't count");
    assert.deepEqual(nextStep(decision('HOLD'), blocked, 1, 2, 'inTray'), { kind: 'close', outcome: 'held' }, 'or when he wants every HOLD himself');
  });
});

describe('The case book', () => {
  function book() {
    const b = new CouncilBook();
    const c = b.create({ kind: 'work', approvalId: null, subjectTaskId: 'T-0010', title: 'October summary', bearId: 'barnaby' }, NOW);
    return { b, c };
  }

  it('numbers cases and finds them by any of their tasks', () => {
    const { b, c } = book();
    assert.equal(c.id, 'C-0001');
    assert.equal(b.create({ kind: 'idea', approvalId: 'A-0007', subjectTaskId: null, title: 'Idea', bearId: 'beartholemew' }, NOW).id, 'C-0002');
    const r = currentRound(c);
    r.reviews = [review('ursula', null, false, 'pending')];
    r.verdictTaskId = 'T-0015';
    r.revisionTaskId = 'T-0016';
    for (const id of ['T-0010', 'T-ursula', 'T-0015', 'T-0016']) {
      assert.equal(b.byTask(id)?.id, 'C-0001', id);
    }
    assert.equal(b.byApproval('A-0007')?.id, 'C-0002');
    assert.equal(b.byTask('T-0999'), undefined);
  });

  it('keeps work out of the in-tray until the council is done, then shows only the version it delivered', () => {
    const { b, c } = book();
    assert.deepEqual([...b.heldTasks()], ['T-0010'], 'with the council');
    currentRound(c).revisionTaskId = 'T-0016';
    c.rounds.push({ n: 2, subjectTaskId: 'T-0016', reviews: [], verdictTaskId: null, decision: null, revisionTaskId: null });
    assert.deepEqual([...b.heldTasks()].sort(), ['T-0010', 'T-0016']);
    Object.assign(c, { status: 'closed', outcome: 'shipped', deliveredTaskId: 'T-0016', closedAt: NOW });
    assert.deepEqual([...b.heldTasks()], ['T-0010'], 'the first version was replaced by the revision');
    assert.equal(b.deliveredBy('T-0016')?.id, 'C-0001');
    assert.equal(b.deliveredBy('T-0010'), undefined);
  });

  it('survives a round trip through council.json, and drops what it cannot read', () => {
    const { b, c } = book();
    currentRound(c).reviews = [review('ursula', true)];
    currentRound(c).given = { verdict: 'REVISE', reasoning: 'r', brief: ['x'], dissent: '', convergence: '' };
    const again = CouncilBook.parse(JSON.parse(JSON.stringify([...b.toJSON(), { id: 'C-0001', rounds: [{}] }, { id: 'nope' }, { id: 'C-0003', rounds: [] }])));
    assert.deepEqual(again.toJSON(), b.toJSON());
  });

  it('keeps the newest 200 closed cases and every open one', () => {
    const b = new CouncilBook();
    for (let i = 0; i < 205; i++) {
      const c = b.create({ kind: 'work', approvalId: null, subjectTaskId: `T-${i}`, title: `w${i}`, bearId: 'barnaby' }, NOW);
      if (i !== 0) {
        Object.assign(c, { status: 'closed', outcome: 'shipped', deliveredTaskId: `T-${i}` });
      }
    }
    b.prune();
    assert.equal(b.all().length, 201);
    assert.equal(b.get('C-0001')?.status, 'open', 'the open case stays');
    assert.equal(b.get('C-0002'), undefined, 'the oldest closed ones go');
  });
});

describe('What the council is told, and what it reports', () => {
  const subject = { kind: 'work' as const, label: 'T-0010 from Barnaby', context: 'What was asked: October summary', content: 'Total €38,915.' };

  it('briefs each reviewer, giving the Strategy reviewer the queue, and round two the last brief', () => {
    const first = reviewBrief({ roleName: 'Skeptic', round: 1, maxRounds: 2, subject });
    assert.match(first, /You are the Skeptic\. Round 1 of at most 2\./);
    assert.match(first, /### What was delivered\n\nTotal €38,915\./);
    assert.doesNotMatch(first, /Other work waiting/);
    const strategy = reviewBrief({ roleName: 'Strategy & Stakes', round: 1, maxRounds: 2, subject, queue: ['T-0011 for Beatrix: Q3 deck'] });
    assert.match(strategy, /## Other work waiting in the office\n\n- T-0011 for Beatrix: Q3 deck/);
    assert.match(reviewBrief({ roleName: 'Strategy & Stakes', round: 1, maxRounds: 2, subject, queue: [] }), /## Other work waiting in the office\n\nNothing else is waiting right now\./);
    const decision = { verdict: 'REVISE' as const, reasoning: 'Unsourced total.', brief: ['Furlock: source the total'], dissent: '', convergence: '', basis: 'policy' as const };
    const second = reviewBrief({ roleName: 'Skeptic', round: 2, maxRounds: 2, subject, previous: { decision, ownReview: 'The total has no source.' } });
    assert.match(second, /The council said REVISE: Unsourced total\.\n\nRevision brief:\n1\. Furlock: source the total\n\nYour review last round:\nThe total has no source\./);
    const noted = reviewBrief({ roleName: 'Skeptic', round: 2, maxRounds: 2, subject, previous: { decision, ownReview: null, changes: 'Named the W44 file as the source.' } });
    assert.match(noted, /\n\nWhat the bear says it changed:\nNamed the W44 file as the source\.\n\nThe work above is the revised version\. [^\n]*A change the bear claims but didn't make is a finding\./);
  });

  it("tells the Adjudicator the rule's verdict, and the bear exactly what to change", () => {
    const reviews = [{ name: 'Ursula', role: 'Skeptic', status: 'done' as const, flags: { ...flags(true), issues: ['No source'] }, text: 'No source.' }];
    const brief = verdictBrief({ round: 2, maxRounds: 2, subject, reviews, policy: { verdict: 'REVISE', blocks: 1, irreducible: 0, counted: 3 } });
    assert.match(brief, /the last, so a REVISE or HOLD now goes to the owner with your brief/);
    assert.match(brief, /By the council's rule the verdict is REVISE: 1 of 3 reviewers would block\. Apply the rule; don't soften it\./);
    assert.match(brief, /### Ursula \(Skeptic\): would block: yes; irreducible: no; score 2\/5\nTop issues:\n- No source/);
    const incomplete = verdictBrief({ round: 1, maxRounds: 2, subject, reviews, policy: { verdict: 'INCOMPLETE', blocks: 1, irreducible: 0, counted: 1 } });
    assert.match(incomplete, /Fewer than two reviewers said whether they'd block/);
    const decision = { verdict: 'REVISE' as const, reasoning: 'Unsourced total.', brief: ['Furlock: source the total'], dissent: '', convergence: '', basis: 'policy' as const };
    assert.match(revisionBrief({ kind: 'work', round: 1, subject, decision }), /Verdict: REVISE\. Unsourced total\.[\s\S]*1\. Furlock: source the total[\s\S]*call describe_changes[\s\S]*complete_task with the whole revised result[\s\S]*leave any notes about the changes out of it/);
    assert.match(revisionBrief({ kind: 'work', round: 1, subject, decision: { ...decision, verdict: 'HOLD' } }), /Verdict: HOLD\. Unsourced total\./);
    assert.match(revisionBrief({ kind: 'message', round: 1, subject: { ...subject, kind: 'message' }, decision }), /Make every change in the brief with revise_proposal/);
  });

  it('reports every round: the verdict, the brief and each review', () => {
    const b = new CouncilBook();
    const c = b.create({ kind: 'work', approvalId: null, subjectTaskId: 'T-0010', title: 'October summary', bearId: 'barnaby' }, NOW);
    const r = currentRound(c);
    r.reviews = [review('ursula', true), review('furlock', false, false, 'missing')];
    r.decision = { verdict: 'REVISE', reasoning: 'Unsourced total.', brief: ['Ursula: source the total'], dissent: '', convergence: '', basis: 'policy', overruled: 'SHIP' };
    r.revisionTaskId = 'T-0016';
    r.changes = 'Named the W44 file as the source.';
    c.rounds.push({ n: 2, subjectTaskId: 'T-0016', reviews: [review('ursula', false)], verdictTaskId: null, decision: { verdict: 'SHIP', reasoning: 'Fixed.', brief: [], dissent: '', convergence: '', basis: 'policy' }, revisionTaskId: null });
    Object.assign(c, { status: 'closed', outcome: 'shipped', deliveredTaskId: 'T-0016' });
    assert.equal(verdictLine(c), 'SHIP after 2 rounds: Fixed.');
    const report = councilReport(c, (id) => ({ name: nameOf(id), role: 'Council' }));
    assert.match(report, /^## The council: SHIP after 2 rounds: Fixed\.\n/);
    assert.match(report, /### Round 1 \(T-0010\)\n\n\*\*REVISE\*\* \(the council's rule\)\. Unsourced total\.\n_The Adjudicator said SHIP; the rule gives REVISE\._/);
    assert.match(report, /Revision brief:\n\n1\. Ursula: source the total\n\nWhat Barnaby changed: Named the W44 file as the source\./);
    assert.match(report, /#### Ursula, Council · would block · 2\/5\n\nursula's review/);
    assert.match(report, /#### Furlock, Council · wouldn't block · 4\/5/);
    assert.match(report, /### Round 2 \(T-0016\)\n\n\*\*SHIP\*\*/);
    Object.assign(c, { outcome: 'failed', note: 'Only 1 of 4 reviews came in.' });
    assert.equal(verdictLine(c), "couldn't finish: Only 1 of 4 reviews came in.");
  });
});

describe('Messages and ideas the council holds', () => {
  it('keeps a reviewing item out of the in-tray until it is released with its note', () => {
    const book = new ApprovalBook();
    const a = book.create({ kind: 'dd.event', bearId: 'barnaby', taskId: 'T-0001', title: 'Ask the requester', text: 'Which stores?', payload: {} }, NOW, 'reviewing');
    assert.equal(a.status, 'reviewing');
    assert.deepEqual(book.open(), [], 'not in the in-tray yet');
    assert.equal(book.approve(a.id, NOW), undefined, "can't be OK'd while the council has it");
    assert.equal(book.revise(a.id, { title: 'Ask the requester', text: 'Which stores, please?', payload: { message: 'Which stores, please?' } })?.text, 'Which stores, please?');
    const released = book.release(a.id, { caseId: 'C-0001', verdict: 'SHIP', summary: 'Clear and polite.', rounds: 2 });
    assert.deepEqual([released?.status, released?.council?.verdict], ['waiting', 'SHIP']);
    assert.equal(book.open().length, 1);
    assert.equal(book.revise(a.id, { title: 'x', text: 'x', payload: {} }), undefined, 'only while reviewing');
    assert.equal(book.release(a.id, null), undefined, 'released once');
    const parsed = ApprovalBook.parse(JSON.parse(JSON.stringify(book.toJSON())));
    assert.deepEqual(parsed.get(a.id)?.council, { caseId: 'C-0001', verdict: 'SHIP', summary: 'Clear and polite.', rounds: 2 });
  });
});

describe('Council tasks in the queue', () => {
  it('withdraws a stalled review, and only one that has not finished', () => {
    const q = new TaskQueue();
    q.create({ assignee: 'ursula', title: 'Review: October summary', body: 'b', createdBy: 'ruth', kind: 'review', refs: { council: 'C-0001' } }, NOW);
    q.start('T-0001', NOW);
    q.finish('T-0001', 'waiting', { note: 'Paused at the token limit.' }, NOW);
    const t = q.withdraw('T-0001', 'The council went ahead without this review.', NOW);
    assert.deepEqual([t?.status, t?.note], ['stopped', 'The council went ahead without this review.']);
    assert.equal(q.withdraw('T-0001', 'again', NOW), undefined);
    q.create({ assignee: 'furlock', title: 'Review', body: 'b', createdBy: 'ruth', kind: 'review' }, NOW);
    q.start('T-0002', NOW);
    assert.equal(q.withdraw('T-0002', 'x', NOW), undefined, 'a running review is left to finish');
    assert.equal(q.get('T-0001')?.refs?.council, 'C-0001');
  });

  it('puts read work back in the in-tray when the council has reviewed it', () => {
    const q = new TaskQueue();
    q.create({ assignee: 'barnaby', title: 'Summary', body: 'b', createdBy: 'you' }, NOW);
    q.start('T-0001', NOW);
    q.finish('T-0001', 'done', { result: 'r' }, NOW);
    q.markRead('T-0001', NOW);
    assert.equal(q.markUnread('T-0001')?.resultReadAt, null);
  });

  it('reads council refs, and a reply to council work carries only the email and ticket', () => {
    assert.deepEqual(parseRefs({ council: 'C-0012', mail: ['M-0001'] }), { council: 'C-0012', mail: ['M-0001'] });
    assert.equal(parseRefs({ council: 'nope' })?.council, undefined);
    const q = new TaskQueue();
    q.create({ assignee: 'barnaby', title: 'Revise: Summary', body: 'b', createdBy: 'ruth', deliverTo: 'you', refs: { council: 'C-0001', mail: ['M-0001'] } }, NOW);
    q.start('T-0001', NOW);
    const done = q.finish('T-0001', 'done', { result: 'r' }, NOW);
    assert.deepEqual(followUpTask(done, 'More detail.', 's').refs, { mail: ['M-0001'] }, 'a follow-up is new work, not part of the case');
  });
});

describe('Model lists', () => {
  const models = ['claude-opus-5.5', 'claude-sonnet-5.5', 'grok-4.6', 'claude-haiku-5.5'].map((id) => ({ id, family: id, name: id, vendor: 'copilot' }));

  it('takes the first model on offer from a list, and says when the first choice was missing', () => {
    assert.equal(chooseModel(models, 'grok-4.7, grok-4.6, claude-opus-5.5', 'claude-haiku-5.5').model?.id, 'grok-4.6');
    assert.equal(chooseModel(models, 'grok-4.7, grok-4.6', 'claude-haiku-5.5').note, 'Model "grok-4.7" isn\'t available; using grok-4.6.');
    assert.equal(chooseModel(models, 'claude-opus-5.5, claude-sonnet-5.5', '').note, null);
    assert.equal(chooseModel(models, 'gpt-6-astra, gemini-4-argon', 'claude-haiku-5.5').model?.id, 'claude-haiku-5.5', 'then the office default');
    assert.equal(firstChoice(' gpt-6-astra , claude-opus-5.5'), 'gpt-6-astra');
    assert.equal(firstChoice(''), '');
  });
});
