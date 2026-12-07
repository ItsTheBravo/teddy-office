import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApprovalBook } from '../core/approvals';
import { bearForTicket, parseSnapshot, shareKey, Ticket, ticketBrief, toShare } from '../core/dataDesk';
import { addFetched, digest, emailForModel, emptyMailIndex, FetchedMail, fetchFrom, knownSince, markSorted, parseMailIndex, pruneMail, recordAction } from '../core/mail';
import { defaultPersona, retiredPersonas, upgradedPersona } from '../core/personas';
import { DayPlan, newWorkStatus, notesSince, planDue, planItems } from '../core/plan';
import { roleInSentence } from '../core/prompt';
import { parseRefs, TaskQueue } from '../core/taskQueue';
import { resultIsYours, Task } from '../core/types';
import { localDate } from '../core/util';

const T0 = '2026-11-05T09:00:00.000Z';
const T1 = '2026-11-05T09:05:00.000Z';
const HOURS = { days: [1, 2, 3, 4, 5], start: 540, end: 1020 };
/** Thursday 5 November 2026, local time. */
const at = (h: number, m = 0) => new Date(2026, 10, 5, h, m);

function fetched(entryId: string, receivedAt: string, extra: Partial<FetchedMail> = {}): FetchedMail {
  return {
    entryId,
    storeId: 'store',
    conversationId: null,
    receivedAt,
    from: { name: 'Ada Brook', address: 'ada@example.com' },
    to: [{ name: 'the owner', address: 'owner@example.com' }],
    cc: [],
    subject: `Subject ${entryId}`,
    body: 'Could you send the store list by Friday?',
    history: '',
    importance: 'normal',
    unread: true,
    flagged: false,
    categories: '',
    meeting: false,
    attachments: [],
    ...extra,
  };
}

describe('TaskQueue: work that waits for your OK', () => {
  it('creates proposed tasks with refs and a kind, and approves only proposed ones', () => {
    const q = new TaskQueue();
    const a = q.create({ assignee: 'barnaby', title: 'From email', status: 'proposed', refs: { mail: ['M-0001', 'M-0001', 'bad'] } }, T0);
    const b = q.create({ assignee: 'pito', title: 'Sort the post', kind: 'mail', refs: { mail: ['M-0002'] } }, T0);
    assert.deepEqual([a.status, a.refs, b.status, b.kind], ['proposed', { mail: ['M-0001'] }, 'queued', 'mail']);
    assert.equal(q.nextQueuedFor('barnaby'), undefined, 'proposed tasks are not picked up');
    assert.deepEqual(q.proposed().map((t) => t.id), [a.id]);
    assert.deepEqual(q.approve([a.id, b.id, 'T-9999'], T1).map((t) => t.id), [a.id]);
    assert.equal(q.nextQueuedFor('barnaby')?.id, a.id);
  });

  it('drops a proposal (kept, marked stopped) and keeps proposals out of "recent"', () => {
    const q = new TaskQueue();
    const a = q.create({ assignee: 'barnaby', title: 'Maybe', status: 'proposed' }, T0);
    assert.deepEqual(q.recentFor('barnaby', 5), []);
    assert.equal(q.cancel(a.id, 'Left out of the plan by you.', T1).status, 'stopped');
  });

  it('adds mail to a waiting post round, but not one that has started', () => {
    const q = new TaskQueue();
    const round = q.create({ assignee: 'pito', title: 'Sort the post: 1 new email', kind: 'mail', refs: { mail: ['M-0001'] } }, T0);
    const grown = q.addMailRefs(round.id, ['M-0002'], 'Sort the post: 2 new emails', 'digest', T1);
    assert.deepEqual([grown.refs, grown.title], [{ mail: ['M-0001', 'M-0002'] }, 'Sort the post: 2 new emails']);
    q.start(round.id, T1);
    assert.throws(() => q.addMailRefs(round.id, ['M-0003'], 't', 'b', T1), /already started/);
  });

  it('repairs kind and refs edited by hand', () => {
    const { queue, repaired } = TaskQueue.parse(
      [
        { id: 'T-0001', assignee: 'barnaby', title: 'a', kind: 'mail', refs: { mail: ['M-0007'], ticket: 'DD-0042' }, deliverTo: 'you' },
        { id: 'T-0002', assignee: 'barnaby', title: 'b', kind: 'nonsense', refs: { mail: 'M-1' }, deliverTo: 'Kai' },
        { id: 'T-0003', assignee: 'barnaby', title: 'c', status: 'proposed' },
      ],
      T0,
    );
    const [a, b, c] = queue.all();
    assert.deepEqual([a.kind, a.refs, a.deliverTo], ['mail', { mail: ['M-0007'], ticket: 'DD-0042' }, 'you']);
    assert.deepEqual([b.kind, b.refs, b.deliverTo, c.status], [null, null, null, 'proposed']);
    assert.equal(repaired, true);
    assert.equal(parseRefs({ ticket: 'not a ticket' }), null);
  });

  it("sends results to your in-tray for your tasks and for work Pito found for you", () => {
    const q = new TaskQueue();
    const yours = q.create({ assignee: 'barnaby', title: 'Yours' }, T0);
    const fromEmail = q.create({ assignee: 'barnaby', title: 'From email', createdBy: 'pito', deliverTo: 'you' }, T0);
    const forBeatrix = q.create({ assignee: 'barnaby', title: 'For Beatrix', createdBy: 'beatrix' }, T0);
    assert.deepEqual([yours, fromEmail, forBeatrix].map(resultIsYours), [true, true, false]);
  });
});

