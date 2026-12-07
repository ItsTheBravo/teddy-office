import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { runTool, ToolEnv } from '../agent/tools';
import { taskLimits, WORKBOOK_JOB } from '../core/budget';
import { CouncilReview, lastWordFor, nextStep, policyVerdict, reviewBlocks, reviewBrief, subjectText } from '../core/council';
import { wantsWorkbook } from '../core/outputs';
import { buildToolSpecs } from '../core/prompt';
import { followUpTask, TaskQueue } from '../core/taskQueue';
import { DEFAULT_LIMITS, Task } from '../core/types';
import { deliverableGate } from '../office/officeTools';

// 12 Nov 2026, the owner: "if Jordan asks for an excel, I need to be able to see an excel, not just all these random
// markdown files". A request for a file owes a workbook; a bear that can't make it asks him; the council's first
// question is whether the work delivers what was asked.

const NOW = '2026-11-12T13:00:00.000Z';
const FILE = { path: 'C:\\o\\.teddy-office\\outputs\\T-0001\\Vendor - Stores - 12 Nov 2026.xlsx', name: 'Vendor - Stores - 12 Nov 2026.xlsx', client: 'Vendor', sheets: [{ name: 'Stores', rows: 24 }], at: NOW };

describe('What a request owes', () => {
  it('reads a request for a file from its words, and not a question about a number', () => {
    for (const text of ['P11 Excel report vs KPI, same as P9', 'Send the store list for the 24 stores', 'Can you put it in a spreadsheet?', 'a list of the stores that dropped out', 'the workbook for Mark', 'in the same format as last month']) {
      assert.equal(wantsWorkbook(text), true, text);
    }
    for (const text of ['Why did the BANNERB universe go from 424 to 400?', 'Review this DAX measure', 'Reply to Hana about the meeting', 'Excellent news']) {
      assert.equal(wantsWorkbook(text), false, text);
    }
  });

  it('keeps it on the task, repairs a bad one by hand, and carries it to a follow-up', () => {
    const q = new TaskQueue();
    const t = q.create({ assignee: 'barnaby', title: 'Store list for Dale', body: '', createdBy: 'pito', deliverTo: 'you', deliver: 'workbook' }, NOW);
    assert.equal(t.deliver, 'workbook');
    assert.equal(q.create({ assignee: 'barnaby', title: 'A question', body: '' }, NOW).deliver, undefined);
    const parsed = TaskQueue.parse([{ ...t, deliver: 'pdf' }], NOW);
    assert.equal(parsed.repaired, true);
    assert.equal(parsed.queue.get(t.id)?.deliver, null);
    q.start(t.id, NOW);
    q.finish(t.id, 'done', { result: '**I need you:** where is the Sept report?', needs: 'Where is the Sept report?' }, NOW);
    const asked = q.get(t.id) as Task;
    assert.equal(asked.needs, 'Where is the Sept report?');
    const follow = followUpTask(asked, 'It is in Documents\\Client\\XGS.', '12 Nov 13:05');
    assert.equal(follow.deliver, 'workbook', 'the answer to his question still owes the workbook');
    assert.match(follow.body ?? '', /^the owner replied \(12 Nov 13:05\): It is in Documents\\Client\\XGS\.[\s\S]*\*\*I need you:\*\* where is the Sept report\?/);
  });

  it('a task that delivers after all no longer has a question', () => {
    const q = new TaskQueue();
    const t = q.create({ assignee: 'barnaby', title: 'x', body: '' }, NOW);
    q.start(t.id, NOW);
    q.finish(t.id, 'done', { result: 'asked', needs: 'Which period?' }, NOW);
    assert.throws(() => q.requeue(t.id, NOW), /only interrupted, stopped, failed or waiting tasks can be retried/, 'his answer is a follow-up, not a retry');
    const parsed = TaskQueue.parse([{ ...q.get(t.id), status: 'in_progress' }], NOW).queue;
    parsed.finish(t.id, 'done', { result: 'Here it is.' }, NOW);
    assert.equal(parsed.get(t.id)?.needs, null);
  });

  it('gives a workbook job more room: 16 steps and 300k tokens, never less than the normal allowance', () => {
    const settings = {
      limits: DEFAULT_LIMITS,
      emailTaskTokens: 100_000,
      mail: { maxStepsPerRound: 12, maxTokensPerRound: 60_000 },
      research: { maxStepsPerRound: 6, maxTokensPerRound: 30_000 },
      council: { maxStepsPerReview: 6, maxTokensPerReview: 80_000 },
    };
    const job = taskLimits({ deliver: 'workbook', refs: { mail: ['M-0097'] } }, settings);
    assert.deepEqual([job.maxSteps, job.maxTaskTokens], [WORKBOOK_JOB.steps, WORKBOOK_JOB.tokens]);
    const big = taskLimits({ deliver: 'workbook' }, { ...settings, limits: { ...DEFAULT_LIMITS, maxSteps: 30, maxTaskTokens: 500_000 } });
    assert.deepEqual([big.maxSteps, big.maxTaskTokens], [30, 500_000]);
    assert.equal(taskLimits({ kind: 'review', deliver: 'workbook' }, settings).maxSteps, 6, "a review of it keeps the council's allowance");
  });

  it('the hand-off tool says what to hand back', () => {
    const [handoff] = buildToolSpecs([{ name: 'Barnaby', role: 'Data analyst' }], { handoffEmail: 'required' }).filter((t) => t.name === 'handoff');
    const prop = handoff.inputSchema.properties.deliverable as { enum: string[] };
    assert.deepEqual(prop.enum, ['workbook', 'answer']);
    assert.equal(handoff.inputSchema.required?.includes('deliverable'), false);
  });
});

