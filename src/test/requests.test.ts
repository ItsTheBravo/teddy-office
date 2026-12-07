import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApprovalBook, isNotice } from '../core/approvals';
import { ANSWER_CHECK, taskLimits } from '../core/budget';
import { answerCheckBrief, answerCheckFrom } from '../core/council';
import { clientList, DeskClient, resolveClient } from '../core/dataDesk';
import { digest, emailForModel, MailMessage, threadText, ThreadNews } from '../core/mail';
import { parseRefs, TaskQueue } from '../core/taskQueue';
import { DEFAULT_LIMITS } from '../core/types';

// The Data Desk's clients, as its config lists them (a few of them).
const CLIENTS: DeskClient[] = [
  { id: 'OTHERCLIENT', name: 'Otherclient', aliases: ['Otherclient'] },
  { id: 'CLIENT_ROI', name: 'Client ROI', aliases: ['Client ROI', 'Client Republic of Ireland', 'Client Ireland'] },
  { id: 'CLIENT_NI', name: 'Client NI', aliases: ['Client NI', 'Client Northern Ireland'] },
  { id: 'CLIENT_G', name: 'Client G', aliases: ['Client G', "Client G's"] },
  { id: 'CLIENT_F', name: 'Client F', aliases: ['Client F', 'ClientF', 'Client F'] },
];

describe('Data Desk client codes', () => {
  it("finds the code from the code, the name or any other name, in any case: Pito guessed CLIENT on 11 Nov and the OK failed", () => {
    assert.deepEqual(resolveClient('CLIENT_ROI', CLIENTS), { id: 'CLIENT_ROI' });
    assert.deepEqual(resolveClient('client roi', CLIENTS), { id: 'CLIENT_ROI' });
    assert.deepEqual(resolveClient('Client Ireland', CLIENTS), { id: 'CLIENT_ROI' });
    assert.deepEqual(resolveClient('Client Northern Ireland', CLIENTS), { id: 'CLIENT_NI' });
    assert.deepEqual(resolveClient('Client F', CLIENTS), { id: 'CLIENT_F' });
    assert.deepEqual(resolveClient("Client G's", CLIENTS), { id: 'CLIENT_G' });
    assert.deepEqual(resolveClient('  ', CLIENTS), { id: '' }, 'no client');
  });

  it('asks which one when a name could be two clients, and lists them all when it is none', () => {
    for (const name of ['CLIENT', 'Client']) {
      const found = resolveClient(name, CLIENTS);
      assert.ok('error' in found && /could be CLIENT_ROI \(Client ROI\) or CLIENT_NI \(Client NI\)/.test(found.error), JSON.stringify(found));
    }
    const none = resolveClient('NOSUCHCLIENT', CLIENTS);
    assert.ok('error' in none && none.error.startsWith(`There's no client "NOSUCHCLIENT" on the Data Desk. Its clients: OTHERCLIENT (Otherclient), CLIENT_ROI`), JSON.stringify(none));
  });

  it("lists the clients for Pito with their other names", () => {
    assert.equal(clientList(CLIENTS.slice(0, 2)), 'OTHERCLIENT (Otherclient), CLIENT_ROI (Client ROI: Client Republic of Ireland, Client Ireland)');
  });
});

const email = (thread?: ThreadNews | null): MailMessage => ({
  id: 'M-0076',
  entryId: 'e76',
  storeId: 's',
  conversationId: 'c76',
  receivedAt: '2026-11-11T12:53:00Z',
  from: { name: 'Jordan Lee', address: 'jordan.lee@client.com' },
  to: [{ name: 'the owner', address: 'owner@example.com' }],
  cc: [],
  subject: 'Account for deletion and P11 report',
  body: 'Could you please get over the latest P11 Excel report vs KPI in the same format as the P9 report?',
  history: '',
  importance: 'normal',
  unread: true,
  flagged: false,
  categories: '',
  meeting: false,
  attachments: [],
  ...(thread !== undefined ? { thread } : {}),
});

