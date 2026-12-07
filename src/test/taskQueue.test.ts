import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatTaskId, KEEP_CLOSED_TASKS, TaskQueue, TaskQueueError, titleFrom } from '../core/taskQueue';
import { Task } from '../core/types';

const T0 = '2026-11-04T09:00:00.000Z';
const T1 = '2026-11-04T09:01:00.000Z';
const T2 = '2026-11-04T09:02:00.000Z';

function queueWith(...specs: { assignee: string; title: string }[]): TaskQueue {
  const q = new TaskQueue();
  specs.forEach((s, i) => q.create(s, `2026-11-04T09:0${i}:00.000Z`));
  return q;
}

describe('TaskQueue: creating and ordering', () => {
  it('gives tasks sequential, zero-padded ids', () => {
    const q = queueWith({ assignee: 'barnaby', title: 'a' }, { assignee: 'beatrix', title: 'b' });
    assert.deepEqual(
      q.all().map((t) => t.id),
      ['T-0001', 'T-0002'],
    );
    assert.equal(formatTaskId(12345), 'T-12345');
  });

  it('carries on numbering after the highest id, even with gaps', () => {
    const { queue } = TaskQueue.parse([{ id: 'T-0007', assignee: 'barnaby', title: 'old', status: 'done' }], T0);
    assert.equal(queue.create({ assignee: 'barnaby', title: 'new' }, T1).id, 'T-0008');
  });

  it('starts new tasks queued, created by you, at depth 0', () => {
    const task = new TaskQueue().create({ assignee: 'mortimer', title: '  Review   the PR  ' }, T0);
    assert.equal(task.status, 'queued');
    assert.equal(task.createdBy, 'you');
    assert.equal(task.depth, 0);
    assert.equal(task.title, 'Review the PR');
    assert.equal(task.attempts, 0);
  });

  it('refuses a task without an assignee or title', () => {
    const q = new TaskQueue();
    assert.throws(() => q.create({ assignee: '', title: 'x' }, T0), TaskQueueError);
    assert.throws(() => q.create({ assignee: 'barnaby', title: '   ' }, T0), TaskQueueError);
  });

  it('hands out queued work first in, first out, per bear', () => {
    const q = queueWith(
      { assignee: 'barnaby', title: 'first' },
      { assignee: 'beatrix', title: 'other bear' },
      { assignee: 'barnaby', title: 'second' },
    );
    assert.equal(q.nextQueuedFor('barnaby')?.title, 'first');
    q.start(q.nextQueuedFor('barnaby')!.id, T2);
    assert.equal(q.nextQueuedFor('barnaby')?.title, 'second');
    assert.equal(q.queuedFor('beatrix').length, 1);
    assert.equal(q.nextQueuedFor('mortimer'), undefined);
  });

  it('makes a title from the first non-empty line of free text', () => {
    assert.equal(titleFrom('\n\n  Check the margin measures \nthen tell Beatrix'), 'Check the margin measures');
    assert.equal(titleFrom('x'.repeat(300)).length, 120);
  });
});

