import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { BridgeError, PythonBridge, pythonCommand } from '../bridge/bridge';
import { OFFICE_FILES, OfficeStore, StoreChange } from '../store/officeStore';

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'teddy-p2-'));
}

describe('Office store: phase 2 files', () => {
  it('reads and writes JSON and JSON lines under .teddy-office, and keeps email out of git', async () => {
    const dir = await tempDir();
    const store = new OfficeStore(dir, quiet);
    await store.ensureLayout([], () => '');
    assert.match(await fs.readFile(path.join(dir, '.teddy-office', '.gitignore'), 'utf8'), /^mail\/$/m);
    await store.writeJson(OFFICE_FILES.mailIndex, { version: 1, messages: [] });
    assert.deepEqual(await store.readJson(OFFICE_FILES.mailIndex), { version: 1, messages: [] });
    assert.equal(await store.readJson(OFFICE_FILES.plan), null);
    await store.appendJsonl(OFFICE_FILES.briefing, { text: 'one' });
    await fs.appendFile(path.join(dir, '.teddy-office', 'briefing.jsonl'), 'not json\n');
    await store.appendJsonl(OFFICE_FILES.briefing, { text: 'two' });
    assert.deepEqual(await store.readJsonl(OFFICE_FILES.briefing), [{ text: 'one' }, { text: 'two' }]);
    await assert.rejects(store.writeJson('../outside.json', {}), /isn't inside/);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("brings an earlier default .gitignore up to date (trial reports stay out of git) and leaves an edited one alone", async () => {
    const dir = await tempDir();
    const office = path.join(dir, '.teddy-office');
    await fs.mkdir(office, { recursive: true });
    await fs.writeFile(path.join(office, '.gitignore'), '# Written by Teddy Office: cached email and Data Desk tickets stay on this PC.\r\nmail/\r\ndatadesk/\r\n');
    const store = new OfficeStore(dir, quiet);
    await store.ensureLayout([], () => '');
    const text = await fs.readFile(path.join(office, '.gitignore'), 'utf8');
    for (const folder of ['mail', 'datadesk', 'trials', 'dev', 'work', 'outputs']) {
      assert.match(text, new RegExp(`^${folder}/$`, 'm'));
    }
    // The last default (before the bears' query results and workbooks) is brought up to date too.
    await fs.writeFile(
      path.join(office, '.gitignore'),
      '# Written by Teddy Office: cached email, Data Desk tickets, research, BAU checks and trial reports stay on this PC.\nmail/\ndatadesk/\nresearch/\nbau/\ntrials/\ndev/\nheartbeat.json\n',
    );
    await store.ensureLayout([], () => '');
    assert.match(await fs.readFile(path.join(office, '.gitignore'), 'utf8'), /^outputs\/$/m);
    await fs.writeFile(path.join(office, '.gitignore'), 'mail/\nmy-own/\n');
    await store.ensureLayout([], () => '');
    assert.equal(await fs.readFile(path.join(office, '.gitignore'), 'utf8'), 'mail/\nmy-own/\n');
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('reports hand edits to the phase 2 files, but not its own writes', async () => {
    const dir = await tempDir();
    const store = new OfficeStore(dir, quiet);
    await store.ensureLayout([], () => '');
    const seen: StoreChange[] = [];
    store.onChange((c) => seen.push(c));
    const file = path.join(dir, '.teddy-office', 'approvals.json');
    await store.writeJson(OFFICE_FILES.approvals, []);
    await store.handleFileEvent(file);
    assert.deepEqual(seen, [], 'our own write');
    await fs.writeFile(file, '[{"id":"A-0001"}]\n');
    await store.handleFileEvent(file);
    await store.handleFileEvent(path.join(dir, '.teddy-office', 'datadesk', 'tickets.json'));
    await store.handleFileEvent(path.join(dir, '.teddy-office', 'mail', 'messages', 'M-0001.json'));
    assert.deepEqual(seen, [{ kind: 'approvals' }, { kind: 'datadesk' }]);
    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe('The Python bridge runner', () => {
  // A stand-in for Python: a Node script that answers like teddy_bridge.py.
  const FAKE = `
const command = process.argv[process.argv.length - 1];
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const req = input ? JSON.parse(input) : {};
  if (command === 'echo') process.stdout.write(JSON.stringify({ ok: true, data: { got: req, word: 'Bearyoncé' } }));
  else if (command === 'fail') process.stdout.write(JSON.stringify({ ok: false, code: 'outlook', error: 'Outlook is not there' }));
  else if (command === 'noise') process.stdout.write('not json at all');
  else if (command === 'slow') setTimeout(() => process.stdout.write('{"ok":true,"data":1}'), 5000);
});`;

  async function bridge(): Promise<{ runner: PythonBridge; dir: string; warnings: string[] }> {
    const dir = await tempDir();
    const script = path.join(dir, 'fake.js');
    await fs.writeFile(script, FAKE);
    const warnings: string[] = [];
    const runner = new PythonBridge(() => [process.execPath], script, { info: () => undefined, warn: (m) => warnings.push(m) });
    return { runner, dir, warnings };
  }

  it('sends the request as JSON and returns the answer, in UTF-8', async () => {
    const { runner, dir } = await bridge();
    assert.deepEqual(await runner.call('echo', { since: '2026-11-05T09:00:00Z' }), { got: { since: '2026-11-05T09:00:00Z' }, word: 'Bearyoncé' });
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('turns failures, junk and time-outs into BridgeErrors with a code', async () => {
    const { runner, dir, warnings } = await bridge();
    await assert.rejects(runner.call('fail', {}), (e: unknown) => e instanceof BridgeError && e.code === 'outlook' && /not there/.test(e.message));
    await assert.rejects(runner.call('noise', {}), (e: unknown) => e instanceof BridgeError && e.code === 'internal');
    await assert.rejects(runner.call('slow', {}, 300), (e: unknown) => e instanceof BridgeError && e.code === 'timeout');
    assert.deepEqual(await runner.call('echo', {}), { got: {}, word: 'Bearyoncé' }, 'a failure does not block the next call');
    assert.equal(warnings.length, 1);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('runs calls one at a time', async () => {
    const { runner, dir } = await bridge();
    const order: string[] = [];
    await Promise.all([
      runner.call('echo', { n: 1 }).then(() => order.push('first')),
      runner.call('echo', { n: 2 }).then(() => order.push('second')),
    ]);
    assert.deepEqual(order, ['first', 'second']);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('says clearly when Python is missing', async () => {
    const runner = new PythonBridge(() => ['no-such-python-here'], 'x.py', quiet);
    await assert.rejects(runner.call('check', {}), (e: unknown) => e instanceof BridgeError && e.code === 'python' && /teddyOffice\.python/.test(e.message));
    assert.deepEqual(pythonCommand([' ', 'C:\\Python\\python.exe']), ['C:\\Python\\python.exe']);
    assert.deepEqual(pythonCommand([]), process.platform === 'win32' ? ['py', '-3'] : ['python3']);
  });
});