describe('Mail index', () => {
  it('numbers new emails, skips ones it has, and tracks the newest time and today\'s count', () => {
    const first = addFetched(emptyMailIndex(), [fetched('e1', '2026-11-05T08:00:00Z'), fetched('e2', '2026-11-05T08:30:00Z')], '2026-11-05');
    assert.deepEqual(first.added.map((m) => m.id), ['M-0001', 'M-0002']);
    const again = addFetched(first.index, [fetched('e2', '2026-11-05T08:30:00Z'), fetched('e3', '2026-11-05T09:00:00Z')], '2026-11-05');
    assert.deepEqual(again.added.map((m) => m.id), ['M-0003']);
    assert.equal(again.index.lastReceivedAt, '2026-11-05T09:00:00Z');
    assert.deepEqual(again.index.today, { date: '2026-11-05', count: 3 });
    assert.equal(addFetched(again.index, [], '2026-11-06').index.today.count, 0, 'a new day starts the count again');
    const now = new Date('2026-11-05T10:00:00Z');
    assert.equal(fetchFrom(again.index, now), '2026-11-04T10:00:00.000Z', 'always a day back, so mail that syncs late still comes in');
    assert.equal(fetchFrom(again.index, new Date('2026-11-09T10:00:00Z')), '2026-11-05T08:30:00.000Z', 'after days away: from the newest seen');
    assert.equal(fetchFrom(emptyMailIndex(), now), null, 'the first check looks back by hours instead');
    assert.deepEqual(knownSince(again.index, fetchFrom(again.index, now)), ['e1', 'e2', 'e3'], 'everything in the window is skipped');
    assert.deepEqual(knownSince(again.index, '2026-11-05T09:30:00Z'), ['e2', 'e3'], 'an hour of margin');
    assert.equal(parseMailIndex(JSON.parse(JSON.stringify(again.index))).nextNumber, 4);
  });

  it('records what Pito did, follows moved emails, marks rounds sorted and forgets old mail', () => {
    let { index } = addFetched(emptyMailIndex(), [fetched('e1', '2026-10-01T08:00:00Z'), fetched('e2', '2026-11-05T08:00:00Z')], '2026-11-05');
    index = recordAction(index, 'M-0002', 'filed in Inbox/Clients', { entryId: 'e2-moved', storeId: 'store' });
    index = markSorted(index, ['M-0002']);
    const m2 = index.messages[1];
    assert.deepEqual([m2.entryId, m2.status, m2.actions], ['e2-moved', 'sorted', ['filed in Inbox/Clients']]);
    const pruned = pruneMail(index, 14, new Date('2026-11-05T12:00:00Z'));
    assert.deepEqual(pruned.removed, ['M-0001']);
    assert.deepEqual(pruned.index.messages.map((m) => m.id), ['M-0002']);
  });

  it('gives the model a short digest first and the whole email on request', () => {
    const { added } = addFetched(
      emptyMailIndex(),
      [
        fetched('e1', '2026-11-05T08:00:00Z', {
          importance: 'high',
          body: 'x'.repeat(400),
          history: 'Earlier: the first ask.',
          attachments: [{ name: 'stores.xlsx', size: 900, kind: 'excel', text: 'Store\tCases\nBanneri\t42', note: null }],
        }),
      ],
      '2026-11-05',
    );
    const m = added[0];
    const d = digest(m);
    assert.match(d, /^M-0001 · .* · high importance\nFrom: Ada Brook <ada@example.com>\nSubject: Subject e1\nAttachments:\n {2}1\. stores\.xlsx \(excel\): Store Cases Banneri 42\nText: x{400}$/, 'the whole of a short email, and a preview of each attachment');
    const long = digest({ ...m, body: 'y'.repeat(4000) });
    assert.match(long, /\nText: y+… \[cut short: read_email for the rest\]$/);
    assert.ok(long.length < 2000, 'a long email is cut down');
    const whole = emailForModel(m, { maxChars: 5000 });
    assert.match(whole, /The earlier thread \(23 characters\) is left out/);
    assert.match(whole, /1\. stores\.xlsx \(excel\): Store Cases Banneri 42/);
    assert.match(emailForModel(m, { includeThread: true, maxChars: 5000 }), /--- Earlier in the thread ---\nEarlier: the first ask\./);
    assert.match(emailForModel(m, { attachment: 1, maxChars: 5000 }), /Attachment 1: stores\.xlsx\n\nStore\tCases\nBanneri\t42$/);
    assert.match(emailForModel(m, { attachment: 2, maxChars: 5000 }), /^Error: M-0001 has 1 attachment/);
  });
});

