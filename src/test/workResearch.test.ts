import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MailIndexEntry } from '../core/mail';
import {
  decodeEntities,
  emptyResearchState,
  FeedItem,
  htmlToText,
  parseFeed,
  parseGithub,
  parseResearchState,
  pickCandidates,
  recordRound,
  researchBrief,
  roundsToday,
  TOPICS,
  urlKey,
} from '../core/research';
import { TaskQueue } from '../core/taskQueue';
import { BearConfig, BearState, LogEntry, Task } from '../core/types';
import { buildWorkView, describeDid, taskSource } from '../core/work';

const bear = (id: string, name: string, home: BearConfig['home'] = 'desk'): BearConfig => ({
  id,
  name,
  role: 'Role',
  model: '',
  fur: '#b98657',
  accessory: 'none',
  home,
  nightShift: false,
  sash: null,
});

describe('The Work board', () => {
  const NOW = new Date('2026-11-06T12:00:00');
  const iso = (hh: number, mm = 0) => new Date(2026, 10, 6, hh, mm).toISOString();
  const roster = [bear('pito', 'Pito', 'pa'), bear('barnaby', 'Barnaby'), bear('mortimer', 'Mortimer')];
  const names: Record<string, string> = { pito: 'Pito', barnaby: 'Barnaby', mortimer: 'Mortimer', you: 'you' };

  function office(): { tasks: Task[]; byTitle: (t: string) => Task } {
    const q = new TaskQueue();
    const round = q.create({ assignee: 'pito', title: 'Sort the post: 2 new emails', createdBy: 'pito', kind: 'mail', refs: { mail: ['M-0001', 'M-0002'] } }, iso(9));
    q.start(round.id, iso(9, 1));
    q.recordUsage(round.id, 2, 9672, iso(9, 2));
    q.finish(round.id, 'done', { result: 'M-0001: to Barnaby.', note: null }, iso(9, 2));
    const handed = q.create({ assignee: 'barnaby', title: 'Summarise the October actuals', createdBy: 'pito', parentId: round.id, depth: 1, refs: { mail: ['M-0001'] }, deliverTo: 'you' }, iso(9, 2));
    q.start(handed.id, iso(9, 3));
    q.create({ assignee: 'barnaby', title: 'Check the Otherclient margins', createdBy: 'you' }, iso(9, 5));
    q.create({ assignee: 'barnaby', title: 'Waiting one', createdBy: 'pito', status: 'proposed', refs: { mail: ['M-0002'] }, deliverTo: 'you' }, iso(9, 6));
    const yesterday = q.create({ assignee: 'mortimer', title: 'Old review', createdBy: 'you' }, '2026-11-05T09:00:00Z');
    q.start(yesterday.id, '2026-11-05T09:01:00Z');
    q.finish(yesterday.id, 'done', { result: 'Fine.', note: null }, '2026-11-05T09:30:00Z');
    const tasks = q.all().map((t) => ({ ...t }));
    return { tasks, byTitle: (title) => tasks.find((t) => t.title === title) as Task };
  }

  const emails: MailIndexEntry[] = [
    { id: 'M-0001', entryId: 'e1', storeId: 's', receivedAt: iso(8, 40), from: 'Antonia Sundov <a@x.ie>', subject: 'October actuals', attachments: 3, status: 'sorted', actions: ['task T-0002 for Barnaby', 'marked read'] },
    { id: 'M-0002', entryId: 'e2', storeId: 's', receivedAt: iso(8, 50), from: 'Dara Finch <d@y.com>', subject: 'XGS data file', attachments: 0, status: 'sorted', actions: ['Data Desk ticket proposed (A-0002)', 'flagged'] },
    { id: 'M-0003', entryId: 'e3', storeId: 's', receivedAt: iso(11, 55), from: 'Hana Day <h@z.com>', subject: 'Run-through', attachments: 0, status: 'new', actions: [] },
    { id: 'M-0000', entryId: 'e0', storeId: 's', receivedAt: '2026-11-05T16:00:00Z', from: 'Old <o@o.com>', subject: 'Yesterday', attachments: 0, status: 'sorted', actions: [] },
  ];

  function view() {
    const { tasks } = office();
    const state = (id: string): BearState => ({
      status: id === 'barnaby' ? 'working' : 'idle',
      statusText: '',
      currentTask: null,
      lastActive: iso(9),
      tokensUsedToday: id === 'pito' ? 9672 : id === 'barnaby' ? 4100 : 300,
      tokensDate: id === 'mortimer' ? '2026-11-05' : '2026-11-06',
      waitReason: null,
    });
    const logs = new Map<string, LogEntry[]>([
      [
        'pito',
        [
          { ts: iso(9, 1), type: 'task_start', text: 'Started T-0001: Sort the post: 2 new emails', taskId: 'T-0001' },
          { ts: iso(9, 1), type: 'model', text: 'Using Claude Haiku 5.5 (claude-haiku-5.5)', taskId: 'T-0001' },
          { ts: iso(9, 2), type: 'handoff', text: 'Handed T-0002 to Barnaby', taskId: 'T-0001' },
          { ts: '2026-11-05T10:00:00Z', type: 'task_end', text: 'yesterday', taskId: 'T-0009' },
        ],
      ],
      ['barnaby', [{ ts: iso(9, 4), type: 'model', text: 'Step 1: asked for read_email', taskId: 'T-0002', tokens: 4100 }]],
    ]);
    return buildWorkView({
      now: NOW,
      roster,
      state,
      tasks,
      mailEnabled: true,
      emails,
      notesFor: (id) => (id === 'M-0003' ? ['Hana invites you to a dashboard run-through on the 19th.'] : []),
      approvalStatus: (id) => (id === 'A-0002' ? 'waiting' : null),
      logs,
      budget: 1_000_000,
      nameOf: (id) => names[id] ?? id,
    });
  }

  it("shows each bear's work: doing now, up next (with what waits for your OK) and done today, with tokens", () => {
    const v = view();
    const [pito, barnaby, mortimer] = v.bears;
    assert.equal(pito.done.length, 1);
    assert.deepEqual([pito.done[0].title, pito.done[0].tokens, pito.done[0].steps, pito.done[0].from], ['Sort the post: 2 new emails', 9672, 2, 'standing duty']);
    assert.equal(barnaby.now?.title, 'Summarise the October actuals');
    assert.equal(barnaby.now?.from, 'your email (M-0001), via Pito');
    assert.deepEqual(barnaby.next.map((t) => [t.title, t.canOk]), [['Check the Otherclient margins', false], ['Waiting one', true]]);
    assert.deepEqual([mortimer.done.length, mortimer.tokensToday], [0, 0], "yesterday's work and tokens don't count today");
    assert.equal(v.used, 9672 + 4100);
    // Reply works on anything not running; Continue only on work that stopped short.
    assert.deepEqual([pito.done[0].canReply, pito.done[0].canRetry, pito.done[0].assignee], [true, false, 'pito']);
    assert.deepEqual([barnaby.now?.canReply, barnaby.now?.canRetry], [false, false]);
    assert.deepEqual(barnaby.next.map((t) => t.canReply), [true, true]);
  });

  it('lists what Pito did with each of today\'s emails, newest first', () => {
    const v = view();
    assert.deepEqual(v.post.emails.map((e) => e.id), ['M-0003', 'M-0002', 'M-0001']);
    const [m3, m2, m1] = v.post.emails;
    assert.deepEqual(m1.did.map((d) => [d.tone, d.text, d.taskId, d.status]), [['task', '→ Barnaby', 'T-0002', 'in_progress'], ['read', 'Marked read', undefined, undefined]]);
    assert.deepEqual(m2.did.map((d) => [d.tone, d.status ?? null]), [['ticket', 'waiting'], ['flag', null]]);
    assert.deepEqual(m3.did.map((d) => d.tone), ['note']);
    assert.equal(m1.from, 'Antonia Sundov', 'names without the address');
    assert.deepEqual([v.post.rounds, v.post.roundTokens], [1, 9672]);
  });

  it("keeps a log of today's activity, newest first, without the noise", () => {
    const v = view();
    assert.deepEqual(v.activity.map((a) => [a.bearName, a.type]), [['Barnaby', 'model'], ['Pito', 'handoff'], ['Pito', 'task_start']]);
    assert.equal(v.activity[0].tokens, 4100);
  });

  it('describes actions and sources in words', () => {
    assert.deepEqual(describeDid('filed in Inbox/Clients', () => null, () => null), { tone: 'file', text: 'Filed in Inbox/Clients' });
    assert.equal(describeDid('reply draft saved (reply all)', () => null, () => null).text, 'Reply-all draft in Outlook');
    const { byTitle } = office();
    const nameOf = (id: string) => names[id] ?? id;
    assert.equal(taskSource(byTitle('Check the Otherclient margins'), nameOf), 'you');
    assert.equal(taskSource({ ...byTitle('Check the Otherclient margins'), kind: 'ticket', refs: { ticket: 'DD-0012' } }, nameOf), 'the Data Desk (DD-0012)');
  });
});

