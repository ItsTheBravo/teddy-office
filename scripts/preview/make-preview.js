// Renders the pixel office webview in a headless browser (Edge or Chrome, no visible window) from the real html.ts
// output and media/*.js|css, with a mocked VS Code API, a fixed clock and seeded randomness. Driven over the Chrome
// DevTools Protocol in real time (canvas frames don't present under virtual time). Writes screenshots to
// out/preview/ and checks:
//   - no Content Security Policy violations or script errors
//   - the canvas really draws the office; bears move about; working bears type at their desks
//   - clicking a bear opens its panel (and the office shrinks to fit beside it); dragging a bear moves it
//   - the in-tray and corkboard open with their items; the bear maker and sound button message the extension
//   - the office fills the panel between the bars
//   - at night only the night shift (and bears with work) are in, and the bar says so
//   - the HD-2D look: on by default; the HD button flips aria-pressed, is remembered with setState and restored from
//     getState; HD on and off draw visibly different pixels; HD draws at twice the density (1280×768) in the rich
//     palette, off at 640×384 in the pastels; the palette setting redraws the office; what the HD passes cost per frame
//     (median, 95th percentile); screenshots at 09:30, 17:45 and 22:00 with HD on and off, in light and dark themes
//   - the camera: the wheel zooms about the pointer, Esc and 0 come back out, double-clicking a room goes to it (and
//     again comes out), double-clicking a bear follows it, dragging the floor pans; a cinematic move follows a bear
//     bringing finished work to your in-tray, at most once a minute, and ends when you use the office
// Run with: npm run preview (after npm run compile). Needs Node 22+ (built-in WebSocket).
// TEDDY_PREVIEW=hd runs just the HD-2D scenes and checks (quicker, for looking at the art).
const path = require('path');
const fs = require('fs');
const Module = require('module');
const { sleep, findBrowser, launch: launchBrowser, openTab } = require('./cdp');

const root = path.resolve(__dirname, '..', '..');
const outDir = path.join(root, 'out', 'preview');
fs.mkdirSync(outDir, { recursive: true });
const toFileUrl = (p) => 'file:///' + p.replace(/\\/g, '/');

const browser = findBrowser();

