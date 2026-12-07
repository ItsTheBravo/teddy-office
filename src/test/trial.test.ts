import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Bridge, BridgeError } from '../bridge/bridge';
import { TrialBridge } from '../bridge/trialBridge';
import { emptyMailIndex, MailIndex } from '../core/mail';
import { describeAction, pickTrialEmails, TrialFindings, trialCounts, trialMarkdown, trialSummary } from '../core/trial';

const entry = (n: number, receivedAt: string) => ({
  id: `M-${String(n).padStart(4, '0')}`,
  entryId: `e${n}`,
  storeId: 's',
  receivedAt,
  from: 'Ada Brook <ada@example.com>',
  subject: `Subject ${n}`,
  attachments: 0,
  status: 'sorted' as const,
  actions: [],
});

function findings(patch: Partial<TrialFindings> = {}): TrialFindings {
  return {
    at: '2026-11-05 18:46',
    bear: 'Pito',
    model: 'Claude Haiku 5.5 (claude-haiku-5.5)',
    outcome: 'done',
    result: '- M-0001: to Barnaby.\n- M-0002: noted and flagged.',
    steps: 2,
    tokens: 11_900,
    emails: [
      { id: 'M-0001', receivedAt: '2026-11-05T09:00:00Z', from: 'Ada <a@x.ie>', subject: 'Margins | Q3', actions: ['task T-0002 for Barnaby'], notes: [] },
      { id: 'M-0002', receivedAt: '2026-11-05T10:00:00Z', from: 'Kai <k@x.ie>', subject: 'Seating plan', actions: ['reply draft saved', 'flagged'], notes: ['Kai needs your office days.'] },
      { id: 'M-0003', receivedAt: '2026-11-05T11:00:00Z', from: 'Digest <n@x.ie>', subject: 'Daily digest', actions: ['marked read'], notes: [] },
      { id: 'M-0004', receivedAt: '2026-11-05T12:00:00Z', from: 'Kay <k@y.ie>', subject: 'Bannern EPOS', actions: [], notes: [] },
    ],
    handoffs: [{ id: 'T-0002', to: 'Barnaby', title: 'Check the Q3 margins', body: 'Ada needs them by Friday.\nThe file is attached.', email: 'M-0001', waits: true }],
    tickets: [],
    drafts: [{ email: 'M-0002', body: 'Hi Kai,\n\nI will confirm my days tomorrow.\n\nthe owner', replyAll: false }],
    otherNotes: [],
    stepLog: ['Using Claude Haiku 5.5 (claude-haiku-5.5)', 'Step 1: asked for handoff, draft_reply'],
    ...patch,
  };
}

describe('Trial post round: choosing the emails', () => {
  it('takes the newest emails, oldest first, like a post round reads them', () => {
    const index: MailIndex = {
      ...emptyMailIndex(),
      messages: [entry(1, '2026-11-05T08:00:00Z'), entry(3, '2026-11-05T10:00:00Z'), entry(2, '2026-11-05T09:00:00Z'), entry(4, '2026-11-05T11:00:00Z')],
    };
    assert.deepEqual(pickTrialEmails(index, 3), ['M-0002', 'M-0003', 'M-0004']);
    assert.deepEqual(pickTrialEmails(index, 0), ['M-0004'], 'at least one');
    assert.deepEqual(pickTrialEmails(emptyMailIndex(), 8), []);
  });
});