describe("A workbook request can't finish without one", () => {
  const host = (tasks: Task[]) => ({ host: { store: { tasks: { get: (id: string) => tasks.find((t) => t.id === id) } } } }) as never;
  const make = (over: Partial<Task> = {}): Task => ({ ...new TaskQueue().create({ assignee: 'barnaby', title: 'Store list', body: '', deliver: 'workbook' }, NOW), ...over });

  it('turns complete_task down until there is a file, pointing at ask_john_paul', () => {
    const t = make();
    const gate = deliverableGate(host([t]), t, true);
    for (let i = 0; i < 4; i++) {
      assert.match(gate() ?? '', /^Not finished: this request needs an Excel workbook[\s\S]*make_workbook[\s\S]*ask_john_paul/);
    }
    t.files = [FILE];
    assert.equal(gate(), null);
  });

  it("a council revision keeps the last version's workbook, and without ask_john_paul goes back to the council after two tries", () => {
    const before = make({ id: 'T-0001', files: [FILE] });
    const revision = make({ id: 'T-0002', parentId: 'T-0001', refs: { council: 'C-0001' } });
    assert.equal(deliverableGate(host([before, revision]), revision, false)(), null);
    const lone = make({ id: 'T-0003', parentId: 'T-0009', refs: { council: 'C-0002' } });
    const gate = deliverableGate(host([lone]), lone, false);
    assert.match(gate() ?? '', /If you truly can't, say exactly what's missing/);
    assert.notEqual(gate(), null);
    assert.equal(gate(), null, 'the third try goes to the council, which judges it');
  });
});

