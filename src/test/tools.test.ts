import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { runTool, ToolEnv } from '../agent/tools';
import { isInside, resolveInWorkspace } from '../core/paths';

describe('paths: workspace containment', () => {
  it('isInside handles sibling-prefix folders, parents and Windows case', () => {
    const w = path.win32;
    assert.equal(isInside('C:\\work\\ws', 'C:\\work\\ws\\a\\b.txt', w), true);
    assert.equal(isInside('C:\\work\\ws', 'c:\\WORK\\WS\\a.txt', w), true);
    assert.equal(isInside('C:\\work\\ws', 'C:\\work\\ws2\\a.txt', w), false);
    assert.equal(isInside('C:\\work\\ws', 'C:\\work', w), false);
    assert.equal(isInside('C:\\work\\ws', 'D:\\work\\ws\\a.txt', w), false);
    const p = path.posix;
    assert.equal(isInside('/home/u/ws', '/home/u/ws/..data/x', p), true);
    assert.equal(isInside('/home/u/ws', '/home/u/ws/../x', p), false);
  });

  it('resolveInWorkspace accepts workspace paths and refuses everything else', () => {
    const roots = [{ name: 'ws', fsPath: 'C:\\work\\ws' }];
    const w = path.win32;
    const ok = resolveInWorkspace(roots, 'src\\app.ts', w);
    assert.ok(ok.ok && ok.absPath === 'C:\\work\\ws\\src\\app.ts' && ok.relPath === 'src/app.ts');
    assert.equal(resolveInWorkspace(roots, './README.md', w).ok, true);
    assert.equal(resolveInWorkspace(roots, 'C:\\work\\ws\\x.txt', w).ok, true);
    for (const bad of ['..\\secrets.txt', 'src/../../x', 'C:\\Windows\\win.ini', '\\\\server\\share\\x', '/etc/passwd', 'file:///C:/x', '', 'a\0b']) {
      assert.equal(resolveInWorkspace(roots, bad, w).ok, false, bad);
    }
    assert.equal(resolveInWorkspace([], 'a.txt', w).ok, false);
  });

  it('resolves "folder/file" against the named folder in a multi-root workspace', () => {
    const roots = [
      { name: 'app', fsPath: '/repos/app' },
      { name: 'data', fsPath: '/repos/data' },
    ];
    const r = resolveInWorkspace(roots, 'data/model.tmdl', path.posix);
    assert.ok(r.ok && r.absPath === '/repos/data/model.tmdl' && r.root.name === 'data');
  });
});