describe('Approvals (your in-tray decisions)', () => {
  it('waits, then is sent once on your OK; a notice is only "seen"', () => {
    const book = new ApprovalBook();
    const a = book.create({ kind: 'dd.event', bearId: 'barnaby', taskId: 'T-0001', title: 'Ask the requester on DD-0042', text: 'Which stores?', payload: {} }, T0);
    const n = book.create({ kind: 'mail.draft', bearId: 'pito', taskId: null, title: 'Draft saved', text: 'Hi', payload: {} }, T0);
    assert.deepEqual([a.id, n.id, a.status], ['A-0001', 'A-0002', 'waiting']);
    assert.equal(book.approve(n.id, T1), undefined, 'notices are never "sent"');
    assert.equal(book.approve(a.id, T1)?.status, 'sending');
    assert.equal(book.approve(a.id, T1), undefined, 'not twice');
    book.finish(a.id, { ok: false, error: 'The Data Desk didn\'t answer' });
    assert.equal(book.get(a.id)?.status, 'failed');
    assert.equal(book.approve(a.id, T1)?.status, 'sending', 'a failed one can be tried again');
    book.finish(a.id, { ok: true, result: 'Written' });
    assert.equal(book.dismiss(n.id, T1)?.status, 'done');
    assert.deepEqual(book.open(), []);
  });

  it('treats anything left "sending" when VS Code closed as failed, with a warning', () => {
    const book = ApprovalBook.parse([{ id: 'A-0003', kind: 'dd.event', status: 'sending', title: 't', text: '', payload: {} }, { id: 'nope' }, { id: 'A-0004', kind: 'bad' }]);
    assert.equal(book.all().length, 1);
    assert.equal(book.get('A-0003')?.status, 'failed');
    assert.match(book.get('A-0003')?.error ?? '', /closed while this was being sent/);
  });
});

