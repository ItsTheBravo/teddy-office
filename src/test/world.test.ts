// The pixel office's floor plan (media/world.js), the bears' little lives (media/life.js) and the HD-2D look's palette
// (media/art.js), loaded as the webview loads them, with a fixed clock and a seeded random number generator so every
// run is the same.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import * as vm from 'node:vm';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const MEDIA = path.resolve(__dirname, '..', '..', 'media');

function loadTeddy(): Any {
  const sandbox: Any = { console };
  vm.createContext(sandbox);
  for (const file of ['art.js', 'world.js', 'life.js']) {
    vm.runInContext(fs.readFileSync(path.join(MEDIA, file), 'utf8'), sandbox, { filename: file });
  }
  return sandbox.Teddy;
}

const Teddy = loadTeddy();
const W = Teddy.world;

function seeded(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** Thursday 5 November 2026 at the given local time. */
const at = (h: number, m = 0) => new Date(2026, 10, 5, h, m, 0);

function view(id: string, name: string, home: string, extra: Record<string, unknown> = {}): Any {
  return {
    id,
    name,
    role: '',
    model: '',
    fur: '#B98657',
    accessory: 'none',
    home,
    nightShift: false,
    sash: null,
    status: 'idle',
    statusText: '',
    currentTask: null,
    queued: 0,
    tokensToday: 0,
    run: null,
    held: false,
    ...extra,
  };
}

const ROSTER = [
  view('pito', 'Pito', 'pa', { nightShift: true, accessory: 'headset' }),
  view('barnaby', 'Barnaby', 'desk'),
  view('beatrix', 'Beatrix', 'desk'),
  view('mortimer', 'Mortimer', 'desk'),
  view('beartholemew', 'Beartholemew', 'research', { nightShift: true, accessory: 'mortarboard' }),
  view('ursula-doubtfire', 'Ursula Doubtfire', 'council'),
  view('bearyonce', 'Bearyoncé', 'council'),
  view('furlock-holmes', 'Furlock Holmes', 'council'),
  view('sun-tzoo', 'Sun Tzoo', 'council'),
  view('ruth-bear-ginsburg', 'Ruth Bear Ginsburg', 'council', { accessory: 'wig' }),
];

function office(opts: { clock: () => Date; bears?: Any[]; seed?: number; onLayoutChanged?: (l: Any[]) => void }): Any {
  const o = new Teddy.life.Office({ rand: seeded(opts.seed ?? 42), clock: opts.clock, onLayoutChanged: opts.onLayoutChanged });
  o.setBears(opts.bears ?? ROSTER);
  return o;
}

function run(o: Any, seconds: number, each?: () => void): void {
  for (let t = 0; t < seconds * 10; t++) {
    o.update(0.1);
    each?.();
  }
}

const near = (a: { x: number; y: number }, b: { x: number; y: number }, d: number) => Math.hypot(a.x - b.x, a.y - b.y) <= d;
/** Objects made inside the sandbox have its own Object.prototype; copy them into this realm before deepEqual. */
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

describe('Office world: floor plan', () => {
  const layout = W.defaultLayout();
  const grid = W.buildGrid(layout);
  const spots = W.spotsFor(layout);
  const door = spots.find((s: Any) => s.kind === 'door');

  it('every spot in the default office can be reached from the front door', () => {
    assert.ok(door, 'there is a door');
    for (const s of spots) {
      assert.ok(!W.wallAt(s.x, s.y), `${s.name} is not inside a wall`);
      const p = W.findPath(grid, door, s);
      assert.ok(p, `a path to ${s.name}`);
      assert.deepEqual(plain(p[p.length - 1]), { x: s.x, y: s.y });
    }
  });

  it('no walk between spots goes through a wall', () => {
    const rand = seeded(7);
    for (let i = 0; i < 150; i++) {
      const a = spots[Math.floor(rand() * spots.length)];
      const b = spots[Math.floor(rand() * spots.length)];
      let from = { x: a.x, y: a.y };
      for (const p of W.findPath(grid, a, b)) {
        const steps = Math.max(1, Math.ceil(Math.hypot(p.x - from.x, p.y - from.y)));
        for (let k = 0; k <= steps; k++) {
          const x = from.x + ((p.x - from.x) * k) / steps;
          const y = from.y + ((p.y - from.y) * k) / steps;
          assert.ok(!W.wallAt(x, y), `${a.name} -> ${b.name} crosses a wall at ${x.toFixed(1)},${y.toFixed(1)}`);
        }
        from = p;
      }
    }
  });

  it('gives every bear its home: the PA desk, three desks, the armchair and the council table', () => {
    const { homes, added } = W.assignHomes(layout, ROSTER);
    assert.equal(added, false);
    assert.equal(homes.get('pito').name, 'seat:desk-pa');
    assert.deepEqual(['barnaby', 'beatrix', 'mortimer'].map((id) => homes.get(id).name), ['seat:desk-1', 'seat:desk-2', 'seat:desk-3']);
    assert.equal(homes.get('beartholemew').kind, 'read');
    assert.equal(homes.get('ruth-bear-ginsburg').name, 'council:1', 'the adjudicator takes the middle seat');
    const council = ROSTER.filter((b) => b.home === 'council').map((b) => homes.get(b.id).name);
    assert.equal(new Set(council).size, 5, 'five different council seats');
  });

  it('adds a desk at a spare slot for each extra desk bear', () => {
    const extra = [...ROSTER, view('clementine', 'Clementine', 'desk'), view('dougal', 'Dougal', 'desk')];
    const { homes, layout: next, added } = W.assignHomes(layout, extra);
    assert.equal(added, true);
    for (const id of ['clementine', 'dougal']) {
      const desk = next.find((i: Any) => i.id === `desk-${id}`);
      assert.ok(desk, `a desk for ${id}`);
      assert.equal(homes.get(id).name, `seat:desk-${id}`);
      assert.ok(W.canPlace(next.filter((i: Any) => i !== desk), desk), `${id}'s desk fits`);
    }
  });

  it('only lets furniture go where it fits', () => {
    const desk1 = layout.find((i: Any) => i.id === 'desk-1');
    assert.equal(W.canPlace(layout, { id: 'p', type: 'plant', x: desk1.x + 20, y: desk1.y + 10 }), false, 'not on a desk');
    assert.equal(W.canPlace(layout, { id: 'p', type: 'plant', x: 147, y: 100 }), false, 'not in a wall');
    assert.equal(W.canPlace(layout, { id: 'p', type: 'plant', x: 2, y: 100 }), false, 'not off the edge');
    assert.equal(W.canPlace(layout, { id: 'p', type: 'unknown', x: 300, y: 300 }), false, 'not an unknown type');
    assert.equal(W.canPlace(layout, { id: 'r', type: 'rugButter', x: desk1.x, y: desk1.y }), true, 'rugs go under things');
    const free = [...Array(40).keys()].some((i) => W.canPlace(layout, { id: 'p', type: 'plant', x: 300 + i * 4, y: 300 }));
    assert.ok(free, 'a plant fits somewhere in the meeting room');
  });

  it('random wandering points are always on the open floor', () => {
    const rand = seeded(11);
    for (let i = 0; i < 2000; i++) {
      const room = W.ROOMS[i % W.ROOMS.length];
      const p = W.randomPoint(grid, room, rand);
      if (p) assert.ok(W.walkable(grid, p.x, p.y), `${room.name}: ${p.x},${p.y} is not walkable`);
    }
  });

  it('knows office hours', () => {
    const hours = { days: [1, 2, 3, 4, 5], start: 540, end: 1020 };
    assert.equal(W.isOpen(at(10), hours), true);
    assert.equal(W.isOpen(at(8, 59), hours), false);
    assert.equal(W.isOpen(at(17), hours), false);
    assert.equal(W.isOpen(new Date(2026, 10, 7, 11, 0), hours), false, 'Saturday');
  });
});

describe('Bear life', () => {
  it('on a working day every bear gets about, and nobody walks through furniture or walls', () => {
    const o = office({ clock: () => at(10) });
    const start = new Map([...o.bears.values()].map((b: Any) => [b.id, { x: b.x, y: b.y }]));
    const moved = new Set<string>();
    let offFloor = 0;
    const said = new Set<string>();
    run(o, 300, () => {
      for (const b of o.bears.values()) {
        if (!b.present || b.lifted) continue;
        if (!b.seat && b.y < 360 && !W.walkable(o.grid, b.x, b.y)) offFloor++;
        if (!near(b, start.get(b.id)!, 20)) moved.add(b.id);
        if (b.bubble) said.add(b.bubble.text);
      }
    });
    assert.equal(moved.size, ROSTER.length, 'all ten moved');
    assert.equal(offFloor, 0);
    assert.ok(said.size >= 5, `bears chat: ${[...said].join(' | ')}`);
  });

  it('after hours only the night shift stays', () => {
    let now = at(10);
    const o = office({ clock: () => now });
    run(o, 60);
    now = at(20);
    run(o, 240);
    const present = [...o.bears.values()].filter((b: Any) => b.present).map((b: Any) => b.id);
    assert.deepEqual(present.sort(), ['beartholemew', 'pito']);
  });

  it('a bear given work at night comes in, sits at its desk and types', () => {
    const o = office({ clock: () => at(22) });
    run(o, 30);
    assert.equal(o.bears.get('barnaby').present, false);
    o.setBears(ROSTER.map((b) => (b.id === 'barnaby' ? { ...b, status: 'working', statusText: 'Reading Sales.tmdl' } : b)));
    o.event({ kind: 'taskStarted', bearId: 'barnaby' });
    run(o, 40);
    const d = o.drawables().find((x: Any) => x.id === 'barnaby');
    assert.ok(d, 'Barnaby is in');
    assert.equal(d.pose, 'sit');
    assert.equal(d.typing, true);
    assert.deepEqual(plain(o.deskStates()), { occupied: { 'desk-1': true }, screensOn: { 'desk-1': true } });
  });

  it('a finished task for you is carried to your in-tray; a handoff is walked over', () => {
    const o = office({ clock: () => at(11) });
    run(o, 20);
    const barnaby = o.bears.get('barnaby');
    const tray = o.spot('inTray');
    let reached = false;
    o.event({ kind: 'taskEnded', bearId: 'barnaby', outcome: 'done', createdBy: 'you' });
    run(o, 40, () => (reached ||= near(barnaby, tray, 16)));
    assert.ok(reached, 'Barnaby reached the in-tray');

    const pito = o.bears.get('pito');
    const beatrix = o.bears.get('beatrix');
    let met = false;
    o.event({ kind: 'handoff', bearId: 'pito', otherId: 'beatrix' });
    run(o, 40, () => (met ||= near(pito, o.drawPos(beatrix), 30)));
    assert.ok(met, 'Pito walked over to Beatrix');
  });

  it('a bear dropped on a spot goes and does that; dropped on a bear, they chat', () => {
    const pair = [view('barnaby', 'Barnaby', 'desk'), view('beatrix', 'Beatrix', 'desk')];
    const o = office({ clock: () => at(11), bears: pair });
    run(o, 5);
    const coffee = o.spot('coffee');
    assert.ok(o.pick('barnaby'));
    o.moveLifted('barnaby', coffee.x, coffee.y - 22);
    assert.deepEqual(o.dropTarget('barnaby', coffee.x, coffee.y - 22).kind, 'spot');
    o.drop('barnaby', coffee.x, coffee.y - 22);
    const barnaby = o.bears.get('barnaby');
    let brewed = false;
    run(o, 30, () => (brewed ||= near(barnaby, coffee, 6)));
    assert.ok(brewed, 'Barnaby went for a coffee');

    const beatrix = o.bears.get('beatrix');
    const p = o.drawPos(beatrix);
    assert.ok(o.pick('barnaby'));
    assert.equal(o.dropTarget('barnaby', p.x, p.y - 30).kind, 'bear');
    o.drop('barnaby', p.x, p.y - 30);
    assert.ok(barnaby.chat && beatrix.chat === barnaby.chat, 'they are chatting');
    assert.equal(o.dropTarget('barnaby', 330, 120).kind, 'floor');
  });

  it('moving furniture only disturbs bears that were using it', () => {
    const o = office({ clock: () => at(10) });
    run(o, 5);
    const sit = (bear: Any, spot: Any) => {
      o.abort(bear);
      bear.seat = null;
      o.place(bear, spot);
      bear.plan = [{ do: 'wait', secs: 999 }];
      bear.planKind = 'idle';
    };
    const homeNames = new Set([...o.homes.values()].map((s: Any) => s.name));
    const visitorSeat = o.spots.find((s: Any) => s.seat && !homeNames.has(s.name) && s.kind !== 'read');
    assert.ok(visitorSeat, 'a seat that is nobody’s home');
    const visitor = o.bears.get('barnaby');
    const reader = o.bears.get('beartholemew');
    sit(visitor, visitorSeat);
    sit(reader, o.homes.get('beartholemew'));
    run(o, 1);
    const visitorSeatAt = plain(visitor.seat);

    o.setLayout(o.layout.map((i: Any) => (i.type === 'plant' ? { ...i, x: i.x + 4 } : i)));
    assert.deepEqual(plain(visitor.seat), visitorSeatAt, 'a bear visiting another seat stays there when a plant moves');
    assert.ok(reader.seat, 'the reader stays in the armchair');

    o.setLayout(o.layout.map((i: Any) => (i.type === 'armchair' ? { ...i, x: i.x - 6 } : i)));
    assert.equal(reader.seat, null, 'the reader stands up when the armchair moves');
    assert.ok(W.walkable(o.grid, reader.x, reader.y), 'and stands on the floor');
    assert.deepEqual(plain(visitor.seat), visitorSeatAt);
  });

  it('extra desk bears get a desk, and the new layout is handed back to be saved', () => {
    const saved: Any[][] = [];
    const o = office({ clock: () => at(10), bears: [...ROSTER, view('clementine', 'Clementine', 'desk')], onLayoutChanged: (l) => saved.push(l) });
    assert.equal(saved.length, 1);
    assert.ok(saved[0].some((i: Any) => i.id === 'desk-clementine'));
    assert.equal(o.homes.get('clementine').name, 'seat:desk-clementine');
  });

  it("remembers how the bears were feeling", () => {
    const o = office({ clock: () => at(10) });
    o.bears.get('barnaby').needs.energy = 12;
    const copy = office({ clock: () => at(10) });
    copy.restore(JSON.parse(JSON.stringify(o.serialize())));
    assert.equal(copy.bears.get('barnaby').needs.energy, 12);
    assert.match(copy.mood('barnaby'), /nap/);
  });
});

describe('The HD-2D look', () => {
  it('the rich palette swaps every pastel colour, including ones written into the layout, and back', () => {
    const art = Teddy.art;
    const pastel = plain(art.P);
    try {
      art.setPalette('rich');
      assert.equal(art.palette, 'rich');
      assert.notEqual(art.P.wood1, pastel.wood1);
      assert.equal(art.pc('#F2A3BA'), art.P.pinkMid, "a chair's pink from the layout");
      assert.equal(art.pc('#f2a3ba'), art.P.pinkMid, 'in either case');
      assert.equal(art.pc('#D4F1FF'), '#D4F1FF', 'a colour outside the palette is kept');
      assert.equal(art.pc(art.P.pinkMid), art.P.pinkMid, 'a colour already swapped is kept');
      assert.equal(art.shade('#F2A3BA', -0.2), art.shade(art.P.pinkMid, -0.2), 'shades follow the palette');
    } finally {
      art.setPalette('pastel');
    }
    assert.deepEqual(plain(art.P), pastel, 'back to the pastels exactly');
    assert.equal(art.pc('#F2A3BA'), '#F2A3BA');
    art.setPalette('nonsense');
    assert.equal(art.palette, 'pastel', 'an unknown palette is the pastels');
  });

  it('plants sway with the HD-2D look, each in its own time, and keep still without it', () => {
    const plant = { id: 'p1', type: 'plant', x: 300, y: 300 };
    const other = { id: 'p2', type: 'plant', x: 376, y: 190 };
    const key = (item: Any, info: Any) => W.TYPES[item.type].parts(item, info)[0].key;
    const keys = new Set<string>();
    for (let t = 0; t < 3; t += 0.1) keys.add(key(plant, { hd: true, still: false, t }));
    assert.deepEqual([...keys].sort(), ['plant|0', 'plant|1', 'plant|2', 'plant|3'], 'four positions over three seconds');
    assert.equal(key(plant, { hd: false, t: 1 }), 'plant', 'HD off');
    assert.equal(key(plant, { hd: true, still: true, t: 1 }), 'plant', 'reduced motion');
    assert.equal(key(plant, { occupied: {}, screensOn: {}, inTray: 0 }), 'plant', 'the catalogue');
    assert.ok([...Array(30).keys()].some((i) => key(plant, { hd: true, t: i * 0.1 }) !== key(other, { hd: true, t: i * 0.1 })), 'two plants are not in step');
    assert.match(key({ ...plant, type: 'bigPlant' }, { hd: true, t: 0.5 }), /^bigPlant\|[0-3]$/);
  });

  it('a bear walking sideways turns to show its side, through four frames; the plain look keeps the original walk', () => {
    const o = office({ clock: () => at(10), bears: [view('barnaby', 'Barnaby', 'desk')] });
    run(o, 5);
    const bear = o.bears.get('barnaby');
    const from = o.spots.find((s: Any) => s.name === 'window-desks');
    const to = o.spots.find((s: Any) => s.name === 'window-desks-2');
    o.abort(bear);
    bear.seat = null;
    o.place(bear, from);
    o.runPlan(bear, 'idle', [{ do: 'goto', to }]);
    const side = new Set<string>();
    let walked = 0;
    run(o, 20, () => {
      const d = o.drawables().find((x: Any) => x.id === 'barnaby');
      if (!d || !d.walking) return;
      walked++;
      assert.match(d.plainPose, /^(walk|backWalk)[12]$/, 'the plain look: the original two frames, front or back');
      if (d.facing) {
        assert.match(d.pose, /^sideWalk[1-4]$/);
        side.add(`${d.facing}:${d.pose}`);
      } else assert.match(d.pose, /^(walk|backWalk)[1-4]$/);
    });
    assert.ok(walked > 10, 'Barnaby walked');
    assert.ok([...side].some((s) => s.startsWith('right:')), `faces right walking right: ${[...side].join(', ')}`);
    assert.ok(new Set([...side].map((s) => s.split(':')[1])).size >= 3, 'through the side frames');
  });
});
