// End-to-end smoke test: runs the compiled extension (out/) against a fake 'vscode' module and scripted
// fake Copilot models, in a temporary copy of sample-workspace. Run with: npm run smoke (after npm run compile).
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert/strict');
const Module = require('module');

const root = path.resolve(__dirname, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const fake = require('./fake-vscode');
const { LanguageModelTextPart: Text, LanguageModelToolCallPart: Call } = fake;

let env;
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return env.vscode;
  return originalLoad.call(this, request, ...rest);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what, fn, timeout = 8000) {
  const start = Date.now();
  for (;;) {
    let ok;
    try {
      ok = await fn();
    } catch {
      ok = false;
    }
    if (ok) return ok;
    if (Date.now() - start > timeout) throw new Error('Timed out waiting for: ' + what);
    await sleep(25);
  }
}

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'teddy-smoke-'));
fs.cpSync(path.join(root, 'sample-workspace'), ws, { recursive: true, filter: (s) => !s.includes('.teddy-office') });
const officeDir = path.join(ws, '.teddy-office');
const tasksPath = path.join(officeDir, 'tasks.json');
const bearFile = (id, f) => path.join(officeDir, 'bears', id, f);
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const tasks = () => readJson(tasksPath);
const byTitle = (title) => tasks().find((t) => t.title === title);
const statusOf = (title) => (byTitle(title) || {}).status;
const state = (id) => readJson(bearFile(id, 'state.json'));
const notes = (id) => fs.readFileSync(bearFile(id, 'notes.md'), 'utf8');
const board = () => fs.readFileSync(path.join(officeDir, 'board.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const logOf = (id) => fs.readFileSync(bearFile(id, 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// Email and the Data Desk go through a fake bridge (scripts/smoke/fake-bridge.js): never the real Outlook or Data Desk.
const bridgeState = path.join(ws, '..', `${path.basename(ws)}-bridge.json`);
const bridgeLog = path.join(ws, '..', `${path.basename(ws)}-bridge.jsonl`);
process.env.TEDDY_FAKE_BRIDGE = bridgeState;
const setBridge = (patch) => {
  const current = fs.existsSync(bridgeState) ? readJson(bridgeState) : { logFile: bridgeLog };
  fs.writeFileSync(bridgeState, JSON.stringify({ ...current, ...patch }));
};
setBridge({});
// Where the BAU register workbook would go (the fake bridge never writes it).
const exportDir = path.join(ws, '..', `${path.basename(ws)}-export`);
const bridgeCalls = (command) =>
  (fs.existsSync(bridgeLog) ? fs.readFileSync(bridgeLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter(
    (c) => !command || c.command === command,
  );
const officeJson = (rel) => {
  const p = path.join(officeDir, ...rel.split('/'));
  return fs.existsSync(p) ? readJson(p) : null;
};
const mailMessage = (entryId, receivedAt, subject, body, extra = {}) => ({
  entryId,
  storeId: 'store',
  conversationId: null,
  receivedAt,
  from: { name: 'Ada Brook', address: 'ada@example.com' },
  to: [{ name: 'the owner', address: 'owner@example.com' }],
  cc: [],
  subject,
  body,
  history: '',
  importance: 'normal',
  unread: true,
  flagged: false,
  categories: '',
  meeting: false,
  attachments: [],
  ...extra,
});
const minutesAgo = (n) => new Date(Date.now() - n * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const NO_FOLDERS = { needsAction: '', draftReady: '', fyi: '', noAction: '', done: '' };

const requests = [];
let behaviour;
const complete = (ctx, result) => [new Call(`done-${ctx.step}`, 'complete_task', { result: result ?? `Done by ${ctx.bear}` })];
function defaultBehaviour(ctx) {
  if (ctx.first.includes('tidying your own long-term notes')) return [new Text('- Compacted fact one.\n- Compacted fact two.')];
  return complete(ctx);
}
const hangUntilCancelled = (ctx) => new Promise((resolve) => ctx.token.onCancellationRequested(() => resolve([new Text('cancelled')])));

function makeModel(id) {
  return {
    id,
    family: id,
    name: 'Fake ' + id,
    vendor: 'copilot',
    version: '1',
    maxInputTokens: 128000,
    async countTokens(text) {
      return Math.ceil(String(text).length / 4);
    },
    async sendRequest(messages, options, token) {
      const first = messages[0].content.map((p) => p.value || '').join('');
      const ctx = {
        messages,
        options: options || {},
        first,
        bear: (/You are (\w+)/.exec(first) || [])[1],
        title: (/\nTitle: (.*)\n?/.exec(first) || [])[1],
        step: messages.filter((m) => m.role === 2).length + 1,
        token,
      };
      requests.push(ctx);
      const parts = await behaviour(ctx);
      return {
        stream: (async function* () {
          for (const p of parts) {
            if (token && token.isCancellationRequested) throw new Error('Canceled');
            yield p;
          }
        })(),
        text: (async function* () {
          for (const p of parts) if (p instanceof Text) yield p.value;
        })(),
      };
    },
  };
}

function freshEnv() {
  env = fake.create(pkg);
  env.state.folders = [{ uri: env.Uri.file(ws), name: 'sample-workspace', index: 0 }];
  env.context.extensionUri = env.Uri.file(root);
  env.state.models = [makeModel('gpt-5-mini'), makeModel('gpt-4.1')];
  env.state.config['teddyOffice.python'] = [process.execPath, path.join(__dirname, 'fake-bridge.js')];
  // Research reads the web: off unless a scenario turns it on (with fetch stubbed).
  env.state.config['teddyOffice.research.enabled'] = false;
  // The council reviews work before the in-tray: off unless a scenario turns it on, so results come straight to you.
  env.state.config['teddyOffice.council.enabled'] = false;
  // Bearistotle's own clock stays out of the way: his rounds start only when a scenario asks for them.
  env.state.config['teddyOffice.bau.morningRoundAt'] = '23:59';
  env.state.config['teddyOffice.bau.improvementRoundAt'] = '23:59';
  env.state.config['teddyOffice.bau.discoverMonthly'] = false;
  env.state.config['teddyOffice.bau.exportFolder'] = exportDir;
  // The summary email goes only when a scenario asks for one (its own clock would add bridge calls at any time).
  env.state.config['teddyOffice.summary.enabled'] = false;
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(path.join(root, 'out') + path.sep)) delete require.cache[key];
  }
  return require(path.join(root, 'out/extension.js'));
}

const results = [];
// SMOKE_ONLY=<regex> runs the first two scenarios (activation and the panel) and the ones whose names match.
const only = process.env.SMOKE_ONLY ? new RegExp(process.env.SMOKE_ONLY, 'i') : null;
let scenarioCount = 0;
async function scenario(name, fn) {
  scenarioCount++;
  if (only && scenarioCount > 2 && !only.test(name)) return;
  behaviour = defaultBehaviour;
  env.state.access = true;
  try {
    await fn();
    results.push(['PASS', name]);
    console.log('PASS ', name);
  } catch (err) {
    results.push(['FAIL', name]);
    console.log('FAIL ', name, '\n   ', err && err.stack ? err.stack.split('\n').slice(0, 5).join('\n    ') : err);
    // What the office was doing: its last log lines and bridge calls.
    for (const line of (env.state.outputLines || []).slice(-15)) console.log('    log:', line.slice(0, 300));
    for (const call of bridgeCalls().slice(-5)) console.log('    bridge:', call.command, JSON.stringify(call.request).slice(0, 200));
  }
}

(async () => {
  let ext = freshEnv();
  const config = () => env.vscode.workspace.getConfiguration('teddyOffice');
  let panel;
  const send = (bearId, text) => panel.send({ type: 'sendTask', bearId, text });
  const idle = (id) => waitFor(`${id} idle`, () => !['thinking', 'working'].includes(state(id).status));
  /** Every tool result the model was sent in a request, as text. */
  const toolOutput = (r) =>
    r.messages
      .flatMap((m) => m.content)
      .filter((p) => p.content)
      .flatMap((p) => p.content.map((c) => c.value))
      .join('\n');

  await scenario('activation creates the office and registers every command', async () => {
    ext.activate(env.context);
    const files = ['tasks.json', 'README.md', 'board.jsonl', 'bears/barnaby/persona.md', 'bears/beatrix/notes.md', 'bears/mortimer/state.json', 'bears/mortimer/log.jsonl'];
    await waitFor('office files', () => files.every((f) => fs.existsSync(path.join(officeDir, f))));
    assert.deepEqual([...env.state.commands.keys()].sort(), pkg.contributes.commands.map((c) => c.command).sort());
    await waitFor('status bar', () => env.state.statusItem && env.state.statusItem.visible);
  });

  await scenario('Open Office shows a webview with a strict CSP and sends a snapshot of the 11 default bears', async () => {
    await env.vscode.commands.executeCommand('teddyOffice.open');
    panel = env.state.panels[0];
    assert.ok(panel, 'panel created');
    assert.match(panel.webview.html, /content="default-src 'none'; img-src vscode-webview: data:; style-src vscode-webview:; font-src vscode-webview:; script-src 'nonce-/);
    assert.ok(!/ on[a-z]+="/i.test(panel.webview.html), 'no inline event handlers');
    assert.ok(!/ style="/i.test(panel.webview.html), 'no inline styles');
    const scripts = [...panel.webview.html.matchAll(/<script nonce="([^"]+)" src="[^"]*\/media\/([a-z]+\.js)"><\/script>/g)];
    assert.deepEqual(scripts.map((m) => m[2]), ['art.js', 'bears.js', 'fine.js', 'world.js', 'life.js', 'hd.js', 'office.js'], 'the seven webview scripts, in order');
    assert.ok(scripts.every((m) => panel.webview.html.includes(`script-src 'nonce-${m[1]}'`)), 'every script carries the CSP nonce');
    panel.send({ type: 'ready' });
    const snap = await waitFor('snapshot', () => panel.posted.find((m) => m.type === 'snapshot'));
    assert.deepEqual(snap.bears.map((b) => b.name), ['Pito', 'Barnaby', 'Beatrix', 'Mortimer', 'Beartholemew', 'Bearistotle', 'Ursula Doubtfire', 'Bearyoncé', 'Furlock Holmes', 'Sun Tzoo', 'Ruth Bear Ginsburg']);
    assert.deepEqual(snap.bears.map((b) => b.home), ['pa', 'desk', 'desk', 'desk', 'research', 'desk', 'council', 'council', 'council', 'council', 'council']);
    assert.deepEqual(snap.bears.filter((b) => b.nightShift).map((b) => b.id), ['pito', 'beartholemew']);
    assert.ok(snap.bears.filter((b) => b.home === 'council').every((b) => b.sash), 'council bears wear a sash');
    assert.equal(snap.usage.budget, 0, 'no daily budget by default');
    assert.deepEqual(snap.office.hours, { days: [1, 2, 3, 4, 5], start: 540, end: 1020 });
    assert.equal(snap.office.sound, false);
    assert.equal(snap.office.palette, 'rich', 'the HD-2D look uses the rich palette by default');
    assert.equal(snap.office.cinematic, true, 'cinematic camera moves are on by default');
    assert.match(panel.webview.html, /<button[^>]*id="cam-btn"[^>]*data-action="camera-home"[^>]*hidden>/, 'the camera\'s "Whole office" button is there, hidden until you zoom in');
    assert.equal(snap.layout, null, 'no office.json yet: the webview uses the default furniture');
    assert.deepEqual(snap.inTray, []);
  });

  await scenario('changing the palette or the cinematic camera setting tells the office straight away', async () => {
    const officeMsgs = () => panel.posted.filter((m) => m.type === 'office' || m.type === 'snapshot');
    await config().update('palette', 'pastel');
    await config().update('cinematicCamera', false);
    const changed = await waitFor('office view with the new settings', () => officeMsgs().find((m) => m.office.palette === 'pastel' && m.office.cinematic === false));
    assert.ok(changed);
    await config().update('palette', undefined);
    await config().update('cinematicCamera', undefined);
    await waitFor('office view back to the defaults', () => {
      const last = officeMsgs().pop();
      return last && last.office.palette === 'rich' && last.office.cinematic === true;
    });
  });

  await scenario("each bear's panel names the model it uses: Opus 5.5 for Pito, Ruth and Bearyoncé, Grok, Astra and Argon for the other reviewers, Sonnet 5.5 for the workers; a missing one says so", async () => {
    const bearsView = () => (panel.posted.filter((m) => m.type === 'bears' || m.type === 'snapshot').pop() || {}).bears || [];
    const modelOf = (id) => (bearsView().find((b) => b.id === id) || {}).model;
    // The fake Copilot here offers only gpt-5-mini and gpt-4.1, so every bear falls back, and names its first choice.
    const fallback = await waitFor('models named', () => modelOf('barnaby') === 'Fake gpt-5-mini' && bearsView());
    assert.equal(fallback.find((b) => b.id === 'barnaby').modelNote, "claude-sonnet-5.5 isn't available");
    assert.equal(fallback.find((b) => b.id === 'pito').modelNote, "claude-opus-5.5 isn't available");
    assert.equal(fallback.find((b) => b.id === 'furlock-holmes').modelNote, "gpt-6-astra isn't available");
    const before = env.state.models;
    const council = ['claude-opus-5.5', 'grok-4.7', 'gpt-6-astra', 'gemini-4-argon'];
    env.state.models = [makeModel('claude-haiku-5.5'), makeModel('claude-sonnet-5.5'), ...council.map(makeModel), ...before];
    env.modelsChanged.fire();
    try {
      const named = await waitFor('Claude models named', () => modelOf('barnaby') === 'Fake claude-sonnet-5.5' && bearsView());
      const by = Object.fromEntries(named.map((b) => [b.id, [b.model, b.modelNote]]));
      for (const id of ['barnaby', 'beatrix', 'mortimer', 'beartholemew']) assert.deepEqual(by[id], ['Fake claude-sonnet-5.5', null], id);
      for (const id of ['pito', 'bearistotle', 'bearyonce', 'ruth-bear-ginsburg']) assert.deepEqual(by[id], ['Fake claude-opus-5.5', null], id);
      assert.deepEqual([by['ursula-doubtfire'], by['furlock-holmes'], by['sun-tzoo']], [['Fake grok-4.7', null], ['Fake gpt-6-astra', null], ['Fake gemini-4-argon', null]]);
      env.state.models = env.state.models.filter((m) => m.id !== 'grok-4.7' && m.id !== 'gpt-6-astra');
      env.modelsChanged.fire();
      const fell = await waitFor('second choices', () => modelOf('furlock-holmes') === 'Fake claude-opus-5.5' && bearsView());
      assert.deepEqual(fell.find((b) => b.id === 'furlock-holmes').modelNote, "gpt-6-astra isn't available");
      assert.equal(fell.find((b) => b.id === 'ursula-doubtfire').model, 'Fake claude-opus-5.5', 'Grok 4.6 is missing too, so Opus 5.5');
    } finally {
      env.state.models = before;
      env.modelsChanged.fire();
      await waitFor('back to the fake GPT models', () => modelOf('barnaby') === 'Fake gpt-5-mini');
    }
  });

  await scenario('first task: waits for consent, then lists, reads, writes notes, hands off, completes', async () => {
    env.state.access = undefined;
    let consentSnapshot;
    behaviour = (ctx) => {
      if (ctx.bear === 'Barnaby') {
        if (ctx.step === 1) {
          consentSnapshot = state('barnaby');
          env.state.access = true;
          return [new Text('Let me look.'), new Call('a1', 'list_files', { glob: '**/*.tmdl' })];
        }
        if (ctx.step === 2) return [new Call('a2', 'read_file', { path: 'sample-data/Sales.tmdl' })];
        if (ctx.step === 3)
          return [
            new Call('a3', 'write_notes', { text: 'Sales.tmdl: Margin % divides with /.' }),
            new Call('a4', 'handoff', { to: 'Beatrix', title: 'Two slides on margin risks', body: 'Use my findings.' }),
          ];
        return complete(ctx, '## Findings\n- Margin % should use DIVIDE().');
      }
      if (ctx.bear === 'Beatrix') {
        if (ctx.step === 1) return [new Call('b1', 'post_to_board', { message: 'Slides drafted', to: 'Barnaby' })];
        return complete(ctx, '1. Margin at risk\n2. Fix with DIVIDE()');
      }
      return defaultBehaviour(ctx);
    };
    panel.send({ type: 'select', bearId: 'barnaby' });
    send('barnaby', 'Check the measures in sample-data/Sales.tmdl');
    await waitFor('first task done', () => statusOf('Check the measures in sample-data/Sales.tmdl') === 'done');
    await waitFor('handoff done', () => statusOf('Two slides on margin risks') === 'done');
    await idle('barnaby');
    await idle('beatrix');

    assert.equal(consentSnapshot.status, 'waiting');
    assert.match(consentSnapshot.statusText, /allow Copilot access/);
    const first = byTitle('Check the measures in sample-data/Sales.tmdl');
    const reqs = requests.filter((r) => r.title === first.title);
    assert.equal(reqs.length, 4);
    assert.deepEqual(reqs[0].options.tools.map((t) => t.name), ['read_file', 'list_files', 'write_notes', 'handoff', 'ask_john_paul', 'post_to_board', 'complete_task'], 'work for the owner can end with a question to him');
    assert.equal(reqs[0].options.toolMode, 1);
    assert.match(reqs[0].options.justification, /Teddy Office/);
    const toolText = (r) => r.messages.flatMap((m) => m.content).filter((p) => p.content).flatMap((p) => p.content.map((c) => c.value)).join('\n');
    assert.match(toolText(reqs[1]), /sample-data\/Sales\.tmdl/, 'list_files result reached the model');
    assert.match(toolText(reqs[2]), /measure 'Margin %' = \[Margin\] \/ \[Total Sales\]/, 'file content reached the model');
    assert.match(reqs[0].first, /# Your persona[\s\S]*You are Barnaby, a careful and friendly data analyst/);

    const handed = byTitle('Two slides on margin risks');
    assert.deepEqual([handed.assignee, handed.createdBy, handed.parentId, handed.depth], ['beatrix', 'barnaby', first.id, 1]);
    assert.equal(first.result, '## Findings\n- Margin % should use DIVIDE().');
    assert.equal(first.steps, 4);
    assert.ok(first.tokensUsed > 0);

    const n = notes('barnaby');
    assert.match(n, /Sales\.tmdl: Margin % divides with \//);
    assert.match(n, new RegExp(`${first.id} done: Check the measures`));
    assert.deepEqual(board().map((m) => `${m.kind}:${m.from}->${m.to}`), ['handoff:barnaby->beatrix', 'post:beatrix->barnaby', 'done:beatrix->barnaby']);

    const s = state('barnaby');
    assert.equal(s.status, 'idle');
    assert.match(s.statusText, /Finished/);
    assert.equal(s.currentTask, null);
    assert.ok(s.tokensUsedToday > 0);
    const types = new Set(logOf('barnaby').map((e) => e.type));
    for (const t of ['task_start', 'model', 'tool', 'notes', 'handoff', 'task_end']) assert.ok(types.has(t), 'log has ' + t);
    await waitFor('sent ack', () => panel.posted.some((m) => m.type === 'sent' && m.taskId === first.id));
    await waitFor('detail posted', () => panel.posted.some((m) => m.type === 'detail' && m.detail.bearId === 'barnaby' && m.detail.recent.length > 0));
    await waitFor('board posted', () => panel.posted.some((m) => m.type === 'board' && m.board.length === 3));

    // The office acts these out: walking the handoff over, pinning the note, celebrating.
    const events = panel.posted.filter((m) => m.type === 'event').map((m) => m.event);
    assert.ok(events.some((e) => e.kind === 'taskStarted' && e.bearId === 'barnaby' && e.taskId === first.id), 'taskStarted');
    assert.ok(events.some((e) => e.kind === 'handoff' && e.bearId === 'barnaby' && e.otherId === 'beatrix' && e.taskId === handed.id), 'handoff');
    assert.ok(events.some((e) => e.kind === 'post' && e.bearId === 'beatrix' && e.otherId === 'barnaby'), 'post');
    assert.ok(events.some((e) => e.kind === 'taskEnded' && e.bearId === 'barnaby' && e.outcome === 'done' && e.createdBy === 'you'), 'taskEnded for you');
    assert.ok(events.some((e) => e.kind === 'taskEnded' && e.bearId === 'beatrix' && e.outcome === 'done' && e.createdBy === 'barnaby'), 'taskEnded for a bear');
  });

  await scenario('step limit: bear waits with a clear message; a new task releases it; Continue finishes the old one', async () => {
    await config().update('limits.maxStepsPerTask', 2);
    behaviour = (ctx) => (ctx.bear === 'Mortimer' ? [new Call('m' + ctx.step, 'list_files', { glob: '**/*.py' })] : defaultBehaviour(ctx));
    send('mortimer', 'Review scripts/refresh_sales.py');
    await waitFor('bear waiting on limit', () => state('mortimer').waitReason === 'limit');
    const t = byTitle('Review scripts/refresh_sales.py');
    assert.equal(t.status, 'waiting');
    assert.equal(t.steps, 2);
    const s = state('mortimer');
    assert.equal(s.status, 'waiting');
    assert.match(s.statusText, /all 2 steps/);
    await sleep(300);
    assert.equal(state('mortimer').status, 'waiting', 'held: does not pick up other work');
    behaviour = defaultBehaviour;
    send('mortimer', 'Quick check');
    await waitFor('new task done', () => statusOf('Quick check') === 'done');
    panel.send({ type: 'retryTask', taskId: t.id });
    await waitFor('continued task done', () => statusOf('Review scripts/refresh_sales.py') === 'done');
    assert.equal(byTitle('Review scripts/refresh_sales.py').attempts, 2);
    await config().update('limits.maxStepsPerTask', 8);
    await idle('mortimer');
  });

  await scenario('replying: a bear stopped at a limit shows Continue by its message and carries on with your reply; a reply to finished work becomes a follow-up with its result', async () => {
    const bearsView = () => (panel.posted.filter((m) => m.type === 'bears' || m.type === 'snapshot').pop() || {}).bears || [];
    await config().update('limits.maxStepsPerTask', 2);
    behaviour = (ctx) => {
      if (ctx.bear === 'Mortimer' && ctx.title === 'Review the refresh scripts') {
        if (/the owner replied \([^)]*\): Keep going: just refresh_sales\.py/.test(ctx.first)) return complete(ctx, 'refresh_sales.py: two unclosed connections.');
        return [new Call('r' + ctx.step, 'list_files', { glob: '**/*.py' })];
      }
      if (ctx.bear === 'Mortimer' && ctx.title === 'Re: Review the refresh scripts') return complete(ctx, 'No test covers the refresh.');
      return defaultBehaviour(ctx);
    };
    send('mortimer', 'Review the refresh scripts');
    await waitFor('paused at the step limit', () => state('mortimer').waitReason === 'limit');
    const t = byTitle('Review the refresh scripts');
    assert.match(state('mortimer').statusText, /Click Continue to give me 2 more, or Reply to tell me what to focus on\./);
    const held = await waitFor('Continue by his message', () => {
      const b = bearsView().find((x) => x.id === 'mortimer');
      return b && b.heldTask && b.heldTask.id === t.id && b.heldTask;
    });
    assert.deepEqual([held.status, held.title], ['waiting', 'Review the refresh scripts']);
    panel.send({ type: 'select', bearId: 'mortimer' });
    const detail = await waitFor('the waiting task is his current task', () => {
      const d = panel.posted.filter((m) => m.type === 'detail' && m.detail.bearId === 'mortimer').pop();
      return d && d.detail.current && d.detail.current.id === t.id && d.detail;
    });
    assert.deepEqual([detail.current.canRetry, detail.current.canReply], [true, true]);
    assert.ok(!detail.recent.some((r) => r.id === t.id), 'not listed twice');

    panel.send({ type: 'replyTask', taskId: t.id, text: 'Keep going: just refresh_sales.py' });
    await waitFor('carried on and done', () => statusOf('Review the refresh scripts') === 'done');
    const done = byTitle('Review the refresh scripts');
    assert.equal(done.attempts, 2);
    assert.match(done.body, /\n?the owner replied \(\d{4}-\d\d-\d\d \d\d:\d\d\): Keep going: just refresh_sales\.py$/);
    assert.ok(panel.posted.some((m) => m.type === 'sent' && m.replyTo === t.id && m.continued === true && m.bearId === 'mortimer'));
    assert.ok(logOf('mortimer').some((e) => e.type === 'system' && /^You replied on T-\d+: Keep going/.test(e.text)));
    await idle('mortimer');

    panel.send({ type: 'replyTask', taskId: t.id, text: 'Do the tests cover it?' });
    await waitFor('the follow-up is done', () => statusOf('Re: Review the refresh scripts') === 'done');
    const follow = byTitle('Re: Review the refresh scripts');
    assert.deepEqual([follow.assignee, follow.createdBy, follow.parentId], ['mortimer', 'you', t.id]);
    assert.match(follow.body, /^the owner replied \([^)]*\): Do the tests cover it\?\n\nThis follows up T-\d+ “Review the refresh scripts”\. Your result then was:\n\nrefresh_sales\.py: two unclosed connections\.$/);
    assert.ok(panel.posted.some((m) => m.type === 'sent' && m.replyTo === t.id && m.followUp === true && m.taskId === follow.id));
    assert.equal(byTitle('Review the refresh scripts').status, 'done', 'the original stays as it was');
    await config().update('limits.maxStepsPerTask', 8);
    panel.send({ type: 'select', bearId: null });
    await idle('mortimer');
  });

  await scenario('consent refused: task goes back to the queue, bear waits; granting access lets it run', async () => {
    env.state.access = false;
    behaviour = (ctx) => {
      if (ctx.bear === 'Beatrix' && env.state.access !== true) throw env.vscode.LanguageModelError.NoPermissions();
      return defaultBehaviour(ctx);
    };
    send('beatrix', 'Outline the Q3 findings');
    await waitFor('beatrix waiting for consent', () => state('beatrix').waitReason === 'consent');
    assert.equal(statusOf('Outline the Q3 findings'), 'queued');
    assert.match(state('beatrix').statusText, /wasn't allowed/);
    env.state.access = true;
    env.accessChanged.fire();
    await waitFor('task done after consent', () => statusOf('Outline the Q3 findings') === 'done');
    await idle('beatrix');
  });

  await scenario("Copilot out of reach (a dropped connection, or Copilot still starting up): the task goes back in the queue and the bear waits instead of failing; it goes again when Copilot's models change, or by itself after 5 minutes", async () => {
    const dropped = 'Please check your firewall rules and network connection then try again. Error Code: net::ERR_HTTP2_PING_FAILED.';
    env.state.offline = true;
    behaviour = (ctx) => {
      if (ctx.bear === 'Mortimer' && env.state.offline) throw new Error(dropped);
      return defaultBehaviour(ctx);
    };
    send('mortimer', 'Check the refresh logs');
    await waitFor('mortimer waiting for Copilot', () => state('mortimer').waitReason === 'offline');
    assert.equal(statusOf('Check the refresh logs'), 'queued', 'back in the queue, not failed');
    assert.equal(state('mortimer').status, 'waiting');
    assert.equal(state('mortimer').statusText, `Couldn't reach Copilot (${dropped}). I'll try again in 5 minutes, or as soon as Copilot is back.`);
    env.state.offline = false;
    env.modelsChanged.fire();
    await waitFor('done once Copilot is back', () => statusOf('Check the refresh logs') === 'done');
    await idle('mortimer');

    // Copilot still starting up, and nothing changes: the bear goes again by itself when its 5 minutes are up.
    let first = true;
    behaviour = (ctx) => {
      if (ctx.bear === 'Beatrix' && first) {
        first = false;
        throw new Error('Chat provider for model copilot/Copilot/claude-sonnet-5.5 is not registered.');
      }
      return defaultBehaviour(ctx);
    };
    send('beatrix', 'Tidy the Q3 deck');
    await waitFor('beatrix waiting for Copilot', () => state('beatrix').waitReason === 'offline');
    assert.equal(statusOf('Tidy the Q3 deck'), 'queued');
    const file = bearFile('beatrix', 'state.json');
    fs.writeFileSync(file, JSON.stringify({ ...state('beatrix'), lastActive: new Date(Date.now() - 5 * 60_000 - 1000).toISOString() }, null, 2) + '\n');
    env.state.watchers[0].change.fire(env.Uri.file(file));
    await waitFor('done after the wait', () => statusOf('Tidy the Q3 deck') === 'done', 45_000);
    assert.equal(byTitle('Tidy the Q3 deck').attempts, 2);
    await idle('beatrix');
  });

  await scenario('Stop: cancels the running request; task stopped, bear idle', async () => {
    behaviour = (ctx) => (ctx.bear === 'Barnaby' ? hangUntilCancelled(ctx) : defaultBehaviour(ctx));
    send('barnaby', 'A long job');
    await waitFor('barnaby busy', () => state('barnaby').status === 'thinking' && statusOf('A long job') === 'in_progress');
    panel.send({ type: 'stopBear', bearId: 'barnaby' });
    await waitFor('stopped', () => statusOf('A long job') === 'stopped');
    await waitFor('barnaby idle', () => state('barnaby').status === 'idle');
    assert.match(state('barnaby').statusText, /Stopped/);
  });

  await scenario('daily budget: with one set, no new work once spent; removing it (the default, none) releases the bear', async () => {
    const used = ['barnaby', 'beatrix', 'mortimer'].reduce((sum, id) => sum + state(id).tokensUsedToday, 0);
    assert.ok(used > 0, 'earlier scenarios used tokens');
    await config().update('limits.dailyTokenBudget', used);
    send('mortimer', 'Budget test');
    await waitFor('mortimer waits on budget', () => state('mortimer').waitReason === 'budget');
    assert.equal(statusOf('Budget test'), 'queued');
    assert.match(state('mortimer').statusText, /daily budget/);
    await waitFor('usage posted', () => {
      const usage = panel.posted.filter((m) => m.type === 'usage').pop();
      return usage && usage.usage.used >= usage.usage.budget;
    });
    await config().update('limits.dailyTokenBudget', undefined);
    await waitFor('runs once the budget is removed', () => statusOf('Budget test') === 'done');
    await waitFor('usage posted with no budget', () => {
      const usage = panel.posted.filter((m) => m.type === 'usage').pop();
      return usage && usage.usage.budget === 0;
    });
    await idle('mortimer');
  });

  await scenario('a model that rejects native tools is switched to the JSON-action protocol', async () => {
    behaviour = (ctx) => {
      if (ctx.bear === 'Beatrix') {
        if (ctx.options.tools) throw new Error('Tool calling is not supported by this model');
        return [new Text('Here goes:\n```json\n{"tool": "complete_task", "args": {"result": "via JSON"}}\n```')];
      }
      return defaultBehaviour(ctx);
    };
    send('beatrix', 'JSON fallback test');
    await waitFor('done', () => statusOf('JSON fallback test') === 'done');
    assert.equal(byTitle('JSON fallback test').result, 'via JSON');
    const jsonReq = requests.filter((r) => r.title === 'JSON fallback test').pop();
    assert.ok(!jsonReq.options.tools);
    assert.match(jsonReq.first, /Using tools \(JSON actions\)/);
    await idle('beatrix');
  });

  await scenario('a plain answer without a tool call is nudged once, then accepted as the result', async () => {
    behaviour = (ctx) => (ctx.bear === 'Mortimer' ? [new Text('Review: all fine.')] : defaultBehaviour(ctx));
    send('mortimer', 'Plain reply test');
    await waitFor('done', () => statusOf('Plain reply test') === 'done');
    assert.equal(byTitle('Plain reply test').result, 'Review: all fine.');
    assert.equal(byTitle('Plain reply test').steps, 2);
    await idle('mortimer');
  });

  await scenario("finishing in the same step as a tool that failed is held back once, so the result can't claim what didn't happen", async () => {
    behaviour = (ctx) => {
      if (ctx.bear !== 'Mortimer') return defaultBehaviour(ctx);
      if (ctx.step === 1) return [new Call('h1', 'read_file', { path: 'no/such/file.py' }), new Call('h2', 'complete_task', { result: 'Reviewed file.py: all fine.' })];
      return complete(ctx, "Couldn't review: no/such/file.py doesn't exist.");
    };
    send('mortimer', 'Held completion test');
    await waitFor('done', () => statusOf('Held completion test') === 'done');
    const t = byTitle('Held completion test');
    assert.equal(t.result, "Couldn't review: no/such/file.py doesn't exist.");
    assert.equal(t.steps, 2);
    const second = requests.filter((r) => r.title === 'Held completion test')[1];
    assert.match(toolOutput(second), /Not finished yet: read_file failed in this same step/);
    assert.ok(logOf('mortimer').some((e) => e.type === 'system' && /Not finished yet/.test(e.text)));
    await idle('mortimer');
  });

  await scenario('a task added to tasks.json by hand is picked up through the file watcher', async () => {
    const list = tasks();
    list.push({ assignee: 'Mortimer', title: 'Added by hand' });
    fs.writeFileSync(tasksPath, JSON.stringify(list, null, 2));
    env.state.watchers[0].change.fire(env.Uri.file(tasksPath));
    await waitFor('hand task done', () => statusOf('Added by hand') === 'done');
    const t = byTitle('Added by hand');
    assert.match(t.id, /^T-\d{4}$/);
    assert.equal(t.assignee, 'mortimer');
    await idle('mortimer');
  });

  await scenario('a hand edit to state.json shows up in the office', async () => {
    const s = state('beatrix');
    fs.writeFileSync(bearFile('beatrix', 'state.json'), JSON.stringify({ ...s, status: 'sleeping', statusText: 'Napping by hand' }, null, 2));
    env.state.watchers[0].change.fire(env.Uri.file(bearFile('beatrix', 'state.json')));
    await waitFor('bears update', () => {
      const last = panel.posted.filter((m) => m.type === 'bears').pop();
      const b = last && last.bears.find((x) => x.id === 'beatrix');
      return b && b.status === 'sleeping' && b.statusText === 'Napping by hand';
    });
  });

  await scenario('long notes are compacted with the model after a task', async () => {
    await config().update('notes.compactAtTokens', 500);
    let n = notes('barnaby');
    for (let i = 0; i < 80; i++) n += `- 2026-11-04 10:${String(i % 60).padStart(2, '0')} · entry ${i} about measures, tables and refreshes.\n`;
    fs.writeFileSync(bearFile('barnaby', 'notes.md'), n);
    send('barnaby', 'Compaction test');
    await waitFor('compacted', () => notes('barnaby').includes('Compacted fact one'));
    await idle('barnaby');
    const after = notes('barnaby');
    assert.match(after, /## Summary \(compacted /);
    assert.match(after, /## Pinned/);
    assert.ok(!after.includes('entry 5 about'));
    assert.ok(logOf('barnaby').some((e) => /Compacted notes\.md \(summarised by Fake gpt-5-mini\)/.test(e.text)));
    await config().update('notes.compactAtTokens', 2000);
  });

  await scenario('in-tray: your finished tasks wait there until read; handed-on work stays out', async () => {
    const first = byTitle('Check the measures in sample-data/Sales.tmdl');
    const handed = byTitle('Two slides on margin risks');
    const trayNow = () => panel.posted.filter((m) => m.type === 'inTray').pop();
    await waitFor('result in the in-tray', () => trayNow() && trayNow().items.some((i) => i.taskId === first.id && i.kind === 'result'));
    assert.ok(!trayNow().items.some((i) => i.taskId === handed.id), "a bear's handoff is not your in-tray");
    panel.send({ type: 'markRead', taskId: first.id });
    await waitFor('read result leaves the in-tray', () => !trayNow().items.some((i) => i.taskId === first.id));
    // The view is updated from memory; the file can land a moment later on a busy machine.
    await waitFor('resultReadAt saved in tasks.json', () => byTitle(first.title).resultReadAt);
    send('mortimer', 'In-tray check one');
    send('mortimer', 'In-tray check two');
    await waitFor('both done', () => statusOf('In-tray check one') === 'done' && statusOf('In-tray check two') === 'done');
    await waitFor('both in the tray', () => trayNow().items.filter((i) => /In-tray check/.test(i.title)).length === 2);
    panel.send({ type: 'markAllRead' });
    await waitFor('tray emptied', () => trayNow().items.filter((i) => i.kind === 'result').length === 0);
    await idle('mortimer');
  });

  await scenario('build mode: a saved layout goes to office.json and back to the office; bad layouts are refused', async () => {
    const layoutFile = path.join(officeDir, 'office.json');
    const items = [
      { id: 'desk-1', type: 'desk', x: 168, y: 92 },
      { id: 'plant-x', type: 'plant', x: 300, y: 170 },
    ];
    panel.send({ type: 'saveLayout', layout: { version: 1, items } });
    await waitFor('office.json written', () => fs.existsSync(layoutFile));
    const saved = readJson(layoutFile);
    assert.equal(saved.version, 1);
    assert.deepEqual(saved.items.map((i) => [i.id, i.type, i.x, i.y]), items.map((i) => [i.id, i.type, i.x, i.y]));
    await waitFor('layout echoed to the webview', () => panel.posted.some((m) => m.type === 'layout' && m.layout && m.layout.length === 2));
    const before = fs.readFileSync(layoutFile, 'utf8');
    panel.send({ type: 'saveLayout', layout: { version: 1, items: [{ id: 'far', type: 'desk', x: 99999, y: 5 }] } });
    panel.send({ type: 'saveLayout', layout: 'not a layout' });
    await sleep(300);
    assert.equal(fs.readFileSync(layoutFile, 'utf8'), before, 'refused layouts leave office.json alone');
    fs.rmSync(layoutFile);
    env.state.watchers[0].del.fire(env.Uri.file(layoutFile));
    await waitFor('back to default furniture', () => {
      const last = panel.posted.filter((m) => m.type === 'layout').pop();
      return last && last.layout === null;
    });
  });

  await scenario('bear maker: fur and accessory are saved to the roster; nonsense is ignored', async () => {
    panel.send({ type: 'customise', bearId: 'barnaby', fur: '#c2b6a9' });
    await waitFor('fur saved', () => env.state.config['teddyOffice.bears'].find((b) => b.name === 'Barnaby').fur === '#C2B6A9');
    panel.send({ type: 'customise', bearId: 'barnaby', accessory: 'scarf' });
    await waitFor('accessory saved', () => env.state.config['teddyOffice.bears'].find((b) => b.name === 'Barnaby').accessory === 'scarf');
    await waitFor('office shows the new look', () =>
      panel.posted.some((m) => m.type === 'bears' && m.bears.some((b) => b.id === 'barnaby' && b.fur === '#C2B6A9' && b.accessory === 'scarf')),
    );
    panel.send({ type: 'customise', bearId: 'barnaby', fur: 'red', accessory: 'jetpack' });
    await sleep(300);
    const entry = env.state.config['teddyOffice.bears'].find((b) => b.name === 'Barnaby');
    assert.deepEqual([entry.fur, entry.accessory], ['#C2B6A9', 'scarf']);
    assert.equal(env.state.config['teddyOffice.bears'].length, 11, 'roster otherwise unchanged');
  });

  await scenario('Export Bears as Custom Agents writes .github/agents/*.agent.md, asking before overwriting', async () => {
    env.state.choices.push(undefined);
    await env.vscode.commands.executeCommand('teddyOffice.exportAgents');
    const dir = path.join(ws, '.github', 'agents');
    for (const id of ['pito', 'barnaby', 'beatrix', 'mortimer', 'beartholemew', 'ruth-bear-ginsburg']) {
      const text = fs.readFileSync(path.join(dir, `${id}.agent.md`), 'utf8');
      assert.match(text, /^---\nname: "/);
      assert.match(text, /\ntools: \['read', 'search'\]\n/);
    }
    assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.agent.md')).length, 11);
    const before = fs.statSync(path.join(dir, 'barnaby.agent.md')).mtimeMs;
    env.state.choices.push(undefined);
    await env.vscode.commands.executeCommand('teddyOffice.exportAgents');
    assert.equal(fs.statSync(path.join(dir, 'barnaby.agent.md')).mtimeMs, before, 'declining the overwrite leaves files alone');
    assert.ok(env.state.messages.some(([, m]) => /Overwrite 11 agent files/.test(m)));
  });

  await scenario('Reset Bear Memory clears notes.md after confirming', async () => {
    const { notesTemplate } = require(path.join(root, 'out/core/memory.js'));
    env.state.quickPicks.push((items) => items.find((i) => i.bear.id === 'barnaby'));
    env.state.choices.push('Reset Memory', undefined);
    await env.vscode.commands.executeCommand('teddyOffice.resetBearMemory');
    assert.equal(notes('barnaby'), notesTemplate('Barnaby'));
  });

  await scenario('Add Bear saves the roster and creates the folder; the office gives it a desk', async () => {
    env.state.inputs.push('Clementine', 'Excel workbook builder');
    env.state.quickPicks.push((items) => items[0]);
    env.state.choices.push(undefined);
    await env.vscode.commands.executeCommand('teddyOffice.addBear');
    assert.equal(env.state.config['teddyOffice.bears'].length, 12);
    assert.match(fs.readFileSync(bearFile('clementine', 'persona.md'), 'utf8'), /You are Clementine/);
    await waitFor('12 bears', () => panel.posted.some((m) => m.type === 'bears' && m.bears.length === 12 && m.bears[11].home === 'desk'));
  });

  // ---- phase 2: email, the morning plan and the Data Desk (through the fake bridge) ------------------------

  const lastPosted = (type) => panel.posted.filter((m) => m.type === type).pop();
  // Each bridge call starts a process, which can take several seconds on a busy machine, and calls queue one at a time.
  const waitBridge = (what, fn) => waitFor(what, fn, 90_000);

  await scenario('email and the Data Desk stay off until switched on: nothing has used the bridge', async () => {
    const snap = panel.posted.find((m) => m.type === 'snapshot');
    assert.deepEqual([snap.mail.enabled, snap.dataDesk.enabled], [false, false]);
    assert.deepEqual(bridgeCalls(), []);
    assert.match(fs.readFileSync(path.join(officeDir, '.gitignore'), 'utf8'), /^mail\/$/m, 'copies of email stay out of git');
  });

  await scenario("Pito's post round: new mail becomes his sorting task; he hands work on with the email, drafts a reply (never sends), notes the briefing and tidies; that work's result comes to your in-tray", async () => {
    // An earlier scenario left gpt-5-mini on the JSON-action protocol; these use native tool calls.
    await config().update('defaultModel', 'gpt-4.1');
    await config().update('plan.enabled', false);
    await config().update('mail.tidy', true);
    // These scenarios tidy without the folders; "Pito keeps the Inbox empty" turns them on.
    await config().update('mail.sortFolders', NO_FOLDERS);
    setBridge({
      mail: [
        mailMessage('e1', minutesAgo(50), 'Otherclient margin numbers', 'Hi the owner, could the team check the Otherclient margin numbers before Friday? Thanks, Ada', {
          attachments: [{ name: 'margins.xlsx', size: 900, kind: 'excel', text: 'Store\tMargin\nBanneri\t31%', note: null }],
        }),
        mailMessage('e2', minutesAgo(40), 'Lunch on Friday?', 'Are you free for lunch on Friday?'),
      ],
    });
    behaviour = (ctx) => {
      if (ctx.bear === 'Pito' && /^Sort the post/.test(ctx.title)) {
        if (ctx.step === 1) return [new Call('j1', 'read_email', { id: 'M-0001' })];
        if (ctx.step === 2)
          return [
            new Call('j2', 'handoff', { to: 'Barnaby', title: 'Check the Otherclient margin numbers', body: 'Ada needs them before Friday.', email: 'M-0001' }),
            new Call('j3', 'propose_reply', { id: 'M-0002', about: 'Say Friday works for lunch.' }),
            new Call('j4', 'note_for_briefing', { text: 'Ada asked about lunch on Friday.', email: 'M-0002' }),
            new Call('j5', 'tidy_email', { id: 'M-0002', action: 'markRead' }),
          ];
        return complete(ctx, 'M-0001: to Barnaby. M-0002: asked you about a reply, marked read.');
      }
      if (ctx.bear === 'Pito' && /^Draft a reply: /.test(ctx.title)) {
        if (ctx.step === 1) return [new Call('j6', 'draft_reply', { id: 'M-0002', body: 'Hi Ada,\n\nFriday works.\n\nthe owner' })];
        return complete(ctx, 'Draft saved.');
      }
      if (ctx.bear === 'Barnaby' && ctx.title === 'Check the Otherclient margin numbers') {
        if (ctx.step === 1) return [new Call('b1', 'read_email', { id: 'M-0002' })];
        if (ctx.step === 2) return [new Call('b2', 'read_email', { id: 'M-0001', attachment: 1 })];
        return complete(ctx, 'Banneri margin is 31%: in line with last quarter.');
      }
      return defaultBehaviour(ctx);
    };
    await config().update('mail.enabled', true);
    await waitBridge('post round done', () => (tasks().find((t) => t.kind === 'mail') || {}).status === 'done');
    await waitBridge('Barnaby done', () => statusOf('Check the Otherclient margin numbers') === 'done');
    await idle('pito');
    await idle('barnaby');

    const fetches = bridgeCalls('mail.fetch');
    assert.deepEqual([fetches.length, fetches[0].request.since, fetches[0].request.lookbackHours], [1, null, 24]);
    const round = tasks().find((t) => t.kind === 'mail');
    assert.deepEqual([round.assignee, round.createdBy, round.title, round.refs], ['pito', 'pito', 'Sort the post: 2 new emails', { mail: ['M-0001', 'M-0002'] }]);
    const roundReqs = requests.filter((r) => r.bear === 'Pito' && /^Sort the post/.test(r.title));
    const names = roundReqs[0].options.tools.map((t) => t.name);
    for (const name of ['read_email', 'propose_reply', 'note_for_briefing', 'tidy_email', 'list_mail_folders', 'handoff', 'complete_task']) {
      assert.ok(names.includes(name), `Pito has ${name}`);
    }
    assert.ok(!names.includes('draft_reply'), 'in a post round he asks before drafting');
    assert.ok(!names.includes('propose_data_desk_ticket'), 'no Data Desk tools while it is off');
    assert.ok(roundReqs[0].options.tools.find((t) => t.name === 'handoff').inputSchema.properties.email, 'a handoff can carry the email');
    assert.match(roundReqs[0].first, /M-0001 · [^\n]*\nFrom: Ada Brook <ada@example\.com>\nSubject: Otherclient margin numbers\nAttachments:\n {2}1\. margins\.xlsx \(excel\): Store Margin Banneri 31%\nText: Hi the owner, could the team check[^\n]*\nSince it arrived: no reply from the owner in Sent Items, and nothing new in the thread\./);
    assert.match(roundReqs[0].first, /First look at "Since it arrived" under each email/);
    assert.deepEqual(bridgeCalls('mail.thread')[0].request.emails.map((e) => [e.id, e.entryId, e.subject]), [['M-0001', 'e1', 'Otherclient margin numbers'], ['M-0002', 'e2', 'Lunch on Friday?']]);
    assert.match(roundReqs[0].first, /From: your standing duty: the post round/);
    assert.match(roundReqs[0].first, /# Email\n\nEmail is connected/);
    assert.match(roundReqs[0].first, /## Sorting the post/, "Pito's persona says how to sort the post");
    assert.match(toolOutput(roundReqs[1]), /1\. margins\.xlsx \(excel\): Store Margin Banneri 31%/, 'read_email showed the attachment');

    const handed = byTitle('Check the Otherclient margin numbers');
    assert.deepEqual([handed.assignee, handed.createdBy, handed.deliverTo, handed.refs, handed.parentId], ['barnaby', 'pito', 'you', { mail: ['M-0001'] }, round.id]);
    const bReqs = requests.filter((r) => r.title === 'Check the Otherclient margin numbers');
    assert.match(bReqs[0].first, /# Emails for this task\n\nThis task came from M-0001 from Ada Brook <ada@example\.com>: “Otherclient margin numbers”/);
    assert.ok(!bReqs[0].options.tools.some((t) => t.name === 'draft_reply'), 'only the PA saves drafts');
    assert.match(toolOutput(bReqs[1]), /You can only read the email\(s\) this task came from: M-0001/);
    assert.match(toolOutput(bReqs[2]), /Attachment 1: margins\.xlsx\n\nStore\tMargin\nBanneri\t31%/);

    assert.equal(bridgeCalls('mail.draft').length, 0, 'no draft until you say so');
    assert.deepEqual(bridgeCalls('mail.tidy').map((c) => [c.request.entryId, c.request.action]), [['e2', 'markRead']]);
    assert.ok(bridgeCalls().every((c) => !/send/i.test(c.command)), 'nothing is ever sent');

    const index = officeJson('mail/index.json');
    assert.deepEqual(index.messages.map((m) => [m.id, m.status]), [['M-0001', 'sorted'], ['M-0002', 'sorted']]);
    assert.deepEqual(index.messages[0].actions, [`task ${handed.id} for Barnaby`]);
    assert.match(index.messages[1].actions.join(' | '), /^reply question asked \(A-\d+\) \| marked read$/);
    assert.match(officeJson('mail/messages/M-0001.json').attachments[0].text, /Banneri/);
    assert.deepEqual(officeJson('mail/messages/M-0002.json').thread.replies, [], 'the thread check is kept with the email');
    const question = officeJson('approvals.json').find((a) => a.kind === 'mail.reply');
    assert.deepEqual([question.status, question.text, question.payload.email, question.title], ['waiting', 'Say Friday works for lunch.', 'M-0002', 'Reply to Ada Brook: Lunch on Friday?']);
    assert.match(fs.readFileSync(path.join(officeDir, 'briefing.jsonl'), 'utf8'), /lunch on Friday/);

    const tray = await waitBridge('in-tray', () => {
      const t = lastPosted('inTray');
      return t && t.items.some((i) => i.kind === 'result' && i.taskId === handed.id) && t.items.some((i) => i.approval && i.approval.kind === 'mail.reply') && t;
    });
    const asked = tray.items.find((i) => i.approval && i.approval.kind === 'mail.reply');
    assert.deepEqual([asked.kind, asked.approval.okLabel, asked.approval.noLabel, asked.approval.icon], ['approval', 'Draft a reply', 'No reply needed', '✉️']);
    // Draft a reply: Pito drafts it then, in its own small task the council doesn't hold up. It's never sent.
    panel.send({ type: 'approve', approvalId: question.id });
    await waitBridge('the draft saved', () => statusOf('Draft a reply: Lunch on Friday?') === 'done');
    await idle('pito');
    const draftTask = byTitle('Draft a reply: Lunch on Friday?');
    assert.deepEqual([draftTask.kind, draftTask.createdBy, draftTask.refs], ['draft', 'pito', { mail: ['M-0002'] }]);
    const drafts = bridgeCalls('mail.draft');
    assert.equal(drafts.length, 1);
    assert.deepEqual([drafts[0].request.replyTo, drafts[0].request.replyAll, drafts[0].request.body], [{ entryId: 'e2', storeId: 'store' }, false, 'Hi Ada,\n\nFriday works.\n\nthe owner']);
    assert.deepEqual(
      officeJson('approvals.json').map((a) => [a.kind, a.status]),
      [['mail.reply', 'done'], ['mail.draft', 'waiting']],
    );
    const withDraft = await waitBridge('the draft notice', () => {
      const t = lastPosted('inTray');
      return t && t.items.some((i) => i.kind === 'notice' && /^Draft reply in your Outlook Drafts/.test(i.title)) && t;
    });
    assert.ok(!withDraft.items.some((i) => i.kind === 'result' && i.taskId === draftTask.id), "the draft task's own result isn't another in-tray item");
    assert.ok(board().some((m) => m.kind === 'post' && m.from === 'pito' && m.to === 'you' && /^Post round: M-0001: to Barnaby/.test(m.text)));
    assert.ok(!board().some((m) => m.kind === 'done' && m.from === 'barnaby' && m.to === 'pito'), 'the result went to you, not back to Pito');
    const events = panel.posted.filter((m) => m.type === 'event').map((m) => m.event);
    assert.ok(events.some((e) => e.kind === 'mailCheck' && e.bearId === 'pito'));
    assert.ok(events.some((e) => e.kind === 'mailBack' && e.count === 2));
    assert.ok(events.some((e) => e.kind === 'taskEnded' && e.bearId === 'barnaby' && e.createdBy === 'you'), 'Barnaby walks it to your in-tray');
    const view = await waitBridge('post box view', () => {
      const v = lastPosted('mail');
      return v && v.mail.today === 2 && v.mail;
    });
    assert.deepEqual([view.enabled, view.lastError, view.tidy], [true, null, true]);

    await env.vscode.commands.executeCommand('teddyOffice.checkMail');
    const second = bridgeCalls('mail.fetch')[1];
    assert.ok(second.request.since, 'the next check picks up from the newest email seen');
    assert.deepEqual(second.request.knownEntryIds.sort(), ['e1', 'e2']);
    assert.equal(tasks().filter((t) => t.kind === 'mail').length, 1, 'nothing new: no new round');
  });

  await scenario('the morning plan: work from email waits in the plan; one OK lets it go, later work goes straight ahead, and "ask" holds it again', async () => {
    await config().update('plan.newWork', 'afterMorningOk');
    await config().update('workingHours', { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '24:00' });
    await config().update('plan.enabled', true);
    await waitBridge('plan made', () => officeJson('plan.json') && officeJson('plan.json').status === 'waiting');
    behaviour = (ctx) => {
      if (ctx.bear === 'Pito' && /^Sort the post/.test(ctx.title)) {
        if (ctx.step === 1) {
          const id = /(M-\d{4}) ·/.exec(ctx.first)[1];
          const subject = /\nSubject: (.*)/.exec(ctx.first)[1];
          const to = /Refresh/.test(subject) ? 'Mortimer' : /Deck/.test(subject) ? 'Beatrix' : 'Barnaby';
          return [new Call('p1', 'handoff', { to, title: `From email: ${subject}`, body: 'See the email.', email: id })];
        }
        return complete(ctx, 'Handed on.');
      }
      return defaultBehaviour(ctx);
    };
    setBridge({ mail: [mailMessage('e3', minutesAgo(5), 'Refresh script', 'Could someone review scripts/refresh_sales.py?')] });
    await env.vscode.commands.executeCommand('teddyOffice.checkMail');
    await waitBridge('handed on, waiting for your OK', () => statusOf('From email: Refresh script') === 'proposed');
    await idle('pito');
    const proposed = byTitle('From email: Refresh script');
    assert.deepEqual([proposed.assignee, proposed.deliverTo, proposed.refs], ['mortimer', 'you', { mail: ['M-0003'] }]);
    await sleep(300);
    assert.equal(statusOf('From email: Refresh script'), 'proposed', 'Mortimer does not start it');
    assert.ok(board().some((m) => m.kind === 'handoff' && /Refresh script \(waiting for your OK\)$/.test(m.text)));
    const planCard = await waitBridge('plan in the in-tray', () => {
      const t = lastPosted('inTray');
      return t && t.items.find((i) => i.kind === 'plan' && i.plan.items.some((p) => p.taskId === proposed.id));
    });
    assert.equal(planCard.plan.status, 'waiting');
    assert.deepEqual(planCard.plan.items.map((p) => [p.taskId, p.source, p.status]), [[proposed.id, 'email', 'proposed']]);
    assert.ok(planCard.plan.briefing.some((n) => /lunch on Friday/.test(n.text) && n.emailId === 'M-0002'), "Pito's note is in the briefing");
    assert.ok(panel.posted.some((m) => m.type === 'event' && m.event.kind === 'planReady' && m.event.bearId === 'pito'));

    panel.send({ type: 'okPlan', taskIds: [proposed.id] });
    await waitBridge('Mortimer runs it after your OK', () => statusOf('From email: Refresh script') === 'done');
    assert.equal(officeJson('plan.json').status, 'ok');
    assert.ok(panel.posted.some((m) => m.type === 'event' && m.event.kind === 'planOk'));
    await idle('mortimer');

    setBridge({ mail: [mailMessage('e4', minutesAgo(2), 'Deck for Thursday', 'Can we get two slides on margins?')] });
    await env.vscode.commands.executeCommand('teddyOffice.checkMail');
    await waitBridge('straight ahead once the day is OK’d', () => statusOf('From email: Deck for Thursday') === 'done');
    await idle('beatrix');

    await config().update('plan.newWork', 'ask');
    setBridge({ mail: [mailMessage('e5', minutesAgo(1), 'Store list', 'Could I get the store list?')] });
    await env.vscode.commands.executeCommand('teddyOffice.checkMail');
    await waitBridge('waits again in "ask" mode', () => statusOf('From email: Store list') === 'proposed');
    panel.send({ type: 'dropProposal', taskId: byTitle('From email: Store list').id });
    await waitBridge('left out of the plan', () => statusOf('From email: Store list') === 'stopped');
    assert.equal(byTitle('From email: Store list').note, 'Left out of the plan by you.');
    await config().update('plan.newWork', undefined);
    await idle('pito');
  });

  await scenario('by default, work Pito hands out from email starts straight away (no OK needed), and the Work board shows it all: each bear\'s list, done work with tokens, what happened to each email, and the activity log', async () => {
    behaviour = (ctx) => {
      if (ctx.bear === 'Pito' && /^Sort the post/.test(ctx.title)) {
        const id = /(M-\d{4}) ·/.exec(ctx.first)[1];
        const subject = /\nSubject: (.*)/.exec(ctx.first)[1];
        return [
          new Call('g1', 'handoff', { to: 'Barnaby', title: `Work on: ${subject}`, body: 'Summarise the attached sales.', email: id }),
          new Call('g2', 'note_for_briefing', { text: `Kay sent: ${subject}.`, email: id }),
          ...complete(ctx, `${id}: to Barnaby.`),
        ];
      }
      if (ctx.bear === 'Barnaby' && /^Work on: /.test(ctx.title)) return complete(ctx, 'Sales up 4% on last week; two stores look odd.');
      return defaultBehaviour(ctx);
    };
    setBridge({ mail: [mailMessage('e6', minutesAgo(1), 'Bannern EPOS', 'Please find attached the weekly sales.')] });
    await env.vscode.commands.executeCommand('teddyOffice.checkMail');
    await waitBridge('handed out and done, with no OK', () => statusOf('Work on: Bannern EPOS') === 'done');
    const round = tasks().filter((t) => t.kind === 'mail').pop();
    assert.equal(round.steps, 1, 'sorted, handed out and finished in one step');
    const roundReq = requests.filter((r) => r.bear === 'Pito' && r.title === round.title)[0];
    const toolNames = roundReq.options.tools.map((t) => t.name);
    assert.ok(!toolNames.includes('read_file') && !toolNames.includes('write_notes') && !toolNames.includes('post_to_board'), 'a post round sends only the tools it uses');
    assert.ok(toolNames.includes('handoff') && toolNames.includes('read_email'));
    assert.match(requests.find((r) => r.title === 'Work on: Bannern EPOS').first, /Limits for this task: 8 model requests and about 100k tokens/, 'work from email gets the bigger allowance');
    await idle('pito');
    await idle('barnaby');

    panel.send({ type: 'workOpen', open: true });
    const work = await waitBridge('the Work board', () => {
      const w = lastPosted('work');
      return w && w.work.bears.find((b) => b.id === 'barnaby').done.some((t) => t.title === 'Work on: Bannern EPOS') && w.work;
    });
    const barnaby = work.bears.find((b) => b.id === 'barnaby');
    const epos = barnaby.done.find((t) => t.title === 'Work on: Bannern EPOS');
    assert.deepEqual([epos.status, epos.hasResult, epos.from], ['done', true, `your email (${byTitle('Work on: Bannern EPOS').refs.mail[0]}), via Pito`]);
    assert.match(epos.result, /^Sales up 4%/);
    assert.ok(epos.tokens > 0, 'what it cost');
    const jpitoCard = work.bears.find((b) => b.id === 'pito');
    assert.ok(jpitoCard.done.some((t) => t.kind === 'mail' && t.tokens > 0), "Pito's post rounds, with their tokens");
    const email = work.post.emails.find((e) => e.subject === 'Bannern EPOS');
    assert.deepEqual(email.did.map((d) => [d.tone, d.text, d.status ?? null]), [['note', 'Kay sent: Bannern EPOS.', null], ['task', '→ Barnaby', 'done']]);
    assert.ok(work.activity.some((a) => a.bearId === 'barnaby' && a.type === 'task_end'));
    assert.ok(work.activity.every((a, i) => i === 0 || work.activity[i - 1].ts >= a.ts), 'newest first');
    assert.ok(work.used > 0 && work.budget === 0);

    // OK one waiting task from the Work board without OK-ing the day.
    await config().update('plan.newWork', 'ask');
    setBridge({ mail: [mailMessage('e7', minutesAgo(1), 'Range review', 'Can we check the range?')] });
    await env.vscode.commands.executeCommand('teddyOffice.checkMail');
    await waitBridge('waits for an OK', () => statusOf('Work on: Range review') === 'proposed');
    const waiting = byTitle('Work on: Range review');
    const planBefore = officeJson('plan.json');
    panel.send({ type: 'okTasks', taskIds: [waiting.id] });
    await waitBridge("OK'd from the Work board", () => statusOf('Work on: Range review') === 'done');
    assert.deepEqual(officeJson('plan.json'), planBefore, "OK-ing one task doesn't OK the day's plan");
    await config().update('plan.newWork', undefined);
    panel.send({ type: 'workOpen', open: false });
    await idle('pito');
    await idle('barnaby');
  });

  await scenario("Sort Today's Post Again: Pito sees what was already done with each email and only adds what's missing; the same work isn't handed out twice", async () => {
    let roundBody = '';
    const outputs = [];
    behaviour = (ctx) => {
      if (ctx.bear === 'Pito' && /^Sort the post again/.test(ctx.title)) {
        roundBody = ctx.first;
        if (ctx.step === 1) {
          const eposId = /(M-\d{4}) · [^\n]*\n[^\n]*\nSubject: Bannern EPOS/.exec(ctx.first)[1];
          return [
            new Call('r1', 'handoff', { to: 'Barnaby', title: 'Again: weekly EPOS', body: 'Same again.', email: eposId }),
            new Call('r2', 'note_for_briefing', { text: 'Kay sent the weekly EPOS (again).', email: eposId }),
          ];
        }
        outputs.push(toolOutput(ctx));
        return complete(ctx, 'Nothing more.');
      }
      return defaultBehaviour(ctx);
    };
    const notesBefore = fs.readFileSync(path.join(officeDir, 'briefing.jsonl'), 'utf8');
    const count = await env.vscode.commands.executeCommand('teddyOffice.resortMail');
    assert.ok(count >= 1, "today's emails go round again");
    await waitBridge('the re-sort round ran', () => tasks().some((t) => /^Sort the post again/.test(t.title) && t.status === 'done'));
    assert.match(roundBody, /Already done by the office: task T-\d+ for Barnaby; briefing note "Kay sent: Bannern EPOS\."/);
    assert.match(roundBody, /\nSince it arrived: no reply from the owner in Sent Items, and nothing new in the thread\.\nAlready done by the office:/, 'the thread is checked again for a re-sort');
    assert.match(roundBody, /add only what's missing/);
    assert.match(outputs.join('\n'), /is already with Barnaby as T-\d+\. Don't hand the same work out twice/);
    assert.match(outputs.join('\n'), /is already in the briefing/);
    assert.equal(fs.readFileSync(path.join(officeDir, 'briefing.jsonl'), 'utf8'), notesBefore, 'no second note');
    assert.equal(byTitle('Again: weekly EPOS'), undefined);
    await idle('pito');
  });

  await scenario("Beartholemew's research: a round reads his topic's feeds, he reads an item, pins an idea on the corkboard and in your in-tray, and one click gives it to a bear; when Node can't fetch (a company proxy), the Python bridge reads the web instead", async () => {
    const realFetch = globalThis.fetch;
    const rss = (n) =>
      `<rss><channel>${[1, 2, 3]
        .map((i) => `<item><title>Power BI tip ${n}.${i}</title><link>https://example.com/pbi/${n}-${i}</link><pubDate>${new Date(Date.now() - i * 3_600_000).toUTCString()}</pubDate><description>Visual calculations make running totals easy.</description></item>`)
        .join('')}</channel></rss>`;
    const page = '<html><body><nav>Menu</nav><article><h1>Tip</h1><p>Use visual calculations for running totals.</p>' + 'x'.repeat(600) + '</article></body></html>';
    const fetched = [];
    globalThis.fetch = async (url) => {
      const u = String(url);
      fetched.push(u);
      const body = u.startsWith('https://api.github.com/') ? JSON.stringify({ items: [] }) : u.startsWith('https://example.com/pbi/') ? page : rss(1);
      return new Response(body, { status: 200 });
    };
    let firstOutputs = '';
    try {
      behaviour = (ctx) => {
        if (ctx.bear === 'Beartholemew' && /^Research: Power BI/.test(ctx.title)) {
          if (ctx.step === 1)
            return [
              new Call('s0', 'post_idea', { title: 'Too soon', idea: 'x', why: 'y', firstStep: 'z', source: 2, forBear: 'Barnaby' }),
              new Call('s1', 'read_source', { n: 1 }),
            ];
          firstOutputs = toolOutput(ctx);
          return [
            new Call('s2', 'post_idea', { title: 'Visual calculations for running totals', idea: 'Use visual calculations.', why: 'Simpler share-of-shelf trends.', firstStep: 'Rewrite one running-total measure.', source: 1, forBear: 'Barnaby' }),
            ...complete(ctx, 'Posted one idea.'),
          ];
        }
        if (ctx.bear === 'Beartholemew' && /^Research: /.test(ctx.title)) return complete(ctx, 'Nothing worth your time today.');
        if (ctx.bear === 'Barnaby' && /^Try: /.test(ctx.title)) return complete(ctx, 'Rewrote the running total with RUNNINGSUM.');
        return defaultBehaviour(ctx);
      };
      await config().update('research.enabled', true);
      await env.vscode.commands.executeCommand('teddyOffice.researchNow');
      await waitBridge('the first research round', () => statusOf('Research: Power BI and Microsoft Fabric') === 'done');
      const round = byTitle('Research: Power BI and Microsoft Fabric');
      assert.deepEqual([round.assignee, round.kind, round.createdBy], ['beartholemew', 'research', 'beartholemew']);
      assert.match(round.body, /^Research round 1 of up to 8 today\. Topic: Power BI and Microsoft Fabric\./);
      assert.match(round.body, /1\. \[(Power BI blog|Microsoft Fabric blog|SQLBI) · \d{4}-\d{2}-\d{2}\] Power BI tip 1\.1/);
      assert.ok(fetched.some((u) => u === 'https://powerbi.microsoft.com/en-us/blog/feed/'), 'his feeds are read');
      assert.match(firstOutputs, /Read item 2 with read_source first/);
      assert.match(firstOutputs, /Power BI tip 1\.1\n[^\n]*\nhttps:\/\/example\.com\/pbi\/1-1\n\nTip\nUse visual calculations for running totals\./);
      const resReq = requests.find((r) => r.title === round.title);
      assert.deepEqual(resReq.options.tools.map((t) => t.name).sort(), ['complete_task', 'post_idea', 'read_source'], 'a research round sends only its own tools');

      const idea = officeJson('approvals.json').find((a) => a.kind === 'research.idea');
      assert.deepEqual([idea.status, idea.bearId, idea.payload.bear, idea.payload.url], ['waiting', 'beartholemew', 'barnaby', 'https://example.com/pbi/1-1']);
      assert.match(idea.text, /^Use visual calculations\.\n\nWhy it matters: Simpler share-of-shelf trends\.\n\nFirst step, for Barnaby: Rewrite one running-total measure\.\n\nSource: Power BI tip 1\.1/);
      const card = await waitBridge('the idea in the in-tray', () => {
        const t = lastPosted('inTray');
        return t && t.items.find((i) => i.approval && i.approval.id === idea.id);
      });
      assert.deepEqual([card.approval.icon, card.approval.okLabel, card.approval.noLabel], ['💡', 'Give it to Barnaby', 'Not for me']);
      assert.ok(board().some((m) => m.from === 'beartholemew' && m.to === 'you' && /^💡 Visual calculations for running totals/.test(m.text)), 'pinned on the corkboard');
      assert.ok(panel.posted.some((m) => m.type === 'event' && m.event.kind === 'post' && m.event.bearId === 'beartholemew'), 'he walks it to the corkboard');

      panel.send({ type: 'approve', approvalId: idea.id });
      await waitBridge('the idea becomes a task', () => statusOf('Try: Visual calculations for running totals') === 'done');
      const tried = byTitle('Try: Visual calculations for running totals');
      assert.deepEqual([tried.assignee, tried.createdBy], ['barnaby', 'you']);
      assert.match(tried.body, /First step: Rewrite one running-total measure\./);
      assert.match(fs.readFileSync(path.join(officeDir, 'research', 'feedback.jsonl'), 'utf8'), /"verdict":"taken"/);
      const research = officeJson('research/state.json');
      assert.deepEqual([research.topicIndex, research.today.count], [1, 1]);
      assert.ok(research.seen['https://example.com/pbi/1-1'], 'what he was shown is remembered');

      // A company proxy: Node's fetch can't get through, so the Python bridge reads the pages.
      globalThis.fetch = async () => {
        const err = new TypeError('fetch failed');
        err.cause = { code: 'SELF_SIGNED_CERT_IN_CHAIN' };
        throw err;
      };
      setBridge({ web: { 'https://': rss(2) } });
      await env.vscode.commands.executeCommand('teddyOffice.researchNow');
      await waitBridge('the second round, through the bridge', () => tasks().some((t) => t.kind === 'research' && t.status === 'done' && /Retail/.test(t.title)));
      assert.ok(bridgeCalls('web.fetch').length >= 1);
      assert.ok(env.state.outputLines.some((l) => /reading the web through the Python bridge/.test(l)));
      const second = tasks().filter((t) => t.kind === 'research').pop();
      assert.match(second.body, /Power BI tip 2\.1/);
      assert.doesNotMatch(second.body, /Power BI tip 1\./, "nothing he's already seen");
      assert.match(second.body, /Turned into tasks: "Visual calculations for running totals"/, 'he knows what you took');
    } finally {
      globalThis.fetch = realFetch;
      await config().update('research.enabled', false);
    }
    await idle('beartholemew');
    await idle('barnaby');
  });

  await scenario('a hand-off from the post that names its email only in its text still carries it (6 Nov); one that never says which email goes back to Pito', async () => {
    const outputs = [];
    let roundReq = null;
    behaviour = (ctx) => {
      if (ctx.bear === 'Pito' && /^Sort the post/.test(ctx.title) && /Subject: FW: Field Compliance/.test(ctx.first)) {
        if (ctx.step === 1) {
          roundReq = ctx;
          const id = /(M-\d{4}) · [^\n]*\n[^\n]*\nSubject: FW: Field Compliance/.exec(ctx.first)[1];
          return [
            // What Pito did on 6 Nov: the id in the text, the email argument left out.
            new Call('h1', 'handoff', { to: 'Barnaby', title: 'Field compliance summary', body: `Email ${id} (Antonia, FW: Field Compliance). Summarise the attached PDFs.` }),
            new Call('h2', 'handoff', { to: 'Beatrix', title: 'Slides from the deck', body: 'Turn the attached deck into three slides.' }),
          ];
        }
        outputs.push(toolOutput(ctx));
        return complete(ctx, 'Handed out.');
      }
      if (ctx.bear === 'Barnaby' && ctx.title === 'Field compliance summary') return complete(ctx, 'Bannern 41 visits, Banneri 38.');
      return defaultBehaviour(ctx);
    };
    setBridge({ mail: [mailMessage('e8', minutesAgo(3), 'FW: Field Compliance', 'Attached the weekly compliance.'), mailMessage('e9', minutesAgo(2), 'Deck for Friday', 'Deck attached.')] });
    await env.vscode.commands.executeCommand('teddyOffice.checkMail');
    const ids = () => (officeJson('mail/index.json').messages || []).filter((m) => ['e8', 'e9'].includes(m.entryId)).map((m) => m.id);
    await waitBridge('the round ran', () => ids().length === 2 && tasks().some((t) => t.kind === 'mail' && t.status === 'done' && ((t.refs || {}).mail || []).includes(ids()[0])));
    const [compliance, deck] = ids();
    assert.ok(roundReq.options.tools.find((t) => t.name === 'handoff').inputSchema.required.includes('email'), 'a post round asks which email');
    const handed = byTitle('Field compliance summary');
    assert.deepEqual([handed.assignee, handed.refs, handed.deliverTo], ['barnaby', { mail: [compliance] }, 'you']);
    assert.deepEqual(officeJson('mail/index.json').messages.find((m) => m.id === compliance).actions, [`task ${handed.id} for Barnaby`]);
    assert.equal(byTitle('Slides from the deck'), undefined, "a hand-off that never says which email isn't made");
    assert.match(outputs.join('\n'), new RegExp(`say which email this work came from \\(email: one of ${compliance}, ${deck}\\)`));
    await waitBridge('Barnaby done', () => statusOf('Field compliance summary') === 'done');
    const bReq = requests.find((r) => r.title === 'Field compliance summary');
    assert.ok(bReq.options.tools.some((t) => t.name === 'read_email'), 'Barnaby can read the email');
    assert.match(bReq.first, /about 100k tokens/, 'with the allowance for work from email');
    await idle('pito');
    await idle('barnaby');
  });

  await scenario('the Data Desk: your tickets are shared out after a stand-up at the screen; a reply waits for your OK and only then is written', async () => {
    const ticket = (id, title, status, requestType, priority) => ({
      ticketId: id,
      itemId: Number(id.slice(3)),
      title,
      summary: '',
      details: `Details for ${id}`,
      status,
      priority,
      priorityReason: '',
      neededBy: null,
      neededByChoice: 'this_week',
      requestType,
      requestKind: '',
      client: 'OTHERCLIENT',
      product: '',
      requesterName: 'Ada Test (CSM)',
      requesterEmail: 'ddtest.requester@example.com',
      requesterTitle: '',
      requesterDept: '',
      created: null,
      lastActivityAt: null,
      reopenCount: 0,
    });
    setBridge({
      tickets: [
        ticket('DD-0042', 'Otherclient store list', 'New', 'Data pull or analysis', 'Urgent'),
        ticket('DD-0043', 'QBR deck tidy-up', 'In progress', 'Deck or Excel support', 'Important'),
        ticket('DD-0044', 'Waiting on Ada', 'Waiting on requester', 'Data pull or analysis', 'Medium'),
      ],
    });
    behaviour = (ctx) => {
      if (ctx.bear === 'Barnaby' && /^DD-0042/.test(ctx.title)) {
        if (ctx.step === 1) return [new Call('d1', 'read_ticket', {})];
        if (ctx.step === 2) return [new Call('d2', 'propose_ticket_action', { action: 'question', message: 'Which stores should the list include?' })];
        return complete(ctx, 'Asked Ada which stores; the query is ready once she answers.');
      }
      if (ctx.bear === 'Beatrix' && /^DD-0043/.test(ctx.title)) {
        if (ctx.step === 1) return [new Call('d3', 'propose_ticket_action', { action: 'done', message: 'Tidied the deck.', effort: 'Half a day' })];
        return complete(ctx, 'Deck tidied.');
      }
      return defaultBehaviour(ctx);
    };
    await config().update('dataDesk.folder', path.join(ws, 'no-data-desk-here'));
    // Messages to a requester are off by default: this scenario and the council's message
    // scenario test them switched on.
    await config().update('dataDesk.requesterMessages', true);
    await config().update('dataDesk.enabled', true);
    await waitBridge('tickets shared out and worked', () => statusOf('DD-0042: Otherclient store list') === 'done' && statusOf('DD-0043: QBR deck tidy-up') === 'done');
    await idle('barnaby');
    await idle('beatrix');

    const t42 = byTitle('DD-0042: Otherclient store list');
    assert.deepEqual([t42.assignee, t42.kind, t42.refs, t42.createdBy], ['barnaby', 'ticket', { ticket: 'DD-0042' }, 'you']);
    assert.equal(byTitle('DD-0043: QBR deck tidy-up').assignee, 'beatrix');
    assert.ok(!tasks().some((t) => /^DD-0044/.test(t.title)), 'waiting on the requester: nothing to do yet');
    const req42 = requests.filter((r) => /^DD-0042/.test(r.title || ''));
    assert.match(req42[0].first, /Data Desk ticket DD-0042 \(TEST mode: anything sent goes only to the owner\)/);
    assert.ok(req42[0].options.tools.some((t) => t.name === 'propose_ticket_action'));
    assert.match(toolOutput(req42[1]), /DD-0042 \(New, Urgent\) TEST mode/);
    assert.deepEqual(bridgeCalls('dd.event'), [], 'nothing is written before your OK');
    assert.ok(panel.posted.some((m) => m.type === 'event' && m.event.kind === 'standup' && m.event.where === 'screen' && /DD-0042/.test(m.event.title)));
    const screen = await waitBridge('the screen', () => {
      const d = lastPosted('dataDesk');
      return d && d.dataDesk.tickets.length === 3 && d.dataDesk.tickets[0].bear && d.dataDesk;
    });
    assert.equal(screen.mode, 'test');
    assert.deepEqual(screen.tickets.map((t) => [t.ticketId, t.bear]), [['DD-0042', 'Barnaby'], ['DD-0043', 'Beatrix'], ['DD-0044', null]]);

    const proposals = officeJson('approvals.json').filter((a) => a.kind === 'dd.event');
    const ask = proposals.find((a) => a.bearId === 'barnaby');
    const done = proposals.find((a) => a.bearId === 'beatrix');
    assert.deepEqual([ask.status, ask.payload.eventType, ask.text], ['waiting', 'QuestionAsked', 'Which stores should the list include?']);
    assert.deepEqual([done.payload.eventType, done.payload.effort], ['MarkedDone', 'Half a day']);
    const tray = await waitBridge('both in the in-tray', () => {
      const t = lastPosted('inTray');
      return t && t.items.filter((i) => i.kind === 'approval').length === 2 && t;
    });
    assert.ok(tray.items.filter((i) => i.kind === 'approval').every((i) => i.approval.mode === 'test'));

    setBridge({ failEvent: true });
    panel.send({ type: 'approve', approvalId: ask.id });
    await waitBridge('failed, and kept', () => officeJson('approvals.json').find((a) => a.id === ask.id).status === 'failed');
    assert.match(officeJson('approvals.json').find((a) => a.id === ask.id).error, /503/);
    setBridge({ failEvent: false });
    panel.send({ type: 'approve', approvalId: ask.id });
    await waitBridge('sent', () => officeJson('approvals.json').find((a) => a.id === ask.id).status === 'done');
    const written = bridgeCalls('dd.event');
    assert.equal(written.length, 2, 'the failed try and the one that worked');
    assert.deepEqual([written[1].request.ticketId, written[1].request.eventType, written[1].request.message], ['DD-0042', 'QuestionAsked', 'Which stores should the list include?']);
    assert.match(written[1].request.data, /^Teddy Office: Barnaby's draft, OK'd by you on /);
    // The corkboard post follows the saved status; on a busy machine it can land a moment later.
    await waitBridge('the corkboard says it was sent', () => board().some((m) => m.from === 'barnaby' && /^Sent with your OK: Ask the requester on DD-0042/.test(m.text)));

    panel.send({ type: 'dismissApproval', approvalId: done.id });
    await waitBridge('discarded', () => officeJson('approvals.json').find((a) => a.id === done.id).status === 'discarded');
    assert.equal(bridgeCalls('dd.event').length, 2, 'a discarded one is never written');

    await env.vscode.commands.executeCommand('teddyOffice.checkDataDesk');
    assert.equal(bridgeCalls('dd.tickets').length, 2);
    assert.equal(tasks().filter((t) => t.kind === 'ticket').length, 2, 'the same tickets are not shared out twice');
  });

  // ---- the council ----------------------------------------------------------------------------------------
  // Each case waits on several bears in turn (four reviews, a verdict, maybe a revision), so these get longer.
  const waitCouncil = (what, fn) => waitFor(what, fn, 120_000);
  const caseWhere = (pred) => (officeJson('council.json') || []).find(pred);
  const REVIEWERS = ['Ursula', 'Bearyonc', 'Furlock', 'Sun'];
  const reviewCalls = (ctx, block, irreducible = false) => [
    new Call(`r-${ctx.bear}-${ctx.title.length}`, 'submit_review', {
      delivered: true,
      score: block ? 2 : 4,
      wouldBlock: block,
      irreducible,
      issues: block ? 'It has a problem that blocks' : 'Nothing that blocks',
      changes: block ? `${ctx.bear}: fix the first paragraph` : '',
    }),
    new Call(`c-${ctx.bear}-${ctx.title.length}`, 'complete_task', {
      result: `${block ? 'It has a problem that blocks.' : 'Reads well.'}\n\nWould block: ${block ? 'yes' : 'no'}. Irreducible: ${irreducible ? 'yes' : 'no'}. Recommendation: ${block ? 'REVISE' : 'SHIP'}.`,
    }),
  ];
  const verdictCalls = (ctx, given) => [
    new Call(`v-${ctx.title.length}-${given.verdict}`, 'give_verdict', given),
    new Call(`vc-${ctx.title.length}-${given.verdict}`, 'complete_task', { result: `${given.verdict}: ${given.reasoning}` }),
  ];
  const ddTicket = (id, title) => ({
    ticketId: id,
    itemId: Number(id.slice(3)),
    title,
    summary: '',
    details: `Details for ${id}`,
    status: 'New',
    priority: 'Medium',
    priorityReason: '',
    neededBy: null,
    neededByChoice: 'this_week',
    requestType: 'Data pull or analysis',
    requestKind: '',
    client: 'OTHERCLIENT',
    product: '',
    requesterName: 'Ada Test (CSM)',
    requesterEmail: 'ddtest.requester@example.com',
    requesterTitle: '',
    requesterDept: '',
    created: null,
    lastActivityAt: null,
    reopenCount: 0,
  });

  await scenario('the council reviews finished work before your in-tray: REVISE sends it back with a brief, the revision is reviewed again and SHIPs, and only the revised version reaches you, with the verdict', async () => {
    await config().update('council.enabled', true);
    const TITLE = 'October summary for Ada';
    behaviour = (ctx) => {
      if (ctx.bear === 'Barnaby' && ctx.title === TITLE) return complete(ctx, 'Total sales were €38,915.');
      if (ctx.bear === 'Barnaby' && ctx.title === `Revise: ${TITLE}`) {
        return [
          new Call('dc1', 'describe_changes', { changes: 'Named the source of the €38,915 total; said it covers weeks 40 to 44.' }),
          new Call('dc2', 'complete_task', { result: 'Total sales were €38,915 (the W44 EPOS file), weeks 40 to 44.' }),
        ];
      }
      if (REVIEWERS.includes(ctx.bear) && /^Review( again)?: October summary/.test(ctx.title)) {
        return reviewCalls(ctx, /^Review: /.test(ctx.title) && (ctx.bear === 'Ursula' || ctx.bear === 'Furlock'));
      }
      if (ctx.bear === 'Ruth' && /^Verdict: October summary/.test(ctx.title)) {
        return verdictCalls(
          ctx,
          /Round 1 of at most 2/.test(ctx.first)
            ? { verdict: 'REVISE', reasoning: 'Ursula and Furlock blocked on the unsourced total.', brief: '1. Furlock Holmes: name the source of the €38,915 total in paragraph 1\n2. Ursula Doubtfire: say which weeks it covers' }
            : { verdict: 'SHIP', reasoning: 'The source is named now; nobody blocks.' },
        );
      }
      return defaultBehaviour(ctx);
    };
    send('barnaby', TITLE);
    const c = await waitCouncil('the council shipped it', () => caseWhere((x) => x.title === TITLE && x.status === 'closed'));
    const original = byTitle(TITLE);
    const revision = byTitle(`Revise: ${TITLE}`);
    assert.deepEqual([c.kind, c.outcome, c.rounds.length, c.deliveredTaskId], ['work', 'shipped', 2, revision.id]);
    assert.deepEqual(c.rounds.map((r) => [r.subjectTaskId, r.decision.verdict, r.decision.basis]), [[original.id, 'REVISE', 'policy'], [revision.id, 'SHIP', 'policy']]);
    assert.deepEqual(
      c.rounds[0].reviews.map((v) => [v.bearId, v.status, v.flags.wouldBlock]),
      [['ursula-doubtfire', 'done', true], ['bearyonce', 'done', false], ['furlock-holmes', 'done', true], ['sun-tzoo', 'done', false]],
    );
    assert.deepEqual([revision.assignee, revision.createdBy, revision.deliverTo, revision.refs, revision.parentId], ['barnaby', 'ruth-bear-ginsburg', 'you', { council: c.id }, original.id]);
    const councilTasks = tasks().filter((t) => t.kind === 'review' && t.refs && t.refs.council === c.id);
    assert.equal(councilTasks.length, 10, 'four reviews and a verdict, twice');
    assert.ok(councilTasks.every((t) => t.createdBy === 'ruth-bear-ginsburg' && t.status === 'done'));

    const review = requests.find((r) => r.bear === 'Ursula' && r.title === `Review: ${TITLE}`);
    const names = review.options.tools.map((t) => t.name);
    assert.ok(names.includes('submit_review') && !names.includes('handoff') && !names.includes('write_notes') && !names.includes('post_to_board'), names.join(', '));
    assert.match(review.first, /You are the Skeptic\. Round 1 of at most 2\./);
    assert.match(review.first, /### What was delivered\n\nTotal sales were €38,915\./);
    assert.match(review.first, /From: the council \(case C-\d+\): this is council work/);
    assert.match(review.first, /Limits for this task: 6 model requests and about 80k tokens/);
    assert.match(requests.find((r) => r.bear === 'Sun' && r.title === `Review: ${TITLE}`).first, /## Other work waiting in the office/, 'Strategy sees the queue');
    const verdict = requests.find((r) => r.bear === 'Ruth' && r.title === `Verdict: ${TITLE}`);
    assert.ok(verdict.options.tools.some((t) => t.name === 'give_verdict'));
    assert.match(verdict.first, /By the council's rule the verdict is REVISE: 2 of 4 reviewers would block\./);
    const revise = requests.find((r) => r.title === `Revise: ${TITLE}`);
    assert.match(revise.first, /## The revision brief\n\n1\. Furlock Holmes: name the source of the €38,915 total in paragraph 1\n2\. Ursula Doubtfire: say which weeks it covers/);
    assert.match(revise.first, /From: the council \(case C-\d+\), which sent this back for changes/);
    assert.ok(revise.options.tools.some((t) => t.name === 'describe_changes'), 'the bear tells the council what it changed');
    assert.equal(revision.result, 'Total sales were €38,915 (the W44 EPOS file), weeks 40 to 44.', 'and what reaches the owner has no change notes in it');
    assert.equal(c.rounds[0].changes, 'Named the source of the €38,915 total; said it covers weeks 40 to 44.');
    const again = requests.find((r) => r.bear === 'Ursula' && r.title === `Review again: ${TITLE}`);
    assert.match(again.first, /The council said REVISE: Ursula and Furlock blocked/);
    assert.match(again.first, /What the bear says it changed:\nNamed the source of the €38,915 total; said it covers weeks 40 to 44\./);

    const tray = await waitFor('in-tray', () => {
      const t = lastPosted('inTray');
      return t && t.items.some((i) => i.taskId === revision.id) && t;
    }, 20_000);
    const item = tray.items.find((i) => i.taskId === revision.id);
    assert.deepEqual([item.kind, item.council.verdict, item.council.rounds, item.council.caseId], ['result', 'SHIP', 2, c.id]);
    assert.ok(!tray.items.some((i) => i.taskId === original.id), 'the first version stays out of the in-tray');
    assert.ok(!tray.items.some((i) => councilTasks.some((t) => t.id === i.taskId)), "the council's own tasks never reach the in-tray");

    const posts = board().filter((m) => m.text.includes('⚖️'));
    assert.ok(posts.some((m) => m.from === 'ruth-bear-ginsburg' && m.to === null && m.text.includes(`The council is reviewing ${TITLE}`)));
    assert.ok(posts.some((m) => m.kind === 'handoff' && m.to === 'barnaby' && m.text.includes('REVISE: October summary')));
    assert.ok(posts.some((m) => m.to === 'you' && /SHIP after 2 rounds: The source is named now/.test(m.text)));
    assert.ok(!board().some((m) => m.kind === 'done' && /^Done: Review/.test(m.text)), 'reviews are not posted as done');
    assert.doesNotMatch(notes('ursula-doubtfire'), /done: Review/, 'reviews add nothing to a council bear\'s notes');

    // The verdict's walk to the in-tray is sent a moment after the in-tray itself updates (a few writes later).
    await waitFor('Ruth takes it to your in-tray', () =>
      panel.posted.some((m) => m.type === 'event' && m.event.kind === 'taskEnded' && m.event.bearId === 'ruth-bear-ginsburg' && m.event.createdBy === 'you' && /^Passed!/.test(m.event.note)),
    );
    const events = panel.posted.filter((m) => m.type === 'event').map((m) => m.event);
    assert.ok(events.some((e) => e.kind === 'taskEnded' && e.taskId === original.id && e.createdBy === 'council'), 'Barnaby walks it to the council table');
    assert.ok(events.some((e) => e.kind === 'taskEnded' && e.bearId === 'ruth-bear-ginsburg' && e.note === 'Verdict reached! ⚖️'));

    panel.send({ type: 'openResult', taskId: revision.id });
    const doc = await waitFor('result opened', () => env.state.docs.find((d) => d && d.content && d.content.startsWith(`# ${revision.id}`)));
    assert.match(doc.content, /> \*\*The council: SHIP\*\* after 2 rounds\. The source is named now; nobody blocks\./);
    assert.match(doc.content, /## The council: SHIP after 2 rounds/);
    assert.match(doc.content, /### Round 1 \(T-\d+\)\n\n\*\*REVISE\*\* \(the council's rule\)\. Ursula and Furlock blocked/);
    assert.match(doc.content, /#### Ursula Doubtfire, the Skeptic · would block · 2\/5/);
    assert.match(doc.content, /What Barnaby changed: Named the source of the €38,915 total/);
    panel.send({ type: 'openCouncil', caseId: c.id });
    await waitFor('the case opened', () => env.state.docs.some((d) => d && d.content && d.content.startsWith(`# ${c.id}: ${TITLE}`)));

    panel.send({ type: 'workOpen', open: true });
    const work = await waitFor('the Work board', () => {
      const w = lastPosted('work');
      return w && w.work.council && w.work.council.today.some((x) => x.id === c.id) && w.work;
    }, 20_000);
    assert.deepEqual(work.council.today.find((x) => x.id === c.id).outcome, 'shipped');
    const barnaby = work.bears.find((b) => b.id === 'barnaby');
    assert.equal(barnaby.done.find((t) => t.id === revision.id).council, 'Council: SHIP');
    assert.equal(barnaby.done.find((t) => t.id === original.id).council, 'Replaced by a revision');
    panel.send({ type: 'workOpen', open: false });
    await idle('barnaby');
    await idle('ruth-bear-ginsburg');
  });

  await scenario("the council reviews a bear's message for a requester before your in-tray; a HOLD that editing can fix goes back, the bear rewrites it, and it waits for your OK with the council's note", async () => {
    await config().update('council.review', ['messages']);
    const SUBJECT = 'Ask the requester on DD-0045';
    behaviour = (ctx) => {
      if (ctx.bear === 'Barnaby' && /^DD-0045/.test(ctx.title)) {
        if (ctx.step === 1) return [new Call('q1', 'propose_ticket_action', { action: 'question', message: 'which stores u want?' })];
        return complete(ctx, 'Asked which stores.');
      }
      if (REVIEWERS.includes(ctx.bear) && ctx.title.endsWith(SUBJECT)) return reviewCalls(ctx, /^Review: /.test(ctx.title) && ctx.bear !== 'Sun');
      if (ctx.bear === 'Ruth' && ctx.title === `Verdict: ${SUBJECT}`) {
        return verdictCalls(
          ctx,
          /Round 1 of at most 2/.test(ctx.first)
            ? { verdict: 'HOLD', reasoning: 'Three reviewers blocked: too casual for a requester, though every fix is a rewording.', brief: '1. Bearyoncé: rewrite "which stores u want?" as a full, polite question', dissent: 'Nothing here is unfixable.' }
            : { verdict: 'SHIP', reasoning: 'Clear and polite now.' },
        );
      }
      if (ctx.bear === 'Barnaby' && ctx.title === `Revise: ${SUBJECT}`) {
        if (ctx.step === 1) return [new Call('rp1', 'revise_proposal', { message: 'Thanks Ada: which stores should the weekly file include?' })];
        return complete(ctx, 'Rewrote the question.');
      }
      return defaultBehaviour(ctx);
    };
    setBridge({ tickets: [...(readJson(bridgeState).tickets || []), ddTicket('DD-0045', 'Weekly Banneri file')] });
    await env.vscode.commands.executeCommand('teddyOffice.checkDataDesk');
    const approval = await waitCouncil('the council passed it', () =>
      (officeJson('approvals.json') || []).find((a) => a.payload && a.payload.ticketId === 'DD-0045' && a.status === 'waiting' && a.council),
    );
    assert.deepEqual([approval.text, approval.payload.message], ['Thanks Ada: which stores should the weekly file include?', 'Thanks Ada: which stores should the weekly file include?']);
    assert.deepEqual([approval.council.verdict, approval.council.rounds], ['SHIP', 2]);
    const c = caseWhere((x) => x.approvalId === approval.id);
    assert.deepEqual([c.kind, c.outcome, c.status], ['message', 'shipped', 'closed']);
    assert.deepEqual(c.rounds.map((r) => r.decision.verdict), ['HOLD', 'SHIP'], 'the fixable HOLD went back to be fixed');
    const revision = byTitle(`Revise: ${SUBJECT}`);
    assert.deepEqual([revision.kind, revision.assignee, revision.refs.council], ['revision', 'barnaby', c.id]);
    const reviseReq = requests.find((r) => r.title === `Revise: ${SUBJECT}`);
    assert.match(reviseReq.first, /Verdict: HOLD\. Three reviewers blocked/);
    assert.ok(reviseReq.options.tools.some((t) => t.name === 'revise_proposal'));
    assert.ok(!reviseReq.options.tools.some((t) => t.name === 'propose_ticket_action'), 'a revision rewrites the proposal; it makes no new one');
    assert.ok(!bridgeCalls('dd.event').some((x) => x.request.ticketId === 'DD-0045'), 'nothing reaches the requester before your OK');
    assert.ok(!tasks().some((t) => t.kind === 'review' && t.refs && t.refs.council !== c.id && /^Review: DD-0045/.test(t.title)), "the ticket's own result isn't reviewed: only messages are");
    const tray = await waitFor('in-tray', () => {
      const t = lastPosted('inTray');
      return t && t.items.find((i) => i.approval && i.approval.id === approval.id);
    }, 20_000);
    assert.deepEqual([tray.kind, tray.council.verdict], ['approval', 'SHIP']);
    try {
      panel.send({ type: 'approve', approvalId: approval.id });
      await waitBridge('sent with your OK', () => officeJson('approvals.json').find((a) => a.id === approval.id).status === 'done');
      assert.equal(bridgeCalls('dd.event').pop().request.message, 'Thanks Ada: which stores should the weekly file include?');
    } finally {
      await config().update('council.review', undefined);
      await config().update('dataDesk.requesterMessages', undefined);
    }
    await idle('barnaby');
    await idle('ruth-bear-ginsburg');
  });

  await scenario('Send Finished Work to the Council: a result you had read comes back to the in-tray with a HOLD and the reasons when a reviewer calls it unfixable', async () => {
    const target = byTitle('Check the measures in sample-data/Sales.tmdl');
    panel.send({ type: 'markRead', taskId: target.id });
    await waitFor('read', () => byTitle(target.title).resultReadAt);
    behaviour = (ctx) => {
      if (REVIEWERS.includes(ctx.bear) && ctx.title === `Review: ${target.title}`) return reviewCalls(ctx, ctx.bear !== 'Sun', ctx.bear === 'Furlock');
      if (ctx.bear === 'Ruth' && ctx.title === `Verdict: ${target.title}`) {
        return verdictCalls(ctx, { verdict: 'HOLD', reasoning: 'Three reviewers blocked and Furlock called it irreducible.', brief: '1. Furlock Holmes: check the measures against the model', dissent: 'The finding rests on a guess about the model.' });
      }
      return defaultBehaviour(ctx);
    };
    env.state.quickPicks.push((list) => list.find((i) => i.id === target.id));
    await env.vscode.commands.executeCommand('teddyOffice.sendToCouncil');
    const c = await waitCouncil('held', () => caseWhere((x) => x.rounds[0].subjectTaskId === target.id && x.status === 'closed'));
    assert.deepEqual([c.outcome, c.rounds.length, c.deliveredTaskId, c.rounds[0].decision.verdict], ['held', 1, target.id, 'HOLD']);
    assert.ok(!tasks().some((t) => t.title === `Revise: ${target.title}`), 'a HOLD goes to you, not back to the bear');
    assert.equal(byTitle(target.title).resultReadAt, null, 'back in the in-tray');
    const tray = await waitFor('in-tray', () => {
      const t = lastPosted('inTray');
      return t && t.items.find((i) => i.taskId === target.id && i.council);
    }, 20_000);
    assert.deepEqual([tray.council.verdict, tray.council.summary], ['HOLD', 'Three reviewers blocked and Furlock called it irreducible.']);
    env.state.quickPicks.push((list) => list.find((i) => i.id === target.id));
    const said = env.state.messages.length;
    await env.vscode.commands.executeCommand('teddyOffice.sendToCouncil');
    assert.ok(!env.state.messages.slice(said).some(([, m]) => /is with the council/.test(m)), 'work the council has seen is not sent again');
    await idle('ruth-bear-ginsburg');
  });

  await scenario("the council doesn't wait on a council bear stopped by an error: its queued review and the Adjudicator's verdict are withdrawn, the case goes ahead by its rule, and the bears keep their messages until cleared", async () => {
    await config().update('council.enabled', true);
    const TITLE = 'BANNERB actuals check for the council';
    behaviour = (ctx) => {
      if (/^Warm-up that breaks/.test(ctx.title)) throw new Error('Response contained no choices.');
      if (ctx.bear === 'Barnaby' && ctx.title === TITLE) return complete(ctx, 'The actuals match the BANNERB file for 2025 and 2026.');
      if (REVIEWERS.includes(ctx.bear) && ctx.title === `Review: ${TITLE}`) return reviewCalls(ctx, false);
      return defaultBehaviour(ctx);
    };
    send('furlock-holmes', 'Warm-up that breaks (Furlock)');
    send('ruth-bear-ginsburg', 'Warm-up that breaks (Ruth)');
    await waitFor('both stopped by an error', () => state('furlock-holmes').status === 'error' && state('ruth-bear-ginsburg').status === 'error');
    send('barnaby', TITLE);
    const c = await waitCouncil('decided without them', () => caseWhere((x) => x.title === TITLE && x.status === 'closed'));
    const work = byTitle(TITLE);
    assert.deepEqual([c.outcome, c.deliveredTaskId], ['shipped', work.id]);
    assert.deepEqual(
      c.rounds[0].reviews.map((v) => [v.bearId, v.status]),
      [['ursula-doubtfire', 'done'], ['bearyonce', 'done'], ['furlock-holmes', 'missing'], ['sun-tzoo', 'done']],
    );
    const councilTask = (bearId) => tasks().find((t) => t.kind === 'review' && t.refs && t.refs.council === c.id && t.assignee === bearId);
    assert.deepEqual(
      [councilTask('furlock-holmes').status, councilTask('furlock-holmes').note],
      ['stopped', 'The council went ahead without this review (Furlock Holmes is stopped by an error).'],
    );
    assert.deepEqual(
      [councilTask('ruth-bear-ginsburg').status, councilTask('ruth-bear-ginsburg').note],
      ['stopped', 'The council went ahead by its rule (Ruth Bear Ginsburg is stopped by an error).'],
    );
    assert.match(state('furlock-holmes').statusText, /^That went wrong: Response contained no choices/, 'his message stays until you clear him');
    assert.equal(state('ruth-bear-ginsburg').status, 'error');
    await waitFor('delivered to you', () => {
      const t = lastPosted('inTray');
      return t && t.items.some((i) => i.taskId === work.id && i.council && i.council.verdict === 'SHIP');
    }, 20_000);
    for (const id of ['furlock-holmes', 'ruth-bear-ginsburg']) panel.send({ type: 'clearBear', bearId: id });
    for (const id of ['furlock-holmes', 'ruth-bear-ginsburg']) await waitFor(`${id} cleared`, () => state(id).status !== 'error');
    behaviour = defaultBehaviour;
  });

  await scenario("a data request in the post: Pito reads what has happened since in Sent Items, starts a bear on it straight away and logs it on the Data Desk with the right client code; the council checks the ticket and the office logs it by itself in TEST mode, linked to the work already started, but not in live mode; an email already answered gets nothing", async () => {
    await config().update('council.enabled', true);
    await config().update('council.review', ['messages']);
    await config().update('plan.enabled', false);
    const first = (officeJson('mail/index.json') || {}).nextNumber || 1;
    const mid = (n) => `M-${String(n).padStart(4, '0')}`;
    const [joshId, doneId, liveId] = [mid(first), mid(first + 1), mid(first + 2)];
    const josh = { name: 'Jordan Lee', address: 'jordan.lee@client.com' };
    const P11 = 'Client: P11 Excel report vs KPI (same format as P9)';
    const STORE = 'Otherclient: weekly store list';
    behaviour = (ctx) => {
      // The live round goes first: Pito's notes from the first round mention Jordan's email too.
      if (ctx.bear === 'Pito' && /^Sort the post/.test(ctx.title) && ctx.first.includes(liveId)) {
        if (ctx.step === 1) return [new Call('dl1', 'propose_data_desk_ticket', { email: liveId, title: STORE, details: 'The weekly store list.', requestType: 'Data pull or analysis', neededBy: 'this_week', client: 'Otherclient' })];
        return complete(ctx, `${liveId}: logged on the Data Desk.`);
      }
      if (ctx.bear === 'Pito' && /^Sort the post/.test(ctx.title) && ctx.first.includes(joshId)) {
        if (ctx.step === 1)
          return [
            new Call('dq1', 'handoff', { to: 'Barnaby', title: 'P11 Excel report vs KPI for Jordan', body: 'In the same format as the P9 report.', email: joshId }),
            new Call('dq2', 'propose_data_desk_ticket', { email: joshId, title: P11, details: 'Jordan wants the latest P11 Excel report vs KPI.', requestType: 'Data pull or analysis', neededBy: 'this_week', client: 'Client' }),
            new Call('dq3', 'tidy_email', { id: doneId, action: 'markRead' }),
          ];
        if (ctx.step === 2)
          return [new Call('dq4', 'propose_data_desk_ticket', { email: joshId, title: P11, details: 'Jordan wants the latest P11 Excel report vs KPI.', requestType: 'Data pull or analysis', neededBy: 'this_week', client: 'CLIENT_ROI', clientWaiting: true })];
        return complete(ctx, `${joshId}: to Barnaby, and logged on the Data Desk. ${doneId}: already handled, marked read.`);
      }
      if (ctx.bear === 'Barnaby' && ctx.title === 'P11 Excel report vs KPI for Jordan') return complete(ctx, 'The P11 vs KPI outline, in the P9 layout.');
      if (REVIEWERS.includes(ctx.bear) && /Log on the Data Desk for/.test(ctx.title)) return reviewCalls(ctx, false);
      if (ctx.bear === 'Ruth' && /^Verdict: Log on the Data Desk for/.test(ctx.title)) return verdictCalls(ctx, { verdict: 'SHIP', reasoning: 'The ticket says what Jordan asked for.' });
      return defaultBehaviour(ctx);
    };
    setBridge({
      createdItemId: 4100,
      mail: [
        mailMessage('e40', minutesAgo(6), 'P11 report', 'Hi the owner, could I get the latest P11 Excel report vs KPI in the same format as P9? Thanks, Jordan', { from: josh }),
        mailMessage('e41', minutesAgo(5), 'Store list', 'Hi the owner, can you send the Otherclient store list? Ada'),
      ],
      thread: {
        [doneId]: { replies: [{ at: minutesAgo(1), to: 'Ada Brook', subject: 'RE: Store list', preview: 'Hi Ada, the store list is attached.', attachments: ['Store list.xlsx'] }], later: [], toSender: [] },
      },
    });
    try {
      await env.vscode.commands.executeCommand('teddyOffice.checkMail');
      await waitBridge('the round and the hand-off done', () => statusOf('P11 Excel report vs KPI for Jordan') === 'done' && tasks().some((t) => t.kind === 'mail' && t.refs.mail.includes(joshId) && t.status === 'done'));
      const roundReq = requests.find((r) => r.bear === 'Pito' && /^Sort the post/.test(r.title) && r.first.includes(joshId));
      assert.match(roundReq.first, new RegExp(`${doneId} [^]*\\nSince it arrived:\\n- You replied \\d\\d/\\d\\d \\d\\d:\\d\\d to Ada Brook \\(attached: Store list\\.xlsx\\): “Hi Ada, the store list is attached\\.”`));
      const ticketTool = roundReq.options.tools.find((t) => t.name === 'propose_data_desk_ticket');
      assert.deepEqual(ticketTool.inputSchema.properties.client.enum, ['OTHERCLIENT', 'CLIENT_ROI', 'CLIENT_NI'], 'the Data Desk list, not a guess');
      assert.match(ticketTool.inputSchema.properties.client.description, /CLIENT_ROI \(Client ROI: Client Republic of Ireland, Client Ireland\)/);
      const second = requests.find((r) => r.bear === 'Pito' && /^Sort the post/.test(r.title) && r.first.includes(joshId) && r.step === 2);
      assert.match(toolOutput(second), /"Client" could be CLIENT_ROI \(Client ROI\) or CLIENT_NI \(Client NI\): give the one the email is about\./);
      const handed = byTitle('P11 Excel report vs KPI for Jordan');
      assert.deepEqual([handed.assignee, handed.refs.mail, handed.deliverTo], ['barnaby', [joshId], 'you'], 'the bear started before any ticket existed');

      const logged = await waitCouncil('logged by itself after the council', () => (officeJson('approvals.json') || []).find((a) => a.kind === 'dd.ticket' && a.payload.email === joshId && a.status === 'done'));
      const reviewed = requests.filter((r) => REVIEWERS.includes(r.bear) && /^Review: Log on the Data Desk for Jordan Lee/.test(r.title) && r.step === 1);
      assert.ok(reviewed.length >= 2, 'the reviewers were asked');
      for (const r of reviewed) {
        assert.ok(r.options.tools.some((t) => t.name === 'read_email'), `${r.bear} can read the email the ticket came from`);
        assert.match(r.first, new RegExp(`a request on the Data Desk, from ${joshId} from [^\\n]*\\(read_email shows it\\)\\. A bear already has the work\\. If the council passes it, the office logs it by itself`));
      }
      assert.deepEqual([logged.payload.clientId, logged.payload.ticketItemId, logged.council.verdict], ['CLIENT_ROI', 4100, 'SHIP']);
      assert.match(logged.result, /^Logged on the Data Desk \(TEST mode\) by itself/);
      const created = bridgeCalls('dd.createTicket').filter((c) => c.request.email === joshId);
      assert.deepEqual(created.map((c) => [c.request.requireMode, c.request.clientId]), [['test', 'CLIENT_ROI']]);
      assert.ok(!(lastPosted('inTray') || { items: [] }).items.some((i) => i.approval && i.approval.id === logged.id), 'nothing for you to OK');
      assert.match(officeJson('mail/index.json').messages.find((m) => m.id === doneId).actions.join(' | '), /^marked read$/, 'already answered: nothing created');
      assert.ok(!tasks().some((t) => (t.refs && t.refs.mail || []).includes(doneId) && t.kind !== 'mail'), 'no task for it');

      // The Data Desk numbers it and routes it to the owner: the office links it to Barnaby's work instead of sharing it out again.
      setBridge({ tickets: [...(readJson(bridgeState).tickets || []), { ...ddTicket('DD-0060', P11), itemId: 4100, client: 'CLIENT_ROI', requesterEmail: josh.address }] });
      await env.vscode.commands.executeCommand('teddyOffice.checkDataDesk');
      await waitBridge('linked', () => (byTitle('P11 Excel report vs KPI for Jordan').refs || {}).ticket === 'DD-0060');
      assert.ok(!tasks().some((t) => /^DD-0060/.test(t.title)), 'not shared out a second time');
      assert.ok(env.state.outputLines.some((l) => /Data Desk DD-0060 is the request already with T-\d+: linked, not shared out again\./.test(l)));

      // In live mode logging would send the requester a receipt, so it waits for the owner's OK.
      setBridge({ ddMode: 'live', mail: [mailMessage('e42', minutesAgo(1), 'Weekly store list', 'Could I get the weekly store list? Ada')], thread: {} });
      await env.vscode.commands.executeCommand('teddyOffice.checkMail');
      const held = await waitCouncil('held for your OK in live mode', () => (officeJson('approvals.json') || []).find((a) => a.kind === 'dd.ticket' && a.payload.email === liveId && a.status === 'failed'));
      assert.match(held.error, /live mode, so this ticket wasn't logged by itself/);
      assert.equal(held.payload.clientId, 'OTHERCLIENT');
      const tray = await waitFor('in the in-tray to OK', () => {
        const t = lastPosted('inTray');
        return t && t.items.find((i) => i.approval && i.approval.id === held.id);
      }, 20_000);
      assert.equal(tray.kind, 'approval');
    } finally {
      setBridge({ ddMode: 'test', thread: {}, mail: [] });
      await config().update('council.review', undefined);
    }
    await idle('pito');
    await idle('barnaby');
    await idle('ruth-bear-ginsburg');
  });

  await scenario('Ask: a question is answered straight away, not held by the council; a council bear checks the answer afterwards and the in-tray says what he flagged', async () => {
    const Q = "Is Jordan's task done?";
    behaviour = (ctx) => {
      if (ctx.bear === 'Pito' && ctx.title === Q) return complete(ctx, '**Partly.** The P11 report is not done.');
      if (ctx.bear === 'Furlock' && ctx.title === `Check: ${Q}`) return complete(ctx, 'CHECK: it says the report is not done, but Barnaby finished it.\nT-0100 is done.');
      return defaultBehaviour(ctx);
    };
    panel.send({ type: 'sendTask', bearId: 'pito', text: Q, mode: 'ask' });
    await waitBridge('answered', () => statusOf(Q) === 'done');
    const asked = byTitle(Q);
    assert.equal(asked.kind, 'ask');
    const answer = await waitBridge('in your in-tray straight away', () => {
      const t = lastPosted('inTray');
      return t && t.items.find((i) => i.taskId === asked.id);
    });
    assert.deepEqual([answer.kind, answer.taskKind], ['result', 'ask']);
    assert.ok(!caseWhere((x) => x.rounds[0].subjectTaskId === asked.id), 'no council case for a question');
    await waitBridge('checked', () => (byTitle(Q).check || null) !== null);
    const check = byTitle(`Check: ${Q}`);
    assert.deepEqual([check.assignee, check.kind, check.refs.checks, check.createdBy], ['furlock-holmes', 'check', asked.id, 'pito']);
    assert.match(check.body, /^the owner asked Pito a question and already has the answer below/);
    const checkReq = requests.find((r) => r.title === `Check: ${Q}`);
    assert.match(checkReq.first, /Limits for this task: 4 model requests and about 40k tokens/);
    assert.deepEqual([byTitle(Q).check.ok, byTitle(Q).check.note], [false, 'it says the report is not done, but Barnaby finished it.']);
    const flagged = await waitBridge('flagged in the in-tray', () => {
      const t = lastPosted('inTray');
      const item = t && t.items.find((i) => i.taskId === asked.id);
      return item && item.check && item;
    });
    assert.deepEqual(flagged.check, { by: 'Furlock Holmes', ok: false, note: 'it says the report is not done, but Barnaby finished it.' });
    assert.ok(!lastPosted('inTray').items.some((i) => i.taskId === check.id), "the check itself isn't an in-tray item");
    await idle('pito');
    await idle('furlock-holmes');
  });

  await scenario('a reply draft the office saved is cleared, and its notice put away, once the owner answers the thread himself', async () => {
    const before = officeJson('mail/index.json').messages[0];
    behaviour = (ctx) => {
      if (ctx.bear === 'Pito' && ctx.title === `Draft a thank-you to ${before.id}`) {
        if (ctx.step === 1) return [new Call('cd1', 'draft_reply', { id: before.id, body: 'Thanks Ada.\n\nthe owner' })];
        return complete(ctx, 'Draft saved.');
      }
      return defaultBehaviour(ctx);
    };
    send('pito', `Draft a thank-you to ${before.id}`);
    const notice = await waitBridge('the draft notice', () => (officeJson('approvals.json') || []).find((a) => a.kind === 'mail.draft' && a.payload.email === before.id && a.status === 'waiting'));
    await idle('pito');
    setBridge({
      mail: [],
      thread: { [before.id]: { replies: [{ at: new Date(Date.now() + 2000).toISOString(), to: 'Ada Brook', subject: 'RE: x', preview: 'Thanks!', attachments: [] }], later: [], toSender: [] } },
      clearDraft: { cleared: true, subject: 'RE: x' },
    });
    await sleep(2500);
    await env.vscode.commands.executeCommand('teddyOffice.checkMail');
    await waitBridge('cleared', () => officeJson('approvals.json').find((a) => a.id === notice.id).status === 'done');
    assert.deepEqual(bridgeCalls('mail.clearDraft').map((c) => c.request.draftId), [notice.payload.draftId]);
    assert.ok(officeJson('mail/index.json').messages[0].actions.includes('reply draft cleared: you replied yourself'));
    setBridge({ thread: {}, clearDraft: null });
  });

  await scenario("Pito keeps your Inbox empty: every email he sorts goes into one of your folders (FYIs and noise marked read), and a round can't finish with one left over; a reply draft moves its email to Draft Ready to Check and your answer moves it to Done; the office's earlier summaries go to FYI; Sort My Inbox sends what's still there through him; a ticket the council still wants changed is logged anyway in TEST mode", async () => {
    await config().update('mail.sortFolders', undefined);
    await config().update('council.review', ['messages']);
    await config().update('council.maxRounds', 1);
    const first = (officeJson('mail/index.json') || {}).nextNumber || 1;
    const mid = (n) => `M-${String(n).padStart(4, '0')}`;
    const [fyiId, askId, lunchId, ddId, oldSummary, newSummary] = [0, 1, 2, 3, 4, 5].map((n) => mid(first + n));
    const me = { name: 'the owner', address: 'owner@example.com' };
    const tidied = () => bridgeCalls('mail.tidy').map((c) => [c.request.entryId, c.request.action, c.request.folder || '']);
    const tidyBefore = bridgeCalls('mail.tidy').length;
    behaviour = (ctx) => {
      if (ctx.bear === 'Pito' && /^Sort the post/.test(ctx.title) && ctx.first.includes(fyiId)) {
        if (ctx.step === 1)
          return [
            new Call('s1', 'sort_email', { id: fyiId, pile: 'fyi' }),
            new Call('s2', 'sort_email', { id: askId, pile: 'needs_action' }),
            new Call('s3', 'propose_reply', { id: lunchId, about: 'Say Friday works.' }),
            new Call('s4', 'propose_data_desk_ticket', { email: ddId, title: 'Otherclient: P12 store list', details: 'The P12 store list.', requestType: 'Data pull or analysis', neededBy: 'this_week', client: 'OTHERCLIENT' }),
            new Call('s5', 'complete_task', { result: 'Sorted.' }),
          ];
        if (ctx.step === 2) return [new Call('s6', 'sort_email', { id: lunchId, pile: 'needs_action' }), new Call('s7', 'sort_email', { id: ddId, pile: 'needs_action' }), new Call('s8', 'complete_task', { result: 'All four in their folders.' })];
        return complete(ctx, 'Done.');
      }
      if (ctx.bear === 'Pito' && /^Draft a reply: Lunch/.test(ctx.title)) {
        if (ctx.step === 1) return [new Call('dr1', 'draft_reply', { id: lunchId, body: 'Friday works.\n\nthe owner' })];
        return complete(ctx, 'Draft saved.');
      }
      if (ctx.bear === 'Pito' && /^Sort the post again/.test(ctx.title)) {
        const ids = (ctx.first.match(/\bM-\d{4}\b/g) || []).filter((id, i, all) => all.indexOf(id) === i);
        if (ctx.step === 1) return [...ids.map((id, i) => new Call(`si${i}`, 'sort_email', { id, pile: 'done' })), new Call('sic', 'complete_task', { result: 'Filed.' })];
        return complete(ctx, 'Filed.');
      }
      // Two of four block: the council's rule makes that a REVISE (three or more would be a HOLD).
      if (REVIEWERS.includes(ctx.bear) && /Log on the Data Desk for/.test(ctx.title)) return reviewCalls(ctx, ctx.bear === 'Ursula' || ctx.bear === 'Furlock');
      if (ctx.bear === 'Ruth' && /^Verdict: Log on the Data Desk for/.test(ctx.title)) {
        return verdictCalls(ctx, { verdict: 'REVISE', reasoning: 'The title should say which period.', brief: '1. Ursula Doubtfire: name the period in the title' });
      }
      return defaultBehaviour(ctx);
    };
    setBridge({
      createdItemId: 4200,
      mail: [
        mailMessage('e60', minutesAgo(9), 'Lift inspection notice', 'The lifts are inspected on Friday.'),
        mailMessage('e61', minutesAgo(8), 'Your sign-off', 'Could you sign off the Otherclient plan? Ada'),
        mailMessage('e62', minutesAgo(7), 'Lunch on Friday?', 'Lunch on Friday? Ada'),
        mailMessage('e63', minutesAgo(6), 'P12 store list', 'Could I get the Otherclient store list for P12? Ada'),
        mailMessage('own-a', minutesAgo(5), 'Teddy Office summary, 09:30: 2 need you, 1 done', 'Earlier.', { from: me, to: [me] }),
        mailMessage('own-b', minutesAgo(4), 'Teddy Office summary, 13:00: 3 need you, 2 done', 'Latest.', { from: me, to: [me] }),
      ],
      thread: {},
    });
    try {
      await env.vscode.commands.executeCommand('teddyOffice.checkMail');
      await waitBridge('the round sorted', () => tasks().some((t) => t.kind === 'mail' && (t.refs.mail || []).includes(fyiId) && t.status === 'done'));
      const round = requests.filter((r) => r.bear === 'Pito' && /^Sort the post/.test(r.title) && r.first.includes(fyiId));
      const sortTool = round[0].options.tools.find((t) => t.name === 'sort_email');
      assert.deepEqual(sortTool.inputSchema.properties.pile.enum, ['needs_action', 'fyi', 'no_action', 'done']);
      assert.match(sortTool.description, /needs_action: "Inbox\/1\. Needs Action"; fyi: "Inbox\/3\. FYI"; no_action: "Inbox\/4\. No Action Needed"; done: "Inbox\/5\. Done"/);
      assert.match(round[0].first, /Then put every email in its folder with sort_email[^\n]*His Inbox should be empty when you finish\./);
      assert.match(toolOutput(round[1]), new RegExp(`Before you finish, put ${lunchId}, ${ddId} in their folders with sort_email, so the owner's Inbox is empty\\.`), "the round can't finish with emails left in the Inbox");
      assert.equal(round.length, 2);
      const index = () => officeJson('mail/index.json').messages;
      const entry = (id) => index().find((m) => m.id === id);
      assert.deepEqual(
        [fyiId, askId, lunchId, ddId].map((id) => entry(id).filed && entry(id).filed.folder),
        ['Inbox/FYI', 'Inbox/Needs Action', 'Inbox/Needs Action', 'Inbox/Needs Action'],
      );
      const calls = tidied().slice(tidyBefore);
      const at = (e, a) => calls.findIndex(([x, y]) => x === e && y === a);
      assert.ok(at('e60', 'markRead') >= 0 && at('e60', 'markRead') < at('e60', 'move'), 'an FYI is marked read, then filed');
      assert.deepEqual(calls[at('e60', 'move')], ['e60', 'move', 'Inbox/FYI']);
      assert.ok(tidied().some(([e, a, f]) => e === 'e61' && a === 'move' && f === 'Inbox/Needs Action') && !tidied().some(([e, a]) => e === 'e61' && a === 'markRead'), 'what needs action keeps its unread mark');
      assert.equal(entry(askId).entryId, 'e61-moved', 'the index follows the moved email');
      // The office's earlier summary goes to FYI; the latest stays in the Inbox.
      assert.ok(tidied().some(([e, a, f]) => e === 'own-a' && a === 'move' && f === 'Inbox/FYI'));
      assert.ok(!tidied().some(([e]) => e === 'own-b'), 'the latest summary stays');
      assert.deepEqual([entry(oldSummary).filed.folder, entry(newSummary).filed], ['Inbox/FYI', undefined]);

      // The council still wanted the ticket changed after its last round: in TEST mode it's logged anyway, with its note.
      const logged = await waitCouncil('the ticket logged anyway', () => (officeJson('approvals.json') || []).find((a) => a.kind === 'dd.ticket' && a.payload.email === ddId && a.status === 'done'));
      assert.equal(logged.council.verdict, 'REVISE');
      assert.match(logged.result, /^Logged on the Data Desk \(TEST mode\) by itself; it gets its DD number within a few minutes\. The council's last word was REVISE: /);
      assert.ok(!(lastPosted('inTray') || { items: [] }).items.some((i) => i.approval && i.approval.id === logged.id), 'nothing waits for your OK');

      // Draft a reply: the draft is saved and the email moves to Draft Ready to Check.
      const question = officeJson('approvals.json').find((a) => a.kind === 'mail.reply' && a.payload.email === lunchId);
      panel.send({ type: 'approve', approvalId: question.id });
      await waitBridge('the draft saved', () => (entry(lunchId).filed || {}).folder === 'Inbox/Draft Ready');
      await idle('pito');
      const draft = officeJson('approvals.json').find((a) => a.kind === 'mail.draft' && a.payload.email === lunchId);

      // He answers the lunch email (sends the draft) and the sign-off: both move to Done, and the draft's notice goes.
      await sleep(1500);
      const later = new Date(Date.now() + 1000).toISOString();
      const reply = (to) => ({ replies: [{ at: later, to, subject: 'RE: x', preview: 'Done.', attachments: [] }], later: [], toSender: [] });
      setBridge({ mail: [], thread: { [lunchId]: reply('Ada Brook'), [askId]: reply('Ada Brook') }, clearDraft: { cleared: false, reason: "it isn't in the mailbox any more (sent, or already deleted)" } });
      await sleep(1500);
      await env.vscode.commands.executeCommand('teddyOffice.checkMail');
      await waitBridge('answered emails in Done', () => [lunchId, askId].every((id) => (entry(id).filed || {}).folder === 'Inbox/Done'));
      assert.equal(officeJson('approvals.json').find((a) => a.id === draft.id).status, 'done', "the draft's notice is put away");
      assert.equal((entry(ddId).filed || {}).folder, 'Inbox/Needs Action', 'not answered yet: it stays');
      assert.ok(env.state.outputLines.some((l) => new RegExp(`${askId} from [^:]+: “Your sign-off”: you answered it \\([^)]+\\), so it's filed in Inbox/5\\. Done\\.`).test(l)));

      // Sort My Inbox: what's still sitting in the Inbox goes through Pito; an email the office never fetched is left.
      const leftOver = index().find((m) => !m.filed && !m.actions.includes("the office's own summary (not sorted)"));
      setBridge({ inbox: [leftOver.entryId, 'never-fetched', 'own-b'] });
      const sorting = await env.vscode.commands.executeCommand('teddyOffice.sortInbox');
      assert.equal(sorting, 1, 'one email to sort; the latest summary and the unknown one are left');
      await waitBridge('sorted again', () => (entry(leftOver.id).filed || {}).folder === 'Inbox/Done');
      const again = requests.filter((r) => r.bear === 'Pito' && /^Sort the post again/.test(r.title) && r.first.includes(leftOver.id)).pop();
      assert.match(again.first, /\nThese 1 email\(s\) are still sitting in the owner's Inbox\. Put each one in its folder with sort_email/);
      assert.ok(env.state.outputLines.some((l) => /Sort My Inbox: 1 email\(s\) in the Inbox are older than the office's copies/.test(l)));
    } finally {
      setBridge({ thread: {}, clearDraft: null, inbox: [], mail: [] });
      await config().update('mail.sortFolders', NO_FOLDERS);
      await config().update('council.review', undefined);
      await config().update('council.maxRounds', undefined);
    }
    for (const id of ['pito', 'ursula-doubtfire', 'bearyonce', 'furlock-holmes', 'sun-tzoo', 'ruth-bear-ginsburg']) {
      await idle(id);
    }
  });

  await scenario("Barnaby does data work for real: he finds the model, queries it (read-only) and makes the workbook; your OK files it in the client's AD HOC folder (never over another file) and Pito drafts the reply with it attached", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'teddy-clients-'));
    fs.mkdirSync(path.join(root, 'Vendor', 'Periodic Reporting'), { recursive: true });
    fs.mkdirSync(path.join(root, 'Otherclient', 'Ad-Hoc Requests'), { recursive: true });
    await config().update('council.review', ['messages']);
    await config().update('data.signInFolder', 'C:\\kpi-tools');
    await config().update('outputs.adHocRoot', root);
    await config().update('outputs.clientFolders', { Client: 'Vendor' });
    const id = `M-${String((officeJson('mail/index.json') || {}).nextNumber || 1).padStart(4, '0')}`;
    const TITLE = 'Banneri SD distribution for Mark';
    const day = new Date();
    const name = `Vendor - Banneri SD distribution - ${day.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][day.getMonth()]} ${day.getFullYear()}.xlsx`;
    behaviour = (ctx) => {
      if (ctx.bear === 'Pito' && /^Sort the post/.test(ctx.title) && ctx.first.includes(id)) {
        if (ctx.step === 1) return [new Call('dh1', 'handoff', { to: 'Barnaby', title: TITLE, body: 'The latest Banneri SD distribution, as a workbook.', email: id })];
        return complete(ctx, `${id}: to Barnaby.`);
      }
      if (ctx.bear === 'Barnaby' && ctx.title === TITLE) {
        if (ctx.step === 1)
          return [
            new Call('b1', 'list_models', { search: 'banneri' }),
            new Call('b2', 'describe_model', { model: 'banneri' }),
            new Call('b3', 'read_table', { path: 'P9.xlsx' }),
            new Call('b4', 'read_table', { path: 'C:\\Windows\\win.ini' }),
          ];
        if (ctx.step === 2)
          return [
            new Call('b5', 'query_model', { model: 'banneri', dax: "EVALUATE SUMMARIZECOLUMNS('d_Stores'[Store Name], \"Distribution\", [Avail May-Jun])", name: 'banner_sd' }),
            new Call('b6', 'query_model', { model: 'banneri', dax: 'DELETE everything', name: 'bad' }),
          ];
        if (ctx.step === 3)
          return [
            new Call('b7', 'make_workbook', { client: 'Client H', title: 'x', sheets: [{ name: 'S', query: 'banner_sd' }] }),
            new Call('b8', 'make_workbook', {
              client: 'Client',
              title: 'Banneri SD distribution',
              sheets: [{ name: 'Distribution', query: 'banner_sd', columns: [{ from: 'Store Name', name: 'Store' }, { from: 'Distribution', name: 'Distribution', format: 'percent' }], notes: 'Source: the banneri model.' }],
            }),
          ];
        return complete(ctx, 'The Banneri SD distribution: 2 stores, from the banneri model.\n\nReply: Hi Mark, the latest Banneri SD distribution is attached.');
      }
      if (ctx.bear === 'Pito' && /^Draft a reply: Banneri distribution/.test(ctx.title)) {
        if (ctx.step === 1) return [new Call('dr1', 'draft_reply', { id, body: 'Hi Mark,\n\nThe latest Banneri SD distribution is attached.\n\nthe owner' })];
        return complete(ctx, 'Draft saved with the file.');
      }
      return defaultBehaviour(ctx);
    };
    setBridge({ mail: [mailMessage('e70', minutesAgo(3), 'Banneri distribution', 'Can we get the latest distribution for Banneri SD? Mark', { from: { name: 'Max Holt', address: 'mark.hyland@example.com' } })] });
    try {
      await env.vscode.commands.executeCommand('teddyOffice.checkMail');
      const task = await waitBridge('the workbook made', () => (byTitle(TITLE) || {}).status === 'done' && byTitle(TITLE));
      const asked = requests.filter((r) => r.bear === 'Barnaby' && r.title === TITLE);
      for (const tool of ['list_models', 'describe_model', 'query_model', 'read_table', 'make_workbook']) {
        assert.ok(asked[0].options.tools.some((t) => t.name === tool), `Barnaby has ${tool}`);
      }
      assert.match(asked[0].first, /# Data and files\nYou can query the owner's published Power BI models, read-only/);
      const step2 = toolOutput(asked[1]);
      assert.match(step2, /Workspace - Client: banneri/);
      assert.match(step2, /banneri \(Workspace - Client\): 2 tables\.\nd_Stores: Store Name \(string\)/);
      assert.match(step2, /Sheets: P9 \(3 rows × 2 columns\)\./);
      assert.match(step2, /Error: "C:\\Windows\\win\.ini" is outside the workspace/, 'files outside the workspace and read folders stay closed');
      const step3 = toolOutput(asked[2]);
      assert.match(step3, /2 rows from banneri \(Workspace - Client\), saved as "banner_sd" for make_workbook\.\nStore Name\tDistribution\nBanneri Swords\t0\.5/);
      assert.match(step3, /Error: A query starts with EVALUATE \(or DEFINE\): it only reads\./);
      const step4 = toolOutput(asked[3]);
      assert.match(step4, /Error: There's no client folder "Client H"\. The clients are: Otherclient, Vendor, Client\./);
      assert.match(step4, new RegExp(`Saved "${name.replace(/[.()]/g, '\\$&')}" \\(Distribution: 2 rows; Store, Distribution\\)\\.`));
      const query = bridgeCalls('pbi.query')[0].request;
      assert.equal(query.saveTo, path.join(officeDir, 'work', task.id, 'banner_sd.csv'));
      assert.equal(query.signInFolder, 'C:\\kpi-tools');
      const written = bridgeCalls('files.writeWorkbook')[0].request;
      assert.equal(written.path, path.join(officeDir, 'outputs', task.id, name));
      assert.equal(written.sheets[0].csv, query.saveTo, 'built from the saved rows, not copied out by the bear');
      assert.deepEqual(task.files.map((f) => [f.name, f.client, f.sheets, f.filedAt]), [[name, 'Vendor', [{ name: 'Distribution', rows: 2 }], null]]);

      // In the in-tray: the file, to open, and one button that files it and drafts the reply.
      const item = await waitBridge('the result with its file', () => ((lastPosted('inTray') || { items: [] }).items || []).find((i) => i.taskId === task.id && i.files));
      assert.deepEqual([item.files[0].name, item.files[0].filed, item.email], [name, false, id]);
      panel.send({ type: 'openTaskFile', taskId: task.id, path: 'C:\\Windows\\system32\\calc.exe' });
      panel.send({ type: 'openTaskFile', taskId: task.id, path: item.files[0].path });
      await waitBridge('opened', () => env.state.opened.length > 0);
      assert.deepEqual(env.state.opened, [item.files[0].path], "only the task's own file opens");

      // A file of that name is already in the folder: the new one doesn't go over it.
      fs.mkdirSync(path.join(root, 'Vendor', 'AD HOC'), { recursive: true });
      fs.writeFileSync(path.join(root, 'Vendor', 'AD HOC', name), 'an earlier one');
      panel.send({ type: 'fileResult', taskId: task.id });
      const filed = await waitBridge('filed', () => (byTitle(TITLE).files || [])[0].filedAt && byTitle(TITLE).files[0]);
      const dest = path.join(root, 'Vendor', 'AD HOC', name.replace(/\.xlsx$/, ' (2).xlsx'));
      assert.equal(filed.path, dest);
      assert.ok(fs.existsSync(dest) && !fs.existsSync(item.files[0].path), 'moved, not copied');
      assert.equal(fs.readFileSync(path.join(root, 'Vendor', 'AD HOC', name), 'utf8'), 'an earlier one');
      // The corkboard post comes just after the file is recorded as filed.
      await waitBridge('the filing posted', () => board().some((m) => m.kind === 'post' && /^📎 Filed .+ in Vendor\\AD HOC, with your OK\.$/.test(m.text)));
      const draftTask = await waitBridge('the reply drafted', () => tasks().find((t) => t.kind === 'draft' && (t.refs.attach || [])[0] === dest && t.status === 'done'));
      assert.deepEqual(draftTask.refs.mail, [id]);
      assert.deepEqual(bridgeCalls('mail.attach').map((c) => c.request.files), [[dest]]);
      const notice = officeJson('approvals.json').find((a) => a.kind === 'mail.draft' && a.taskId === draftTask.id);
      assert.match(notice.title, /\(1 attached\)$/);
      const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.match(notice.text, new RegExp(`\\n\\nAttached: ${esc(path.basename(dest))}$`));
      // Filing again does nothing more.
      panel.send({ type: 'fileResult', taskId: task.id });
      await sleep(800);
      assert.equal(tasks().filter((t) => t.kind === 'draft' && (t.refs.attach || []).length).length, 1);
    } finally {
      setBridge({ mail: [] });
      for (const key of ['council.review', 'data.signInFolder', 'outputs.adHocRoot', 'outputs.clientFolders']) {
        await config().update(key, undefined);
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
    await idle('barnaby');
    await idle('pito');
  });

  await scenario("a request for an Excel can't come back as a write-up: Barnaby is turned down until he makes the workbook; the council sees what's in it and asks first whether it delivers; once it passes, Pito drafts the reply with it attached by himself (never sent), and your OK only files it", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'teddy-clients-'));
    fs.mkdirSync(path.join(root, 'Vendor'), { recursive: true });
    await config().update('council.enabled', true);
    await config().update('council.review', ['work']);
    await config().update('data.signInFolder', 'C:\\kpi-tools');
    await config().update('outputs.adHocRoot', root);
    await config().update('outputs.clientFolders', { Client: 'Vendor' });
    const id = `M-${String((officeJson('mail/index.json') || {}).nextNumber || 1).padStart(4, '0')}`;
    const TITLE = 'BANNERB off-licences that dropped out, for Dale';
    const day = new Date();
    const name = `Vendor - BANNERB stores that dropped out - ${day.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][day.getMonth()]} ${day.getFullYear()}.xlsx`;
    behaviour = (ctx) => {
      if (ctx.bear === 'Pito' && /^Sort the post/.test(ctx.title) && ctx.first.includes(id)) {
        if (ctx.step === 1) return [new Call('dl1', 'handoff', { to: 'Barnaby', title: TITLE, body: 'Which BANNERB off-licences dropped out between the September and October reads.', email: id, deliverable: 'workbook' })];
        return complete(ctx, `${id}: to Barnaby.`);
      }
      if (ctx.bear === 'Barnaby' && ctx.title === TITLE) {
        if (ctx.step === 1) return complete(ctx, "I can't name the 24 stores: no XGS file is readable.");
        if (ctx.step === 2)
          return [
            new Call('dt1', 'read_table', { email: id, attachment: 1, maxRows: 20 }),
            new Call('dt2', 'read_table', { email: id, attachment: 2 }),
            new Call('dq1', 'query_model', { model: 'banneri', dax: "EVALUATE VALUES('d_Stores'[Store Name])", name: 'dropped' }),
            new Call('dl1', 'load_table', { email: id, attachment: 1, name: 'gaps', tags: { Read: 'Oct' } }),
          ];
        if (ctx.step === 3)
          return [
            new Call('ds1', 'summarise_table', { from: 'gaps', name: 'by_store', groupBy: ['Store'], sum: ['Gaps'], sortBy: 'Gaps' }),
            new Call('dw1', 'make_workbook', { client: 'Client', title: 'BANNERB stores that dropped out', sheets: [{ name: 'Stores', query: 'dropped' }, { name: 'Gaps by store', query: 'by_store' }] }),
          ];
        return complete(ctx, 'The stores that dropped out of the BANNERB universe are in the attached workbook (Stores sheet).');
      }
      if (REVIEWERS.includes(ctx.bear) && ctx.title === `Review: ${TITLE}`) return reviewCalls(ctx, false);
      if (ctx.bear === 'Ruth' && ctx.title === `Verdict: ${TITLE}`) return verdictCalls(ctx, { verdict: 'SHIP', reasoning: 'It delivers the list; nobody blocks.' });
      if (ctx.bear === 'Pito' && /^Draft a reply: Oct XGS Dist\. reports request/.test(ctx.title)) {
        if (ctx.step === 1) return [new Call('dd1', 'draft_reply', { id, body: 'Hi Dale,\n\nThe stores that dropped out are in the attached list.\n\nthe owner' })];
        return complete(ctx, 'Draft saved with the list attached.');
      }
      return defaultBehaviour(ctx);
    };
    setBridge({
      mail: [
        mailMessage('e71', minutesAgo(2), 'Oct XGS Dist. reports request', 'The BANNERB universe went from 424 to 400. Can you send the list of the stores that dropped out? Dale', {
          from: { name: 'Dale Mercer', address: 'dale.mercer@example.com' },
          attachments: [
            { name: 'BANNERB Gap Report - 20 Oct.xlsx', size: 900, kind: 'excel', text: 'Store\tGaps\nAlderford Central\t3', note: null },
            { name: 'notes.pdf', size: 100, kind: 'pdf', text: 'Notes', note: null },
          ],
        }),
      ],
    });
    try {
      await env.vscode.commands.executeCommand('teddyOffice.checkMail');
      const job = await waitBridge('the job handed out', () => byTitle(TITLE));
      assert.deepEqual([job.assignee, job.deliver, job.deliverTo, job.refs.mail], ['barnaby', 'workbook', 'you', [id]]);
      const c = await waitCouncil('the council passed it', () => caseWhere((x) => x.title === TITLE && x.status === 'closed'));
      assert.equal(c.outcome, 'shipped');
      const done = byTitle(TITLE);
      assert.equal(done.files.length, 1);
      const asked = requests.filter((r) => r.bear === 'Barnaby' && r.title === TITLE);
      assert.match(asked[0].first, /Limits for this task: 16 model requests and about 300k tokens/, 'a workbook job gets room to do it');
      assert.match(asked[0].first, /# What you owe\n\nThis request needs an Excel workbook back/);
      assert.ok(asked[0].options.tools.some((t) => t.name === 'ask_john_paul'), 'he can ask the owner instead');
      assert.match(toolOutput(asked[1]), /Error: Not finished: this request needs an Excel workbook, and you haven't made one\./, 'the write-up is turned down');
      // The gap report attached to the email is read in full: saved inside the office, then read as a table.
      const readSpec = asked[0].options.tools.find((t) => t.name === 'read_table');
      assert.ok(readSpec.inputSchema.properties.email && readSpec.inputSchema.properties.attachment, 'read_table takes an attachment of the email');
      assert.match(readSpec.description, /At most 30 reads in this task\./, 'a workbook job can read a year of monthly files');
      const saved = bridgeCalls('mail.saveAttachments').pop().request;
      assert.deepEqual([saved.names, saved.folder, saved.officeRoot], [['BANNERB Gap Report - 20 Oct.xlsx'], path.join(officeDir, 'mail', 'files', id), officeDir]);
      assert.ok(bridgeCalls('files.readTable').some((c) => c.request.path === path.join(officeDir, 'mail', 'files', id, 'BANNERB Gap Report - 20 Oct.xlsx')));
      const step3 = toolOutput(asked[2]);
      assert.match(step3, /Sheets: P9 \(3 rows × 2 columns\)\./);
      assert.match(step3, /Error: Attachment 2 \(notes\.pdf\) isn't an Excel workbook or CSV file: read it with read_email\./);
      // A big file is loaded and totalled in the office, and the total becomes a sheet: the rows never pass through the bear.
      for (const tool of ['load_table', 'summarise_table']) assert.ok(asked[0].options.tools.some((t) => t.name === tool), `Barnaby has ${tool}`);
      const work = path.join(officeDir, 'work', job.id);
      const loaded = bridgeCalls('files.loadTable').pop().request;
      assert.deepEqual([loaded.path, loaded.saveTo, loaded.tags, loaded.append], [path.join(officeDir, 'mail', 'files', id, 'BANNERB Gap Report - 20 Oct.xlsx'), path.join(work, 'gaps.csv'), { Read: 'Oct' }, false]);
      assert.match(step3, /Saved 2 rows as "gaps" from "Core" \(header row 3; 2 rows in all\)\. Columns: Read, Store, Gaps\./);
      const summed = bridgeCalls('files.summarise').pop().request;
      assert.deepEqual([summed.source, summed.saveTo, summed.groupBy, summed.sum, summed.sortBy], [path.join(work, 'gaps.csv'), path.join(work, 'by_store.csv'), ['Store'], ['Gaps'], 'Gaps']);
      assert.equal(bridgeCalls('files.writeWorkbook').pop().request.sheets[1].csv, path.join(work, 'by_store.csv'));
      const review = requests.find((r) => r.bear === 'Ursula' && r.title === `Review: ${TITLE}`);
      assert.match(review.first, /What the requester needs back: an Excel workbook \(a file they can open\), not a description\./);
      assert.match(review.first, new RegExp(`### The files it delivers\\n\\n📎 ${name.replace(/[.()]/g, '\\$&')} \\(for Vendor\\): "Stores", \\d+ rows; "Gaps by store", 2 rows\\n\\n"Stores", its first rows:\\n`));
      assert.match(review.first, /## First: does it deliver\?/);
      const submit = review.options.tools.find((t) => t.name === 'submit_review');
      assert.ok(submit.inputSchema.required.includes('delivered'), 'a work review must say whether it delivers');
      assert.ok(c.rounds[0].reviews.every((v) => v.flags && v.flags.delivered === true));

      // Passed: Pito drafts the reply by himself, with the workbook attached from the office's folder.
      const draftTask = await waitBridge('the reply drafted', () => tasks().find((t) => t.kind === 'draft' && t.parentId === done.id && t.status === 'done'));
      assert.deepEqual([draftTask.refs.mail, draftTask.refs.attach], [[id], [done.files[0].path]]);
      assert.match(draftTask.body, /^The council passed Barnaby's work for/);
      assert.deepEqual(bridgeCalls('mail.attach').pop().request.files, [done.files[0].path]);
      assert.equal(bridgeCalls('mail.send').length, 0, 'nothing is sent');
      const item = await waitBridge('the result with its draft', () => ((lastPosted('inTray') || { items: [] }).items || []).find((i) => i.taskId === done.id && i.drafted === 'done'));
      assert.deepEqual([item.kind, item.council.verdict, item.files[0].filed], ['result', 'SHIP', false]);

      // Your OK files it; the reply is already drafted, so there's no second draft.
      panel.send({ type: 'fileResult', taskId: done.id });
      const filed = await waitBridge('filed', () => (byTitle(TITLE).files || [])[0].filedAt && byTitle(TITLE).files[0]);
      assert.equal(filed.path, path.join(root, 'Vendor', 'AD HOC', name));
      // The OK's message comes once the filing is done; it says the draft is there.
      await waitBridge('the OK says the draft is there', () => env.state.messages.some(([kind, text]) => kind === 'info' && /The reply with it attached is already in your Outlook Drafts\./.test(text)));
      assert.equal(tasks().filter((t) => t.kind === 'draft' && t.parentId === done.id).length, 1);
    } finally {
      setBridge({ mail: [] });
      for (const key of ['council.review', 'data.signInFolder', 'outputs.adHocRoot', 'outputs.clientFolders']) {
        await config().update(key, undefined);
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
    for (const bear of ['barnaby', 'pito', 'ursula-doubtfire', 'bearyonce', 'furlock-holmes', 'sun-tzoo', 'ruth-bear-ginsburg']) await idle(bear);
  });

  await scenario("a routine data drop (a weekly EPOS file) is filed where the BAU register says, never over another file, and needs no bear: Pito's hand-off of it is turned down unless it quotes the sender's own ask", async () => {
    // 12 Nov 2026, the owner: "That Epos file is sent to us and just needs to be filed away".
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'teddy-drop-'));
    const bannern = path.join(root, 'pipeline', 'data', 'bannern');
    const PAIN = 'the agency - Otherclient Systemic Pain by Store Wk ending 08.11.2026 vs Last Year.xlsx';
    const VMS = 'the agency - Otherclient VMS by Store Wk ending 08.11.2026 vs Last Year.xlsx';
    fs.mkdirSync(path.join(bannern, 'VMS'), { recursive: true });
    fs.writeFileSync(path.join(bannern, 'VMS', VMS), 'kept');
    const piece = {
      id: 'BAU-030',
      name: 'Bannern EPOS for Otherclient',
      client: 'Otherclient',
      kind: 'drop',
      cadence: 'weekly',
      due: { weekday: 4, time: '15:00' },
      checks: [],
      filing: {
        from: ['kay@example.com'],
        files: [
          { pattern: 'the agency - Otherclient Systemic Pain by Store Wk ending ??.??.???? vs Last Year.xlsx', folder: bannern },
          { pattern: 'the agency - Otherclient VMS by Store Wk ending *.xlsx', folder: path.join(bannern, 'VMS') },
        ],
      },
    };
    fs.writeFileSync(path.join(officeDir, 'bau.json'), JSON.stringify({ version: 1, pieces: [piece] }, null, 2));
    env.state.watchers[0].create.fire(env.Uri.file(path.join(officeDir, 'bau.json')));
    const councilWas = config().get('council.enabled');
    await config().update('council.enabled', false);
    await sleep(500);
    const id = `M-${String((officeJson('mail/index.json') || {}).nextNumber || 1).padStart(4, '0')}`;
    const ASKED = 'Why Swords dropped in Oral Care';
    behaviour = (ctx) => {
      if (ctx.bear === 'Pito' && /^Sort the post/.test(ctx.title) && ctx.first.includes(id)) {
        if (ctx.step === 1) return [new Call('fd1', 'handoff', { to: 'Barnaby', title: "Summary of Kay's weekly sales", body: 'A summary of the attached weekly sales by store, against last year.', email: id, deliverable: 'workbook' })];
        if (ctx.step === 2) return [new Call('fd2', 'handoff', { to: 'Barnaby', title: ASKED, body: 'Kay asks: "Could you check why Swords dropped in Oral Care?" Answer with the store rows.', email: id })];
        return complete(ctx, `${id}: filed; Kay's question is with Barnaby.`);
      }
      return defaultBehaviour(ctx);
    };
    setBridge({
      mail: [
        mailMessage('e91', minutesAgo(2), 'RE: Otherclient dashboards', 'Hi John Paul, Please find attached the weekly unit & value sales by store week ending 08.11.26. Could you check why Swords dropped in Oral Care? Kay', {
          from: { name: 'Kay Moss', address: 'Kay@Example.com' },
          attachments: [
            { name: PAIN, size: 900, kind: 'excel', text: 'Store\tUnits', note: null },
            { name: VMS, size: 900, kind: 'excel', text: 'Store\tUnits', note: null },
            { name: 'image001.png', size: 10, kind: 'image', text: null, note: 'a picture' },
          ],
        }),
      ],
    });
    try {
      await env.vscode.commands.executeCommand('teddyOffice.checkMail');
      const round = await waitBridge('the post round done', () => tasks().find((t) => t.kind === 'mail' && ((t.refs && t.refs.mail) || []).includes(id) && t.status === 'done'));
      const filed = bridgeCalls('mail.fileAttachments').pop().request;
      assert.deepEqual([filed.entryId, filed.files], ['e91', [{ name: PAIN, folder: bannern }, { name: VMS, folder: path.join(bannern, 'VMS') }]], 'only the sender\'s data files, each to its folder');
      assert.equal(fs.readFileSync(path.join(bannern, PAIN), 'utf8'), 'a weekly data file (smoke test)');
      assert.equal(fs.readFileSync(path.join(bannern, 'VMS', VMS), 'utf8'), 'kept', 'never over another file');
      const asked = requests.filter((r) => r.bear === 'Pito' && r.first.includes(id));
      assert.ok(asked[0].first.includes(`Filed by the office: BAU-030 Bannern EPOS for Otherclient: saved ${PAIN} in ${bannern}; already there, left as it was: ${VMS} in ${path.join(bannern, 'VMS')}. Every file in it is routine data`), 'Pito sees it is filed');
      assert.match(toolOutput(asked[1]), new RegExp(`Error: ${id} is routine data, and the office has already filed its files where they belong\\. It needs no task, summary or check\\.`));
      assert.match(toolOutput(asked[2]), /Created T-\d{4} for Barnaby/, "an ask in Kay's own words goes through");
      const forBarnaby = tasks().filter((t) => t.assignee === 'barnaby' && ((t.refs && t.refs.mail) || []).includes(id));
      assert.deepEqual(forBarnaby.map((t) => t.title), [ASKED], 'no summary of the data');
      const actions = officeJson('mail/index.json').messages.find((m) => m.id === id).actions;
      assert.ok(actions.includes('routine data drop: filed by the office'));
      assert.ok(actions.some((a) => a.startsWith('filed as routine data: BAU-030 Bannern EPOS for Otherclient: saved ')));
      assert.equal(round.status, 'done');
    } finally {
      setBridge({ mail: [] });
      fs.rmSync(path.join(officeDir, 'bau.json'), { force: true });
      env.state.watchers[0].del.fire(env.Uri.file(path.join(officeDir, 'bau.json')));
      fs.rmSync(root, { recursive: true, force: true });
    }
    await idle('barnaby');
    await idle('pito');
    await config().update('council.enabled', councilWas);
  });

  await scenario("a bear that can't get what a request needs asks you: the question tops your in-tray (the council never sees it), and your answer goes back to him as a new task with everything so far, still owing the workbook", async () => {
    await config().update('council.enabled', true);
    await config().update('council.review', ['work']);
    await config().update('data.signInFolder', 'C:\\kpi-tools');
    const TITLE = 'P11 report for Jordan as an Excel, in the same format as P9';
    behaviour = (ctx) => {
      if (ctx.bear === 'Barnaby' && ctx.title === TITLE) {
        return [new Call('ak1', 'ask_john_paul', { question: 'Where is the P9 report you sent Jordan?', sofar: 'The KPI model has P11. I need P9 for the layout.' })];
      }
      if (ctx.bear === 'Barnaby' && ctx.title === `Re: ${TITLE}`) {
        if (ctx.step === 1) return [new Call('ak2', 'query_model', { model: 'banneri', dax: "EVALUATE VALUES('d_Stores'[Store Name])", name: 'p11' })];
        if (ctx.step === 2) return [new Call('ak3', 'make_workbook', { client: 'Client', title: 'P11 vs KPI', sheets: [{ name: 'P11', query: 'p11' }] })];
        return complete(ctx, 'P11 against KPI, in the P9 layout: attached.');
      }
      return defaultBehaviour(ctx);
    };
    try {
      send('barnaby', TITLE);
      const asked = await waitFor('asked', () => {
        const t = byTitle(TITLE);
        return t && t.status === 'done' && t;
      }, 30_000);
      assert.deepEqual([asked.deliver, asked.needs], ['workbook', 'Where is the P9 report you sent Jordan?']);
      assert.match(asked.result, /^\*\*I need you:\*\* Where is the P9 report you sent Jordan\?\n\nThe KPI model has P11\. I need P9 for the layout\.$/);
      await waitFor('the question on the corkboard', () => board().some((m) => m.kind === 'post' && m.to === 'you' && m.text === `❓ Barnaby needs you on ${asked.id}: Where is the P9 report you sent Jordan?`), 10_000);
      const item = await waitFor('in the in-tray', () => ((lastPosted('inTray') || { items: [] }).items || []).find((i) => i.taskId === asked.id), 20_000);
      assert.deepEqual([item.kind, item.question], ['needsYou', 'Where is the P9 report you sent Jordan?']);
      await sleep(500);
      assert.equal(caseWhere((x) => x.rounds.some((r) => r.subjectTaskId === asked.id)), undefined, 'a question never goes to the council');
      assert.equal(state('barnaby').statusText, 'Asked the owner: Where is the P9 report you sent Jordan?');

      panel.send({ type: 'replyTask', taskId: asked.id, text: 'It is XGS_Report.pdf in the Vendor folder.' });
      const follow = await waitFor('the answer goes back', () => byTitle(`Re: ${TITLE}`), 20_000);
      assert.deepEqual([follow.assignee, follow.deliver, follow.parentId], ['barnaby', 'workbook', asked.id]);
      assert.match(follow.body, /^the owner replied \([^)]+\): It is XGS_Report\.pdf in the Vendor folder\.[\s\S]*\*\*I need you:\*\* Where is the P9 report you sent Jordan\?/);
      await waitFor('the question leaves the in-tray', () => byTitle(TITLE).resultReadAt, 10_000);
      const made = await waitFor('the workbook made', () => {
        const t = byTitle(`Re: ${TITLE}`);
        return t && t.status === 'done' && t;
      }, 60_000);
      assert.equal(made.files.length, 1);
      assert.equal(made.needs, undefined);
      await waitCouncil('the council has the answer', () => caseWhere((x) => x.rounds[0].subjectTaskId === made.id && x.status === 'closed'));
    } finally {
      for (const key of ['council.review', 'data.signInFolder']) {
        await config().update(key, undefined);
      }
    }
    for (const bear of ['barnaby', 'ursula-doubtfire', 'bearyonce', 'furlock-holmes', 'sun-tzoo', 'ruth-bear-ginsburg']) await idle(bear);
  });

  await scenario("the council blocks work that doesn't deliver what was asked, however honest; a reviewer at its step limit still files its review with one last request", async () => {
    await config().update('council.enabled', true);
    await config().update('council.review', ['work']);
    await config().update('council.maxRounds', 1);
    await config().update('council.maxStepsPerReview', 2);
    const TITLE = 'Why the BANNERB universe changed, for the slides';
    let lastWord = null;
    behaviour = (ctx) => {
      const latest = ctx.messages[ctx.messages.length - 1].content.map((p) => p.value || '').join('');
      if (ctx.bear === 'Beatrix' && ctx.title === TITLE) return complete(ctx, "The cause is unconfirmed: I couldn't find the September list.");
      if (ctx.title === `Review: ${TITLE}`) {
        if (ctx.bear === 'Ursula') {
          return [
            new Call('u1', 'submit_review', { delivered: false, score: 4, wouldBlock: false, irreducible: false, issues: "It doesn't say why the universe changed" }),
            new Call('u2', 'complete_task', { result: 'Honest, but it does not answer the question.' }),
          ];
        }
        if (ctx.bear === 'Furlock') {
          if (/## Now\n\nYou've reached the limit for this review/.test(latest)) {
            lastWord = ctx;
            return [
              new Call('f9', 'submit_review', { delivered: true, score: 3, wouldBlock: false, irreducible: false, issues: "I couldn't check the source" }),
              new Call('f10', 'complete_task', { result: 'Filed at my limit.' }),
            ];
          }
          return [new Call(`f${ctx.step}`, 'list_files', { glob: '**/*.md' })];
        }
        if (REVIEWERS.includes(ctx.bear)) return reviewCalls(ctx, false);
      }
      if (ctx.bear === 'Ruth' && ctx.title === `Verdict: ${TITLE}`) return verdictCalls(ctx, { verdict: 'SHIP', reasoning: 'It reads well.' });
      return defaultBehaviour(ctx);
    };
    try {
      send('beatrix', TITLE);
      const c = await waitCouncil('the council decided', () => caseWhere((x) => x.title === TITLE && x.status === 'closed'));
      const d = c.rounds[0].decision;
      assert.deepEqual([c.outcome, d.verdict, d.overruled], ['revise', 'REVISE', 'SHIP'], "the rule stands: a non-answer can't SHIP");
      const byBear = Object.fromEntries(c.rounds[0].reviews.map((v) => [v.bearId, v]));
      assert.deepEqual([byBear['ursula-doubtfire'].flags.delivered, byBear['ursula-doubtfire'].flags.wouldBlock], [false, true]);
      assert.deepEqual([byBear['furlock-holmes'].status, byBear['furlock-holmes'].flags.delivered], ['done', true], 'filed at the limit, not missing');
      assert.ok(lastWord, 'Furlock got a last word');
      assert.equal(lastWord.messages.length, 2, 'his briefing and what he found, nothing more');
      assert.deepEqual(lastWord.options.tools.map((t) => t.name).sort(), ['complete_task', 'submit_review']);
      assert.equal(tasks().find((t) => t.id === byBear['furlock-holmes'].taskId).result, 'Filed at my limit.');
      const verdict = requests.find((r) => r.bear === 'Ruth' && r.title === `Verdict: ${TITLE}`);
      assert.match(verdict.first, /### Ursula Doubtfire \([^)]*\): doesn't deliver what was asked; would block: yes/);
    } finally {
      for (const key of ['council.review', 'council.maxRounds', 'council.maxStepsPerReview']) {
        await config().update(key, undefined);
      }
    }
    for (const bear of ['beatrix', 'ursula-doubtfire', 'bearyonce', 'furlock-holmes', 'sun-tzoo', 'ruth-bear-ginsburg']) await idle(bear);
  });

  await scenario('switching the council off delivers what it has, as it is, and lets the reviewers go', async () => {
    const TITLE = 'Slides for the council-off test';
    behaviour = (ctx) => {
      if (ctx.bear === 'Beatrix' && ctx.title === TITLE) return complete(ctx, 'Three slides.');
      if (REVIEWERS.includes(ctx.bear) && ctx.title === `Review: ${TITLE}`) return hangUntilCancelled(ctx);
      return defaultBehaviour(ctx);
    };
    send('beatrix', TITLE);
    const open = await waitCouncil('with the council', () => caseWhere((x) => x.title === TITLE && x.rounds[0].reviews.length === 4));
    await waitFor('reviews running', () => tasks().filter((t) => t.kind === 'review' && t.refs.council === open.id && t.status === 'in_progress').length === 4, 30_000);
    await config().update('council.enabled', false);
    const closed = await waitCouncil('stood down', () => caseWhere((x) => x.id === open.id && x.status === 'closed'));
    assert.deepEqual([closed.outcome, closed.note], ['skipped', 'The council was switched off.']);
    const slides = byTitle(TITLE);
    const tray = await waitFor('delivered as it is', () => {
      const t = lastPosted('inTray');
      return t && t.items.find((i) => i.taskId === slides.id);
    }, 20_000);
    assert.equal(tray.council.verdict, 'skipped');
    env.state.choices.push(undefined);
    await env.vscode.commands.executeCommand('teddyOffice.stopAll');
    await waitFor('reviews stopped', () => tasks().filter((t) => t.kind === 'review' && t.refs.council === open.id).every((t) => t.status === 'stopped'), 30_000);
    behaviour = defaultBehaviour;
    await env.vscode.commands.executeCommand('teddyOffice.resume');
    for (const id of ['ursula-doubtfire', 'bearyonce', 'furlock-holmes', 'sun-tzoo']) await idle(id);
  });

  await scenario('a review that runs out of time stops by itself, and the council goes ahead with the reviews it has, so it never holds up the work queued behind it', async () => {
    // 12 Nov 2026: reviews of the office's own ideas took 46 to 67 minutes while client work waited behind them.
    await config().update('council.enabled', true);
    await config().update('council.review', ['work']);
    await config().update('council.reviewMinutes', 1);
    const TITLE = 'Slides for the time-limit test';
    behaviour = (ctx) => {
      if (ctx.bear === 'Beatrix' && ctx.title === TITLE) return complete(ctx, 'Three slides.');
      if (ctx.bear === 'Furlock' && ctx.title === `Review: ${TITLE}`) return hangUntilCancelled(ctx);
      if (REVIEWERS.includes(ctx.bear) && ctx.title === `Review: ${TITLE}`) return reviewCalls(ctx, false);
      if (ctx.bear === 'Ruth' && ctx.title === `Verdict: ${TITLE}`) return verdictCalls(ctx, { verdict: 'SHIP', reasoning: 'Three reviews came in; nobody blocks.' });
      return defaultBehaviour(ctx);
    };
    try {
      send('beatrix', TITLE);
      const c = await waitFor('passed without the slow review', () => caseWhere((x) => x.title === TITLE && x.status === 'closed'), 180_000);
      assert.equal(c.outcome, 'shipped');
      assert.deepEqual(
        c.rounds[0].reviews.map((v) => [v.bearId, v.status]),
        [['ursula-doubtfire', 'done'], ['bearyonce', 'done'], ['furlock-holmes', 'missing'], ['sun-tzoo', 'done']],
      );
      const slow = tasks().find((t) => t.id === c.rounds[0].reviews[2].taskId);
      assert.deepEqual([slow.status, slow.note], ['stopped', 'Out of time after 1 minute: the council went ahead without it.']);
      assert.equal(state('furlock-holmes').status === 'error', false, 'the reviewer is free again');
    } finally {
      await config().update('council.reviewMinutes', undefined);
      await config().update('council.review', undefined);
      await config().update('council.enabled', false);
    }
    for (const bear of ['beatrix', 'ursula-doubtfire', 'bearyonce', 'furlock-holmes', 'sun-tzoo', 'ruth-bear-ginsburg']) await idle(bear);
  });

  await scenario("Pito puts the owner's own actions on his Planner: assigned to him with a due date, one per email, recorded on the email and the Work board", async () => {
    let roundReq;
    const outputs = [];
    behaviour = (ctx) => {
      if (ctx.bear === 'Pito' && /^Sort the post/.test(ctx.title) && /Subject: Sign-off needed/.test(ctx.first)) {
        const id = /(M-\d{4}) · [^\n]*\n[^\n]*\nSubject: Sign-off needed/.exec(ctx.first)[1];
        if (ctx.step === 1) {
          roundReq = ctx;
          return [
            new Call('p1', 'add_to_planner', { title: 'Sign off the Otherclient store list', due: '2026-11-10', notes: 'Ada needs his OK before it goes to the client.', email: id }),
            new Call('p2', 'add_to_planner', { title: 'Sign off the Otherclient list again', email: id }),
            new Call('p3', 'note_for_briefing', { text: 'Ada needs your sign-off on the Otherclient store list by Monday.', email: id }),
          ];
        }
        outputs.push(toolOutput(ctx));
        return complete(ctx, `${id}: on your Planner.`);
      }
      return defaultBehaviour(ctx);
    };
    setBridge({ mail: [mailMessage('e10', minutesAgo(1), 'Sign-off needed', 'Hi the owner, can you sign off the Otherclient store list by Monday? Ada')] });
    await env.vscode.commands.executeCommand('teddyOffice.checkMail');
    const email = () => (officeJson('mail/index.json').messages || []).find((m) => m.entryId === 'e10');
    await waitBridge('on the Planner', () => email() && email().actions.some((a) => a.startsWith('Planner task added')) && outputs.length);
    const id = email().id;
    const names = roundReq.options.tools.map((t) => t.name);
    assert.ok(names.includes('add_to_planner'), 'Pito has add_to_planner');
    assert.match(roundReq.first, /# Planner\n\nthe owner's own actions go on his Planner \("Data Team Project Management", bucket "Backlog"\)/);
    assert.match(roundReq.first, /add it to his Planner with add_to_planner/, "it's in his persona");
    const calls = bridgeCalls('planner.addTask');
    assert.equal(calls.length, 1, 'one Planner task per email');
    const r = calls[0].request;
    assert.deepEqual([r.folder, r.plan, r.bucket, r.title, r.due], [path.join(ws, 'no-data-desk-here'), 'Data Team Project Management', 'Backlog', 'Sign off the Otherclient store list', '2026-11-10']);
    assert.match(r.notes, new RegExp(`^Ada needs his OK before it goes to the client\\.\\n\\nFrom ${id} from Ada Brook <ada@example\\.com>: “Sign-off needed”\\.\\n\\nAdded by Pito \\(Teddy Office\\)\\.$`));
    assert.match(outputs.join('\n'), /Added to the owner's Planner \("Data Team Project Management", Backlog\): "Sign off the Otherclient store list", due 2026-11-10, assigned to the owner\./);
    assert.match(outputs.join('\n'), new RegExp(`${id} already has a Planner task \\(Sign off the Otherclient store list \\(due 2026-11-10\\)\\); don't add it twice\\.`));
    assert.deepEqual(email().actions, ['Planner task added: Sign off the Otherclient store list (due 2026-11-10)']);
    const record = fs.readFileSync(path.join(officeDir, 'planner.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).pop();
    assert.deepEqual([record.bearId, record.email, record.title, record.due, record.plan], ['pito', id, 'Sign off the Otherclient store list', '2026-11-10', 'Data Team Project Management']);
    const barnabyTools = requests.filter((x) => x.bear === 'Barnaby').pop().options.tools.map((t) => t.name);
    assert.ok(!barnabyTools.includes('add_to_planner'), 'only the PA adds to Planner');

    panel.send({ type: 'workOpen', open: true });
    const work = await waitBridge('the Work board', () => {
      const w = lastPosted('work');
      return w && w.work.post.emails.some((e) => e.id === id) && w.work;
    });
    assert.deepEqual(work.post.emails.find((e) => e.id === id).did.find((d) => d.tone === 'planner'), { tone: 'planner', text: 'On your Planner: Sign off the Otherclient store list (due 2026-11-10)' });
    panel.send({ type: 'workOpen', open: false });
    await idle('pito');
  });

  await scenario("Bearistotle's BAU desk: the register is checked without a model; late work reaches the in-tray once, the routine email is drafted (never sent) and a failed task is offered for a re-run you OK; his morning round marks what the office can't see; Friday's improvement goes to a bear with one click; the monthly look proposes a new piece; the workbook is exported", async () => {
    const pad = (n) => String(n).padStart(2, '0');
    const localIso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    const monday = new Date();
    monday.setHours(0, 0, 0, 0);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    // Due at the very start of the week with no grace, so each status is the same whatever day the test runs.
    const due = { weekday: 1, time: '00:00', graceMinutes: 0 };
    const pieces = [
      {
        id: 'BAU-011',
        name: 'Impulse + Grocery Scorecards to Client',
        client: 'Client',
        area: 'Client weekly',
        cadence: 'weekly',
        due,
        checks: [{ id: 'sent', kind: 'sent', pattern: 'Impulse \\+ Grocery Scorecards' }],
        planner: true,
        draft: { likeLast: 'Impulse \\+ Grocery Scorecards', subject: 'Impulse + Grocery Scorecards Week {lastWeek}', body: 'Hi all,\n\nThe scorecards for week {lastWeek}.\n\nthe owner', attach: [{ folder: path.join(ws, 'W{lastWeek}'), pattern: 'Client_Grocery_Scorecard_W{lastWeek}.pdf' }] },
      },
      { id: 'BAU-010', name: 'Scorecard Builder Monday run', client: 'Client', area: 'Client weekly', cadence: 'weekly', due, checks: [{ id: 'task', kind: 'task', task: '\\Client scorecards build' }], rerun: '\\Client scorecards build', automation: 'automatic', notes: 'Re-running it emails the PDFs again.' },
      { id: 'BAU-043', name: 'Otherclient EPOS Distribution Dashboard', client: 'Otherclient', area: 'Otherclient monthly', cadence: 'weekly', due, checks: [] },
      { id: 'BAU-099', name: 'Broken piece', cadence: 'hourly' },
    ];
    setBridge({ bau: { 'BAU-010:task': { found: true, name: '\\Client scorecards build', state: 'ready', lastRun: localIso(new Date(Date.now() - 60_000)), lastResult: 1, lastResultText: 'failed (error 1)', nextRun: null } } });
    const approvals = () => officeJson('approvals.json') || [];
    const outputs = [];
    let morningReq;
    let improveReq;
    behaviour = (ctx) => {
      if (ctx.bear === 'Bearistotle' && /^BAU round: /.test(ctx.title)) {
        if (ctx.step === 1) {
          morningReq = ctx;
          return [
            new Call('b1', 'bau_status', {}),
            new Call('b2', 'mark_bau', { pieceId: 'BAU-043', status: 'done', note: 'the owner pushed the month on Monday (board).' }),
            new Call('b3', 'prepare_bau_draft', { pieceId: 'BAU-011' }),
          ];
        }
        outputs.push(toolOutput(ctx));
        return complete(ctx, 'BAU-010 failed: its re-run is in your in-tray. The BAU-011 draft is in Outlook. BAU-043 marked done.');
      }
      if (ctx.bear === 'Bearistotle' && /^BAU improvements: /.test(ctx.title)) {
        if (ctx.step === 1) {
          improveReq = ctx;
          return [
            new Call('i1', 'propose_bau_improvement', { pieceId: 'BAU-043', title: 'Check the suite push automatically', idea: 'Add a file check on the push log.', why: 'Saves a manual mark each month.', firstStep: 'Find where the push writes its log.', forBear: 'Barnaby' }),
            new Call('i2', 'propose_bau_improvement', { pieceId: 'BAU-043', title: 'Again', idea: 'x', why: 'y', firstStep: 'z', forBear: 'Barnaby' }),
          ];
        }
        outputs.push(toolOutput(ctx));
        return complete(ctx, 'One improvement proposed.');
      }
      if (ctx.bear === 'Bearistotle' && /^Look for new BAU: /.test(ctx.title)) {
        if (ctx.step === 1) {
          return [new Call('d1', 'propose_bau_piece', { name: 'Banneri weekly sales file', client: 'Client', area: 'Client weekly', kind: 'drop', cadence: 'weekly', weekday: 2, time: '12:00', what: 'Client send the Banneri sales file on Tuesday mornings.', evidence: 'Received weekly on Tuesdays since August.', checkKind: 'received', checkPattern: 'Banneri Sales' })];
        }
        outputs.push(toolOutput(ctx));
        return complete(ctx, 'Proposed one new piece.');
      }
      if (ctx.bear === 'Barnaby' && /^Improve: /.test(ctx.title)) return complete(ctx, 'The push writes push_log.csv: a file check on it would do.');
      return defaultBehaviour(ctx);
    };

    fs.writeFileSync(path.join(officeDir, 'bau.json'), JSON.stringify({ version: 1, pieces }, null, 2));
    env.state.watchers[0].create.fire(env.Uri.file(path.join(officeDir, 'bau.json')));
    await waitBridge('the register loaded', () => env.state.outputLines.some((l) => /BAU register reloaded: 3 piece\(s\), 1 problem\(s\)/.test(l)));
    await env.vscode.commands.executeCommand('teddyOffice.bauCheck');
    const asked = bridgeCalls('bau.status').pop().request;
    assert.deepEqual(asked.checks.map((c) => [c.id, c.kind, c.since]), [['BAU-011:sent', 'sent', localIso(monday)], ['BAU-010:task', 'task', localIso(monday)]]);
    await waitBridge('alerts, a draft and a re-run', () => approvals().filter((a) => a.kind === 'bau.alert').length === 2 && approvals().some((a) => a.kind === 'mail.draft' && a.bearId === 'bearistotle') && approvals().some((a) => a.kind === 'bau.rerun'));
    assert.deepEqual(approvals().filter((a) => a.kind === 'bau.alert').map((a) => a.title.replace(/ \(due .*\)$/, '')).sort(), ['Overdue: Impulse + Grocery Scorecards to Client', 'Problem: Scorecard Builder Monday run']);
    const compose = bridgeCalls('mail.compose').pop().request;
    assert.equal(compose.likeLast, 'Impulse \\+ Grocery Scorecards');
    assert.match(compose.subject, /^Impulse \+ Grocery Scorecards Week \d{1,2}$/);
    assert.match(compose.body, /^Hi all,\n\nThe scorecards for week \d{1,2}\./);
    assert.deepEqual([compose.attach[0].since, /^Client_Grocery_Scorecard_W\d{1,2}\.pdf$/.test(compose.attach[0].pattern)], [localIso(monday), true]);
    const draft = approvals().find((a) => a.kind === 'mail.draft' && a.bearId === 'bearistotle');
    assert.match(draft.text, /To: rhys@example\.com; noel@example\.com\nAttached: Client_Grocery_Scorecard_W\d+\.pdf\nRecipients copied from “Impulse \+ Grocery Scorecards Week 43”/);

    await env.vscode.commands.executeCommand('teddyOffice.bauCheck');
    assert.equal(approvals().filter((a) => a.kind === 'bau.alert').length, 2, 'each alert is told once a period');
    assert.equal(bridgeCalls('mail.compose').length, 1, 'one draft a period');
    assert.equal(approvals().filter((a) => a.kind === 'bau.rerun').length, 1, 'one re-run offer a period');
    const tray = await waitBridge('the in-tray cards', () => {
      const t = lastPosted('inTray');
      return t && t.items.some((i) => i.approval && i.approval.kind === 'bau.rerun') && t.items;
    });
    const rerunCard = tray.find((i) => i.approval && i.approval.kind === 'bau.rerun');
    assert.deepEqual([rerunCard.kind, rerunCard.approval.icon, rerunCard.approval.okLabel, rerunCard.approval.noLabel], ['approval', '🔁', 'Run it now', 'Leave it']);
    const alertCard = tray.find((i) => i.approval && i.approval.kind === 'bau.alert');
    assert.deepEqual([alertCard.kind, alertCard.approval.icon, alertCard.approval.okLabel], ['notice', '⏰', 'Seen']);
    const rerun = approvals().find((a) => a.kind === 'bau.rerun');
    assert.match(rerun.text, /Ran [^\n]* but failed \(error 1\)\.\n\nOK runs the scheduled task \\Client scorecards build now/);
    panel.send({ type: 'approve', approvalId: rerun.id });
    await waitBridge('the re-run', () => bridgeCalls('bau.runTask').length === 1 && approvals().find((a) => a.id === rerun.id).status === 'done');
    assert.deepEqual(bridgeCalls('bau.runTask')[0].request, { task: '\\Client scorecards build', allowed: ['\\Client scorecards build'] });

    await env.vscode.commands.executeCommand('teddyOffice.bauMorning');
    await waitBridge('the morning round', () => tasks().some((t) => t.kind === 'bau' && t.refs && t.refs.bau === 'morning' && t.status === 'done'));
    const round = tasks().find((t) => t.kind === 'bau' && t.refs.bau === 'morning');
    assert.deepEqual([round.assignee, round.createdBy], ['bearistotle', 'bearistotle']);
    const late = round.body.slice(round.body.indexOf('## Late or broken'), round.body.indexOf('## Due today'));
    assert.match(late, /\n- BAU-010 Scorecard Builder Monday run[^\n]*: Problem \(due [^)]+\)\. Ran [^\n]* but failed \(error 1\)\./);
    assert.match(late, /\n- BAU-011 Impulse \+ Grocery Scorecards to Client[^\n]*: Overdue \(due [^)]+\)/);
    assert.match(round.body, /## Due time passed[^\n]*\n- BAU-043 Otherclient EPOS Distribution Dashboard/);
    assert.match(round.body, /- BAU-011 Impulse \+ Grocery Scorecards to Client: draft saved in the owner's Outlook Drafts\./);
    const tools = morningReq.options.tools.map((t) => t.name);
    for (const t of ['bau_status', 'mark_bau', 'prepare_bau_draft', 'propose_rerun', 'note_for_briefing', 'handoff', 'read_file']) assert.ok(tools.includes(t), t);
    assert.ok(!tools.includes('propose_bau_improvement') && !tools.includes('propose_bau_piece'), 'improvements and new pieces only in their own rounds');
    assert.match(morningReq.first, /You are Bearistotle, the office's BAU lead/);
    assert.match(morningReq.first, /# BAU\n\nYou look after the owner's routine work: the BAU register \(\.teddy-office\/bau\.json, 3 active pieces\)/);
    const said = outputs.join('\n');
    assert.match(said, /The BAU register \(3 active pieces\):\n- BAU-011 Impulse \+ Grocery Scorecards to Client/);
    assert.match(said, /BAU-043 Otherclient EPOS Distribution Dashboard marked done for \d{4}-W\d{2}\./);
    assert.match(said, /A draft for BAU-011 was already saved this period/);
    const saved = officeJson('bau/state.json');
    assert.deepEqual([saved.statuses['BAU-043'].status, saved.marks['BAU-043'][0].by], ['done', 'Bearistotle']);
    assert.equal(round.deliverTo, 'you', 'with work late, his round is for you');
    await waitBridge('his round in your in-tray', () => lastPosted('inTray').items.some((i) => i.taskId === round.id && i.kind === 'result'));
    panel.send({ type: 'markRead', taskId: round.id });

    panel.send({ type: 'workOpen', open: true });
    const work = await waitBridge('the BAU section of the Work board', () => {
      const w = lastPosted('work');
      return w && w.work.bau && w.work.bau.round && w.work.bau.round.status === 'done' && w.work.bau;
    });
    assert.equal(work.bearName, 'Bearistotle');
    assert.deepEqual(work.items.map((i) => [i.id, i.status]), [['BAU-010', 'problem'], ['BAU-011', 'overdue'], ['BAU-043', 'done']]);
    assert.equal(work.items.find((i) => i.id === 'BAU-011').prepared, 'Draft saved');
    assert.match(work.headline, /^2 late or broken, 1 done or fine/);
    assert.equal(work.problems.length, 1);
    // You mark a piece yourself from the Work board: it holds for this period and the board follows.
    panel.send({ type: 'bauMark', pieceId: 'BAU-011', status: 'skipped' });
    await waitBridge('your mark', () => (officeJson('bau/state.json').statuses['BAU-011'] || {}).status === 'skipped');
    const yours = officeJson('bau/state.json').marks['BAU-011'].pop();
    assert.deepEqual([yours.status, yours.by, /^\d{4}-W\d{2}$/.test(yours.period)], ['skipped', 'the owner', true]);
    await waitBridge('the Work board follows your mark', () => {
      const w = lastPosted('work');
      return w && w.work.bau && (w.work.bau.items.find((i) => i.id === 'BAU-011') || {}).status === 'skipped';
    });
    assert.equal(lastPosted('work').work.bau.items.find((i) => i.id === 'BAU-011').marked, true, 'a marked piece can be undone');
    panel.send({ type: 'bauMark', pieceId: 'BAU-011', status: 'undo' });
    await waitBridge('your mark taken back, and the piece checked again', () => {
      const s = officeJson('bau/state.json');
      return !(s.marks['BAU-011'] || []).length && (s.statuses['BAU-011'] || {}).status === 'overdue';
    });
    panel.send({ type: 'bauMark', pieceId: 'BAU-404', status: 'done' });
    panel.send({ type: 'bauMark', pieceId: 'BAU-010', status: 'later' });
    await waitBridge('a mark for a piece that isn\'t there is refused', () => env.state.messages.some(([k, m]) => k === 'warn' && /couldn't mark BAU-404: There's no piece BAU-404 in the BAU register\./.test(m)));
    assert.equal((officeJson('bau/state.json').statuses['BAU-010'] || {}).status, 'problem', 'a mark that is neither done nor skipped is ignored');
    panel.send({ type: 'workOpen', open: false });

    await env.vscode.commands.executeCommand('teddyOffice.bauImprove');
    await waitBridge('the improvement round', () => tasks().some((t) => t.kind === 'bau' && t.refs.bau === 'improve' && t.status === 'done'));
    const imp = tasks().find((t) => t.refs && t.refs.bau === 'improve');
    assert.match(imp.title, /^BAU improvements: week \d{2}$/);
    assert.match(imp.body, /propose up to 3 improvements, one per piece/);
    assert.match(imp.body, /### BAU-043 Otherclient EPOS Distribution Dashboard \(Otherclient\)/);
    assert.ok(improveReq.options.tools.some((t) => t.name === 'propose_bau_improvement'));
    assert.match(outputs.join('\n'), /BAU-043 already has an improvement this week/);
    const proposal = approvals().find((a) => a.kind === 'bau.improvement');
    assert.deepEqual([proposal.status, proposal.payload.bear, proposal.payload.pieceId], ['waiting', 'barnaby', 'BAU-043']);
    assert.equal(proposal.text, 'Add a file check on the push log.\n\nWhy it matters: Saves a manual mark each month.\n\nFirst step, for Barnaby: Find where the push writes its log.\n\nFor: BAU-043 Otherclient EPOS Distribution Dashboard');
    const card = await waitBridge('the improvement in the in-tray', () => {
      const t = lastPosted('inTray');
      return t && t.items.find((i) => i.approval && i.approval.id === proposal.id);
    });
    assert.deepEqual([card.approval.icon, card.approval.okLabel, card.approval.noLabel], ['🔧', 'Give it to Barnaby', 'Not for me']);
    panel.send({ type: 'approve', approvalId: proposal.id });
    await waitBridge('the improvement becomes a task', () => statusOf('Improve: Check the suite push automatically') === 'done');
    const given = byTitle('Improve: Check the suite push automatically');
    assert.deepEqual([given.assignee, given.createdBy], ['barnaby', 'you']);
    assert.match(given.body, /The piece of routine work it's for:\nBAU-043 Otherclient EPOS Distribution Dashboard \(Otherclient\)/);
    assert.equal(officeJson('bau/state.json').improvements[0].status, 'taken');

    setBridge({
      discovery: {
        ranAt: 'now',
        problems: [],
        mail: { sent: { patterns: [] }, received: { patterns: [{ template: 'banneri sales <date>', cadence: 'weekly', weekday: 'Tue', time: '09:37', examples: ['Banneri Sales 03.11.2026'], active: true, count: 15, first: '2026-08-11', last: '2026-11-04' }] } },
        files: { named: [] },
        calendar: [],
        tasks: [],
      },
    });
    await env.vscode.commands.executeCommand('teddyOffice.bauDiscover');
    await waitBridge('the look for new routine work', () => tasks().some((t) => t.refs && t.refs.bau === 'discover' && t.status === 'done'));
    const look = tasks().find((t) => t.refs && t.refs.bau === 'discover');
    assert.match(look.body, /- Received email: Banneri Sales 03\.11\.2026 \(weekly, Tue 09:37; last 2026-11-04; 15 times\)/);
    assert.deepEqual(bridgeCalls('bau.discover').pop().request.sources, ['mail', 'calendar', 'files', 'tasks']);
    assert.ok(fs.readdirSync(path.join(officeDir, 'bau')).some((f) => /^discovery-\d{4}-\d{2}-\d{2}\.json$/.test(f)), 'the report is kept');
    const newPiece = approvals().find((a) => a.kind === 'bau.piece');
    assert.equal(newPiece.status, 'waiting');
    panel.send({ type: 'approve', approvalId: newPiece.id });
    await waitBridge('the new piece in the register', () => readJson(path.join(officeDir, 'bau.json')).pieces.some((p) => p.name === 'Banneri weekly sales file'));
    const added = readJson(path.join(officeDir, 'bau.json')).pieces.find((p) => p.name === 'Banneri weekly sales file');
    assert.deepEqual([added.id, added.cadence, added.due, added.checks[0].kind, added.checks[0].pattern], ['BAU-100', 'weekly', { time: '12:00', weekday: 2 }, 'received', 'Banneri Sales']);

    await env.vscode.commands.executeCommand('teddyOffice.bauExport');
    const exported = bridgeCalls('bau.export').pop().request;
    assert.equal(exported.path, path.join(exportDir, 'BAU register.xlsx'));
    assert.deepEqual(exported.pieces.map((p) => [p.id, p.status]), [['BAU-011', 'Overdue'], ['BAU-010', 'Problem'], ['BAU-043', 'Done'], ['BAU-100', 'Not checked']]);
    assert.equal(exported.improvements[0].status, 'Taken');
    assert.ok(exported.evidence.some((e) => e.what === 'Banneri Sales 03.11.2026' && e.pieceId === 'BAU-100'), 'the evidence is matched to the new piece');

    // Tidy up: no register, nothing of Bearistotle's left in the in-tray for later scenarios.
    fs.rmSync(path.join(officeDir, 'bau.json'));
    env.state.watchers[0].del.fire(env.Uri.file(path.join(officeDir, 'bau.json')));
    await waitBridge('the register gone', () => env.state.outputLines.some((l) => /BAU register reloaded: 0 piece\(s\)/.test(l)));
    for (const a of approvals().filter((x) => x.status === 'waiting' && x.bearId === 'bearistotle')) panel.send({ type: 'dismissApproval', approvalId: a.id });
    await waitBridge('the in-tray cleared', () => !approvals().some((x) => x.status === 'waiting' && x.bearId === 'bearistotle'));
    await idle('bearistotle');
    await idle('barnaby');
  });

  await scenario("period scorecards: {number} fills in the period (P11); a draft already in Drafts isn't saved twice; once the email has gone, its notices leave the in-tray", async () => {
    const pad = (n) => String(n).padStart(2, '0');
    const monday = new Date();
    monday.setHours(0, 0, 0, 0);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const folder = path.join(ws, 'Periods', 'Period {number}');
    const piece = {
      id: 'BAU-016',
      name: 'Impulse + Grocery period scorecards to Client',
      client: 'Client',
      area: 'Client weekly',
      cadence: 'four-weekly',
      // This week starts P11, so the test reads the same whatever day it runs.
      anchor: `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`,
      numbering: { first: 11, of: 13 },
      due: { weekday: 1, time: '00:00', graceMinutes: 0 },
      checks: [{ id: 'sent', kind: 'sent', pattern: 'Impulse and Grocery P\\d+ Scorecards|Period Reports - P\\d+' }],
      draft: {
        likeLast: 'Impulse and Grocery P\\d+ Scorecards',
        subject: 'Impulse and Grocery P{number} Scorecards',
        body: 'Hi all,\n\nThe scorecards for Period {number}.\n\nthe owner',
        attach: [
          { folder, pattern: 'Client-Grocery-P{number}.pdf' },
          { folder, pattern: 'Client-Impulse-P{number}.pdf' },
        ],
      },
    };
    const approvals = () => officeJson('approvals.json') || [];
    const notices = (status) => approvals().filter((a) => a.payload && a.payload.pieceId === 'BAU-016' && (!status || a.status === status));
    const composes = bridgeCalls('mail.compose').length;
    setBridge({ composeExisting: true, bau: {} });
    fs.writeFileSync(path.join(officeDir, 'bau.json'), JSON.stringify({ version: 1, pieces: [piece] }, null, 2));
    env.state.watchers[0].create.fire(env.Uri.file(path.join(officeDir, 'bau.json')));
    await waitBridge('the register loaded', () => env.state.outputLines.some((l) => /BAU register reloaded: 1 piece\(s\)\./.test(l)));
    await env.vscode.commands.executeCommand('teddyOffice.bauCheck');
    await waitBridge('the draft and the alert', () => notices('waiting').some((a) => a.kind === 'mail.draft') && notices('waiting').some((a) => a.kind === 'bau.alert'));
    const compose = bridgeCalls('mail.compose').pop().request;
    assert.equal(compose.subject, 'Impulse and Grocery P11 Scorecards');
    assert.match(compose.body, /The scorecards for Period 11\./);
    assert.deepEqual(
      compose.attach.map((a) => [a.folder, a.pattern]),
      [
        [path.join(ws, 'Periods', 'Period 11'), 'Client-Grocery-P11.pdf'],
        [path.join(ws, 'Periods', 'Period 11'), 'Client-Impulse-P11.pdf'],
      ],
    );
    const draft = notices('waiting').find((a) => a.kind === 'mail.draft');
    assert.match(draft.text, /It was already in your Drafts, so no second copy was saved\.$/);
    assert.ok(logOf('bearistotle').some((e) => /already in Drafts .*no second copy saved/.test(e.text || '')));

    // You send it from Outlook: the next check finds it in Sent Items, and the draft and overdue notices go.
    setBridge({ composeExisting: false, bau: { 'BAU-016:sent': { found: true, count: 1, at: new Date().toISOString(), subject: 'Impulse and Grocery P11 Scorecards' } } });
    await env.vscode.commands.executeCommand('teddyOffice.bauCheck');
    await waitBridge('the notices gone', () => notices().length === 2 && notices('waiting').length === 0);
    assert.deepEqual(notices().map((a) => a.status), ['done', 'done']);
    assert.ok(env.state.outputLines.some((l) => /BAU: 2 notice\(s\) left the in-tray because the work is done: BAU-016\./.test(l)));
    assert.equal(bridgeCalls('mail.compose').length, composes + 1, 'no draft once it has gone');

    const reloads = () => env.state.outputLines.filter((l) => /BAU register reloaded: 0 piece\(s\)/.test(l)).length;
    const emptied = reloads();
    fs.rmSync(path.join(officeDir, 'bau.json'));
    env.state.watchers[0].del.fire(env.Uri.file(path.join(officeDir, 'bau.json')));
    await waitBridge('the register gone', () => reloads() > emptied);
    setBridge({ bau: {} });
  });

  await scenario("the summary email: Email Me a Summary Now sends you what needs you and the finished work, without file locations, from a subject and text only; the next one doesn't repeat it but has work that reached the in-tray since, however long ago it finished; the office's own summary in the post is left alone; a try the office gave up on that went after all isn't sent twice, and one asked for still goes", async () => {
    behaviour = (ctx) =>
      ctx.title === 'ImageVendor findings for the summary'
        ? complete(ctx, '## ImageVendor, week 45\n- **57** of 91 Bannern stores visited\n- Activation photos are stale\nSaved at C:\\Users\\you\\Documents\\imagevendor.xlsx')
        : defaultBehaviour(ctx);
    send('barnaby', 'ImageVendor findings for the summary');
    await waitBridge('the result', () => statusOf('ImageVendor findings for the summary') === 'done');
    await idle('barnaby');
    const said = env.state.messages.length;
    await env.vscode.commands.executeCommand('teddyOffice.sendSummary');
    assert.equal(bridgeCalls('mail.notify').length, 1);
    const first = bridgeCalls('mail.notify')[0].request;
    assert.deepEqual(Object.keys(first).sort(), ['html', 'subject'], 'a subject and the text: never who it goes to');
    assert.match(first.subject, /^Teddy Office summary, \d{2}:\d{2}: \d+ needs? you, (\d+ drafts? to check, )?\d+ done$/);
    assert.match(first.html, /<b>Barnaby: ImageVendor findings for the summary<\/b>/);
    assert.match(first.html, /<b>57<\/b> of 91 Bannern stores visited/);
    assert.ok(!/imagevendor\.xlsx|C:\\/.test(first.html), 'no file locations');
    assert.ok(env.state.messages.slice(said).some(([k, m]) => k === 'info' && /^Teddy Office: “Teddy Office summary, [^”]+” sent to owner@example\.com\.$/.test(m)));
    const saved = officeJson('summary.json');
    assert.ok(saved.lastSentAt && /^\d{4}-\d{2}-\d{2}$/.test(saved.date), JSON.stringify(saved));

    await env.vscode.commands.executeCommand('teddyOffice.sendSummary');
    const second = bridgeCalls('mail.notify')[1].request;
    assert.ok(!second.html.includes('ImageVendor findings for the summary'), 'finished work is in one summary only');

    // Work that finished before that summary but reached the in-tray after it (as the council's work does) is in the next.
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const list = tasks();
    list.push({ assignee: 'barnaby', title: 'Finished before the summary, delivered after', status: 'done', createdBy: 'you', result: 'Late but here.', createdAt: hourAgo, updatedAt: hourAgo, finishedAt: hourAgo });
    fs.writeFileSync(tasksPath, JSON.stringify(list, null, 2));
    env.state.watchers[0].change.fire(env.Uri.file(tasksPath));
    await waitBridge('the hand-added result', () => (byTitle('Finished before the summary, delivered after') || {}).id);
    await env.vscode.commands.executeCommand('teddyOffice.sendSummary');
    const third = bridgeCalls('mail.notify')[2].request;
    assert.match(third.html, /Barnaby: Finished before the summary, delivered after/);
    assert.match(third.subject, /: \d+ needs? you, (\d+ drafts? to check, )?1 done$/);

    // The summary comes back into the Inbox: Pito records it and leaves it alone.
    await config().update('mail.enabled', true);
    const rounds = tasks().filter((t) => t.kind === 'mail').length;
    const me = { name: 'the owner', address: 'owner@example.com' };
    setBridge({ mail: [mailMessage('own-1', minutesAgo(1), first.subject, 'Since 09:30.', { from: me, to: [me] })] });
    await env.vscode.commands.executeCommand('teddyOffice.checkMail');
    const entry = await waitBridge('the summary in the post', () => (officeJson('mail/index.json').messages || []).find((m) => m.entryId === 'own-1'));
    assert.deepEqual([entry.status, entry.actions], ['sorted', ["the office's own summary (not sorted)"]]);
    assert.equal(tasks().filter((t) => t.kind === 'mail').length, rounds, 'no post round for it');
    assert.ok(env.state.outputLines.some((l) => /Post round: 0 new email\(s\) \(and 1 of the office's own summaries, left alone\)/.test(l)));

    // When Outlook can't send it, you're told, and nothing is recorded as sent.
    setBridge({ failNotify: true, mail: [] });
    const before = officeJson('summary.json').lastSentAt;
    const told = env.state.messages.length;
    await env.vscode.commands.executeCommand('teddyOffice.sendSummary');
    assert.ok(env.state.messages.slice(told).some(([k, m]) => k === 'error' && /^Teddy Office: the summary couldn't be sent: .*smoke test/.test(m)));
    assert.equal(officeJson('summary.json').lastSentAt, before);
    setBridge({ failNotify: false });

    // When the PC sleeps mid-send the office stops waiting, but the email may have gone: each try is written down
    // first, the next one names the earlier ones, and one found in Sent Items is recorded and not sent again. Asked
    // for now, a fresh summary still goes, with nothing in doubt.
    const sentBefore = (readJson(bridgeState).notified || []).length;
    setBridge({ timeoutAfterSend: true });
    await env.vscode.commands.executeCommand('teddyOffice.sendSummary');
    const [failed, timedOut] = bridgeCalls('mail.notify').slice(-2).map((c) => c.request);
    assert.deepEqual(failed.earlier, undefined, 'a first try names no earlier one');
    assert.deepEqual(timedOut.earlier.subjects, [failed.subject], 'the try Outlook refused is still in doubt');
    assert.deepEqual(officeJson('summary.json').pending.map((p) => p.subject), [failed.subject, timedOut.subject]);
    assert.equal(officeJson('summary.json').lastSentAt, before, 'not known to have gone');
    assert.equal(readJson(bridgeState).notified.length, sentBefore + 1, 'the timed-out try went');
    setBridge({ timeoutAfterSend: false });
    const asked = env.state.messages.length;
    const callsBefore = bridgeCalls('mail.notify').length;
    await env.vscode.commands.executeCommand('teddyOffice.sendSummary');
    assert.equal(bridgeCalls('mail.notify').length, callsBefore + 2, 'the retry, then the fresh one');
    const [retry, fresh] = bridgeCalls('mail.notify').slice(-2).map((c) => c.request);
    assert.deepEqual(retry.earlier.subjects, [failed.subject, timedOut.subject]);
    assert.deepEqual(Object.keys(fresh).sort(), ['html', 'subject'], 'nothing in doubt any more');
    assert.ok(
      env.state.messages
        .slice(asked)
        .some(([k, m]) => k === 'info' && /^Teddy Office: “Teddy Office summary, [^”]+” had gone after all, at \d\d:\d\d, so it wasn't sent again; “Teddy Office summary, [^”]+” sent to owner@example\.com\.$/.test(m)),
    );
    assert.equal(readJson(bridgeState).notified.length, sentBefore + 2, 'the retry sent nothing: only the fresh one went');
    const settled = officeJson('summary.json');
    assert.deepEqual(settled.pending, []);
    assert.notEqual(settled.lastSentAt, before);
  });

  await scenario('Check Bear Models sends each model in use a one-word request and a tiny tool call, and says which bears it serves', async () => {
    behaviour = (ctx) => {
      if (/^Reply with the single word: ready/.test(ctx.first)) return [new Text('ready')];
      if (/^Call the say_ready tool/.test(ctx.first)) return [new Call('s1', 'say_ready', { word: 'ready' })];
      return defaultBehaviour(ctx);
    };
    const said = env.state.messages.length;
    await env.vscode.commands.executeCommand('teddyOffice.checkModels');
    assert.ok(env.state.messages.slice(said).some(([, m]) => /every bear's model answered/.test(m)));
    const report = () => env.state.outputLines.filter((l) => l.includes('Model check:')).pop();
    assert.match(report(), /✓ Pito, Barnaby, Beatrix, Mortimer, Beartholemew, Bearistotle, Ursula Doubtfire, Bearyoncé, Furlock Holmes, Sun Tzoo, Ruth Bear Ginsburg(, Clementine)?: Fake gpt-4\.1 \(gpt-4\.1\) answered "ready" in [\d.]+ s; tools work\. Note: Model "claude-opus-5\.5" isn't available/);
    behaviour = () => [new Text('ready')];
    await env.vscode.commands.executeCommand('teddyOffice.checkModels');
    assert.match(report(), /no tool calls \(It answered without calling the tool/);
  });

  await scenario('a stuck post box or a missing Python is reported, and the next round picks up', async () => {
    setBridge({ failFetch: true });
    await env.vscode.commands.executeCommand('teddyOffice.checkMail');
    await waitBridge('reported', () => /isn't installed/.test(lastPosted('mail').mail.lastError || ''));
    assert.ok(panel.posted.some((m) => m.type === 'event' && m.event.kind === 'mailBack' && m.event.error === true));
    await config().update('python', ['no-such-python-anywhere']);
    await env.vscode.commands.executeCommand('teddyOffice.checkMail');
    await waitBridge('no Python', () => /Couldn't run Python \(no-such-python-anywhere\)/.test(lastPosted('mail').mail.lastError || ''));
    await config().update('python', [process.execPath, path.join(__dirname, 'fake-bridge.js')]);
    setBridge({ failFetch: false, mail: [] });
    await env.vscode.commands.executeCommand('teddyOffice.checkMail');
    await waitBridge('cleared', () => lastPosted('mail').mail.lastError === null);
  });

  await scenario('Trial Post Round: Pito sorts stored email in a throwaway copy with his real tools; nothing reaches Outlook, the Data Desk or the office, and the report says what he would have done', async () => {
    await idle('pito');
    const watched = ['tasks.json', 'mail/index.json', 'approvals.json', 'briefing.jsonl', 'board.jsonl'];
    const snapshot = () => watched.map((f) => fs.existsSync(path.join(officeDir, ...f.split('/'))) && fs.readFileSync(path.join(officeDir, ...f.split('/')), 'utf8'));
    const changing = () => bridgeCalls().filter((c) => ['mail.draft', 'mail.tidy', 'dd.event', 'dd.createTicket'].includes(c.command)).length;
    const before = snapshot();
    const changesBefore = changing();
    const tokensBefore = state('pito').tokensUsedToday;
    behaviour = (ctx) => {
      if (ctx.bear === 'Pito' && /^Sort the post/.test(ctx.title)) {
        if (ctx.step === 1)
          return [
            new Call('t1', 'handoff', { to: 'Barnaby', title: 'Trial: check the margins', body: 'From the trial.', email: 'M-0001' }),
            new Call('t2', 'propose_reply', { id: 'M-0002', about: 'Trial: say Friday works.' }),
            new Call('t3', 'note_for_briefing', { text: 'Trial note: lunch on Friday.', email: 'M-0002' }),
            new Call('t4', 'tidy_email', { id: 'M-0002', action: 'flag' }),
          ];
        return complete(ctx, 'M-0001: to Barnaby. M-0002: asked about a reply, flagged.');
      }
      return defaultBehaviour(ctx);
    };
    env.state.quickPicks.push((list) => list.filter((i) => ['M-0001', 'M-0002'].includes(i.id)), (list) => list[0]);
    await env.vscode.commands.executeCommand('teddyOffice.trialPostRound');
    const trialDir = path.join(officeDir, 'trials');
    const reports = fs.readdirSync(trialDir).filter((f) => f.endsWith('.md'));
    assert.equal(reports.length, 1);
    const report = fs.readFileSync(path.join(trialDir, reports[0]), 'utf8');
    assert.match(report, /^# Trial post round: /);
    assert.match(report, /\*\*Pito\*\* sorted \*\*2 emails\*\* with \*\*Fake gpt-4\.1 \(gpt-4\.1\)\*\*/);
    assert.match(report, /Nothing was changed\./);
    assert.match(report, /\| M-0001 \|[^\n]*\| Hand to Barnaby: “Trial: check the margins” \|/);
    assert.match(report, /\| M-0002 \|[^\n]*\| Note: “Trial note: lunch on Friday\.” · Ask you about a reply: “Trial: say Friday works\.” · Flag \|/);
    assert.match(report, /## Replies he'd ask you about \(1\)\n\n- \*\*M-0002\*\*: Trial: say Friday works\./);
    assert.deepEqual(snapshot(), before, "the live office's files are untouched");
    assert.equal(changing(), changesBefore, 'nothing reached Outlook or the Data Desk');
    assert.ok(bridgeCalls('dd.options').length > 0, 'read-only calls still go through');
    assert.ok(state('pito').tokensUsedToday > tokensBefore, "the trial's tokens count against the day");
    assert.ok(env.state.docs.some((d) => d && d.fsPath === path.join(trialDir, reports[0])), 'the report is opened');
    assert.ok(env.state.outputLines.some((l) => /^INFO Trial post round: 2 emails: 1 briefing note, 1 flagged, 0 marked read, 0 reply drafts, 1 reply question, 1 hand-off/.test(l)));
    assert.ok(env.state.outputLines.some((l) => /^INFO Trial: Pito started T-0001: Sort the post: 2 new emails/.test(l)), "the copy's log lines are marked");

    // Development only: a request file runs a trial with no clicks.
    const devDir = path.join(officeDir, 'dev');
    fs.mkdirSync(devDir, { recursive: true });
    const req = path.join(devDir, 'trial-request.json');
    const done = path.join(devDir, 'trial-done.json');
    fs.writeFileSync(req, JSON.stringify({ emails: ['M-0002'] }));
    env.state.watchers[0].create.fire(env.Uri.file(req));
    await sleep(500);
    assert.ok(fs.existsSync(req) && !fs.existsSync(done), 'ignored outside development');
    env.context.extensionMode = env.vscode.ExtensionMode.Development;
    try {
      env.state.watchers[0].change.fire(env.Uri.file(req));
      const outcome = await waitBridge('trial from the request file', () => fs.existsSync(done) && readJson(done));
      assert.equal(outcome.ok, true, outcome.error);
      assert.match(outcome.summary, /^1 email: 1 briefing note, 1 flagged/);
      assert.ok(fs.existsSync(outcome.report) && !fs.existsSync(req));
    } finally {
      env.context.extensionMode = env.vscode.ExtensionMode.Production;
    }
    assert.deepEqual(snapshot(), before, 'still untouched');
  });

  await scenario('switching email and the Data Desk off stops the rounds and the screen', async () => {
    await config().update('mail.enabled', false);
    await config().update('dataDesk.enabled', false);
    const before = bridgeCalls().length;
    await env.vscode.commands.executeCommand('teddyOffice.checkMail');
    await env.vscode.commands.executeCommand('teddyOffice.checkDataDesk');
    assert.equal(bridgeCalls().length, before);
    assert.ok(env.state.messages.some(([, m]) => /^Email is off/.test(m)));
    assert.ok(env.state.messages.some(([, m]) => /^The Data Desk is off/.test(m)));
    for (const key of ['workingHours', 'plan.enabled', 'mail.tidy', 'mail.sortFolders', 'dataDesk.folder', 'defaultModel']) {
      await config().update(key, undefined);
    }
  });

  await scenario('Stop All cancels work and holds the queue; Resume starts it again', async () => {
    behaviour = (ctx) => (ctx.bear === 'Barnaby' ? hangUntilCancelled(ctx) : defaultBehaviour(ctx));
    send('barnaby', 'Long job two');
    await waitFor('barnaby busy', () => statusOf('Long job two') === 'in_progress');
    env.state.choices.push(undefined);
    await env.vscode.commands.executeCommand('teddyOffice.stopAll');
    await waitFor('stopped', () => statusOf('Long job two') === 'stopped');
    const list = tasks();
    list.push({ assignee: 'mortimer', title: 'Queued while paused' });
    fs.writeFileSync(tasksPath, JSON.stringify(list, null, 2));
    env.state.watchers[0].change.fire(env.Uri.file(tasksPath));
    await sleep(600);
    assert.equal(statusOf('Queued while paused'), 'queued');
    assert.ok(panel.posted.filter((m) => m.type === 'office').pop().office.paused);
    assert.match(env.state.statusItem.text, /paused/);
    behaviour = defaultBehaviour;
    await env.vscode.commands.executeCommand('teddyOffice.resume');
    await waitFor('runs after resume', () => statusOf('Queued while paused') === 'done');
    await idle('mortimer');
  });

  await scenario('restart, with teddyOffice.resumeOnStartup off: in_progress tasks become interrupted, the office pauses and asks; Resume retries them', async () => {
    const list = tasks();
    list.push({ id: 'T-0100', assignee: 'beatrix', title: 'Cut off mid-task', status: 'in_progress', attempts: 1 });
    fs.writeFileSync(tasksPath, JSON.stringify(list, null, 2));
    for (const d of env.context.subscriptions) d.dispose();
    ext = freshEnv();
    env.state.access = true;
    env.state.config['teddyOffice.resumeOnStartup'] = false;
    ext.activate(env.context);
    await waitFor('interrupted', () => statusOf('Cut off mid-task') === 'interrupted');
    await waitFor('asked', () => env.state.messages.some(([, m]) => /1 task was interrupted when VS Code closed.*paused until you resume/.test(m)));
    assert.equal(state('beatrix').waitReason, 'interrupted');
    assert.match(state('beatrix').statusText, /VS Code closed while I was on/);
    await waitFor('status bar paused', () => /paused/.test(env.state.statusItem.text));
    await env.vscode.commands.executeCommand('teddyOffice.resume');
    await waitFor('retried and done', () => statusOf('Cut off mid-task') === 'done');
    assert.equal(byTitle('Cut off mid-task').attempts, 2);
    assert.equal(env.state.panels.length, 0, 'an installed copy does not open the office by itself');
  });

  await scenario('restart, by default: work cut off when VS Code closed starts again by itself, with no pause; work queued while it was closed starts only once email, the data tools and the council are ready', async () => {
    await idle('beatrix');
    const list = tasks();
    list.push({ id: 'T-0101', assignee: 'beatrix', title: 'Cut off again', status: 'in_progress', attempts: 1 });
    list.push({ id: 'T-0102', assignee: 'barnaby', title: 'Queued while closed: the store list', status: 'queued', createdBy: 'you', deliver: 'workbook' });
    fs.writeFileSync(tasksPath, JSON.stringify(list, null, 2));
    for (const d of env.context.subscriptions) d.dispose();
    ext = freshEnv();
    env.state.access = true;
    ext.activate(env.context);
    await waitFor('retried and done by itself', () => statusOf('Cut off again') === 'done');
    assert.equal(byTitle('Cut off again').attempts, 2);
    assert.doesNotMatch(env.state.statusItem.text, /paused/);
    const lines = env.state.outputLines;
    const started = lines.findIndex((l) => /^INFO Email (on|off)/.test(l));
    const resumed = lines.findIndex((l) => /^INFO Office resumed/.test(l));
    assert.ok(started >= 0, 'the office finished starting (email, the Data Desk and research set up)');
    assert.ok(resumed > started, 'work resumes once those have started, so it has their tools');
    // 12 Nov 2026: Dale's job, queued while the office was closed, started before its tools were there.
    await waitFor('the queued job done', () => statusOf('Queued while closed: the store list') === 'done');
    const queuedStart = lines.findIndex((l) => /^INFO Barnaby started T-\d+: Queued while closed: the store list/.test(l));
    assert.ok(queuedStart > started, 'queued work starts only once the office has finished starting');
    const first = requests.find((r) => r.title === 'Queued while closed: the store list');
    assert.ok(first.options.tools.some((t) => t.name === 'ask_john_paul'), 'with its tools');
    await idle('beatrix');
    await idle('barnaby');
  });

  await scenario('Demo mode sends fake statuses to the webview without touching state files', async () => {
    const before = fs.readFileSync(bearFile('mortimer', 'state.json'), 'utf8');
    await env.vscode.commands.executeCommand('teddyOffice.toggleDemo');
    const p = env.state.panels[0];
    p.send({ type: 'ready' });
    await waitFor('demo flag', () => p.posted.some((m) => (m.type === 'office' || m.type === 'snapshot') && m.office.demo));
    await sleep(2200);
    const statuses = new Set(p.posted.filter((m) => m.type === 'bears' || m.type === 'snapshot').flatMap((m) => m.bears.map((b) => b.status)));
    assert.ok(statuses.size >= 3, 'several statuses shown: ' + [...statuses]);
    assert.equal(fs.readFileSync(bearFile('mortimer', 'state.json'), 'utf8'), before);
    await env.vscode.commands.executeCommand('teddyOffice.toggleDemo');
    await waitFor('demo off', () => p.posted.filter((m) => m.type === 'office').pop().office.demo === false);
  });

  await scenario('run from source: an existing office opens by itself; a folder without one is left alone', async () => {
    for (const d of env.context.subscriptions) d.dispose();
    ext = freshEnv();
    env.context.extensionMode = env.vscode.ExtensionMode.Development;
    ext.activate(env.context);
    const p = await waitFor('panel opened at activation', () => env.state.panels[0]);
    p.send({ type: 'ready' });
    await waitFor('snapshot', () => p.posted.some((m) => m.type === 'snapshot' && m.bears.length === 11));

    for (const d of env.context.subscriptions) d.dispose();
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'teddy-empty-'));
    try {
      ext = freshEnv();
      env.state.folders = [{ uri: env.Uri.file(empty), name: 'empty', index: 0 }];
      env.context.extensionMode = env.vscode.ExtensionMode.Development;
      ext.activate(env.context);
      await sleep(600);
      assert.equal(env.state.panels.length, 0, 'no office, no panel');
    } finally {
      for (const d of env.context.subscriptions) d.dispose();
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  for (const d of env.context.subscriptions) d.dispose();
  const lines = env.state.outputLines || [];
  console.log('\nOutput channel (final session), WARN/ERROR lines:');
  for (const l of lines.filter((x) => /^(WARN|ERROR)/.test(x))) console.log('  ' + l);
  const failed = results.filter((r) => r[0] === 'FAIL');
  console.log(`\n${results.length - failed.length}/${results.length} scenarios passed.`);
  fs.rmSync(ws, { recursive: true, force: true });
  fs.rmSync(bridgeState, { force: true });
  fs.rmSync(bridgeLog, { force: true });
  process.exit(failed.length ? 1 : 0);
})();