describe('The morning plan', () => {
  const plan = (status: 'waiting' | 'ok', date = localDate(at(10))): DayPlan => ({ version: 1, date, status, createdAt: T0, okAt: null, since: null });

  it('is due inside your working hours, once a day', () => {
    assert.equal(planDue(at(8, 59), HOURS, null), false);
    assert.equal(planDue(at(9), HOURS, null), true);
    assert.equal(planDue(at(15), HOURS, plan('waiting')), false, 'already made today');
    assert.equal(planDue(at(9), HOURS, plan('ok', '2026-11-04')), true, "yesterday's doesn't count");
    assert.equal(planDue(at(17, 30), HOURS, null), false, 'not in the evening: it waits for the next morning');
    assert.equal(planDue(new Date(2026, 10, 7, 10), HOURS, null), false, 'Saturday');
  });

  it("lets new work go straight ahead only in your hours, once today's plan is OK'd, if you chose that", () => {
    assert.equal(newWorkStatus(at(10), HOURS, plan('ok'), 'afterMorningOk'), 'queued');
    assert.equal(newWorkStatus(at(10), HOURS, plan('waiting'), 'afterMorningOk'), 'proposed');
    assert.equal(newWorkStatus(at(10), HOURS, plan('ok'), 'ask'), 'proposed');
    assert.equal(newWorkStatus(at(18), HOURS, plan('ok'), 'afterMorningOk'), 'proposed', 'after hours');
    assert.equal(newWorkStatus(at(10), HOURS, plan('ok', '2026-11-04'), 'afterMorningOk'), 'proposed', "yesterday's OK");
    assert.equal(newWorkStatus(at(10), HOURS, null, 'afterMorningOk'), 'proposed');
    for (const when of [at(10), at(18)]) {
      assert.equal(newWorkStatus(when, HOURS, null, 'goAhead'), 'queued', 'goAhead: straight away, with or without a plan, in or out of hours');
    }
  });

  it('lists proposals, carry-over and your own queued tasks, but not post rounds or other bears', () => {
    const q = new TaskQueue();
    q.create({ assignee: 'barnaby', title: 'From email', status: 'proposed', refs: { mail: ['M-0001'] } }, T0);
    q.create({ assignee: 'beatrix', title: 'Ticket', status: 'proposed', kind: 'ticket', refs: { ticket: 'DD-0042' } }, T0);
    q.create({ assignee: 'mortimer', title: 'Yours' }, T0);
    q.create({ assignee: 'pito', title: 'Sort the post', kind: 'mail', status: 'proposed' }, T0);
    q.create({ assignee: 'gone', title: 'Not on the roster', status: 'proposed' }, T0);
    q.create({ assignee: 'barnaby', title: 'Handed on', createdBy: 'beatrix' }, T0);
    const items = planItems(q.all() as Task[], new Set(['barnaby', 'beatrix', 'mortimer', 'pito']));
    assert.deepEqual(items.map((i) => [i.title, i.source, i.status]), [
      ['From email', 'email', 'proposed'],
      ['Ticket', 'datadesk', 'proposed'],
      ['Yours', 'you', 'queued'],
    ]);
  });

  it("shows the briefing notes since the last plan", () => {
    const notes = [{ ts: '2026-11-04T08:00:00.000Z', text: 'old', emailId: null }, { ts: '2026-11-05T07:00:00.000Z', text: 'new', emailId: 'M-0001' }];
    assert.deepEqual(notesSince(notes, '2026-11-04T09:00:00.000Z', at(10)).map((n) => n.text), ['new']);
  });
});