describe("The council's first question: does it deliver?", () => {
  const review = (bearId: string, flags: CouncilReview['flags']): CouncilReview => ({ bearId, taskId: `T-${bearId}`, status: 'done', flags, text: '' });
  const plain = { score: 4, wouldBlock: false, irreducible: false, issues: [], changes: [] };

  it("counts work that doesn't deliver as a block, however much the reviewer liked it (C-0028: SHIP on 'unconfirmed')", () => {
    assert.equal(reviewBlocks({ ...plain, delivered: false }), true);
    assert.equal(reviewBlocks({ ...plain, delivered: true }), false);
    assert.equal(reviewBlocks(null), false);
    const reviews = [review('a', { ...plain, delivered: false }), review('b', plain), review('c', plain)];
    assert.deepEqual(policyVerdict(reviews), { verdict: 'REVISE', blocks: 1, irreducible: 0, counted: 3 });
    assert.equal(policyVerdict([review('a', plain), review('b', { ...plain, delivered: true })]).verdict, 'SHIP');
  });

  it("sends work that doesn't deliver back to be done, even when a reviewer calls it irreducible (C-0033: HOLD on Dale's write-up), until the last round", () => {
    const decision = { verdict: 'HOLD' as const, reasoning: 'Nothing was delivered.', brief: ['Make the store list'], dissent: '', convergence: '', basis: 'policy' as const };
    const undelivered = [review('a', { ...plain, wouldBlock: true, irreducible: true, delivered: false }), review('b', { ...plain, wouldBlock: true, delivered: false })];
    assert.deepEqual(nextStep(decision, undelivered, 1, 2, 'revise'), { kind: 'revise' });
    assert.deepEqual(nextStep(decision, undelivered, 1, 2, 'inTray'), { kind: 'revise' }, 'even when the owner wants every HOLD himself: undelivered work is redone first');
    assert.deepEqual(nextStep(decision, undelivered, 2, 2, 'revise'), { kind: 'close', outcome: 'held' }, 'the last round comes to him');
    const delivered = [review('a', { ...plain, wouldBlock: true, irreducible: true, delivered: true })];
    assert.deepEqual(nextStep(decision, delivered, 1, 2, 'revise'), { kind: 'close', outcome: 'held' }, 'a delivered piece with something unfixable still comes to him');
  });

  it('asks it first in every review of work, with what the requester needs back and the files it delivers', () => {
    const subject = {
      kind: 'work' as const,
      label: 'T-0337 from Barnaby',
      context: 'What was asked: Why the BANNERB universe went from 424 to 400',
      content: "I can't name the 24 stores.",
      owes: 'an Excel workbook (a file they can open), not a description',
      files: null,
    };
    const text = subjectText(subject);
    assert.match(text, /What the requester needs back: an Excel workbook \(a file they can open\), not a description\./);
    assert.match(text, /### The files it delivers\n\nNone: no file came with it\.$/);
    const brief = reviewBrief({ roleName: 'Skeptic', round: 1, maxRounds: 2, subject });
    assert.match(brief, /## First: does it deliver\?\n\nBefore anything else[^\n]*They need an Excel workbook[^\n]*"unconfirmed", "I can't", "I don't know why"[^\n]*set delivered to false\. That blocks it however honest or well written it is\./);
    assert.match(brief, /Call submit_review once: whether it delivers what was asked \(delivered\), your score/);
    assert.match(brief, /don't go looking through the office's own files \(\.teddy-office\)/);
    const withFile = subjectText({ ...subject, files: '📎 Vendor - Stores.xlsx (for Vendor): "Stores", 24 rows' });
    assert.match(withFile, /### The files it delivers\n\n📎 Vendor - Stores\.xlsx \(for Vendor\): "Stores", 24 rows$/);
    const message = reviewBrief({ roleName: 'Skeptic', round: 1, maxRounds: 2, subject: { kind: 'message', label: 'A-0001', context: '', content: 'Hi' } });
    assert.doesNotMatch(message, /does it deliver|delivered/);
    assert.doesNotMatch(subjectText({ kind: 'message', label: 'A-0001', context: '', content: 'Hi' }), /files it delivers/);
  });
});

describe('The last word', () => {
  it('lets a reviewer file its review, the Adjudicator her verdict and a checker its check at the limit; nobody else', () => {
    assert.deepEqual(lastWordFor({ kind: 'review', createdBy: 'ruth' }, { id: 'ursula' })?.tools, ['submit_review', 'complete_task']);
    assert.deepEqual(lastWordFor({ kind: 'review', createdBy: 'ruth' }, { id: 'ruth' })?.tools, ['give_verdict', 'complete_task']);
    assert.deepEqual(lastWordFor({ kind: 'check', createdBy: 'ruth' }, { id: 'ursula' })?.tools, ['complete_task']);
    assert.match(lastWordFor({ kind: 'review', createdBy: 'ruth' }, { id: 'ursula' })?.message ?? '', /Don't read anything more: call submit_review now/);
    for (const kind of [null, 'ticket', 'mail', 'research', 'bau'] as const) {
      assert.equal(lastWordFor({ kind, createdBy: 'you' }, { id: 'barnaby' }), null, String(kind));
    }
  });
});

describe('Work someone is waiting for goes first', () => {
  it("puts tasks from an email or a ticket (and the council's reviews of them) ahead of the office's own work, oldest first within each", () => {
    const q = new TaskQueue();
    const idea = q.create({ assignee: 'furlock', title: 'Review: Try: a DAX benchmark', body: '', kind: 'review', refs: { council: 'C-0030' } }, '2026-11-12T12:00:00.000Z');
    const dale = q.create({ assignee: 'furlock', title: 'Review: Dale store list', body: '', kind: 'review', refs: { council: 'C-0033', mail: ['M-0097'] } }, '2026-11-12T13:33:00.000Z');
    const ticket = q.create({ assignee: 'furlock', title: 'A ticket', body: '', kind: 'ticket', refs: { ticket: 'DD-0042' } }, '2026-11-12T13:00:00.000Z');
    const later = q.create({ assignee: 'furlock', title: 'Review: Try: another idea', body: '', kind: 'review', refs: { council: 'C-0034' } }, '2026-11-12T12:30:00.000Z');
    assert.deepEqual(q.queuedFor('furlock').map((t) => t.id), [ticket.id, dale.id, idea.id, later.id]);
    assert.equal(q.nextQueuedFor('furlock')?.id, ticket.id);
  });
});

describe("Council work can't read the office's own files", () => {
  let base = '';
  let ws = '';
  const env = (hideOffice: boolean): ToolEnv => ({
    roots: [{ name: 'ws', fsPath: ws }],
    findFiles: async () => ['.teddy-office/bears/barnaby/log.jsonl', '.teddy-office\\work\\T-0365\\roi.csv', 'docs/brief.md'],
    readNotes: async () => '',
    writeNotes: async () => undefined,
    handoff: async () => 'Created T-0002',
    postToBoard: async () => 'Posted.',
    stamp: () => '2026-11-12 13:45',
    hideOffice,
  });

  before(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'teddy-hide-'));
    ws = path.join(base, 'ws');
    await fs.mkdir(path.join(ws, '.teddy-office', 'bears', 'barnaby'), { recursive: true });
    await fs.mkdir(path.join(ws, 'docs'), { recursive: true });
    await fs.writeFile(path.join(ws, '.teddy-office', 'bears', 'barnaby', 'log.jsonl'), '{"text":"a long log"}\n');
    await fs.writeFile(path.join(ws, 'docs', 'brief.md'), 'The brief.\n');
  });
  after(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  it('refuses reads and listings inside .teddy-office for a review, and leaves other work alone', async () => {
    const refused = await runTool('read_file', { path: '.teddy-office/bears/barnaby/log.jsonl' }, env(true));
    assert.equal(refused.isError, true);
    assert.match(refused.text, /The office's own files \(\.teddy-office\) are out of reach in council work/);
    assert.equal((await runTool('read_file', { path: path.join(ws, '.teddy-office', 'bears', 'barnaby', 'log.jsonl') }, env(true))).isError, true, 'by its full path too');
    assert.equal((await runTool('list_files', { glob: '.teddy-office/**' }, env(true))).isError, true);
    const listed = await runTool('list_files', { glob: '**/*' }, env(true));
    assert.match(listed.text, /^1 file\(s\) match "\*\*\/\*":\ndocs\/brief\.md$/);
    assert.match((await runTool('read_file', { path: 'docs/brief.md' }, env(true))).text, /The brief\./);
    assert.match((await runTool('read_file', { path: '.teddy-office/bears/barnaby/log.jsonl' }, env(false))).text, /a long log/, 'other work can still read it');
  });
});