describe('tools: what a bear can and cannot touch', () => {
  let base: string;
  let ws: string;
  let notes = '# Barnaby\'s notes\n\n## Log\n';
  const calls: string[] = [];
  const env = (): ToolEnv => ({
    roots: [{ name: 'ws', fsPath: ws }],
    findFiles: async () => ['a.txt'],
    readNotes: async () => notes,
    writeNotes: async (text) => {
      notes = text;
    },
    handoff: async (to, title) => {
      calls.push(`handoff ${to} ${title}`);
      return to === 'Nobody' ? 'Error: no such bear' : 'Created T-0002';
    },
    postToBoard: async (message) => {
      calls.push(`post ${message}`);
      return 'Posted on the board.';
    },
    stamp: () => '2026-11-04 21:50',
  });

  before(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'teddy-tools-'));
    ws = path.join(base, 'ws');
    await fs.mkdir(path.join(ws, 'src'), { recursive: true });
    await fs.writeFile(path.join(ws, 'src', 'app.ts'), 'export const answer = 42;\n'.repeat(1000));
    await fs.writeFile(path.join(ws, 'image.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
    await fs.writeFile(path.join(base, 'outside.txt'), 'top secret');
    await fs.writeFile(path.join(ws, '.env'), 'API_KEY=abc');
    await fs.writeFile(path.join(ws, 'client_secret.json'), '{"x":1}');
    await fs.mkdir(path.join(base, 'sops'), { recursive: true });
    await fs.writeFile(path.join(base, 'sops', 'refresh.md'), '# How the refresh runs');
  });

  after(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  it('reads workspace files in chunks', async () => {
    const out = await runTool('read_file', { path: 'src/app.ts', maxChars: 1000 }, env());
    assert.equal(out.isError, undefined);
    assert.match(out.text, /^File: src\/app\.ts/);
    assert.match(out.text, /call read_file with offset 1000/);
    const next = await runTool('read_file', { path: 'src/app.ts', offset: 1000, maxChars: 500 }, env());
    assert.match(next.text, /Characters 1000-1500/);
  });

  it('lists a folder when asked to read one', async () => {
    const out = await runTool('read_file', { path: 'src' }, env());
    assert.match(out.text, /is a folder[\s\S]*app\.ts/);
  });

  it('refuses paths outside the workspace', async () => {
    for (const p of ['../outside.txt', path.join(base, 'outside.txt'), 'src/../../outside.txt']) {
      const out = await runTool('read_file', { path: p }, env());
      assert.equal(out.isError, true, p);
      assert.doesNotMatch(out.text, /top secret/);
    }
  });

  it('reads a folder it is allowed to read, by its full path, and nothing beside it', async () => {
    const withSops = (): ToolEnv => ({ ...env(), roots: [{ name: 'ws', fsPath: ws }, { name: path.join(base, 'sops'), fsPath: path.join(base, 'sops'), readOnly: true }] });
    const out = await runTool('read_file', { path: path.join(base, 'sops', 'refresh.md') }, withSops());
    assert.equal(out.isError, undefined);
    assert.match(out.text, /How the refresh runs/);
    assert.equal((await runTool('read_file', { path: path.join(base, 'outside.txt') }, withSops())).isError, true);
    // Reads outside the workspace are capped per task; the workspace itself isn't.
    const capped = { ...withSops(), outsideReads: { used: 0, max: 1 } };
    assert.equal((await runTool('read_file', { path: path.join(base, 'sops', 'refresh.md') }, capped)).isError, undefined);
    const second = await runTool('read_file', { path: path.join(base, 'sops') }, capped);
    assert.match(second.text, /You've read 1 file outside the workspace in this task, the most allowed/);
    assert.equal((await runTool('read_file', { path: 'src/app.ts', maxChars: 200 }, capped)).isError, undefined);
  });

  it('never reads files that look like they hold secrets', async () => {
    for (const p of ['.env', 'client_secret.json']) {
      const out = await runTool('read_file', { path: p }, env());
      assert.equal(out.isError, true, p);
      assert.match(out.text, /keys, tokens or passwords/);
    }
  });

  it('refuses a link inside the workspace that points outside it', async (t) => {
    const link = path.join(ws, 'escape');
    try {
      await fs.symlink(base, link, 'junction');
    } catch {
      t.skip('this machine does not allow creating links');
      return;
    }
    const out = await runTool('read_file', { path: 'escape/outside.txt' }, env());
    assert.equal(out.isError, true);
    assert.match(out.text, /outside the folders bears can read/);
    assert.doesNotMatch(out.text, /top secret/);
  });

  it('refuses binary files and missing files', async () => {
    assert.match((await runTool('read_file', { path: 'image.png' }, env())).text, /binary/);
    assert.match((await runTool('read_file', { path: 'nope.txt' }, env())).text, /no file/);
  });

  it('refuses globs that climb out of the workspace', async () => {
    assert.equal((await runTool('list_files', { glob: '../**' }, env())).isError, true);
    assert.match((await runTool('list_files', { glob: '**/*.txt' }, env())).text, /a\.txt/);
  });

  it('appends to and replaces its own notes, keeping the title', async () => {
    await runTool('write_notes', { text: 'DimDate is the date table.' }, env());
    assert.match(notes, /## Log\n\n- 2026-11-04 21:50 · DimDate is the date table\.\n$/);
    await runTool('write_notes', { text: 'Fresh start.', mode: 'replace' }, env());
    assert.equal(notes, "# Barnaby's notes\n\nFresh start.");
    assert.equal((await runTool('write_notes', { text: 'x'.repeat(5000) }, env())).isError, true);
  });

  it('complete_task needs a result; handoff and board errors are passed back to the model', async () => {
    assert.equal((await runTool('complete_task', {}, env())).isError, true);
    assert.deepEqual((await runTool('complete_task', { result: ' Done. ' }, env())).complete, { result: 'Done.' });
    assert.equal((await runTool('handoff', { to: 'Nobody', title: 't', body: 'b' }, env())).isError, true);
    assert.equal((await runTool('handoff', { to: 'Beatrix', title: 'Slides', body: 'b' }, env())).isError, undefined);
    assert.equal((await runTool('post_to_board', { message: 'hello' }, env())).text, 'Posted on the board.');
    assert.equal((await runTool('run_terminal', {}, env())).isError, true);
    assert.deepEqual(calls, ['handoff Nobody t', 'handoff Beatrix Slides', 'post hello']);
  });

  it("complete_task waits while something is still to do (a post round's unsorted emails), and goes through once nothing is", async () => {
    let left: string | null = 'Before you finish, put M-0002 in its folder with sort_email.';
    const held = await runTool('complete_task', { result: 'Sorted.' }, { ...env(), beforeComplete: () => left });
    assert.deepEqual([held.isError, held.text, held.complete], [true, 'Error: Before you finish, put M-0002 in its folder with sort_email.', undefined]);
    left = null;
    assert.deepEqual((await runTool('complete_task', { result: 'Sorted.' }, { ...env(), beforeComplete: () => left })).complete, { result: 'Sorted.' });
  });
});