describe('Data Desk tickets', () => {
  const ticket = (id: string, status: string, requestType: string, reopenCount = 0): Ticket =>
    ({ ...parseSnapshot({ tickets: [{ ticketId: id }] }).tickets[0], status, requestType, reopenCount, title: `Title ${id}` });
  const roster = [
    { id: 'pito', role: 'PA: sorts requests and passes them on', home: 'pa' as const },
    { id: 'barnaby', role: 'Data analyst: Power BI/DAX and Power Query helper', home: 'desk' as const },
    { id: 'beatrix', role: 'Presentation builder', home: 'desk' as const },
    { id: 'mortimer', role: 'Code reviewer', home: 'desk' as const },
  ];

  it('shares out tickets with work to do, once each, and again if reopened', () => {
    const snapshot = parseSnapshot({ tickets: [], shared: ['DD-0001#0'] });
    snapshot.tickets = [ticket('DD-0001', 'In progress', ''), ticket('DD-0002', 'New', ''), ticket('DD-0003', 'Waiting on requester', ''), ticket('DD-0001', 'In progress', '', 1)];
    assert.deepEqual(toShare(snapshot).map(shareKey), ['DD-0002#0', 'DD-0001#1']);
  });

  it('gives each request type to the bear whose role fits, and the rest to the PA', () => {
    const who = (type: string) => bearForTicket(ticket('DD-0001', 'New', type), roster);
    assert.equal(who("Something's broken or wrong"), 'barnaby');
    assert.equal(who('Deck or Excel support'), 'beatrix');
    assert.equal(who('Data source or pipeline'), 'mortimer');
    assert.equal(who('Access to a dashboard, report or folder'), 'pito');
    assert.equal(who('Something nobody listed'), 'pito');
    assert.equal(bearForTicket(ticket('DD-0001', 'New', 'Deck or Excel support'), roster.slice(0, 2)), 'pito', 'nobody fits: the PA');
  });

  it('tells the bear it is in TEST mode and how to reach the requester', () => {
    const brief = ticketBrief({ ...ticket('DD-0042', 'New', 'Data pull or analysis'), details: 'Store list please', neededByChoice: 'this_week' }, 'test', true);
    assert.match(brief, /^Data Desk ticket DD-0042 \(TEST mode: anything sent goes only to the owner\)\./);
    assert.match(brief, /Needed by: this week/);
    assert.match(brief, /propose_ticket_action/);
  });

  it("tells the bear the requester doesn't see tickets yet when requester messages are off", () => {
    const brief = ticketBrief({ ...ticket('DD-0042', 'New', 'Data pull or analysis'), details: 'Store list please', neededByChoice: 'this_week' }, 'test');
    assert.match(brief, /The requester doesn't see Data Desk tickets yet, so don't write to them/);
    assert.doesNotMatch(brief, /propose_ticket_action/);
  });
});