describe('TaskQueue: status changes', () => {
  it('start: only from queued, counts the attempt and resets steps', () => {
    const q = queueWith({ assignee: 'barnaby', title: 'a' });
    const started = q.start('T-0001', T1);
    assert.equal(started.status, 'in_progress');
    assert.equal(started.attempts, 1);
    assert.equal(started.startedAt, T1);
    assert.throws(() => q.start('T-0001', T1), /not queued/);
    assert.throws(() => q.start('T-9999', T1), /No task/);
  });

  it('finish: done stores the result and finish time; waiting keeps the task open', () => {
    const q = queueWith({ assignee: 'barnaby', title: 'a' }, { assignee: 'barnaby', title: 'b' });
    q.start('T-0001', T1);
    const done = q.finish('T-0001', 'done', { result: 'All good.' }, T2);
    assert.equal(done.result, 'All good.');
    assert.equal(done.finishedAt, T2);
    q.start('T-0002', T1);
    const waiting = q.finish('T-0002', 'waiting', { note: 'Hit the step limit' }, T2);
    assert.equal(waiting.finishedAt, null);
    assert.equal(waiting.note, 'Hit the step limit');
  });

  it('records usage against the running task and ignores tasks deleted by hand', () => {
    const q = queueWith({ assignee: 'barnaby', title: 'a' });
    q.start('T-0001', T1);
    q.recordUsage('T-0001', 1, 1200.4, T1);
    q.recordUsage('T-0001', 2, 800, T2);
    assert.equal(q.get('T-0001')?.steps, 2);
    assert.equal(q.get('T-0001')?.tokensUsed, 2000);
    assert.equal(q.recordUsage('T-0404', 1, 10, T2), undefined);
  });

  it('retry: interrupted, stopped, failed and waiting tasks can be re-queued; done tasks cannot', () => {
    for (const status of ['interrupted', 'stopped', 'failed', 'waiting'] as const) {
      const { queue } = TaskQueue.parse([{ id: 'T-0001', assignee: 'barnaby', title: 'a', status, attempts: 1 }], T0);
      const again = queue.requeue('T-0001', T1);
      assert.equal(again.status, 'queued', status);
      assert.equal(again.attempts, 1, 'attempts are kept');
    }
    const { queue } = TaskQueue.parse([{ id: 'T-0001', assignee: 'barnaby', title: 'a', status: 'done' }], T0);
    assert.throws(() => queue.requeue('T-0001', T1), TaskQueueError);
  });

  it('returnToQueue puts a running task back (used while waiting for Copilot consent)', () => {
    const q = queueWith({ assignee: 'barnaby', title: 'a' });
    assert.throws(() => q.returnToQueue('T-0001', 'why', T1), /isn't running/);
    q.start('T-0001', T1);
    const back = q.returnToQueue('T-0001', 'Waiting for consent', T2);
    assert.equal(back.status, 'queued');
    assert.equal(back.note, 'Waiting for consent');
  });

  it('cancel: only queued tasks', () => {
    const q = queueWith({ assignee: 'barnaby', title: 'a' }, { assignee: 'barnaby', title: 'b' });
    assert.equal(q.cancel('T-0001', 'Cancelled', T1).status, 'stopped');
    q.start('T-0002', T1);
    assert.throws(() => q.cancel('T-0002', 'Cancelled', T1), TaskQueueError);
  });

  it('on start-up, marks in_progress tasks as interrupted and leaves the rest alone', () => {
    const q = queueWith({ assignee: 'barnaby', title: 'running' }, { assignee: 'beatrix', title: 'queued' });
    q.start('T-0001', T1);
    const interrupted = q.markInterrupted(T2);
    assert.deepEqual(
      interrupted.map((t) => t.id),
      ['T-0001'],
    );
    assert.equal(q.get('T-0001')?.status, 'interrupted');
    assert.match(q.get('T-0001')?.note ?? '', /VS Code closed/);
    assert.equal(q.get('T-0002')?.status, 'queued');
    assert.deepEqual(q.markInterrupted(T2), []);
  });

  it('lists recent tasks newest first, without queued or running ones', () => {
    const { queue } = TaskQueue.parse(
      [
        { id: 'T-0001', assignee: 'b', title: 'old', status: 'done', updatedAt: T0 },
        { id: 'T-0002', assignee: 'b', title: 'new', status: 'failed', updatedAt: T2 },
        { id: 'T-0003', assignee: 'b', title: 'queued', status: 'queued', updatedAt: T2 },
        { id: 'T-0004', assignee: 'b', title: 'mid', status: 'stopped', updatedAt: T1 },
      ],
      T0,
    );
    assert.deepEqual(
      queue.recentFor('b', 2).map((t) => t.title),
      ['new', 'mid'],
    );
  });
});

describe('TaskQueue: archiving', () => {
  function closedTasks(n: number): unknown[] {
    return Array.from({ length: n }, (_, i) => ({ id: formatTaskId(i + 1), assignee: 'barnaby', title: `t${i + 1}`, status: 'done' }));
  }

  it('keeps the newest closed tasks and returns the rest for the archive', () => {
    const { queue } = TaskQueue.parse(
      [...closedTasks(5), { id: 'T-0006', assignee: 'barnaby', title: 'still waiting', status: 'waiting' }],
      T0,
    );
    const archived = queue.prune(2);
    assert.deepEqual(
      archived.map((t) => t.id),
      ['T-0001', 'T-0002', 'T-0003'],
    );
    assert.deepEqual(
      queue.all().map((t) => t.id),
      ['T-0004', 'T-0005', 'T-0006'],
    );
  });

  it('never archives the highest id, so ids are never reused', () => {
    const { queue } = TaskQueue.parse(closedTasks(3), T0);
    queue.prune(0);
    assert.deepEqual(
      queue.all().map((t) => t.id),
      ['T-0003'],
    );
    assert.equal(queue.nextId(), 'T-0004');
  });

  it('does nothing while under the limit', () => {
    const { queue } = TaskQueue.parse(closedTasks(3), T0);
    assert.deepEqual(queue.prune(KEEP_CLOSED_TASKS), []);
  });
});

describe('TaskQueue.parse: hand-edited tasks.json', () => {
  it('accepts clean input without asking for a rewrite', () => {
    const q = queueWith({ assignee: 'barnaby', title: 'a' });
    const { queue, repaired, problems } = TaskQueue.parse(JSON.parse(JSON.stringify(q.toJSON())), T1);
    assert.equal(repaired, false);
    assert.deepEqual(problems, []);
    assert.deepEqual(queue.toJSON(), q.toJSON());
  });

  it('fills in a task added by hand with just an assignee and a title', () => {
    const { queue, repaired } = TaskQueue.parse([{ assignee: 'Barnaby', title: 'Check the DAX' }], T0);
    const task = queue.all()[0];
    assert.equal(repaired, true);
    assert.equal(task.id, 'T-0001');
    assert.equal(task.assignee, 'barnaby');
    assert.equal(task.status, 'queued');
    assert.equal(task.createdBy, 'you');
    assert.equal(task.createdAt, T0);
    assert.equal(task.result, null);
  });

  it('repairs duplicate ids, unknown statuses and missing titles, and reports problems', () => {
    const { queue, problems } = TaskQueue.parse(
      [
        { id: 'T-0002', assignee: 'barnaby', title: 'one', status: 'done' },
        { id: 'T-0002', assignee: 'barnaby', title: 'dupe', status: 'sleepy' },
        { assignee: 'beatrix', body: 'Make slides\nwith detail' },
        { title: 'nobody' },
        'not a task',
      ],
      T0,
    );
    const tasks: readonly Task[] = queue.all();
    assert.deepEqual(
      tasks.map((t) => t.id),
      ['T-0002', 'T-0003', 'T-0004', 'T-0005'],
    );
    assert.equal(tasks[1].status, 'queued');
    assert.equal(tasks[2].title, 'Make slides');
    assert.ok(problems.some((p) => p.includes('unknown status')));
    assert.ok(problems.some((p) => p.includes('no assignee')));
    assert.ok(problems.some((p) => p.includes("isn't an object")));
  });

  it('keeps fields it does not know about', () => {
    const { queue } = TaskQueue.parse([{ id: 'T-0001', assignee: 'barnaby', title: 'a', priority: 'high' }], T0);
    assert.equal((queue.all()[0] as unknown as Record<string, unknown>).priority, 'high');
  });

  it('accepts a {"tasks": [...]} wrapper, and survives a file that is not a list', () => {
    assert.equal(TaskQueue.parse({ tasks: [{ assignee: 'barnaby', title: 'a' }] }, T0).queue.all().length, 1);
    const bad = TaskQueue.parse({ hello: 'world' }, T0);
    assert.equal(bad.queue.all().length, 0);
    assert.equal(bad.problems.length, 1);
  });
});