describe("Beartholemew's research", () => {
  const RSS = `<?xml version="1.0"?><rss><channel><title>Blog</title>
    <item><title><![CDATA[Visual calculations &amp; more]]></title><link>https://powerbi.microsoft.com/blog/visual-calcs/?utm_source=rss</link>
      <pubDate>Wed, 04 Nov 2026 10:00:00 GMT</pubDate><description><![CDATA[<p>Now <b>generally</b> available&nbsp;in Power BI.</p>]]></description></item>
    <item><title>Old news</title><link>https://example.com/old</link><pubDate>Mon, 01 Jun 2026 10:00:00 GMT</pubDate></item>
    <item><title>No link</title></item>
  </channel></rss>`;
  const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title type="html">Shelf images &#8211; a benchmark</title>
    <link href="http://arxiv.org/abs/2611.01234v1" rel="alternate" type="text/html"/><link title="pdf" href="http://arxiv.org/pdf/2611.01234v1" rel="related"/>
    <published>2026-11-03T18:00:00Z</published><summary>  Recognising products
    on shelves.  </summary></entry></feed>`;

  it('reads RSS and Atom feeds: titles, links, dates and plain-text summaries', () => {
    const rss = parseFeed(RSS, 'Power BI blog');
    assert.equal(rss.length, 2, 'an item without a link is skipped');
    assert.deepEqual([rss[0].title, rss[0].summary, rss[0].published], ['Visual calculations & more', 'Now generally available in Power BI.', '2026-11-04T10:00:00.000Z']);
    const atom = parseFeed(ATOM, 'arXiv');
    assert.deepEqual([atom[0].title, atom[0].url, atom[0].summary], ['Shelf images – a benchmark', 'http://arxiv.org/abs/2611.01234v1', 'Recognising products on shelves.']);
    assert.equal(decodeEntities('&#x2019; &rsquo; &bogus;'), '’ ’ &bogus;');
  });

  it('reads GitHub search answers', () => {
    const items = parseGithub({ items: [{ full_name: 'a/pbi-tools', html_url: 'https://github.com/a/pbi-tools', description: 'Tools  for PBIP', stargazers_count: 1200, pushed_at: '2026-11-01T00:00:00Z' }, { nope: 1 }] });
    assert.deepEqual(items, [{ source: 'GitHub', title: 'a/pbi-tools · 1,200 stars', url: 'https://github.com/a/pbi-tools', published: '2026-11-01T00:00:00.000Z', summary: 'Tools for PBIP' }]);
  });

  it("shows only new, recent items, a few from each source, and remembers what he's seen", () => {
    const now = new Date('2026-11-06T12:00:00Z');
    const item = (source: string, n: number, published: string | null): FeedItem => ({ source, title: `${source} ${n}`, url: `https://${source}.com/${n}`, published, summary: '' });
    const items = [
      ...[1, 2, 3, 4, 5, 6].map((n) => item('a', n, `2026-11-0${n}T00:00:00Z`)),
      item('b', 1, null),
      item('b', 2, '2026-09-01T00:00:00Z'),
      { ...item('b', 3, '2026-11-05T00:00:00Z'), url: 'https://a.com/5?utm_source=x' },
    ];
    const picked = pickCandidates(items, { [urlKey('https://a.com/6')]: '2026-11-06T09:00:00Z' }, now, { perSource: 3 });
    assert.deepEqual(picked.map((i) => i.title), ['a 5', 'a 4', 'a 3', 'b 1'], 'seen, too old and duplicate links are left out; three per source');
    const next = recordRound(emptyResearchState(), picked, now, true);
    assert.equal(roundsToday(next, now), 1);
    assert.equal(next.topicIndex, 1);
    assert.equal(pickCandidates(items, next.seen, now, { perSource: 3 }).some((i) => i.title === 'a 5'), false, 'shown once');
    const later = recordRound({ ...next, seen: { old: '2026-08-01T00:00:00Z', ...next.seen } }, [], new Date('2026-11-06T13:00:00Z'), false);
    assert.equal(later.seen.old, undefined, 'forgotten after 60 days');
    assert.equal(roundsToday(later, now), 1, "an empty round doesn't count");
    assert.deepEqual(parseResearchState(JSON.parse(JSON.stringify(later))), later);
    assert.equal(recordRound({ ...later, topicIndex: TOPICS.length - 1 }, [], now, false).topicIndex, 0, 'the topics go round');
  });

  it("briefs him with the list and what the owner made of his recent ideas", () => {
    const brief = researchBrief({
      topic: TOPICS[0],
      round: 2,
      maxRounds: 8,
      candidates: [{ source: 'SQLBI', title: 'Window functions', url: 'https://sqlbi.com/x', published: '2026-11-04T00:00:00Z', summary: 'OFFSET and INDEX explained.' }],
      feedback: [
        { ts: '', title: 'Visual calculations', verdict: 'taken' },
        { ts: '', title: 'A Fabric pricing post', verdict: 'passed' },
      ],
    });
    assert.match(brief, /^Research round 2 of up to 8 today\. Topic: Power BI and Microsoft Fabric\./);
    assert.match(brief, /Turned into tasks: "Visual calculations"\n- Not for him: "A Fabric pricing post"/);
    assert.match(brief, /1\. \[SQLBI · 2026-11-04\] Window functions\n {3}OFFSET and INDEX explained\./);
    assert.match(brief, /read_source/);
  });

  it('turns a web page into readable text', () => {
    const html = '<html><head><style>p{}</style><script>alert(1)</script></head><body><nav>Menu</nav><article><h1>Title</h1><p>First &amp; second.</p><ul><li>One</li><li>Two</li></ul>' + 'x'.repeat(600) + '</article><footer>Cookies</footer></body></html>';
    const text = htmlToText(html);
    assert.match(text, /^Title\nFirst & second\.\n- One\n- Two/);
    assert.doesNotMatch(text, /alert|Menu|Cookies|p\{\}/);
    assert.equal(urlKey('https://Example.com/a/?utm_source=x&id=2#top'), 'https://example.com/a/?id=2');
  });
});