describe("Pito's persona", () => {
  it('reads roles naturally in the briefing, keeping capitals that matter', () => {
    assert.equal(roleInSentence('Data analyst: Power BI/DAX and Power Query helper'), 'data analyst: Power BI/DAX and Power Query helper');
    assert.equal(roleInSentence('PA: sorts requests and passes them on'), 'PA: sorts requests and passes them on');
    assert.equal(roleInSentence('Council: the Skeptic'), 'council: the Skeptic');
  });

  it('upgrades an unedited earlier default and leaves edited ones alone', () => {
    const old = `# Pito: PA\r\n\r\nYou are Pito, the owner's PA: organised, cheerful and quick. You keep work moving: you sort incoming requests, work out what each one needs, and pass it to the right bear with everything they need to know.\r\n\r\n## How you work\r\n- Read the request and any files it mentions. Work out what's being asked, by when, and for whom.\r\n- If it belongs to another bear's role, hand it off with a clear title and brief. If it's small, deal with it yourself.\r\n- Keep your result short: what came in, what you did with it, and anything the owner needs to decide.\r\n- Reading the owner's email and the Data Desk comes in a later version of the office. For now you work only from the tasks you're given and the workspace files.\r\n\r\n## Working with the others\r\n- Barnaby: Power BI, DAX, Power Query and numbers. Beatrix: slides and decks. Mortimer: code reviews. Beartholemew: research and new ideas.\r\n- Work that will go to another person can go to the council for a review first.\r\n`;
    const next = upgradedPersona('pito', old);
    assert.match(next ?? '', /## Sorting the post/);
    assert.equal(upgradedPersona('pito', old + '\n- My own rule.'), null);
    assert.equal(upgradedPersona('pito', next ?? ''), null, 'already the latest');
    assert.equal(upgradedPersona('barnaby', old), null);
  });

  it("gives Barnaby the data work: models, queries and workbooks, never 'the data isn't there' before he has looked; his first persona upgrades", () => {
    const latest = defaultPersona({ id: 'barnaby', name: 'Barnaby', role: 'Data analyst' });
    assert.match(latest, /## Data requests\nWhen someone asks for data[^\n]*do the work; don't describe it\./);
    assert.match(latest, /1\. Find the model: list_models[^\n]*describe_model/);
    assert.match(latest, /2\. Query it with query_model/);
    assert.match(latest, /3\. Make the deliverable with make_workbook/);
    assert.match(latest, /never say the data isn't there before you've looked in the models/);
    // 12 Nov 2026, afternoon: the file is the deliverable, and what he can't get he asks the owner for.
    assert.match(latest, /The file is the deliverable: a request for a workbook can't finish without one\./);
    assert.match(latest, /5\. If you can't get what it needs[^\n]*ask him with ask_john_paul[^\n]*Never finish a data request with a write-up of why you couldn't do it\./);
    // 12 Nov 2026, 14:45: a question about how a report works starts from its SOP.
    assert.match(latest, /A question about how one of the owner's reports works[^\n]*read the report's SOP first[^\n]*SOP_Library\\catalog\.csv/);
    const [first, second, third] = retiredPersonas('barnaby');
    assert.match(first, /You can't edit project files/);
    assert.doesNotMatch(first, /query_model/);
    assert.match(second, /3\. Make the deliverable with make_workbook/);
    assert.doesNotMatch(second, /ask_john_paul/);
    assert.match(third, /5\. If you can't get what it needs[^\n]*ask_john_paul/);
    assert.doesNotMatch(third, /SOP_Library/);
    assert.equal(upgradedPersona('barnaby', first.replace(/\n/g, '\r\n')), latest);
    assert.equal(upgradedPersona('barnaby', second), latest);
    assert.equal(upgradedPersona('barnaby', third), latest);
    assert.equal(upgradedPersona('barnaby', `${first}\n- My own rule.`), null, 'an edited persona is left alone');
  });

  it("hands out the work in the post, puts the owner's own actions on his Planner, and replaces every earlier set of rules", () => {
    const latest = defaultPersona({ id: 'pito', name: 'Pito', role: 'PA' });
    assert.match(latest, /Your job is to get the work in it moving: hand it out to the bears/);
    assert.match(latest, /take the first of these that fits:\n1\. \*\*Noise\*\*/);
    assert.match(latest, /4\. \*\*Work the bears can do or start\*\*/);
    assert.match(latest, /Say exactly what to deliver/);
    assert.match(latest, /Barnaby can also query the owner's published Power BI models and make Excel workbooks, so a data pull or a report someone asks for goes to him/);
    assert.match(latest, /They can't open links or SharePoint sites, join meetings, or contact anyone/);
    assert.match(latest, /Mortimer: reviews code only/);
    assert.match(latest, /do it all in one step if you can/);
    assert.match(latest, /Never invent facts/);
    assert.match(latest, /5\. \*\*Only the owner can deal with it\*\*[^\n]*add it to his Planner with add_to_planner/);
    assert.match(latest, /Planner is for the owner's own actions only/);
    assert.match(latest, /never hand work to a council bear/);
    // 12 Nov 2026: check Sent Items first, start data requests now and log them too, and ask before drafting.
    assert.match(latest, /First, read "Since it arrived" under each email/);
    assert.match(latest, /it's handled: create no task, ticket, Planner task or reply question for it/);
    assert.match(latest, /3\. \*\*A request for the data team\*\*[^\n]*hand it to the right bear with the email id[^\n]*so the work starts now; and log it on the Data Desk with propose_data_desk_ticket, with the client's code/);
    assert.match(latest, /never write a reply draft on your own in a post round[^\n]*propose_reply/);
    assert.match(latest, /never for a question a bear can answer/);
    // 12 Nov 2026, later: every email goes into one of his folders, so his Inbox stays empty.
    assert.match(latest, /1\. \*\*Noise\*\*[^\n]*sort it as no_action/);
    assert.match(latest, /6\. \*\*An FYI\*\*[^\n]*sort it as fyi/);
    assert.match(latest, /it's handled: [^\n]*Sort it as done/);
    assert.match(latest, /- His folders: when you have sort_email, every email you sort goes into one of his folders, so his Inbox stays empty/);
    // 12 Nov 2026, afternoon: a data request's hand-off says it owes a workbook.
    assert.match(latest, /3\. \*\*A request for the data team\*\*[^\n]*\(deliverable: workbook when they want a file, a list or numbers back/);
    // 12 Nov 2026, 14:45: routine data files are filed, never analysed, and questions about reports go to a bear.
    assert.match(latest, /2\. \*\*Routine data files\*\*[^\n]*no task, no summary, no check and no analysis\. Sort the email as done\./);
    assert.match(latest, /4\. \*\*Work the bears can do or start\*\* \(a question about the data or a report, such as what a report or dashboard tracks/);
    assert.match(latest, /5\. \*\*Only the owner can deal with it\*\*[^\n]*A question someone asks him about his reports or data isn't one of these/);
    assert.doesNotMatch(latest, /summary of the attached|checking and summarising attached data|data or files sent to him/);
    const retired = retiredPersonas('pito');
    assert.equal(retired.length, 9);
    assert.match(retired[8], /3\. \*\*Work the bears can do or start\*\*[^\n]*data or files sent to him/, 'and the afternoon of 12 Nov, when data files were analysed');
    assert.match(retired[1], /- \*\*Work for a bear:\*\*/, "phase 2's first rules are retired");
    assert.match(retired[2], /Most email needs no bear/, 'and the rules of 5 Nov evening, which handed nothing out');
    assert.match(retired[3], /Work that will go to another person can go to the council/, 'and the rules of 6 Nov, before Planner');
    assert.match(retired[4], /propose a Data Desk ticket, if you can, so it's logged and tracked/, 'and the rules of 7 to 11 Nov, where a data request only got a ticket');
    assert.match(retired[5], /1\. \*\*Noise\*\*[^\n]*mark it read, if tidying is on\. Nothing else\./, 'and the morning of 12 Nov, when email stayed in the Inbox');
    assert.doesNotMatch(retired[5], /sort_email/);
    assert.match(retired[6], /They can't open links or SharePoint, see Power BI/, "and the afternoon of 12 Nov, before the bears could see Power BI");
    assert.match(retired[6], /- His folders: when you have sort_email/);
    assert.match(retired[7], /so a data pull or a report someone asks for goes to him/, 'and the afternoon of 12 Nov, before a hand-off named its deliverable');
    assert.doesNotMatch(retired[7], /deliverable: workbook/);
    for (const old of retired) {
      assert.equal(upgradedPersona('pito', old.replace(/\n/g, '\r\n')), latest);
    }
  });

  it('gives the council the agent-council rubric, and upgrades its first personas', () => {
    const council = ['ursula-doubtfire', 'bearyonce', 'furlock-holmes', 'sun-tzoo'];
    for (const id of council) {
      const latest = defaultPersona({ id, name: id, role: 'Council' });
      assert.match(latest, /Record your flags with submit_review/, id);
      assert.match(latest, /Would block: yes or no\. Irreducible: yes or no\. Recommendation: SHIP, REVISE or HOLD\./, id);
      const [old] = retiredPersonas(id);
      assert.equal(upgradedPersona(id, old), latest, `${id}'s first persona is upgraded`);
    }
    assert.match(defaultPersona({ id: 'furlock-holmes', name: 'Furlock Holmes', role: 'Council' }), /T6: inferred[\s\S]*\(P11\)[\s\S]*\(P17\)[\s\S]*\(P54\)/);
    assert.match(defaultPersona({ id: 'sun-tzoo', name: 'Sun Tzoo', role: 'Council' }), /name the item it delays/);
    const ruth = defaultPersona({ id: 'ruth-bear-ginsburg', name: 'Ruth Bear Ginsburg', role: 'Council' });
    assert.match(ruth, /No reviewer would block: SHIP\.\n- One or two would block, and nobody calls it irreducible: REVISE\.\n- Three or more would block, or anyone calls it irreducible: HOLD\./);
    assert.match(ruth, /give_verdict/);
    assert.equal(upgradedPersona('ruth-bear-ginsburg', retiredPersonas('ruth-bear-ginsburg')[0]), ruth);
    assert.equal(upgradedPersona('bearyonce', 'My own edited persona'), null, 'an edited persona is left alone');
  });

  it("gives Beartholemew research rounds, upgrading the persona that said the web came later", () => {
    const latest = defaultPersona({ id: 'beartholemew', name: 'Beartholemew', role: 'Researcher' });
    assert.match(latest, /## Research rounds/);
    assert.match(latest, /read_source/);
    assert.match(latest, /post_idea/);
    assert.match(latest, /Your ideas go to the council first/);
    assert.doesNotMatch(latest, /comes in a later version|Until the council is in/);
    const [old, beforeCouncil] = retiredPersonas('beartholemew');
    assert.match(old, /Looking things up on the web comes in a later version/);
    assert.match(beforeCouncil, /Until the council is in/);
    assert.equal(upgradedPersona('beartholemew', old), latest);
    assert.equal(upgradedPersona('beartholemew', beforeCouncil), latest);
  });
});
