import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseHours } from '../core/hours';
import { MAX_LAYOUT_ITEMS, parseLayout, serializeLayout } from '../core/layout';
import { normalizeRoster } from '../core/roster';
import { TaskQueue } from '../core/taskQueue';

const T0 = '2026-11-05T09:00:00.000Z';
const T1 = '2026-11-05T09:05:00.000Z';
const T2 = '2026-11-05T09:10:00.000Z';

describe('Roster: where bears live', () => {
  it('reads home, night shift and sash, defaulting to a desk on the day shift', () => {
    const { bears, problems } = normalizeRoster([
      { name: 'Pito', home: 'pa', nightShift: true, accessory: 'headset' },
      { name: 'Ruth Bear Ginsburg', home: 'council', sash: '#f2a3ba', accessory: 'wig' },
      { name: 'Barnaby' },
      { name: 'Odd', home: 'roof', nightShift: 'yes', sash: 'pink' },
    ]);
    assert.deepEqual(problems, []);
    assert.deepEqual(
      bears.map((b) => [b.id, b.home, b.nightShift, b.sash, b.accessory]),
      [
        ['pito', 'pa', true, null, 'headset'],
        ['ruth-bear-ginsburg', 'council', false, '#F2A3BA', 'wig'],
        ['barnaby', 'desk', false, null, 'bowtie'],
        ['odd', 'desk', false, null, 'headphones'],
      ],
    );
  });
});

describe('Working hours', () => {
  it('defaults to Monday to Friday, 9:00 to 17:00', () => {
    assert.deepEqual(parseHours(undefined), { days: [1, 2, 3, 4, 5], start: 540, end: 1020 });
  });

  it('reads days and times, sorting and de-duplicating days', () => {
    assert.deepEqual(parseHours({ days: [6, 1, 1, 0], start: '07:30', end: '19:45' }), { days: [0, 1, 6], start: 450, end: 1185 });
    assert.deepEqual(parseHours({ start: '00:00', end: '24:00' }).end, 1440);
  });

  it('ignores impossible times and an end before the start', () => {
    assert.deepEqual(parseHours({ start: '09:75', end: '25:00' }), { days: [1, 2, 3, 4, 5], start: 540, end: 1020 });
    assert.deepEqual(parseHours({ start: '18:00', end: '08:00' }), { days: [1, 2, 3, 4, 5], start: 540, end: 1020 });
    assert.deepEqual(parseHours({ days: [7, -1, 2.5, 'Mon'] }).days, []);
  });
});

describe('Office layout (office.json)', () => {
  it('reads { version, items } or a bare list, rounding positions', () => {
    const { items, problems } = parseLayout({ version: 1, items: [{ id: 'desk-1', type: 'desk', x: 168.4, y: 92, owner: ' pa ' }] });
    assert.deepEqual(problems, []);
    assert.deepEqual(items, [{ id: 'desk-1', type: 'desk', x: 168, y: 92, owner: 'pa' }]);
    assert.deepEqual(parseLayout([{ type: 'plant', x: 1, y: 2 }]).items, [{ id: 'plant-1', type: 'plant', x: 1, y: 2 }]);
  });

  it('leaves out furniture with no type or off the floor, and says why', () => {
    const { items, problems } = parseLayout([{ type: 'desk', x: 700, y: 10 }, { x: 5, y: 5 }, { type: 'sofa', x: 10, y: 10 }]);
    assert.deepEqual(items, [{ id: 'sofa-3', type: 'sofa', x: 10, y: 10 }]);
    assert.equal(problems.length, 2);
    assert.match(problems[0], /off the office floor/);
    assert.match(problems[1], /no type/);
  });

  it('makes ids unique and caps the number of items', () => {
    const many = Array.from({ length: MAX_LAYOUT_ITEMS + 5 }, () => ({ id: 'same', type: 'plant', x: 10, y: 10 }));
    const { items, problems } = parseLayout(many);
    assert.equal(items?.length, MAX_LAYOUT_ITEMS);
    assert.equal(new Set(items?.map((i) => i.id)).size, MAX_LAYOUT_ITEMS);
    assert.match(problems[0], /more than 400/);
  });

  it('returns null for something that is not a layout', () => {
    assert.equal(parseLayout('nope').items, null);
    assert.equal(parseLayout({ items: 'nope' }).items, null);
  });

  it('round-trips through serializeLayout', () => {
    const items = [{ id: 'a', type: 'desk', x: 1, y: 2 }];
    assert.deepEqual(parseLayout(JSON.parse(serializeLayout(items))).items, items);
  });
});

describe('TaskQueue: your in-tray', () => {
  it('a new result is unread until marked read, and the read time is saved', () => {
    const q = new TaskQueue();
    const t = q.create({ assignee: 'barnaby', title: 'Check the measures' }, T0);
    assert.equal(t.resultReadAt, null);
    q.start(t.id, T0);
    q.finish(t.id, 'done', { result: 'All fine.' }, T1);
    assert.equal(q.get(t.id)?.resultReadAt, null);
    assert.equal(q.markRead(t.id, T1)?.resultReadAt, T1);
    assert.equal(q.markRead(t.id, T2)?.resultReadAt, T1, 'the first read time is kept');
    const parsed = TaskQueue.parse(JSON.parse(JSON.stringify(q.toJSON())), T2).queue;
    assert.equal(parsed.get(t.id)?.resultReadAt, T1, 'resultReadAt survives tasks.json');
    assert.equal(q.markRead('T-9999', T2), undefined);
  });
});