const fakeVscode = {
  Uri: {
    joinPath: (base, ...parts) => {
      const p = path.join(base.fsPath, ...parts);
      return { fsPath: p, toString: () => toFileUrl(p) };
    },
  },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return fakeVscode;
  return originalLoad.call(this, request, ...rest);
};
const { getOfficeHtml } = require(path.join(root, 'out', 'office', 'html.js'));
const { normalizeRoster } = require(path.join(root, 'out', 'core', 'roster.js'));
const html = getOfficeHtml({ cspSource: 'file:', asWebviewUri: (u) => u }, { fsPath: root });
const nonce = /nonce-([^']+)'/.exec(html)[1];

// ---- the office as the extension would describe it ------------------------------------------------------

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const roster = normalizeRoster(pkg.contributes.configuration.properties['teddyOffice.bears'].default).bears;
const DAY_STATUS = {
  pito: ['working', 'Sorting the morning post', { id: 'T-0011', title: 'Morning post round' }],
  barnaby: ['working', 'Reading Sales.tmdl…', { id: 'T-0007', title: 'Check the margin measures' }],
  beatrix: ['thinking', 'Thinking about “QBR outline”…', { id: 'T-0008', title: 'QBR outline' }],
  mortimer: ['waiting', "I've used all 8 steps allowed for one task. Click Continue to give me 8 more, or Reply to tell me what to focus on.", null],
};
const NIGHT_STATUS = { barnaby: ['working', 'Reading Sales.tmdl…', { id: 'T-0012', title: 'Late margin check' }] };

const MODEL_NAMES = { 'claude-sonnet-5.5': 'Claude Sonnet 5.5', 'claude-haiku-5.5': 'Claude Haiku 5.5' };

function bearViews(statuses) {
  return roster.map((b, i) => {
    const [status, statusText, currentTask] = statuses[b.id] || ['idle', '', null];
    const busy = status === 'working' || status === 'thinking';
    return {
      id: b.id,
      name: b.name,
      role: b.role,
      // As the office names them once the model list is in: the roster's model, else the office default.
      model: MODEL_NAMES[b.model || 'claude-haiku-5.5'],
      modelNote: null,
      fur: b.fur,
      accessory: b.accessory,
      home: b.home,
      nightShift: b.nightShift,
      sash: b.sash,
      status,
      statusText,
      currentTask,
      queued: i === 1 ? 2 : 0,
      tokensToday: busy ? 4200 + i * 900 : 0,
      run: busy ? { steps: 2, maxSteps: 8, tokens: 5100, maxTokens: 100000 } : null,
      held: status === 'waiting' || status === 'error',
      heldTask: b.id === 'mortimer' && status === 'waiting' ? { id: 'T-0006', title: 'Review scripts/refresh_sales.py', status: 'waiting' } : null,
    };
  });
}

const byId = Object.fromEntries(roster.map((b) => [b.id, b]));
const party = (id) => ({ id, name: byId[id].name, fur: byId[id].fur });
const DAY = new Date(2026, 10, 5, 10, 30, 0);
const NIGHT = new Date(2026, 10, 5, 21, 0, 0);
const MORNING = new Date(2026, 10, 5, 9, 30, 0);
const GOLDEN = new Date(2026, 10, 5, 17, 45, 0);
const LATE = new Date(2026, 10, 5, 22, 0, 0);
const iso = (minsAgo) => new Date(DAY.getTime() - minsAgo * 60000).toISOString();
const board = [
  { id: 'b1', ts: iso(40), from: party('barnaby'), to: party('beatrix'), text: 'Turn the margin findings into three slides for the QBR', kind: 'handoff', taskId: 'T-0008' },
  { id: 'b2', ts: iso(25), from: party('mortimer'), to: party('barnaby'), text: 'Is [Margin %] safe when a store has no sales?', kind: 'handoff', taskId: 'T-0009' },
  { id: 'b3', ts: iso(10), from: party('barnaby'), to: party('mortimer'), text: 'Done: Margin % uses DIVIDE(), so blanks show as blank, not an error.', kind: 'done', taskId: 'T-0009' },
  { id: 'b4', ts: iso(2), from: party('beatrix'), to: null, text: 'Slide 2 needs the Q3 availability number before I can finish.', kind: 'post', taskId: 'T-0008' },
];
const inTray = [
  {
    key: 'plan:2026-11-05',
    kind: 'plan',
    title: "Today's plan (3 items)",
    bearId: 'pito',
    bearName: 'Pito',
    note: null,
    updatedAt: iso(30),
    plan: {
      date: '2026-11-05',
      status: 'waiting',
      items: [
        { taskId: 'T-0013', bearId: 'barnaby', bearName: 'Barnaby', title: 'Check the Otherclient margin numbers', source: 'email', status: 'proposed' },
        { taskId: 'T-0014', bearId: 'beatrix', bearName: 'Beatrix', title: 'DD-0043: QBR deck tidy-up', source: 'datadesk', status: 'proposed' },
        { taskId: 'T-0010', bearId: 'barnaby', bearName: 'Barnaby', title: 'Explain the store list merge', source: 'you', status: 'queued' },
      ],
      briefing: [{ ts: iso(40), text: 'Kai moved the QBR to Thursday 10:00.', emailId: 'M-0007' }],
    },
  },
  {
    key: 'approval:A-0003',
    kind: 'approval',
    title: 'Ask the requester on DD-0042',
    bearId: 'barnaby',
    bearName: 'Barnaby',
    note: null,
    updatedAt: iso(8),
    taskId: 'T-0012',
    council: { caseId: 'C-0004', verdict: 'SHIP', summary: 'Clear and polite; nobody blocks.', rounds: 1 },
    approval: { id: 'A-0003', kind: 'dd.event', text: 'Which stores should the list include?', status: 'waiting', error: null, mode: 'test' },
  },
  { key: 'task:T-0006', taskId: 'T-0006', bearId: 'mortimer', bearName: 'Mortimer', title: 'Review scripts/refresh_sales.py', kind: 'needsYou', status: 'waiting', note: "I've used all 8 steps allowed for one task.", updatedAt: iso(4) },
  {
    key: 'approval:A-0002',
    kind: 'notice',
    title: 'Draft reply in your Outlook Drafts: RE: Lunch on Friday?',
    bearId: 'pito',
    bearName: 'Pito',
    note: null,
    updatedAt: iso(20),
    taskId: 'T-0011',
    approval: { id: 'A-0002', kind: 'mail.draft', text: 'Hi Ada,\n\nFriday works.\n\nthe owner', status: 'waiting', error: null, mode: null },
  },
  { key: 'task:T-0005', taskId: 'T-0005', bearId: 'barnaby', bearName: 'Barnaby', title: 'Explain the store list merge', kind: 'result', status: 'done', note: null, updatedAt: iso(15), council: { caseId: 'C-0003', verdict: 'SHIP', summary: 'The merge rule is sourced now; nobody blocks.', rounds: 2 } },
];
const mail = { enabled: true, checking: false, lastCheckedAt: iso(6), lastError: null, today: 7, tidy: true };
const dataDesk = {
  enabled: true,
  mode: 'test',
  checking: false,
  checkedAt: iso(9),
  lastError: null,
  tickets: [
    { ticketId: 'DD-0042', title: 'Otherclient store list', status: 'New', priority: 'Urgent', neededBy: 'today', requester: 'Ada Test (CSM)', bear: 'Barnaby' },
    { ticketId: 'DD-0043', title: 'QBR deck tidy-up', status: 'In progress', priority: 'Important', neededBy: 'this week', requester: 'Ada Test (CSM)', bear: 'Beatrix' },
    { ticketId: 'DD-0044', title: 'Waiting on Ada', status: 'Waiting on requester', priority: 'Medium', neededBy: 'next week or later', requester: 'Ada Test (CSM)', bear: null },
  ],
};
const task = (id, title, status, extra = {}) => ({ id, title, body: '', status, createdBy: 'you', result: null, resultTruncated: false, note: null, steps: 0, tokensUsed: 0, updatedAt: iso(5), canRetry: false, canCancel: false, canReply: false, ...extra });
const workTask = (id, title, status, extra = {}) => ({ id, title, status, kind: null, from: 'you', steps: 0, tokens: 0, at: iso(10), result: null, note: null, canOk: false, hasResult: false, assignee: 'barnaby', canRetry: false, canReply: false, ...extra });
const quietBear = (id, name) => ({ id, name, role: 'Council', fur: '#c2b6a9', status: 'idle', statusText: '', tokensToday: 0, now: null, next: [], done: [] });
const work = {
  date: '2026-11-05',
  used: 61_430,
  budget: 2_000_000,
  bears: [
    {
      id: 'pito', name: 'Pito', role: 'PA', fur: '#e6a65e', status: 'idle', statusText: '', tokensToday: 18_900, now: null, next: [],
      done: [workTask('T-0016', 'Sort the post: 6 new emails', 'done', { kind: 'mail', from: 'standing duty', steps: 1, tokens: 7_300, hasResult: true, result: 'M-0012: marked read. M-0014: to Beatrix. M-0022: to Barnaby and Beatrix.', assignee: 'pito', canReply: true })],
    },
    {
      id: 'barnaby', name: 'Barnaby', role: 'Data analyst', fur: '#b98657', status: 'working', statusText: 'Reading M-0024…', tokensToday: 31_200,
      now: workTask('T-0021', 'Summarise the October actuals (BANNERB, Banneri, Stonehouse)', 'in_progress', { from: 'your email (M-0024), via Pito', steps: 2, tokens: 9_800 }),
      next: [workTask('T-0023', 'Draft the BANNERB value-centre YoY measure', 'proposed', { from: 'your email (M-0022), via Pito', canOk: true, canReply: true }), workTask('T-0010', 'Explain the store list merge', 'queued', { canReply: true })],
      done: [
        workTask('T-0019', 'Check the Otherclient margins', 'done', { steps: 3, tokens: 12_400, hasResult: true, result: 'Two measures divide by the wrong total; fixes below.', canReply: true, council: 'Council: SHIP' }),
        workTask('T-0017', 'EPOS file format check, W40 to W44', 'waiting', { from: 'your email (M-0026), via Pito', steps: 3, tokens: 21_200, note: 'The next step would take this task past 100k tokens (98.6k used so far). Click Continue for a fresh allowance, or Reply to tell me what to focus on.', canRetry: true, canReply: true }),
      ],
    },
    {
      id: 'beatrix', name: 'Beatrix', role: 'Presentation builder', fur: '#edcfa6', status: 'idle', statusText: '', tokensToday: 11_330, now: null, next: [],
      done: [workTask('T-0020', 'Outline the 20-minute dashboard overview for the 19th', 'done', { from: 'your email (M-0022), via Pito', steps: 2, tokens: 11_330, hasResult: true, result: 'Six slides: one message each, opening with the KPI headline.', assignee: 'beatrix', canReply: true })],
    },
    quietBear('mortimer', 'Mortimer'),
    quietBear('ursula-doubtfire', 'Ursula Doubtfire'),
  ],
  post: {
    enabled: true,
    rounds: 2,
    roundTokens: 18_900,
    emails: [
      { id: 'M-0024', time: '05/11 11:31', from: 'Antonia Sundov', subject: 'FW: BANNERB, Banneri & Stonehouse October Actuals', did: [{ tone: 'note', text: 'Antonia forwarded the October actuals as three Excel files.' }, { tone: 'task', text: '→ Barnaby', taskId: 'T-0021', status: 'in_progress' }, { tone: 'read', text: 'Marked read' }] },
      { id: 'M-0022', time: '05/11 10:26', from: 'Hana Day', subject: 'Monthly KPI Meeting', did: [{ tone: 'task', text: '→ Beatrix', taskId: 'T-0020', status: 'done' }, { tone: 'task', text: '→ Barnaby', taskId: 'T-0023', status: 'proposed' }, { tone: 'flag', text: 'Flagged' }] },
      { id: 'M-0018', time: '05/11 09:59', from: 'Dara Finch', subject: 'Re: Oct XGS Dist. reports request', did: [{ tone: 'ticket', text: 'Data Desk ticket', status: 'waiting' }, { tone: 'flag', text: 'Flagged' }] },
    ],
  },
  activity: [
    { ts: iso(2), bearId: 'barnaby', bearName: 'Barnaby', fur: '#b98657', type: 'tool', text: 'read_email M-0024', tokens: null, taskId: 'T-0021' },
    { ts: iso(3), bearId: 'barnaby', bearName: 'Barnaby', fur: '#b98657', type: 'model', text: 'Step 2: asked for read_email', tokens: 5_200, taskId: 'T-0021' },
    { ts: iso(9), bearId: 'beatrix', bearName: 'Beatrix', fur: '#edcfa6', type: 'task_end', text: 'T-0020 done (2 steps)', tokens: 11_330, taskId: 'T-0020' },
    { ts: iso(12), bearId: 'pito', bearName: 'Pito', fur: '#e6a65e', type: 'handoff', text: 'Handed T-0021 “Summarise the October actuals” to Barnaby', tokens: null, taskId: 'T-0016' },
  ],
  council: {
    open: [{ id: 'C-0005', title: 'Outline the 20-minute dashboard overview for the 19th', kind: 'work', round: 1, stage: '2 of 4 reviews in', bearName: 'Beatrix' }],
    today: [{ id: 'C-0003', title: 'Check the Otherclient margins', kind: 'work', line: 'SHIP after 2 rounds: The fixes now name the measures they change; nobody blocks.', outcome: 'shipped', at: iso(20) }],
  },
  bau: {
    bearName: 'Bearistotle',
    checkedAt: iso(7),
    checking: false,
    lastError: null,
    headline: '2 late or broken, 1 due today, 2 done or fine, 1 to confirm',
    problems: [],
    items: [
      { id: 'BAU-001', name: 'ROI morning pull', client: 'Client', area: 'Daily refreshes', cadence: 'Daily', due: '07:00 on working days', status: 'problem', statusWord: 'Problem', evidence: 'The scheduled task ran at 07:00 and finished with an error.', dueAt: iso(200), automation: 'Automatic', prepared: 'Re-run offered' },
      { id: 'BAU-050', name: 'Monthly actuals', client: 'Otherclient', area: 'Monthly actuals', cadence: 'Monthly', due: '3rd working day, 12:00', status: 'overdue', statusWord: 'Overdue', evidence: 'No email like “Actuals” sent since 1 Nov.', dueAt: iso(1500), automation: 'Manual', prepared: null },
      { id: 'BAU-020', name: 'Weekly scorecards', client: 'Client', area: 'Client weekly', cadence: 'Weekly', due: 'Thu 14:00', status: 'due', statusWord: 'Due', evidence: '', dueAt: iso(-120), automation: 'Manual', prepared: 'Draft saved' },
      { id: 'BAU-031', name: 'EPOS check', client: 'Otherclient', area: 'Otherclient weekly', cadence: 'Weekly', due: 'Wed 12:00', status: 'unconfirmed', statusWord: 'Not confirmed', evidence: "Its time has passed and the office can't see it.", dueAt: iso(1400), automation: 'Manual', prepared: null },
      { id: 'BAU-070', name: 'Weekly EPOS', client: 'Client E', area: 'Client E', cadence: 'Weekly', due: 'Fri 12:00', status: 'upcoming', statusWord: 'Upcoming', evidence: '', dueAt: iso(-1500), automation: 'Partly automated', prepared: null },
      { id: 'BAU-010', name: 'Scorecard Builder Monday run', client: 'Client', area: 'Client weekly', cadence: 'Weekly', due: 'Mon 07:30', status: 'done', statusWord: 'Done', evidence: 'Marked done by the owner', dueAt: iso(4000), automation: 'Automatic', prepared: null, marked: true },
      { id: 'BAU-002', name: 'Share of shelf refresh', client: 'Client', area: 'Daily refreshes', cadence: 'Daily', due: '06:00 on working days', status: 'ok', statusWord: 'OK', evidence: 'No failure email today.', dueAt: iso(260), automation: 'Automatic', prepared: null },
    ],
    improvements: { week: '2026-W45', perWeek: 3, items: [{ id: 'I-0001', pieceId: 'BAU-015', title: 'Thursday pre-flight check for the Rep Brief build', status: 'Waiting for you', forBear: 'Mortimer' }] },
    round: { taskId: 'T-0024', title: 'BAU morning round', status: 'done', at: iso(150), result: 'The ROI morning pull failed at 07:00: a re-run is waiting for your OK. The Otherclient actuals are two days late; they need you.' },
  },
};
const detail = {
  bearId: 'barnaby',
  notes: "# Barnaby's notes\n\nLong-term memory: Barnaby reads this before every task.\n\n## Pinned\n\n- The user prefers DIVIDE() over /.\n",
  notesTokens: 60,
  log: [
    { ts: iso(6), type: 'task_start', text: 'Started T-0007: Check the margin measures', tokens: null },
    { ts: iso(5), type: 'model', text: 'Step 1: asked for list_files', tokens: 2410 },
    { ts: iso(4), type: 'tool', text: 'read_file sample-data/Sales.tmdl', tokens: null },
  ],
  current: task('T-0007', 'Check the margin measures', 'in_progress', { body: 'They show errors for new stores.', steps: 2, tokensUsed: 5100 }),
  queued: [task('T-0010', 'Explain the store list merge', 'queued', { canCancel: true, canReply: true })],
  recent: [task('T-0009', 'Is [Margin %] safe when a store has no sales?', 'done', { createdBy: 'Mortimer', result: 'Yes. DIVIDE() returns BLANK.', steps: 2, tokensUsed: 4200, canReply: true })],
};
// Mortimer stopped at the step limit: the task he's waiting on is his current task.
const waitingDetail = {
  ...detail,
  bearId: 'mortimer',
  current: task('T-0006', 'Review scripts/refresh_sales.py', 'waiting', {
    body: 'Check the refresh script for leaks.',
    note: "I've used all 8 steps allowed for one task. Click Continue to give me 8 more, or Reply to tell me what to focus on.",
    steps: 8,
    tokensUsed: 21_400,
    canRetry: true,
    canReply: true,
  }),
  queued: [],
  recent: [task('T-0004', 'Review the DAX in Sales.tmdl', 'done', { result: 'Two measures need DIVIDE().', steps: 2, tokensUsed: 6100, canReply: true })],
};

function themeCss(dark) {
  const v = dark
    ? { fg: '#cccccc', bg: '#1f1f1f', desc: '#9d9d9d', border: '#2b2b2b', widget: '#202020', btn: '#0078d4', sec: '#313131', side: '#181818', input: '#313131', link: '#4daafc', code: '#2b2b2b' }
    : { fg: '#3b3b3b', bg: '#ffffff', desc: '#717171', border: '#e5e5e5', widget: '#f8f8f8', btn: '#005fb8', sec: '#e5e5e5', side: '#f8f8f8', input: '#ffffff', link: '#005fb8', code: '#f2f2f2' };
  return `:root {
  --vscode-font-family: "Segoe UI", system-ui, sans-serif; --vscode-font-size: 13px; --vscode-editor-font-family: Consolas, monospace;
  --vscode-foreground: ${v.fg}; --vscode-editor-background: ${v.bg}; --vscode-descriptionForeground: ${v.desc};
  --vscode-widget-border: ${v.border}; --vscode-panel-border: ${v.border}; --vscode-editorWidget-background: ${v.widget};
  --vscode-editorWidget-foreground: ${v.fg}; --vscode-editorWidget-border: ${v.border};
  --vscode-editorHoverWidget-background: ${v.widget}; --vscode-editorHoverWidget-foreground: ${v.fg}; --vscode-editorHoverWidget-border: ${v.border};
  --vscode-button-background: ${v.btn}; --vscode-button-foreground: #ffffff; --vscode-button-hoverBackground: ${v.btn};
  --vscode-button-secondaryBackground: ${v.sec}; --vscode-button-secondaryForeground: ${v.fg}; --vscode-button-secondaryHoverBackground: ${v.sec};
  --vscode-focusBorder: #0078d4;
  --vscode-charts-green: #388a34; --vscode-charts-blue: #1a85ff; --vscode-charts-purple: #652d90; --vscode-charts-yellow: #bf8803; --vscode-charts-red: #e51400;
  --vscode-input-background: ${v.input}; --vscode-input-foreground: ${v.fg}; --vscode-input-border: ${v.border}; --vscode-input-placeholderForeground: ${v.desc};
  --vscode-sideBar-background: ${v.side}; --vscode-sideBar-foreground: ${v.fg}; --vscode-textLink-foreground: ${v.link};
  --vscode-editorGroupHeader-tabsBackground: ${v.side}; --vscode-textCodeBlock-background: ${v.code};
  --vscode-statusBarItem-errorBackground: #c72e0f; --vscode-statusBarItem-errorForeground: #ffffff; --vscode-errorForeground: #f85149;
}`;
}

/** A test page: the real office HTML with a mock VS Code API, a fixed clock and seeded randomness injected first. */
function page(name, { dark, at, statuses, drawer, hd }) {
  const themeFile = path.join(outDir, `theme-${dark ? 'dark' : 'light'}.css`);
  fs.writeFileSync(themeFile, themeCss(dark));
  // What the webview saved last time: the open bear's panel, and HD off if it was turned off.
  const savedState = { ...(drawer ? { selected: drawer } : {}), ...(hd === false ? { hd: false } : {}) };
  const snapshot = {
    type: 'snapshot',
    bears: bearViews(statuses),
    board,
    usage: { used: 48210, budget: 2000000, date: '2026-11-05' },
    office: { paused: false, demo: false, hasWorkspace: true, notice: null, hours: { days: [1, 2, 3, 4, 5], start: 540, end: 1020 }, sound: false },
    layout: null,
    inTray,
    mail,
    dataDesk,
  };
  const mock = `<link rel="stylesheet" href="${toFileUrl(themeFile)}">
<script nonce="${nonce}">
  (() => {
    const RealDate = Date;
    const offset = ${at.getTime()} - RealDate.now();
    class FixedDate extends RealDate {
      constructor(...args) {
        if (args.length === 0) super(RealDate.now() + offset);
        else super(...args);
      }
      static now() {
        return RealDate.now() + offset;
      }
    }
    window.Date = FixedDate;
    // The same "random" choices every run, so screenshots and checks repeat.
    let seed = 20261105;
    Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  })();
  document.body.className = '${dark ? 'vscode-dark' : 'vscode-light'}';
  const SNAPSHOT = ${JSON.stringify(snapshot)};
  const DETAIL = ${JSON.stringify({ type: 'detail', detail })};
  const DETAILS = ${JSON.stringify({ mortimer: waitingDetail })};
  const WORK = ${JSON.stringify({ type: 'work', work })};
  window.__posted = [];
  window.acquireVsCodeApi = () => ({
    postMessage(msg) {
      window.__posted.push(msg);
      if (msg.type === 'ready') setTimeout(() => window.postMessage(SNAPSHOT, '*'), 0);
      if (msg.type === 'select' && msg.bearId) setTimeout(() => window.postMessage({ type: 'detail', detail: DETAILS[msg.bearId] || { ...DETAIL.detail, bearId: msg.bearId } }, '*'), 0);
      if (msg.type === 'workOpen' && msg.open) setTimeout(() => window.postMessage(WORK, '*'), 0);
    },
    getState: () => (${JSON.stringify(savedState)}),
    setState(state) {
      window.__state = state;
    },
  });
  document.addEventListener('securitypolicyviolation', (e) => console.error('CSP VIOLATION', e.violatedDirective, e.blockedURI));
</script>
`;
  const file = path.join(outDir, `office-${name}.html`);
  fs.writeFileSync(file, html.replace(/(<script nonce="[^"]+" src=)/, `${mock}$1`));
  return file;
}

// ---- in-page checks (run with Runtime.evaluate) -------------------------------------------------------------

const WHERE = `new Map([...window.__teddy.sim.bears.values()].map((b) => [b.id, { x: b.x, y: b.y }]))`;

const DAY_STATE = `(() => {
  const t = window.__teddy;
  const out = {};
  const first = window.__first;
  const later = ${WHERE};
  out.moved = [...later].filter(([id, p]) => Math.hypot(p.x - first.get(id).x, p.y - first.get(id).y) > 4).map(([id]) => id);
  out.typing = t.sim.drawables().filter((d) => d.typing).map((d) => d.id);
  out.present = t.sim.drawables().map((d) => d.id);
  const c = document.getElementById('world');
  const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const colours = new Set();
  for (let i = 0; i < data.length; i += 4 * 61) colours.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
  out.colours = colours.size;
  const stage = document.getElementById('stage').getBoundingClientRect();
  const bottom = document.querySelector('.hud-bottom').getBoundingClientRect();
  out.layout = { stage: Math.round(stage.height), viewport: window.innerHeight, bottomBar: Math.round(bottom.bottom) };
  out.state = document.getElementById('office-state').textContent;
  return out;
})()`;

const DAY_ACTIONS = `(() => {
  const t = window.__teddy;
  const out = {};
  const c = document.getElementById('world');
  const screen = (x, y) => {
    const rect = c.getBoundingClientRect();
    return { clientX: rect.left + (t.view.ox + x * t.view.s) / t.view.dpr, clientY: rect.top + (t.view.oy + y * t.view.s) / t.view.dpr };
  };
  const pointer = (type, id, at) => c.dispatchEvent(new PointerEvent(type, { ...at, pointerId: id, bubbles: true }));

  // Click a bear (whichever is in front at Beartholemew's spot): its panel opens.
  const reader = t.sim.drawables().find((d) => d.id === 'beartholemew');
  const clicked = t.sim.hitTest(reader.x, reader.y - 12);
  const at = screen(reader.x, reader.y - 12);
  pointer('pointerdown', 7, at);
  pointer('pointerup', 7, at);
  out.clicked = clicked && t.sim.bears.get(clicked).view.name;
  out.drawer = document.getElementById('drawer').hidden ? null : document.getElementById('drawer-name').textContent;
  out.drawerFits = Math.round(c.getBoundingClientRect().right) <= Math.round(document.getElementById('drawer').getBoundingClientRect().left) + 1;

  // The bear maker.
  const swatch = document.querySelector('#fur-swatches .swatch:not(.on)');
  if (swatch) swatch.click();
  const chip = document.querySelector('#accessory-picker .chip:not(.on)');
  if (chip) chip.click();

  // Drag a bear across the room: it moves.
  const near = t.sim.drawables().find((d) => d.id === 'sun-tzoo');
  const dragId = t.sim.hitTest(near.x, near.y - 12);
  const before = t.sim.drawables().find((d) => d.id === dragId);
  pointer('pointerdown', 8, screen(before.x, before.y - 12));
  pointer('pointermove', 8, screen(before.x - 60, before.y + 58));
  out.lifted = t.sim.bears.get(dragId).lifted;
  pointer('pointerup', 8, screen(before.x - 60, before.y + 58));
  const dropped = t.sim.bears.get(dragId);
  out.dragged = !dropped.lifted && Math.hypot(dropped.x - before.x, dropped.y - before.y) > 30;

  // In-tray, then corkboard (one overlay at a time).
  document.getElementById('intray-pill').click();
  out.tray = document.getElementById('intray-overlay').hidden ? -1 : document.querySelectorAll('#tray-list .tray-item').length;
  out.trayKinds = [...document.querySelectorAll('#tray-list .tray-item')].map((li) => li.className.replace('tray-item ', ''));
  out.planRows = document.querySelectorAll('#tray-list .tray-plan .plan-item').length;
  out.planBriefing = (document.querySelector('#tray-list .tray-plan .plan-notes') || {}).textContent || '';
  out.approvalText = (document.querySelector('#tray-list .tray-approval .approval-text') || {}).textContent || '';
  out.councilLines = [...document.querySelectorAll('#tray-list .council-line')].map((p) => p.textContent);
  const councilBtn = document.querySelector('#tray-list .tray-result [data-action="open-council"]');
  if (councilBtn) councilBtn.click();
  out.openCouncil = window.__posted.filter((m) => m.type === 'openCouncil').map((m) => m.caseId);
  out.attention = document.getElementById('intray-pill').classList.contains('attention');
  document.querySelector('#tray-list .tray-plan [data-action="drop-proposal"]').click();
  document.querySelector('#tray-list .tray-plan [data-action="ok-plan"]').click();
  document.querySelector('#tray-list .tray-approval [data-action="approve"]').click();
  document.querySelector('#tray-list .tray-notice [data-action="dismiss-approval"]').click();
  out.decisions = window.__posted.filter((m) => ['dropProposal', 'okPlan', 'approve', 'dismissApproval'].includes(m.type));
  document.getElementById('board-pill').click();
  out.board = document.getElementById('board-overlay').hidden ? -1 : document.querySelectorAll('#board-list .board-card').length;
  out.trayClosed = document.getElementById('intray-overlay').hidden;
  out.overlayClear = document.getElementById('board-overlay').getBoundingClientRect().right <= document.getElementById('drawer').getBoundingClientRect().left;
  document.getElementById('sound-btn').click();

  // The meeting-room screen opens your Data Desk tickets; the post box sends Pito for the post.
  const at2 = (x, y) => {
    const rect = c.getBoundingClientRect();
    return { clientX: rect.left + (t.view.ox + x * t.view.s) / t.view.dpr, clientY: rect.top + (t.view.oy + y * t.view.s) / t.view.dpr };
  };
  pointer('pointermove', 9, at2(320, 225));
  out.screenTip = document.getElementById('tooltip').textContent;
  pointer('pointerdown', 9, at2(320, 225));
  pointer('pointerup', 9, at2(320, 225));
  out.ddRows = document.getElementById('datadesk-overlay').hidden ? -1 : document.querySelectorAll('#dd-list .dd-ticket').length;
  out.ddStatus = document.getElementById('dd-status').textContent;
  pointer('pointermove', 10, at2(120, 320));
  out.postTip = document.getElementById('tooltip').textContent;
  pointer('pointerdown', 10, at2(120, 320));
  pointer('pointerup', 10, at2(120, 320));
  out.checkMail = window.__posted.some((m) => m.type === 'command' && m.command === 'checkMail');

  out.posted = window.__posted.map((m) => m.type);
  out.customise = window.__posted.filter((m) => m.type === 'customise').length;
  out.sound = window.__posted.filter((m) => m.type === 'setSound').map((m) => m.on);
  return out;
})()`;

const sendEvent = (event) => `(window.postMessage(${JSON.stringify({ type: 'event', event })}, '*'), true)`;

const WORK_OPEN = `(() => {
  document.getElementById('work-pill').click();
  return true;
})()`;

// Mortimer is waiting on a task: Continue by his message, the task under "Waiting for you", and Reply.
const REPLY_PANEL = `(() => {
  const q = (s) => document.querySelector(s);
  const out = {};
  const cont = q('#drawer-continue');
  out.name = q('#drawer-name').textContent;
  out.continue = cont.hidden ? null : [cont.textContent, cont.dataset.task];
  out.clear = q('#drawer-clear').hidden ? null : q('#drawer-clear').className;
  out.model = q('#drawer-model').textContent;
  out.currentTitle = q('#drawer-current-title').textContent;
  const card = q('#drawer-current .task');
  out.cardButtons = card ? [...card.querySelectorAll('[data-action]')].map((b) => b.textContent) : [];
  out.recentButtons = [...document.querySelectorAll('#drawer-recent [data-action]')].map((b) => b.textContent);
  cont.click();
  out.retried = window.__posted.filter((m) => m.type === 'retryTask').map((m) => m.taskId);
  card.querySelector('[data-action="reply"]').click();
  out.label = q('#task-label').textContent;
  out.bar = q('#reply-to').hidden ? null : q('#reply-to-text').textContent;
  out.send = q('#send-btn').textContent;
  q('#task-input').value = 'Keep going: just refresh_sales.py';
  q('#send-btn').click();
  out.replies = window.__posted.filter((m) => m.type === 'replyTask').map((m) => [m.taskId, m.text]);
  return out;
})()`;

const REPLY_SENT = `(() => {
  const q = (s) => document.querySelector(s);
  const out = { hint: q('#send-hint').textContent, label: q('#task-label').textContent, bar: q('#reply-to').hidden, send: q('#send-btn').textContent };
  // A reply to finished work: a follow-up.
  q('#drawer-recent [data-action="reply"]').click();
  out.doneLabel = q('#task-label').textContent;
  out.doneBar = q('#reply-to-text').textContent;
  out.doneSend = q('#send-btn').textContent;
  return out;
})()`;

const REPLY_ELSEWHERE = `(() => {
  const q = (s) => document.querySelector(s);
  const out = {};
  q('[data-action="cancel-reply"]').click();
  out.cancelled = q('#task-label').textContent === 'Send a task' && q('#reply-to').hidden;
  // From the in-tray: Reply on a finished result opens that bear's panel, ready to reply.
  document.getElementById('intray-pill').click();
  const result = q('#tray-list .tray-result [data-action="reply"]');
  out.trayReply = !!result;
  result.click();
  out.trayPanel = [q('#drawer-name').textContent, q('#task-label').textContent, q('#send-btn').textContent, document.getElementById('intray-overlay').hidden];
  const needs = document.querySelectorAll('#tray-list .tray-needsYou [data-action]');
  out.needsButtons = [...needs].map((b) => b.textContent);
  return out;
})()`;

const WORK_REPLY = `(() => {
  const q = (s) => document.querySelector(s);
  const out = {};
  out.retry = [...document.querySelectorAll('#work-body [data-action="retry"]')].map((b) => [b.textContent, b.dataset.task]);
  out.replies = document.querySelectorAll('#work-body [data-action="reply"]').length;
  q('#work-body [data-action="reply"][data-task="T-0020"]').click();
  out.panel = [q('#drawer-name').textContent, q('#task-label').textContent, q('#send-btn').textContent, document.getElementById('work-overlay').hidden];
  return out;
})()`;

const WORK_STATE = `(() => {
  const out = {};
  out.open = !document.getElementById('work-overlay').hidden;
  out.cards = [...document.querySelectorAll('#work-body .work-bear .work-bear-name')].map((n) => n.textContent);
  out.quiet = (document.querySelector('#work-body .work-quiet') || {}).textContent || '';
  out.now = (document.querySelector('#work-body .work-now .work-task-title') || {}).textContent || '';
  out.waitingOk = document.querySelectorAll('#work-body [data-action="ok-task"]').length;
  out.results = document.querySelectorAll('#work-body .work-bear [data-action="open-result"]').length;
  out.emails = document.querySelectorAll('#work-body .work-email').length;
  out.chips = [...document.querySelectorAll('#work-body .work-email')].map((li) => [...li.querySelectorAll('.did')].map((d) => d.textContent.trim()));
  out.activity = document.querySelectorAll('#work-body .act').length;
  out.usage = document.getElementById('work-usage').textContent;
  out.postHead = [...document.querySelectorAll('#work-body .work-section h3')].map((h) => h.textContent);
  out.councilRows = [...document.querySelectorAll('#work-body .work-council .work-task-title')].map((n) => n.textContent);
  out.councilLabels = [...document.querySelectorAll('#work-body .work-bear .council-label')].map((n) => n.textContent);
  const bau = document.querySelector('#work-body .work-bau');
  out.bau = bau && {
    head: bau.querySelector('h3').textContent,
    groups: [...bau.querySelectorAll('details.bau-group')].map((d) => [d.querySelector('summary').textContent, d.open]),
    items: [...bau.querySelectorAll('.bau-item')].map((li) => [li.querySelector('.work-task-title').textContent, li.querySelector('.task-meta').textContent]),
    h4: [...bau.querySelectorAll('h4')].map((h) => h.textContent),
    cmds: [...bau.querySelectorAll('[data-cmd]')].map((b) => b.dataset.cmd),
    round: [...bau.querySelectorAll('[data-action="open-result"]')].map((b) => [b.textContent, b.dataset.task]),
    marks: [...bau.querySelectorAll('[data-action="bau-mark"]')].map((b) => b.dataset.piece + ':' + b.dataset.status + ':' + b.textContent),
  };
  document.querySelector('#work-body [data-action="ok-task"]').click();
  if (bau) {
    bau.querySelector('[data-cmd="bauCheck"]').click();
    bau.querySelector('[data-action="bau-mark"][data-piece="BAU-031"][data-status="done"]').click();
    bau.querySelector('[data-action="bau-mark"][data-piece="BAU-010"][data-status="undo"]').click();
  }
  out.okTasks = window.__posted.filter((m) => m.type === 'okTasks').map((m) => m.taskIds.join('+'));
  out.bauMarks = window.__posted.filter((m) => m.type === 'bauMark').map((m) => m.pieceId + ':' + m.status);
  out.commands = window.__posted.filter((m) => m.type === 'command' && /^bau/.test(m.command)).map((m) => m.command);
  out.workOpen = window.__posted.filter((m) => m.type === 'workOpen').map((m) => m.open);
  return out;
})()`;

// What a bear is about to do: where its walks go and what it will say.
const bearPlan = (id) => `(() => {
  const b = window.__teddy.sim.bears.get('${id}');
  const steps = (b.step ? [b.step] : []).concat(b.plan);
  return {
    kind: b.planKind,
    gotos: steps.filter((s) => s.do === 'goto').map((s) => ((s.target || s.to) || {}).name || ''),
    says: steps.filter((s) => s.do === 'say').map((s) => s.text).concat(b.bubble ? [b.bubble.text] : []),
  };
})()`;

// Pito has reached the post box and is waiting there for the post (the long wait in his mailCheck plan).
const AT_POST_BOX = `(() => {
  const b = window.__teddy.sim.bears.get('pito');
  return !!b.step && b.step.do === 'wait' && b.step.secs === 240;
})()`;

const STANDUP = `(() => {
  const sim = window.__teddy.sim;
  return [...sim.bears.values()]
    .filter((b) => b.planKind === 'event')
    .map((b) => (b.step ? [b.step] : []).concat(b.plan).find((s) => s.do === 'goto'))
    .filter((s) => s && /^standup:/.test(((s.target || s.to) || {}).name || '')).length;
})()`;

const NIGHT_STATE = `(() => {
  const t = window.__teddy;
  return {
    present: t.sim.drawables().map((d) => d.id).sort(),
    typing: t.sim.drawables().filter((d) => d.typing).map((d) => d.id),
    state: document.getElementById('office-state').textContent,
  };
})()`;

// The HD-2D look. Samples the canvas with HD on, then presses the HD button (it should turn off and be saved).
const HD_TOGGLE = `(() => {
  const t = window.__teddy;
  const btn = document.getElementById('hd-btn');
  const c = document.getElementById('world');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  window.__hdOn = [];
  for (let i = 0; i < d.length; i += 4 * 97) window.__hdOn.push(d[i], d[i + 1], d[i + 2]);
  const out = { tag: btn.tagName, tabIndex: btn.tabIndex, title: btn.title, text: btn.textContent, startEnabled: t.hd.enabled, startPressed: btn.getAttribute('aria-pressed'), startSize: t.worldSize(), startPalette: window.Teddy.art.palette };
  btn.click();
  out.offEnabled = t.hd.enabled;
  out.offPressed = btn.getAttribute('aria-pressed');
  out.offSaved = window.__state ? window.__state.hd : 'nothing saved';
  out.offSize = t.worldSize();
  out.offPalette = window.Teddy.art.palette;
  return out;
})()`;

// With HD off: how many sampled pixels differ visibly from HD on; then HD back on (saved again).
const HD_BACK = `(() => {
  const t = window.__teddy;
  const btn = document.getElementById('hd-btn');
  const c = document.getElementById('world');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const on = window.__hdOn;
  let changed = 0;
  let n = 0;
  for (let i = 0, j = 0; i < d.length && j < on.length; i += 4 * 97, j += 3, n++) {
    if (Math.max(Math.abs(d[i] - on[j]), Math.abs(d[i + 1] - on[j + 1]), Math.abs(d[i + 2] - on[j + 2])) > 10) changed++;
  }
  btn.click();
  return { changed: n ? changed / n : 0, n, backEnabled: t.hd.enabled, backPressed: btn.getAttribute('aria-pressed'), backSaved: window.__state ? window.__state.hd : 'nothing saved', backSize: t.worldSize(), backPalette: window.Teddy.art.palette };
})()`;

// The palette setting: the office view says pastel, and the HD office redraws in the pastels (most sampled pixels
// change), then back to rich.
const PALETTE = `(async () => {
  const art = window.Teddy.art;
  const c = document.getElementById('world');
  const sample = () => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const a = [];
    for (let i = 0; i < d.length; i += 4 * 89) a.push(d[i], d[i + 1], d[i + 2]);
    return a;
  };
  const settle = () => new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150))), 250));
  const out = { start: art.palette };
  const rich = sample();
  window.postMessage({ type: 'office', office: { palette: 'pastel' } }, '*');
  await settle();
  out.after = art.palette;
  const pastel = sample();
  let changed = 0;
  for (let j = 0; j < rich.length; j += 3) {
    if (Math.max(Math.abs(rich[j] - pastel[j]), Math.abs(rich[j + 1] - pastel[j + 1]), Math.abs(rich[j + 2] - pastel[j + 2])) > 10) changed++;
  }
  out.changed = changed / (rich.length / 3);
  window.postMessage({ type: 'office', office: { palette: 'rich' } }, '*');
  await settle();
  out.back = art.palette;
  return out;
})()`;

// The camera. Helpers in the page: where an office point is on screen, and events at a screen point.
const CAM_HELPERS = `(() => {
  const t = window.__teddy;
  const c = document.getElementById('world');
  window.__cam = {
    rect: () => c.getBoundingClientRect(),
    toClient: (x, y) => {
      const r = c.getBoundingClientRect();
      return { clientX: r.left + (t.view.ox + x * t.view.s) / t.view.dpr, clientY: r.top + (t.view.oy + y * t.view.s) / t.view.dpr };
    },
    toWorld: (at) => {
      const r = c.getBoundingClientRect();
      return { x: ((at.clientX - r.left) * t.view.dpr - t.view.ox) / t.view.s, y: ((at.clientY - r.top) * t.view.dpr - t.view.oy) / t.view.s };
    },
    wheel: (at, deltaY) => c.dispatchEvent(new WheelEvent('wheel', { ...at, deltaY, bubbles: true, cancelable: true })),
    dbl: (at) => c.dispatchEvent(new MouseEvent('dblclick', { ...at, bubbles: true })),
    pointer: (type, at) => c.dispatchEvent(new PointerEvent(type, { ...at, pointerId: 7, bubbles: true })),
    key: (key) => document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })),
    state: () => ({ ...t.camera.state, btn: !document.getElementById('cam-btn').hidden, view: { ...t.view }, base: { ...t.base } }),
  };
  return true;
})()`;
const CAM_WHEEL = `(() => {
  const r = window.__cam.rect();
  const at = { clientX: r.left + r.width * 0.7, clientY: r.top + r.height * 0.35 };
  const before = window.__cam.toWorld(at);
  for (let i = 0; i < 4; i++) window.__cam.wheel(at, -120);
  const after = window.__cam.toWorld(at);
  return { ...window.__cam.state(), drift: Math.hypot(after.x - before.x, after.y - before.y) };
})()`;
// Zoomed in: press on empty floor (no bear, nothing clickable) and drag.
const CAM_PAN = `(() => {
  const t = window.__teddy;
  const r = window.__cam.rect();
  const spots = [[224, 7, 74, 32], [262, 204, 124, 46], [110, 306, 20, 40]];
  const boss = t.layout.find((i) => i.type === 'bossDesk');
  if (boss) spots.push([boss.x, boss.y - 8, 76, 27]);
  const free = (p) => !t.sim.hitTest(p.x, p.y) && !spots.some(([x, y, w, h]) => p.x >= x - 4 && p.x < x + w + 4 && p.y >= y - 4 && p.y < y + h + 4);
  let at = null;
  for (let i = 0; i < 50 && !at; i++) {
    const a = { clientX: r.left + r.width * (0.3 + 0.04 * (i % 10)), clientY: r.top + r.height * (0.3 + 0.08 * Math.floor(i / 10)) };
    if (free(window.__cam.toWorld(a))) at = a;
  }
  if (!at) return { error: 'no free floor found' };
  const before = window.__cam.state();
  window.__cam.pointer('pointerdown', at);
  window.__cam.pointer('pointermove', { clientX: at.clientX + 60, clientY: at.clientY + 30 });
  const during = window.__cam.state();
  window.__cam.pointer('pointerup', { clientX: at.clientX + 60, clientY: at.clientY + 30 });
  const after = window.__cam.state();
  return { before, during, after, overlay: [...document.querySelectorAll('.overlay')].some((o) => !o.hidden) };
})()`;

/** The camera: wheel zoom about the pointer, Esc back out, a room, a bear to follow, panning, the keys. */
async function cameraChecks(tab) {
  await tab.evaluate(CAM_HELPERS);
  const wheel = await tab.evaluate(CAM_WHEEL);
  check(
    wheel.z > 1.8 && wheel.z < 2.6 && wheel.drift < 1.5 && wheel.btn,
    `the wheel zooms in about the pointer (zoom ${wheel.z.toFixed(2)}; the spot under it moved ${wheel.drift.toFixed(2)} office px) and shows the Whole office button`,
    `wheel: ${JSON.stringify(wheel)}`,
  );
  await tab.evaluate(`(window.__cam.key('Escape'), true)`);
  await sleep(2600);
  const out = await tab.evaluate('window.__cam.state()');
  check(
    out.z === 1 && out.view.ox === out.base.ox && out.view.oy === out.base.oy && out.view.s === out.base.s && !out.btn,
    'Esc glides back to the whole office (exactly the fitted view) and hides the button',
    `after Esc: ${JSON.stringify(out)}`,
  );
  await tab.evaluate(`(window.__cam.dbl(window.__cam.toClient(522, 300)), true)`);
  await sleep(2600);
  const room = await tab.evaluate('window.__cam.state()');
  check(room.room === 'kitchen' && room.z > 1.3 && Math.abs(room.fx - 522) < 40 && Math.abs(room.fy - 291) < 40, `double-clicking the kitchen glides in to it (zoom ${room.z.toFixed(2)})`, `kitchen: ${JSON.stringify(room)}`);
  console.log(`screenshot: ${await tab.screenshot(path.join(outDir, 'office-hd-zoom-kitchen.png'))}`);
  await tab.evaluate(`(window.__cam.dbl(window.__cam.toClient(522, 300)), true)`);
  await sleep(2600);
  const again = await tab.evaluate('window.__cam.state()');
  check(again.z === 1 && again.room === null, 'double-clicking the same room again comes back out', `again: ${JSON.stringify(again)}`);
  const picked = await tab.evaluate(`(() => {
    const b = [...window.__teddy.sim.bears.values()].find((b) => b.present && !b.lifted && b.y > 70 && b.y < 350);
    if (!b) return null;
    window.__cam.dbl(window.__cam.toClient(b.x, b.y - 12));
    return b.id;
  })()`);
  await sleep(2600);
  const followed = await tab.evaluate(`(() => {
    const s = window.__cam.state();
    const b = window.__teddy.sim.bears.get(${JSON.stringify(picked)});
    const r = window.__cam.rect();
    const p = b ? window.__cam.toClient(b.x, b.y - 16) : { clientX: 0, clientY: 0 };
    return { ...s, dx: (p.clientX - r.left) / r.width - 0.5, dy: (p.clientY - r.top) / r.height - 0.5 };
  })()`);
  check(
    picked && followed.follow === picked && followed.z > 2 && Math.abs(followed.dx) < 0.25 && Math.abs(followed.dy) < 0.3,
    `double-clicking ${picked} zooms in and follows it (it's near the middle: ${followed.dx.toFixed(2)}, ${followed.dy.toFixed(2)})`,
    `follow: ${JSON.stringify({ picked, followed })}`,
  );
  console.log(`screenshot: ${await tab.screenshot(path.join(outDir, 'office-hd-follow.png'))}`);
  const pan = await tab.evaluate(CAM_PAN);
  check(
    !pan.error && pan.during.follow === null && pan.during.pan && !pan.after.pan && (pan.before.fx - pan.during.fx > 3 || pan.before.fy - pan.during.fy > 3) && !pan.overlay,
    'zoomed in, dragging the floor pans the camera (and stops following the bear)',
    `pan: ${JSON.stringify(pan)}`,
  );
  await tab.evaluate(`(window.__cam.key('0'), true)`);
  await sleep(2600);
  const zero = await tab.evaluate('window.__cam.state()');
  await tab.evaluate(`(window.__cam.key('+'), true)`);
  const plus = await tab.evaluate('window.__cam.state()');
  await tab.evaluate(`(window.__cam.key('Escape'), true)`);
  await sleep(2600);
  const done = await tab.evaluate('window.__cam.state()');
  check(zero.z === 1 && plus.tz > 1.2 && done.z === 1, 'the keys: 0 shows the whole office, + zooms in, Esc comes back out', `keys: ${JSON.stringify({ zero, plus, done })}`);
}

/** A cinematic move: finished work for your in-tray brings the camera in to follow the bear; using the office ends it. */
async function cinematicChecks(tab) {
  await tab.evaluate(CAM_HELPERS);
  const event = (id, title) => `window.postMessage({ type: 'event', event: { kind: 'taskEnded', bearId: ${JSON.stringify(id)}, outcome: 'done', createdBy: 'you', title: ${JSON.stringify(title)} } }, '*')`;
  const first = await tab.evaluate(`(() => { const b = [...window.__teddy.sim.bears.values()].find((b) => b.present && !b.lifted); return b ? b.id : null; })()`);
  await tab.evaluate(`(${event(first, 'Preview: finished work')}, true)`);
  await sleep(500);
  const s1 = await tab.evaluate('window.__cam.state()');
  check(first && s1.cine && s1.follow === first && s1.tz > 2, `finished work for your in-tray: the camera glides in to follow ${first}`, `cinematic: ${JSON.stringify({ first, s1 })}`);
  const second = await tab.evaluate(`(() => { const b = [...window.__teddy.sim.bears.values()].find((b) => b.present && !b.lifted && b.id !== ${JSON.stringify(first)}); return b ? b.id : null; })()`);
  if (second) await tab.evaluate(`(${event(second, 'Preview: more work')}, true)`);
  await sleep(2200);
  const s2 = await tab.evaluate('window.__cam.state()');
  check(s2.follow === first, 'a second one straight after is held back (at most one a minute)', `second: ${JSON.stringify({ second, s2 })}`);
  console.log(`screenshot: ${await tab.screenshot(path.join(outDir, 'office-hd-cinematic.png'))}`);
  await tab.evaluate(`(window.__cam.key('Shift'), true)`);
  await sleep(2600);
  const s3 = await tab.evaluate('window.__cam.state()');
  check(!s3.cine && s3.z === 1, 'using the office (a key) ends the cinematic move and the camera glides back out', `after a key: ${JSON.stringify(s3)}`);
}

// Frame intervals (ms) over a few seconds, to see what the whole frame costs.
const FRAMES_START = `(() => {
  window.__frames = [];
  window.__framesOn = true;
  const tick = (ts) => {
    window.__frames.push(ts);
    if (window.__framesOn) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return true;
})()`;
const FRAMES_STOP = `(() => {
  window.__framesOn = false;
  const f = window.__frames;
  const gaps = f.slice(1).map((t, i) => t - f[i]).sort((a, b) => a - b);
  return gaps.length ? { n: gaps.length, median: +gaps[Math.floor(gaps.length / 2)].toFixed(1) } : { n: 0, median: 0 };
})()`;

// The DevTools client (launch, openTab) is in cdp.js, shared with the look test.

// ---- run --------------------------------------------------------------------------------------------------

const pages = {
  day: page('day', { dark: false, at: DAY, statuses: DAY_STATUS }),
  reply: page('reply', { dark: false, at: DAY, statuses: DAY_STATUS, drawer: 'mortimer' }),
  night: page('night', { dark: true, at: NIGHT, statuses: NIGHT_STATUS, drawer: 'barnaby' }),
  build: page('build', { dark: false, at: DAY, statuses: DAY_STATUS }),
  hdMorning: page('hd-morning', { dark: false, at: MORNING, statuses: DAY_STATUS }),
  hdMorningDark: page('hd-morning-dark', { dark: true, at: MORNING, statuses: DAY_STATUS }),
  hdGolden: page('hd-golden', { dark: false, at: GOLDEN, statuses: DAY_STATUS }),
  hdGoldenDark: page('hd-golden-dark', { dark: true, at: GOLDEN, statuses: DAY_STATUS }),
  hdNight: page('hd-night', { dark: true, at: LATE, statuses: NIGHT_STATUS }),
  hdNightLight: page('hd-night-light', { dark: false, at: LATE, statuses: NIGHT_STATUS }),
  hdOff: page('hd-off', { dark: false, at: DAY, statuses: DAY_STATUS, hd: false }),
};

if (!browser) {
  console.log(`No Edge or Chrome found (set TEDDY_BROWSER). Open these in a browser instead:\n  ${Object.values(pages).join('\n  ')}`);
  process.exit(0);
}
if (typeof WebSocket !== 'function') {
  console.log('This preview needs Node 22 or later (built-in WebSocket).');
  process.exit(1);
}

let failures = 0;
const check = (ok, good, bad) => {
  console.log(ok ? `ok: ${good}` : `FAIL ${bad}`);
  if (!ok) failures++;
};
const SIZE = { width: 1400, height: 900 };
const ready = `window.__teddy && window.__teddy.sim.bears.size === ${roster.length}`;
// More desk bears than the default office has desks (three, besides the PA's) and a desk is added, then saved.
const deskBears = roster.filter((b) => (b.home || 'desk') === 'desk').length;

/** The HD-2D look: the button, what it remembers, what it costs, and screenshots on and off at three times of day. */
async function hdScenes(cdp, problems) {
  const scenes = [
    ['hdMorning', 'morning', 'day'],
    ['hdMorningDark', 'morning-dark', 'day'],
    ['hdGolden', 'golden', 'golden'],
    ['hdGoldenDark', 'golden-dark', 'golden'],
    ['hdNight', 'night', 'night'],
    ['hdNightLight', 'night-light', 'night'],
  ];
  for (const [key, label, phase] of scenes) {
    const tab = await openTab(cdp, toFileUrl(pages[key]), SIZE, problems);
    await tab.waitFor(ready);
    await sleep(3000);
    // Before anything is pressed in this page (cinematic moves wait until you've left the office alone a while).
    if (label === 'golden') await cinematicChecks(tab);
    if (label === 'morning') {
      // What the HD passes cost per frame (each pass flushed, so the drawing itself is counted), and the frame rate.
      await tab.evaluate(FRAMES_START);
      await sleep(3000);
      const fpsOn = await tab.evaluate(FRAMES_STOP);
      await tab.evaluate('(window.__teddy.hd.measure(true), true)');
      await sleep(5000);
      const cost = await tab.evaluate('(() => { const c = window.__teddy.hd.costs(); window.__teddy.hd.measure(false); return c; })()');
      const canvas = await tab.evaluate(`[document.getElementById('world').width, document.getElementById('world').height]`);
      const parts = ['light', 'lens', 'backdrop', 'overlay'].map((p) => `${p} ${cost[p].median}`).join(', ');
      console.log(`HD frame cost at ${canvas.join('x')}: median ${cost.total.median} ms, 95th percentile ${cost.total.p95} ms over ${cost.total.n} frames (medians: ${parts}); frame interval median ${fpsOn.median} ms`);
      check(cost.total.n >= 20, `the HD frame cost is recorded (${cost.total.n} frames)`, `HD frame cost: ${JSON.stringify(cost)}`);
      if (cost.total.median > 6) console.log(`note: the HD passes took ${cost.total.median} ms (median) here; the aim is under 6 ms`);
    }
    const shownPhase = await tab.evaluate('window.__teddy.hd.phase');
    check(shownPhase === phase, `HD lights the ${label} office for ${phase}`, `${label}: phase ${shownPhase}, expected ${phase}`);
    console.log(`screenshot: ${await tab.screenshot(path.join(outDir, `office-hd-${label}.png`))}`);
    if (label === 'morning') {
      const on = await tab.evaluate(HD_TOGGLE);
      check(
        on.tag === 'BUTTON' && on.tabIndex === 0 && on.title === 'HD-2D look on/off' && on.startEnabled === true && on.startPressed === 'true',
        'HD is on by default, on a keyboard-reachable button that says so (aria-pressed)',
        `button ${JSON.stringify(on)}`,
      );
      check(on.offEnabled === false && on.offPressed === 'false' && on.offSaved === false, 'pressing HD turns it off, flips aria-pressed and saves it with setState', `after pressing: ${JSON.stringify(on)}`);
      check(
        JSON.stringify(on.startSize) === '[1280,768]' && JSON.stringify(on.offSize) === '[640,384]' && on.startPalette === 'rich' && on.offPalette === 'pastel',
        'HD draws the office at twice the density (1280x768) in the rich palette; off, the original 640x384 in the pastels',
        `density/palette: ${JSON.stringify({ startSize: on.startSize, offSize: on.offSize, startPalette: on.startPalette, offPalette: on.offPalette })}`,
      );
      await sleep(900);
      console.log(`screenshot: ${await tab.screenshot(path.join(outDir, `office-hd-${label}-off.png`))}`);
      const back = await tab.evaluate(HD_BACK);
      check(back.changed > 0.3, `HD on and off draw visibly different pixels (${Math.round(back.changed * 100)}% of ${back.n} samples)`, `only ${Math.round(back.changed * 100)}% of samples differ`);
      check(back.backEnabled === true && back.backPressed === 'true' && back.backSaved === true, 'pressing HD again turns it back on and saves that', `after pressing again: ${JSON.stringify(back)}`);
      check(JSON.stringify(back.backSize) === '[1280,768]' && back.backPalette === 'rich', 'back on, it is 1280x768 and rich again', `back: ${JSON.stringify({ size: back.backSize, palette: back.backPalette })}`);
      await sleep(900);
      const palette = await tab.evaluate(PALETTE);
      check(
        palette.start === 'rich' && palette.after === 'pastel' && palette.changed > 0.25 && palette.back === 'rich',
        `the palette setting redraws the office in the pastels (${Math.round(palette.changed * 100)}% of samples change) and back`,
        `palette: ${JSON.stringify(palette)}`,
      );
      await cameraChecks(tab);
      await tab.evaluate(FRAMES_START);
      await tab.evaluate(`(document.getElementById('hd-btn').click(), true)`);
      await sleep(3000);
      const fpsOff = await tab.evaluate(FRAMES_STOP);
      console.log(`frame interval median with HD off: ${fpsOff.median} ms`);
    } else {
      await tab.evaluate(`(document.getElementById('hd-btn').click(), true)`);
      await sleep(900);
      console.log(`screenshot: ${await tab.screenshot(path.join(outDir, `office-hd-${label}-off.png`))}`);
    }
    await tab.close();
  }
  // Turned off last time: the office opens with HD off.
  const off = await openTab(cdp, toFileUrl(pages.hdOff), SIZE, problems);
  await off.waitFor(ready);
  await sleep(2500);
  const restored = await off.evaluate(`[window.__teddy.hd.enabled, document.getElementById('hd-btn').getAttribute('aria-pressed')]`);
  check(JSON.stringify(restored) === '[false,"false"]', 'HD turned off last time stays off (restored from getState)', `restored ${JSON.stringify(restored)}`);
  console.log(`screenshot: ${await off.screenshot(path.join(outDir, 'office-hd-off.png'))}`);
  await off.close();
}

(async () => {
  const watchdog = setTimeout(() => {
    console.log('FAIL the preview took too long');
    process.exit(1);
  }, 600000);
  const cdp = await launchBrowser(browser);
  const problems = [];
  try {
    if (process.env.TEDDY_PREVIEW === 'hd') {
      await hdScenes(cdp, problems);
      return;
    }
    // Daytime: watch for a while, then poke at it.
    const day = await openTab(cdp, toFileUrl(pages.day), SIZE, problems);
    await day.waitFor(ready);
    await sleep(1500);
    await day.evaluate(`(window.__first = ${WHERE}, true)`);
    await sleep(8000);
    console.log(`screenshot: ${await day.screenshot(path.join(outDir, 'office-day.png'))}`);
    const r = await day.evaluate(DAY_STATE);
    check(r.colours > 40, `the canvas draws the office (${r.colours} colours sampled)`, `canvas looks blank (${r.colours} colours)`);
    check(r.present.length === roster.length, `all ${roster.length} bears are in during office hours`, `bears in: ${r.present.join(', ')}`);
    check(r.moved.length >= 3, `bears move about (${r.moved.length} moved in 8 seconds)`, `only ${r.moved.length} bears moved`);
    check(['pito', 'barnaby'].every((id) => r.typing.includes(id)), 'working bears type at their desks', `typing: ${r.typing.join(', ')}`);
    check(r.state.startsWith(`Open · ${roster.length} in`), `the bar shows the office open (${r.state})`, `bar says: ${r.state}`);
    const l = r.layout;
    check(l.stage > l.viewport * 0.7 && Math.abs(l.bottomBar - l.viewport) <= 2, `the office fills the panel (${l.stage}px of ${l.viewport}px)`, `layout ${JSON.stringify(l)}`);

    const a = await day.evaluate(DAY_ACTIONS);
    check(!!a.drawer && a.drawer === a.clicked, `clicking a bear opens its panel (${a.drawer})`, `clicked ${a.clicked}, panel showed ${a.drawer}`);
    check(a.drawerFits, 'with the panel open the office shrinks to fit beside it', 'the panel covers the office');
    check(a.lifted === true && a.dragged === true, 'a bear can be picked up and dropped somewhere else', `lifted ${a.lifted}, dragged ${a.dragged}`);
    check(a.tray === 5 && a.board === 4 && a.trayClosed, 'the in-tray (5) and corkboard (4) open, one at a time', `tray ${a.tray}, board ${a.board}, tray closed ${a.trayClosed}`);
    check(
      JSON.stringify(a.trayKinds) === JSON.stringify(['tray-plan', 'tray-approval', 'tray-needsYou', 'tray-notice', 'tray-result']) && a.attention,
      "the in-tray shows today's plan, a Data Desk reply to OK, a task that needs you, a draft notice and a result, and asks for attention",
      `in-tray: ${JSON.stringify(a.trayKinds)}, attention ${a.attention}`,
    );
    check(a.planRows === 3 && /Kai moved the QBR/.test(a.planBriefing), 'the plan lists its three items and the briefing', `plan rows ${a.planRows}, briefing "${a.planBriefing}"`);
    check(a.approvalText === 'Which stores should the list include?', 'a Data Desk reply shows the words that would be sent', `approval text "${a.approvalText}"`);
    check(
      JSON.stringify(a.councilLines) === JSON.stringify(['⚖️ The council passed it: Clear and polite; nobody blocks.', '⚖️ The council passed it after 2 rounds: The merge rule is sourced now; nobody blocks.']) &&
        JSON.stringify(a.openCouncil) === '["C-0003"]',
      "what the council reviewed shows its verdict, and the council's review opens from the in-tray",
      `council lines ${JSON.stringify(a.councilLines)}, opened ${JSON.stringify(a.openCouncil)}`,
    );
    const decisions = a.decisions.map((m) => `${m.type}:${m.taskId || (m.taskIds || []).join('+') || m.approvalId}`);
    check(
      JSON.stringify(decisions) === JSON.stringify(['dropProposal:T-0013', 'okPlan:T-0013+T-0014', 'approve:A-0003', 'dismissApproval:A-0002']),
      'leaving out, OK-ing the plan, OK-ing a reply and "Seen" send the right messages',
      `decisions: ${JSON.stringify(decisions)}`,
    );
    check(/^The Data Desk \(TEST mode\): 3 open tickets/.test(a.screenTip) && a.ddRows === 3 && /^TEST mode/.test(a.ddStatus), 'the big screen shows your Data Desk tickets', `tip "${a.screenTip}", rows ${a.ddRows}, status "${a.ddStatus}"`);
    check(/^The post box: Pito last checked at .* \(7 new today\)/.test(a.postTip) && a.checkMail, 'the post box shows the last check and clicking it sends Pito for the post', `tip "${a.postTip}", checkMail ${a.checkMail}`);
    check(a.overlayClear, 'with the panel open, the corkboard sits over the office, not the panel', 'the corkboard overlaps the side panel');
    check(a.customise === 2, 'the bear maker sends fur and accessory changes', `customise messages: ${a.customise}`);
    check(JSON.stringify(a.sound) === '[true]', 'the sound button turns sound on', `setSound messages: ${JSON.stringify(a.sound)}`);
    if (deskBears <= 3) check(!a.posted.includes('saveLayout'), 'the default office needs no layout save', `posted: ${a.posted.join(', ')}`);
    else check(a.posted.filter((m) => m === 'saveLayout').length === 1, `the default office adds a desk for the extra desk bear and saves it once (${deskBears} desk bears)`, `posted: ${a.posted.join(', ')}`);

    // The bears act out a post round and a Data Desk stand-up.
    await day.evaluate(sendEvent({ kind: 'mailCheck', bearId: 'pito' }));
    await sleep(400);
    const going = await day.evaluate(bearPlan('pito'));
    check(going.gotos[0] === 'post' && going.says.some((s) => /Checking the post/.test(s)), 'Pito walks to the post box to check the mail', `Pito: ${JSON.stringify(going)}`);
    // In real use the answer comes after the bridge has fetched (10 seconds or more), with him waiting at the post box.
    for (let i = 0; i < 60 && !(await day.evaluate(AT_POST_BOX)); i++) await sleep(250);
    await day.evaluate(sendEvent({ kind: 'mailBack', bearId: 'pito', count: 2 }));
    await sleep(400);
    const back = await day.evaluate(bearPlan('pito'));
    check(back.says.includes('2 new emails!') && back.gotos.includes('seat:desk-pa'), 'he comes back with "2 new emails!" and heads to his desk', `Pito: ${JSON.stringify(back)}`);
    await day.evaluate(sendEvent({ kind: 'standup', bearId: 'pito', where: 'screen', title: 'DD-0045' }));
    await sleep(400);
    const lead = await day.evaluate(bearPlan('pito'));
    const gathered = await day.evaluate(STANDUP);
    check(
      /^standup:/.test(lead.gotos[0]) && lead.says.some((s) => /New on the Data Desk: DD-0045/.test(s)) && gathered >= 3,
      `the free bears gather at the screen for a stand-up (${gathered})`,
      `lead: ${JSON.stringify(lead)}, gathered ${gathered}`,
    );
    await sleep(3500);
    console.log(`screenshot: ${await day.screenshot(path.join(outDir, 'office-standup.png'))}`);
    await sleep(1200);
    console.log(`screenshot: ${await day.screenshot(path.join(outDir, 'office-day-panel.png'))}`);
    // The in-tray on its own, for the record.
    await day.evaluate(`(document.querySelector('[data-action="close"]').click(), document.getElementById('intray-pill').click(), true)`);
    await sleep(800);
    console.log(`screenshot: ${await day.screenshot(path.join(outDir, 'office-intray.png'))}`);

    // The Work board: everyone's lists, what happened to each email, the activity log.
    await day.evaluate(WORK_OPEN);
    await sleep(600);
    const w = await day.evaluate(WORK_STATE);
    check(w.open && JSON.stringify(w.cards) === JSON.stringify(['Pito', 'Barnaby', 'Beatrix']), `the Work board shows the bears with work today (${w.cards.join(', ')})`, `open ${w.open}, cards ${JSON.stringify(w.cards)}`);
    check(/^No work yet today: Mortimer, Ursula Doubtfire\.$/.test(w.quiet), 'and lists the quiet ones in a line', `quiet "${w.quiet}"`);
    check(/^T-0021 · Summarise the October actuals/.test(w.now) && w.waitingOk === 1 && w.results === 3, 'with what each is doing now, what waits for your OK and results to open', `now "${w.now}", ok buttons ${w.waitingOk}, results ${w.results}`);
    check(
      w.emails === 3 && w.chips[1].some((c) => /→ Beatrix \(T-0020, done\)/.test(c)) && w.chips[2].some((c) => /Data Desk ticket \(waiting for your OK\)/.test(c)),
      "and what Pito did with each of today's emails",
      `emails ${w.emails}, chips ${JSON.stringify(w.chips)}`,
    );
    const head = (start) => w.postHead.find((h) => h.startsWith(start)) || '';
    check(w.activity === 4 && /^Today: 61\.4k of 2M tokens$/.test(w.usage) && /^The post today: 3 emails, 2 rounds, 18\.9k tokens$/.test(head('The post today')), 'with the activity log and what today has cost', `activity ${w.activity}, usage "${w.usage}", heads ${JSON.stringify(w.postHead)}`);
    check(
      head('The council') === 'The council: 1 with it now, 1 verdict today' &&
        JSON.stringify(w.councilRows) === JSON.stringify(['C-0005 · Work: Outline the 20-minute dashboard overview for the 19th', 'C-0003 · Work: Check the Otherclient margins']) &&
        JSON.stringify(w.councilLabels) === '["⚖️ Council: SHIP"]',
      "and what's with the council, today's verdicts, and each task's council label",
      `head "${head('The council')}", rows ${JSON.stringify(w.councilRows)}, labels ${JSON.stringify(w.councilLabels)}`,
    );
    const b = w.bau;
    check(
      !!b &&
        JSON.stringify(w.postHead.slice(0, 3).map((h) => h.split(':')[0])) === JSON.stringify(['The team', 'Routine work (BAU), with Bearistotle', 'The council']) &&
        b.head === 'Routine work (BAU), with Bearistotle: 2 late or broken, 1 due today, 2 done or fine, 1 to confirm' &&
        JSON.stringify(b.groups) ===
          JSON.stringify([
            ['Late or broken (2)', true],
            ['Due today (1)', true],
            ['Due time passed: needs a mark (1)', true],
            ['Coming up (1)', false],
            ['Done or fine this period (2)', false],
          ]),
      "the Work board shows the routine work after the team: late and today's pieces open, the rest folded",
      `bau ${JSON.stringify(b && { head: b.head, groups: b.groups })}, heads ${JSON.stringify(w.postHead)}`,
    );
    check(
      !!b &&
        b.items[0][0] === 'BAU-001 · ROI morning pull' &&
        /Re-run offered$/.test(b.items[0][1]) &&
        /^Client · Weekly · due Thu 14:00 · Due · Draft saved$/.test(b.items[2][1]) &&
        b.h4[0] === "This week's improvements: 1 of 3" &&
        /^Bearistotle's latest round: BAU morning round \(Done, .+\)$/.test(b.h4[1]) &&
        JSON.stringify(b.round) === '[["Open the round","T-0024"]]',
      "with what the office has prepared (a draft, a re-run), the week's improvements and his latest round",
      `items ${JSON.stringify(b && b.items)}, h4 ${JSON.stringify(b && b.h4)}, round ${JSON.stringify(b && b.round)}`,
    );
    check(
      !!b && JSON.stringify(b.cmds) === '["bauCheck","bauMorning","bauExport","bauOpen"]' && JSON.stringify(w.commands) === '["bauCheck"]',
      'and Check now asks the extension to check the register',
      `cmds ${JSON.stringify(b && b.cmds)}, commands ${JSON.stringify(w.commands)}`,
    );
    const marks = [...['BAU-001', 'BAU-050', 'BAU-020', 'BAU-031'].flatMap((id) => [`${id}:done:Mark done`, `${id}:skipped:Skip this time`]), 'BAU-010:undo:Undo mark'];
    check(
      !!b && JSON.stringify(b.marks) === JSON.stringify(marks) && JSON.stringify(w.bauMarks) === '["BAU-031:done","BAU-010:undo"]',
      "every piece that isn't done or fine can be marked done or skipped for this period, a mark can be undone, and each tells the extension",
      `marks ${JSON.stringify(b && b.marks)}, posted ${JSON.stringify(w.bauMarks)}`,
    );
    check(JSON.stringify(w.okTasks) === '["T-0023"]' && JSON.stringify(w.workOpen) === '[true]', 'OK on the Work board OKs that one task; opening it asks for live updates', `okTasks ${JSON.stringify(w.okTasks)}, workOpen ${JSON.stringify(w.workOpen)}`);
    console.log(`screenshot: ${await day.screenshot(path.join(outDir, 'office-work.png'))}`);
    await day.evaluate(`(document.querySelector('#work-body .work-bau').scrollIntoView({ block: 'start' }), true)`);
    await sleep(200);
    console.log(`screenshot: ${await day.screenshot(path.join(outDir, 'office-work-bau.png'))}`);
    const closed = await day.evaluate(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), window.__posted.filter((m) => m.type === 'workOpen').map((m) => m.open))`);
    check(JSON.stringify(closed) === '[true,false]', 'closing the Work board stops the updates', `workOpen ${JSON.stringify(closed)}`);
    await day.close();

    // Replying: Mortimer stopped at the step limit and is waiting for you.
    const reply = await openTab(cdp, toFileUrl(pages.reply), SIZE, problems);
    await reply.waitFor(ready);
    await reply.waitFor(`!!document.querySelector('#drawer-current .task')`);
    await sleep(600);
    const rp = await reply.evaluate(REPLY_PANEL);
    check(
      rp.name === 'Mortimer' && JSON.stringify(rp.continue) === '["Continue","T-0006"]' && /secondary/.test(rp.clear || ''),
      'a bear waiting on a task has Continue right under its message (Clear steps back)',
      `panel ${rp.name}, continue ${JSON.stringify(rp.continue)}, clear "${rp.clear}"`,
    );
    check(
      rp.currentTitle === 'Waiting for you' && JSON.stringify(rp.cardButtons) === '["Reply"]' && rp.recentButtons.includes('Reply'),
      'the task it waits on shows under "Waiting for you", with Reply (and no second Continue)',
      `title "${rp.currentTitle}", card ${JSON.stringify(rp.cardButtons)}, recent ${JSON.stringify(rp.recentButtons)}`,
    );
    check(rp.model === 'Claude Sonnet 5.5', 'the panel names the model the bear uses', `model "${rp.model}"`);
    check(
      JSON.stringify(rp.retried) === '["T-0006"]' && rp.label === 'Reply to Mortimer' && /carries on with it, with your reply/.test(rp.bar || '') && rp.send === 'Reply and continue',
      'Continue sends Continue; Reply turns the text box into a reply to Mortimer about that task',
      `retried ${JSON.stringify(rp.retried)}, label "${rp.label}", bar "${rp.bar}", send "${rp.send}"`,
    );
    check(JSON.stringify(rp.replies) === JSON.stringify([['T-0006', 'Keep going: just refresh_sales.py']]), 'sending the reply sends it for that task', `replies ${JSON.stringify(rp.replies)}`);
    await reply.evaluate(`(window.postMessage({ type: 'sent', bearId: 'mortimer', taskId: 'T-0006', replyTo: 'T-0006', continued: true }, '*'), true)`);
    await sleep(300);
    const rs = await reply.evaluate(REPLY_SENT);
    check(
      rs.hint === "Added to T-0006, and it's going again." && rs.label === 'Send a task' && rs.bar && rs.send === 'Send task',
      'once sent, it says the task is going again and the box goes back to new tasks',
      `hint "${rs.hint}", label "${rs.label}", bar hidden ${rs.bar}, send "${rs.send}"`,
    );
    check(
      rs.doneLabel === 'Reply to Mortimer' && /as a new task/.test(rs.doneBar) && rs.doneSend === 'Send reply',
      'a reply to finished work is a follow-up, and says so',
      `label "${rs.doneLabel}", bar "${rs.doneBar}", send "${rs.doneSend}"`,
    );
    console.log(`screenshot: ${await reply.screenshot(path.join(outDir, 'office-reply.png'))}`);
    const re = await reply.evaluate(REPLY_ELSEWHERE);
    check(re.cancelled, 'Cancel reply puts the box back', 'the reply mode stayed on');
    check(
      re.trayReply && JSON.stringify(re.trayPanel) === JSON.stringify(['Barnaby', 'Reply to Barnaby', 'Send reply', true]),
      "Reply on a result in the in-tray opens that bear's panel, ready to reply",
      `tray reply ${re.trayReply}, panel ${JSON.stringify(re.trayPanel)}`,
    );
    check(JSON.stringify(re.needsButtons) === JSON.stringify(['Continue', 'Reply', 'Open Mortimer']), 'a task that needs you in the in-tray has Continue and Reply', `buttons ${JSON.stringify(re.needsButtons)}`);
    await reply.evaluate(WORK_OPEN);
    await sleep(600);
    const wr = await reply.evaluate(WORK_REPLY);
    check(
      JSON.stringify(wr.retry) === '[["Continue","T-0017"]]' && wr.replies === 6 && JSON.stringify(wr.panel) === JSON.stringify(['Beatrix', 'Reply to Beatrix', 'Send reply', true]),
      'the Work board has Continue on stopped work and Reply on the rest; Reply opens the bear, ready to reply',
      `retry ${JSON.stringify(wr.retry)}, replies ${wr.replies}, panel ${JSON.stringify(wr.panel)}`,
    );
    await reply.close();

    // Night: the office is dark; the night shift and Barnaby (who has work) are in.
    const night = await openTab(cdp, toFileUrl(pages.night), SIZE, problems);
    await night.waitFor(ready);
    await sleep(9000);
    const n = await night.evaluate(NIGHT_STATE);
    check(JSON.stringify(n.present) === JSON.stringify(['barnaby', 'beartholemew', 'pito']), 'at night only Pito, Beartholemew and Barnaby (who has work) are in', `night: ${JSON.stringify(n.present)}`);
    check(n.typing.includes('barnaby'), 'Barnaby is typing at his desk at night', `typing: ${n.typing}`);
    check(/^Night shift/.test(n.state), `the bar shows the night shift (${n.state})`, `bar says: ${n.state}`);
    console.log(`screenshot: ${await night.screenshot(path.join(outDir, 'office-night.png'))}`);
    await night.close();

    // Build mode: the furniture catalogue.
    const build = await openTab(cdp, toFileUrl(pages.build), SIZE, problems);
    await build.waitFor(ready);
    await build.evaluate(`(document.getElementById('build-btn').click(), true)`);
    await sleep(1500);
    const items = await build.evaluate(`document.querySelectorAll('#catalogue-items .cat-item').length`);
    check(items >= 15, `build mode shows the furniture catalogue (${items} items)`, `catalogue items: ${items}`);
    console.log(`screenshot: ${await build.screenshot(path.join(outDir, 'office-build.png'))}`);
    await build.close();

    // The HD-2D look.
    await hdScenes(cdp, problems);
  } catch (err) {
    check(false, '', err && err.stack ? err.stack : String(err));
  } finally {
    check(problems.length === 0, 'no CSP violations or script errors', `console:\n  ${problems.join('\n  ')}`);
    await cdp.close();
    clearTimeout(watchdog);
    // Exit now: the browser's helper processes can hold its output open for a while after it has gone.
    process.exit(failures ? 1 : 0);
  }
})();
