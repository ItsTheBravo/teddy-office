import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { adHocFolderName, clientFolderNames, freeName, resolveClientFolder, workbookName } from '../core/outputs';
import { parseFiles, parseRefs, TaskQueue } from '../core/taskQueue';
import { BearConfig, Task } from '../core/types';
import { doesWork, tableText } from '../office/officeTools';

const NOW = '2026-11-12T12:00:00.000Z';

describe("The bears' files: where they go", () => {
  it('names a workbook by client, title and day, safe for Windows', () => {
    assert.equal(workbookName('Vendor', 'Banneri SD distribution P11', new Date(2026, 10, 12)), 'Vendor - Banneri SD distribution P11 - 12 Nov 2026.xlsx');
    assert.equal(workbookName('Otherclient', 'Value / volume: "Q3"?', new Date(2026, 0, 5)), 'Otherclient - Value volume Q3 - 5 Jan 2026.xlsx');
    assert.equal(workbookName('', '', new Date(2026, 0, 5)), 'Workbook - 5 Jan 2026.xlsx');
    assert.ok(workbookName('Vendor', 'x'.repeat(300), new Date(2026, 0, 5)).length < 140);
    // 12 Nov 2026: a revision reused the first file's name as its title, and the file came out "… - 12 Nov 2026 - 12 Nov 2026.xlsx".
    const day = new Date(2026, 10, 12);
    for (const title of ['Bannerc Bannerd MSL check - 12 Nov 2026', 'Otherclient - Bannerc Bannerd MSL check - 12 Nov 2026.xlsx', 'otherclient - Bannerc Bannerd MSL check 12 nov 2026']) {
      assert.equal(workbookName('Otherclient', title, day), 'Otherclient - Bannerc Bannerd MSL check - 12 Nov 2026.xlsx', title);
    }
    assert.equal(workbookName('Otherclient', 'Sales to 11 Nov 2026', day), 'Otherclient - Sales to 11 Nov 2026 - 12 Nov 2026.xlsx', 'another date stays');
  });

  it("never goes over another file: the next free name, compared without case", () => {
    assert.equal(freeName(['Other.xlsx'], 'Vendor - P11.xlsx'), 'Vendor - P11.xlsx');
    assert.equal(freeName(['vendor - p11.xlsx'], 'Vendor - P11.xlsx'), 'Vendor - P11 (2).xlsx');
    assert.equal(freeName(['Vendor - P11.xlsx', 'Vendor - P11 (2).xlsx'], 'Vendor - P11.xlsx'), 'Vendor - P11 (3).xlsx');
  });

  it("uses the client's own ad-hoc folder when it has one, or AD HOC", () => {
    assert.equal(adHocFolderName(['Weekly', 'Ad-Hoc Requests']), 'Ad-Hoc Requests');
    assert.equal(adHocFolderName(['Ad Hoc Analysis 220525']), 'Ad Hoc Analysis 220525');
    assert.equal(adHocFolderName(['Adhoc']), 'Adhoc');
    assert.equal(adHocFolderName(['Periodic Reporting', 'Quarterly KPIs']), 'AD HOC');
  });

  it('finds the client folder by its name or another name for it ("Client" is Vendor), and lists them when it is neither', () => {
    const folders = clientFolderNames(['Otherclient', '@ Timesheets @', 'Vendor', '2025 Workstreams', 'Client G']);
    assert.deepEqual(folders, ['Client G', 'Otherclient', 'Vendor']);
    assert.deepEqual(resolveClientFolder('otherclient', folders, {}), { folder: 'Otherclient' });
    assert.deepEqual(resolveClientFolder('Client', folders, { Client: 'Vendor' }), { folder: 'Vendor' });
    const unknown = resolveClientFolder('Client H', folders, { Client: 'Vendor' });
    assert.ok('error' in unknown && /There's no client folder "Client H"\. The clients are: Client G, Otherclient, Vendor, Client\./.test(unknown.error));
    assert.ok('error' in resolveClientFolder(' ', folders, {}));
  });
});

describe("The bears' files on their tasks", () => {
  const file = { path: 'C:\\o\\.teddy-office\\outputs\\T-0001\\Vendor - P11 - 12 Nov 2026.xlsx', name: 'Vendor - P11 - 12 Nov 2026.xlsx', client: 'Vendor', sheets: [{ name: 'P11', rows: 40 }], at: NOW };

  it('keeps each workbook once (made again, it replaces the last) and where it was filed on the OK', () => {
    const q = new TaskQueue();
    const t = q.create({ assignee: 'barnaby', title: 'P11 report', body: '', createdBy: 'you' }, NOW);
    q.addFile(t.id, file, NOW);
    q.addFile(t.id, { ...file, sheets: [{ name: 'P11', rows: 42 }] }, NOW);
    assert.deepEqual(q.get(t.id)?.files?.map((f) => f.sheets[0].rows), [42]);
    q.setFiles(t.id, [{ ...file, path: 'C:\\General\\Vendor\\AD HOC\\Vendor - P11 - 12 Nov 2026.xlsx', filedAt: NOW }], NOW);
    const parsed = TaskQueue.parse(JSON.parse(JSON.stringify(q.all())), NOW);
    assert.equal(parsed.repaired, false);
    assert.equal(parsed.queue.get(t.id)?.files?.[0].filedAt, NOW);
  });

  it("drops a hand-edited file entry that makes no sense, and carries the files a reply draft attaches", () => {
    assert.equal(parseFiles([{ name: 'x.xlsx' }, 3]), null);
    assert.deepEqual(parseFiles([{ ...file, sheets: 'many' }])?.[0].sheets, []);
    assert.deepEqual(parseRefs({ mail: ['M-0076'], attach: ['C:\\a.xlsx', 7, ''] }), { mail: ['M-0076'], attach: ['C:\\a.xlsx'] });
  });
});

describe('Who gets the data tools, and what they see', () => {
  const bear = (home: BearConfig['home']): BearConfig => ({ id: 'b', name: 'B', role: '', model: '', fur: '', accessory: 'none', home, nightShift: false, sash: null });
  const task = (kind?: Task['kind']): Task => ({ ...new TaskQueue().create({ assignee: 'b', title: 't', body: '', createdBy: 'you' }, NOW), kind });

  it('desk bears doing work (jobs, questions, revisions, tickets), not the post, research, the council or reply drafts', () => {
    assert.deepEqual(
      [undefined, 'ask', 'revision', 'ticket'].map((k) => doesWork(bear('desk'), task(k as Task['kind']))),
      [true, true, true, true],
    );
    assert.deepEqual(
      ['mail', 'research', 'review', 'check', 'draft', 'bau'].map((k) => doesWork(bear('desk'), task(k as Task['kind']))),
      [false, false, false, false, false, false],
    );
    assert.equal(doesWork(bear('council'), task()), false);
    assert.equal(doesWork(bear('pa'), task()), false);
  });

  it('shows a query result as a table, within a budget, saying how many rows it left out', () => {
    const rows = Array.from({ length: 50 }, (_, i) => [`Store ${i}`, i * 10, null]);
    const text = tableText(['Store', 'Cases', 'Note'], rows, 200);
    assert.match(text, /^Store\tCases\tNote\nStore 0\t0\t\n/);
    assert.match(text, /\n… \(\d+ more rows not shown\)$/);
    assert.ok(text.length < 260);
    assert.equal(tableText(['A'], [['x'.repeat(200)]]).split('\n')[1].length <= 80, true, 'long values are cut short');
  });
});