const NEWS: ThreadNews = {
  replies: [{ at: '2026-11-11T14:23:00Z', to: 'Jordan Lee', subject: 'RE: Account for deletion and P11 report', preview: 'Hi Jordan, the P11 report vs KPI is attached.', attachments: ['P11 vs KPI.xlsx'] }],
  later: [{ at: '2026-11-11T13:15:00Z', from: { name: 'Nora Ashby', address: 'nora@example.com' }, subject: 'RE: Account for deletion', preview: 'I deleted the visit.', attachments: [] }],
  toSender: [],
  checkedAt: '2026-11-12T10:00:00Z',
};

describe('Since it arrived: Sent Items and the thread', () => {
  it("shows the owner's replies with their attachments, and anyone else's later messages", () => {
    const text = threadText(NEWS);
    assert.match(text, /^Since it arrived:\n- You replied \d\d\/11 \d\d:\d\d to Jordan Lee \(attached: P11 vs KPI\.xlsx\): “Hi Jordan, the P11 report vs KPI is attached\.”/);
    assert.match(text, /\n- Nora Ashby wrote \d\d\/11 \d\d:\d\d: “I deleted the visit\.”/);
  });

  it('shows another email he sent the sender since (an answer in another thread)', () => {
    const text = threadText({ ...NEWS, replies: [], later: [], toSender: [{ at: '2026-11-11T14:23:00Z', to: 'Dara Finch', subject: 'BANNERB files', preview: '', attachments: ['Gap Report.xlsx'] }] });
    assert.match(text, /- You also emailed them \d\d\/11 \d\d:\d\d, “BANNERB files” \(attached: Gap Report\.xlsx\)$/);
  });

  it("says so when nothing has happened, or when Sent Items couldn't be read", () => {
    assert.equal(threadText({ replies: [], later: [], toSender: [], checkedAt: 'x' }), 'Since it arrived: no reply from the owner in Sent Items, and nothing new in the thread.');
    assert.match(threadText('Outlook is not there'), /^Since it arrived: couldn't check Sent Items \(Outlook is not there\)\. Treat it as not yet done\.$/);
    assert.equal(threadText(null), '');
  });

  it("goes under each email in the post round, and near the top of read_email so a long email can't cut it off", () => {
    assert.match(digest(email(), NEWS), /\nText: Could you please[^\n]*\nSince it arrived:\n- You replied/);
    assert.match(digest(email(NEWS)), /\nSince it arrived:\n- You replied/, 'the check saved on the email');
    assert.doesNotMatch(digest(email()), /Since it arrived/, 'no check, no line');
    const full = emailForModel({ ...email(NEWS), body: 'x'.repeat(5_000) }, { maxChars: 1_500 });
    assert.match(full, /^Email M-0076[^]*\nSubject: Account for deletion and P11 report\n\nSince it arrived:\n- You replied/);
  });
});

describe("Checking the answer to a question the owner asked", () => {
  it('reads OK, or what looks wrong', () => {
    assert.deepEqual(answerCheckFrom('OK'), { ok: true, note: '' });
    assert.deepEqual(answerCheckFrom('**OK**: matches M-0076 and A-0029.\nDetail…'), { ok: true, note: 'matches M-0076 and A-0029.' });
    assert.deepEqual(answerCheckFrom("CHECK: it says the proposal isn't in the in-tray, but A-0029 is waiting there.\nM-0076 shows…"), {
      ok: false,
      note: "it says the proposal isn't in the in-tray, but A-0029 is waiting there.",
    });
    assert.equal(answerCheckFrom('OK, but the date is wrong').ok, false, '"OK, but" is a flag');
    assert.deepEqual(answerCheckFrom('  '), { ok: false, note: 'The checker had doubts: open the answer to see.' });
  });

  it('gives the checker the question, the answer and the emails it is about, and asks for one line first', () => {
    const brief = answerCheckBrief({ askedOf: 'Pito', question: "Is Jordan's task done?", answer: '**Partly.** The P11 report is not done.', emails: ['M-0076'] });
    assert.match(brief, /^the owner asked Pito a question and already has the answer below\. Check it quickly/);
    assert.match(brief, /It's about M-0076: read_email shows them\./);
    assert.match(brief, /first line is OK \(nothing wrong\) or CHECK:/);
    assert.match(brief, /## The question\n\nIs Jordan's task done\?\n\n## Pito's answer\n\n\*\*Partly\.\*\*/);
  });

  it('has its own small allowance', () => {
    const settings = {
      limits: DEFAULT_LIMITS,
      emailTaskTokens: 100_000,
      mail: { maxStepsPerRound: 12, maxTokensPerRound: 60_000 },
      research: { maxStepsPerRound: 6, maxTokensPerRound: 30_000 },
      council: { maxStepsPerReview: 6, maxTokensPerReview: 80_000 },
    };
    const limits = taskLimits({ kind: 'check', refs: { checks: 'T-0225', mail: ['M-0076'] } }, settings);
    assert.deepEqual([limits.maxSteps, limits.maxTaskTokens], [ANSWER_CHECK.steps, ANSWER_CHECK.tokens]);
    assert.deepEqual([ANSWER_CHECK.steps, ANSWER_CHECK.tokens], [4, 40_000]);
  });
});

describe('The task queue and in-tray for the new flow', () => {
  const NOW = '2026-11-12T10:00:00.000Z';

  it('links a ticket the office logged to the work a bear already has, keeping its emails', () => {
    const q = new TaskQueue([]);
    const t = q.create({ assignee: 'barnaby', title: 'P11 report vs KPI', createdBy: 'pito', refs: { mail: ['M-0076'] }, deliverTo: 'you' }, NOW);
    assert.deepEqual(q.linkTicket(t.id, 'DD-0040', NOW).refs, { mail: ['M-0076'], ticket: 'DD-0040' });
  });

  it("keeps a question's check, and tidies a broken one", () => {
    const q = new TaskQueue([]);
    const t = q.create({ assignee: 'pito', title: "Is Jordan's task done?", kind: 'ask' }, NOW);
    q.setCheck(t.id, { by: 'furlock-holmes', ok: false, note: 'A-0029 is in the in-tray.', at: NOW }, NOW);
    const parsed = TaskQueue.parse(JSON.parse(JSON.stringify(q.toJSON())), NOW);
    assert.deepEqual(parsed.queue.get(t.id)?.check, { by: 'furlock-holmes', ok: false, note: 'A-0029 is in the in-tray.', at: NOW });
    assert.equal(parsed.repaired, false);
    const broken = TaskQueue.parse([{ ...q.toJSON()[0], check: { ok: 'yes' } }], NOW);
    assert.equal(broken.queue.get(t.id)?.check, null);
    assert.equal(broken.repaired, true);
    assert.deepEqual(parseRefs({ checks: 'T-0225', mail: ['M-0076'] }), { mail: ['M-0076'], checks: 'T-0225' });
    assert.equal(parseRefs({ checks: 'nonsense' }), null);
  });

  it("keeps a new ticket's item id when it's logged, and a reply question needs a decision, not a seen", () => {
    const book = ApprovalBook.parse([]);
    const a = book.create({ kind: 'dd.ticket', bearId: 'pito', taskId: 'T-0001', title: 'Log it', text: 'x', payload: { email: 'M-0076', clientId: 'CLIENT_ROI' } }, NOW);
    book.approve(a.id, NOW);
    assert.deepEqual(book.finish(a.id, { ok: true, result: 'Logged', payload: { ticketItemId: 41 } })?.payload, { email: 'M-0076', clientId: 'CLIENT_ROI', ticketItemId: 41 });
    assert.equal(isNotice('mail.reply'), false);
    const r = book.create({ kind: 'mail.reply', bearId: 'pito', taskId: 'T-0002', title: 'Reply to Jordan?', text: 'Send the P11 report', payload: { email: 'M-0076' } }, NOW);
    assert.equal(ApprovalBook.parse(book.toJSON()).get(r.id)?.kind, 'mail.reply');
  });
});