describe('Trial post round: the report', () => {
  it('puts what was done in words, with titles for hand-offs and tickets', () => {
    const f = findings({ tickets: [{ id: 'A-0001', title: 'Log on the Data Desk for Hana: WHS EPOS upload', text: 'Data upload' }] });
    assert.equal(describeAction('task T-0002 for Barnaby', f.handoffs, f.tickets), 'Hand to Barnaby: “Check the Q3 margins” (waits for your OK)');
    assert.equal(describeAction('Data Desk ticket proposed (A-0001)', f.handoffs, f.tickets), 'Data Desk ticket: “Log on the Data Desk for Hana: WHS EPOS upload”');
    assert.equal(describeAction('reply question asked (A-0002)', f.handoffs, f.tickets, [{ id: 'A-0002', email: 'M-0002', about: 'Confirm Friday works' }]), 'Ask you about a reply: “Confirm Friday works”');
    assert.equal(describeAction('marked read', [], []), 'Mark read');
    assert.equal(describeAction('flagged', [], []), 'Flag');
    assert.equal(describeAction('reply draft saved (reply all)', [], []), 'Reply draft (reply all)');
    assert.equal(describeAction('filed in Inbox/Clients/Otherclient', [], []), 'File in Inbox/Clients/Otherclient');
    assert.equal(describeAction('task T-0099 for Beatrix', [], []), 'Hand to Beatrix: “T-0099”');
  });

  it('counts the outcome and sums it up in one line', () => {
    const f = findings();
    assert.deepEqual(trialCounts(f), { emails: 4, notes: 1, flagged: 1, read: 1, filed: 0, drafts: 1, replies: 0, handoffs: 1, tickets: 0, planner: 0, untouched: 1 });
    assert.equal(
      trialSummary(f),
      '4 emails: 1 briefing note, 1 flagged, 1 marked read, 1 reply draft, 1 hand-off, 0 Data Desk tickets, 1 left alone. 2 steps, about 11.9k tokens, Claude Haiku 5.5 (claude-haiku-5.5); done.',
    );
    const asked = findings({ replies: [{ id: 'A-0002', email: 'M-0002', about: 'Confirm Friday works' }] });
    assert.equal(trialCounts(asked).replies, 1);
    assert.match(trialSummary(asked), /1 reply draft, 1 reply question, 1 hand-off/);
    const planned = findings({ planner: [{ title: 'Sign off the Otherclient store list', due: '2026-11-10', notes: 'Ada needs his OK.' }] });
    assert.equal(trialCounts(planned).planner, 1);
    assert.match(trialSummary(planned), /0 Data Desk tickets, 1 Planner task, 1 left alone/);
    const md = trialMarkdown(planned);
    assert.match(md, /and nothing was added to Planner\./);
    assert.match(md, /## Planner tasks he'd add for you \(1\)\n\n- \*\*Sign off the Otherclient store list\*\*, due 2026-11-10: Ada needs his OK\./);
    assert.equal(describeAction('Planner task added: Sign off the Otherclient store list (due 2026-11-10)', [], []), 'Add to your Planner: “Sign off the Otherclient store list (due 2026-11-10)”');
  });

  it('writes a table per email and the detail behind it, and says nothing was changed', () => {
    const md = trialMarkdown(findings());
    assert.match(md, /^# Trial post round: 2026-11-05 18:46\n/);
    assert.match(md, /Nothing was changed\. No drafts were saved, and nothing was marked, flagged or filed in Outlook\./);
    assert.match(md, /\| M-0001 \| [^|]+ \| Ada <a@x\.ie> \| Margins \/ Q3 \| Hand to Barnaby: “Check the Q3 margins” \(waits for your OK\) \|/, 'pipes in a subject cannot break the table');
    assert.match(md, /\| M-0002 \|[^\n]*\| Note: “Kai needs your office days\.” · Reply draft · Flag \|/);
    assert.match(md, /\| M-0004 \|[^\n]*\| Nothing: left as it is \|/);
    assert.match(md, /## Hand-offs \(1\)\n\n### T-0002 for Barnaby: Check the Q3 margins\n\nFrom M-0001\. Would wait for your OK\.\n\n> Ada needs them by Friday\.\n> The file is attached\./);
    assert.match(md, /## Reply drafts \(1\)\n\n### Reply to M-0002\n\n> Hi Kai,\n>\s*\n> I will confirm my days tomorrow\./);
    assert.doesNotMatch(md, /## Data Desk tickets/, 'empty sections are left out');
    assert.match(md, /## His summary\n\n> - M-0001: to Barnaby\./);
    assert.match(md, /## Step by step\n\n- Using Claude Haiku 5\.5/);
    assert.match(trialMarkdown(findings({ result: null, outcome: 'stopped: the step limit' })), /Outcome: stopped: the step limit\.[\s\S]*_He finished without a summary\._/);
  });
});

describe('Trial post round: the bridge', () => {
  function real(): { bridge: Bridge; calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      bridge: {
        call: async <T>(command: string): Promise<T> => {
          calls.push(command);
          return { folders: ['Inbox/Clients'] } as T;
        },
      },
    };
  }

  it('records drafts and tidying with the answers a real bridge gives, and never passes them on', async () => {
    const r = real();
    const trial = new TrialBridge(r.bridge, (id) => (id === 'e2' ? { subject: 'Seating plan', from: 'Kai <k@x.ie>' } : undefined));
    const draft = await trial.call<{ draftId: string; subject: string; to: string }>('mail.draft', { replyTo: { entryId: 'e2', storeId: 's' }, replyAll: true, body: 'Hi Kai' });
    assert.deepEqual(draft, { draftId: 'trial-1', subject: 'RE: Seating plan', to: 'Kai <k@x.ie>' });
    const moved = await trial.call<{ entryId: string; folder?: string }>('mail.tidy', { entryId: 'e2', storeId: 's', action: 'move', folder: 'Inbox/Clients' });
    assert.deepEqual([moved.entryId, moved.folder], ['e2', 'Inbox/Clients']);
    await trial.call('mail.tidy', { entryId: 'e3', storeId: 's', action: 'markRead', folder: '' });
    assert.deepEqual(trial.drafts, [{ entryId: 'e2', body: 'Hi Kai', replyAll: true }]);
    assert.deepEqual(trial.tidied, [
      { entryId: 'e2', action: 'move', folder: 'Inbox/Clients' },
      { entryId: 'e3', action: 'markRead', folder: '' },
    ]);
    assert.deepEqual(r.calls, [], 'nothing reached the real bridge');
  });

  it('records Planner tasks instead of adding them', async () => {
    const r = real();
    const trial = new TrialBridge(r.bridge, () => undefined);
    const added = await trial.call<{ taskId: string; title: string; due: string | null }>('planner.addTask', {
      folder: 'x',
      plan: 'Data Team Project Management',
      bucket: 'Backlog',
      title: 'Sign off the store list',
      due: '2026-11-10',
      notes: 'Ada needs his OK.',
    });
    assert.deepEqual([added.taskId, added.title, added.due], ['trial-1', 'Sign off the store list', '2026-11-10']);
    assert.deepEqual(trial.planned, [{ title: 'Sign off the store list', due: '2026-11-10', notes: 'Ada needs his OK.' }]);
    await trial.call('planner.check', {});
    assert.deepEqual(r.calls, ['planner.check'], 'only the read-only check reached the real bridge');
  });

  it('lets read-only calls through and refuses everything else', async () => {
    const r = real();
    const trial = new TrialBridge(r.bridge, () => undefined);
    assert.deepEqual(await trial.call('mail.folders', {}), { folders: ['Inbox/Clients'] });
    await trial.call('dd.options', {});
    assert.deepEqual(r.calls, ['mail.folders', 'dd.options']);
    for (const command of ['mail.fetch', 'dd.event', 'dd.createTicket', 'mail.send']) {
      await assert.rejects(trial.call(command, {}), (err: unknown) => err instanceof BridgeError && err.code === 'input' && err.message.includes(command));
    }
    assert.deepEqual(r.calls, ['mail.folders', 'dd.options']);
  });
});
