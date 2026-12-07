import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { buildAgentFile } from '../core/agentExport';
import { buildPrompt, buildToolSpecs } from '../core/prompt';
import { BearConfig, DEFAULT_LIMITS, Task } from '../core/types';
import { OfficeStore, StoreChange } from '../store/officeStore';

const BEARS: BearConfig[] = [
  { id: 'barnaby', name: 'Barnaby', role: 'Data analyst', model: '', fur: '#B07A4A', accessory: 'glasses', home: 'desk', nightShift: false, sash: null },
  { id: 'beatrix', name: 'Beatrix', role: 'Presentation builder', model: 'gpt-4.1', fur: '#C99A6B', accessory: 'bow', home: 'desk', nightShift: false, sash: null },
];
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

describe('OfficeStore: files on disk', () => {
  let ws: string;
  let store: OfficeStore;
  let now = new Date('2026-11-04T09:00:00');

  beforeEach(async () => {
    ws = await fs.mkdtemp(path.join(os.tmpdir(), 'teddy-store-'));
    store = new OfficeStore(ws, quiet, () => now);
    await store.ensureLayout(BEARS, (b) => `# ${b.name}\n`);
    await store.load(BEARS.map((b) => b.id));
  });

  afterEach(async () => {
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('creates the folder layout and never overwrites existing files', async () => {
    for (const rel of ['README.md', 'tasks.json', 'board.jsonl', 'bears/barnaby/persona.md', 'bears/barnaby/notes.md', 'bears/barnaby/state.json', 'bears/barnaby/log.jsonl']) {
      await fs.access(path.join(ws, '.teddy-office', rel));
    }
    await fs.writeFile(store.bearFile('barnaby', 'persona.md'), 'my own persona');
    await store.ensureLayout(BEARS, () => 'template');
    assert.equal(await store.readPersona('barnaby'), 'my own persona');
  });

  it('saves task changes to tasks.json and picks up hand edits before the next change', async () => {
    await store.mutateTasks((q) => q.create({ assignee: 'barnaby', title: 'first' }, now.toISOString()));
    const onDisk = JSON.parse(await fs.readFile(store.tasksPath, 'utf8'));
    assert.equal(onDisk[0].title, 'first');

    onDisk.push({ assignee: 'Beatrix', title: 'added by hand' });
    await fs.writeFile(store.tasksPath, JSON.stringify(onDisk));
    const created = await store.mutateTasks((q) => q.create({ assignee: 'barnaby', title: 'third' }, now.toISOString()));
    assert.deepEqual(
      store.tasks.all().map((t) => `${t.id} ${t.assignee} ${t.title}`),
      ['T-0001 barnaby first', 'T-0002 beatrix added by hand', 'T-0003 barnaby third'],
    );
    assert.equal(created.id, 'T-0003');
  });

  it('copies a broken tasks.json aside instead of losing it', async () => {
    await store.mutateTasks((q) => q.create({ assignee: 'barnaby', title: 'kept' }, now.toISOString()));
    await fs.writeFile(store.tasksPath, '[{"assignee": "barnaby", "title": ');
    await store.mutateTasks((q) => q.create({ assignee: 'barnaby', title: 'after' }, now.toISOString()));
    const files = await fs.readdir(store.root);
    const backup = files.find((f) => f.startsWith('tasks.json.bad-'));
    assert.ok(backup, 'backup written');
    assert.equal(await fs.readFile(path.join(store.root, backup), 'utf8'), '[{"assignee": "barnaby", "title": ');
    assert.deepEqual(
      store.tasks.all().map((t) => t.title),
      ['kept', 'after'],
    );
  });

  it('ignores its own writes but reports hand edits from the file watcher', async () => {
    const changes: StoreChange[] = [];
    store.onChange((c) => changes.push(c));
    await store.patchState('barnaby', { status: 'working', statusText: 'Typing' });
    changes.length = 0;
    await store.handleFileEvent(store.bearFile('barnaby', 'state.json'));
    assert.deepEqual(changes, [], 'own write ignored');

    await fs.writeFile(store.bearFile('barnaby', 'state.json'), JSON.stringify({ status: 'sleeping', statusText: 'Zzz' }));
    await store.handleFileEvent(store.bearFile('barnaby', 'state.json'));
    assert.deepEqual(changes, [{ kind: 'state', bearId: 'barnaby' }]);
    assert.equal(store.getState('barnaby').status, 'sleeping');
  });

  it("restarts a bear's token count on a new day", async () => {
    await store.addTokens('barnaby', 1500);
    await store.addTokens('barnaby', 500);
    assert.equal(store.getState('barnaby').tokensUsedToday, 2000);
    now = new Date('2026-11-05T08:00:00');
    await store.addTokens('barnaby', 10);
    assert.equal(store.getState('barnaby').tokensUsedToday, 10);
    assert.equal(store.getState('barnaby').tokensDate, '2026-11-05');
    now = new Date('2026-11-04T09:00:00');
  });

  it('appends to the board and log, skipping malformed lines', async () => {
    await store.appendBoard({ from: 'barnaby', to: 'beatrix', text: 'Numbers ready', kind: 'handoff', taskId: 'T-0001' });
    await fs.appendFile(store.boardPath, 'not json\n{"text": "no sender"}\n');
    await store.appendBoard({ from: 'beatrix', to: null, text: 'Thanks', kind: 'post', taskId: null });
    const board = await store.readBoard(10);
    assert.deepEqual(
      board.map((m) => m.text),
      ['Numbers ready', 'Thanks'],
    );
    await store.appendLog('barnaby', { type: 'tool', text: 'read_file a.txt' });
    const log = await store.readLog('barnaby', 20);
    assert.equal(log.length, 1);
    assert.equal(log[0].text, 'read_file a.txt');
  });
});

describe('prompt and exported agents', () => {
  const task: Task = {
    id: 'T-0004',
    assignee: 'barnaby',
    title: 'Check the margin measure',
    body: 'It shows blanks for new stores.',
    status: 'in_progress',
    createdBy: 'you',
    result: null,
    createdAt: '',
    updatedAt: '',
    startedAt: null,
    finishedAt: null,
    parentId: null,
    depth: 0,
    attempts: 2,
    steps: 0,
    tokensUsed: 0,
    note: null,
    resultReadAt: null,
  };
  const others = [{ name: 'Beatrix', role: 'Presentation builder' }];

  it('briefs the bear with persona, notes, board, task and limits', () => {
    const tools = buildToolSpecs(others);
    const prompt = buildPrompt({
      bear: { name: 'Barnaby', role: 'Data analyst' },
      persona: 'PERSONA TEXT',
      notes: 'NOTES TEXT',
      task,
      createdByName: 'you (the user)',
      previousAttempt: 'Stopped by you.',
      boardLines: ['[09:00] Beatrix → Barnaby (handoff, T-0003): need numbers'],
      others,
      limits: DEFAULT_LIMITS,
      protocol: 'native',
      tools,
      today: '2026-11-04',
    });
    for (const expected of ['PERSONA TEXT', 'NOTES TEXT', 'need numbers', 'T-0004', 'It shows blanks', 'Stopped by you.', '8 model requests', 'Beatrix: Presentation builder']) {
      assert.ok(prompt.includes(expected), expected);
    }
    assert.ok(!prompt.includes('JSON actions'));
    assert.ok(buildPrompt({ ...baseInput(tools), protocol: 'json' }).includes('read_file {"path": string'));
  });

  it('offers handoff only when there is someone to hand off to', () => {
    assert.ok(buildToolSpecs(others).some((t) => t.name === 'handoff'));
    assert.ok(!buildToolSpecs([]).some((t) => t.name === 'handoff'));
  });

  it('writes a custom agent file with frontmatter and handoffs to the other bears', () => {
    const file = buildAgentFile(BEARS[1], '# Beatrix\n\nMake slides.', [BEARS[0]]);
    assert.ok(file.startsWith('---\nname: "Beatrix"\ndescription: "Presentation builder (a Teddy Office bear)"\ntools: [\'read\', \'search\']\nmodel: "gpt-4.1"\nhandoffs:\n'));
    assert.ok(file.includes('    agent: "Barnaby"'));
    assert.ok(file.includes('\n---\n'));
    assert.ok(file.includes('Make slides.'));
    const listed = buildAgentFile({ ...BEARS[1], model: 'gpt-6-astra, claude-opus-5.5' }, '# Beatrix', []);
    assert.match(listed, /\nmodel: \["gpt-6-astra", "claude-opus-5\.5"\]\n/, "a bear's model list becomes the agent's preference order");
  });

  function baseInput(tools: ReturnType<typeof buildToolSpecs>) {
    return {
      bear: { name: 'Barnaby', role: 'Data analyst' },
      persona: '',
      notes: '',
      task,
      createdByName: 'you',
      previousAttempt: null,
      boardLines: [],
      others,
      limits: DEFAULT_LIMITS,
      protocol: 'native' as const,
      tools,
      today: '2026-11-04',
    };
  }
});
