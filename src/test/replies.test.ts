import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { handoffEmails, mailIdsIn } from '../core/mail';
import { buildToolSpecs } from '../core/prompt';
import { followUpTask, NOTE_STATUSES, TaskQueue } from '../core/taskQueue';

const NOW = '2026-11-06T14:30:00.000Z';

describe('Hand-offs carry their email', () => {
  it('finds email ids in text, upper-cased, once each', () => {
    assert.deepEqual(mailIdsIn('Email m-0027 and M-0027, then M-0031. Not M-12 or XM-0040.'), ['M-0027', 'M-0031']);
  });

  it('uses the email named, else the ids the hand-off mentions from its round, else the only email of the round', () => {
    const round = ['M-0027', 'M-0028'];
    assert.deepEqual(handoffEmails('m-0028', 'anything', round), { emails: ['M-0028'], how: 'named', bad: null });
    assert.deepEqual(handoffEmails('M-0027, M-0028', '', round).emails, ['M-0027', 'M-0028']);
    // What Pito wrote on 6 Nov: the id in the text, the email argument left out.
    assert.deepEqual(handoffEmails(undefined, 'Email M-0027 (Antonia Sundov, FW: Field Compliance). Older thread: M-0012.', round), {
      emails: ['M-0027'],
      how: 'mentioned',
      bad: null,
    });
    assert.deepEqual(handoffEmails('', 'Summarise the attached compliance PDFs.', ['M-0027']), { emails: ['M-0027'], how: 'only', bad: null });
    assert.deepEqual(handoffEmails(undefined, 'Summarise the attachments.', round), { emails: [], how: 'none', bad: null });
    assert.equal(handoffEmails('the compliance one', '', round).bad, 'the compliance one');
    assert.deepEqual(handoffEmails(undefined, 'About M-0012', null).emails, ['M-0012'], 'outside a round any id mentioned counts (the office checks it exists)');
  });

  it('asks for the email in a post round, and offers it in his other tasks', () => {
    const others = [{ name: 'Barnaby', role: 'Data analyst' }];
    const schema = (mode: boolean | 'required') =>
      buildToolSpecs(others, { handoffEmail: mode }).find((t) => t.name === 'handoff')?.inputSchema as { required: string[]; properties: Record<string, unknown> };
    assert.ok(schema('required').required.includes('email'));
    assert.ok(!schema(true).required.includes('email'));
    assert.ok('email' in schema(true).properties);
    assert.ok(!('email' in schema(false).properties));
  });
});

describe('Replying to a bear', () => {
  const queue = () => {
    const q = new TaskQueue();
    q.create({ assignee: 'barnaby', title: 'Field compliance summary', body: 'Read the PDFs.', createdBy: 'pito', refs: { mail: ['M-0027'] }, deliverTo: 'you' }, NOW);
    return q;
  };

  it('adds your reply to a task that stopped, so its next go has it', () => {
    const q = queue();
    q.start('T-0001', NOW);
    q.finish('T-0001', 'waiting', { note: 'Paused at the token limit.' }, NOW);
    const t = q.addReply('T-0001', '  Keep going, totals only.  ', '2026-11-06 14:31', NOW);
    assert.equal(t.body, 'Read the PDFs.\n\nthe owner replied (2026-11-06 14:31): Keep going, totals only.');
    assert.equal(t.status, 'waiting', 'the office then puts it back in the queue');
    assert.equal(q.requeue('T-0001', NOW).status, 'queued');
  });

  it("adds to a task that hasn't started, and refuses a running or finished one", () => {
    const q = queue();
    assert.match(q.addReply('T-0001', 'Use the deck too.', 's', NOW).body, /\n\nthe owner replied \(s\): Use the deck too\.$/);
    q.start('T-0001', NOW);
    assert.throws(() => q.addReply('T-0001', 'x', 's', NOW), /running/);
    q.finish('T-0001', 'done', { result: 'All fine.' }, NOW);
    assert.throws(() => q.addReply('T-0001', 'x', 's', NOW), /new task/);
    assert.deepEqual([...NOTE_STATUSES].sort(), ['failed', 'interrupted', 'proposed', 'queued', 'stopped', 'waiting']);
  });

  it('turns a reply to a finished task into a follow-up with its result and its emails', () => {
    const q = queue();
    q.start('T-0001', NOW);
    const done = q.finish('T-0001', 'done', { result: 'Visits: Bannern 41, Banneri 38.' }, NOW);
    const follow = followUpTask(done, 'Split Bannern by region, please.', '2026-11-06 14:40');
    assert.deepEqual([follow.title, follow.assignee, follow.createdBy, follow.parentId, follow.kind], ['Re: Field compliance summary', 'barnaby', 'you', 'T-0001', null]);
    assert.deepEqual(follow.refs, { mail: ['M-0027'] });
    assert.equal(
      follow.body,
      'the owner replied (2026-11-06 14:40): Split Bannern by region, please.\n\nThis follows up T-0001 “Field compliance summary”. Your result then was:\n\nVisits: Bannern 41, Banneri 38.',
    );
    const created = q.create(follow, NOW);
    assert.deepEqual([created.status, created.refs], ['queued', { mail: ['M-0027'] }]);
    assert.equal(followUpTask({ ...created, status: 'done', result: null }, 'Again', 's').title, 'Re: Field compliance summary', 'no "Re: Re:"');
    assert.equal(followUpTask({ ...done, kind: 'mail' }, 'x', 's').kind, null, 'a reply to a post round is an ordinary task');
    assert.equal(followUpTask({ ...done, kind: 'ticket', refs: { ticket: 'DD-0012' } }, 'x', 's').kind, 'ticket', 'a reply on a ticket keeps its ticket tools');
  });
});
