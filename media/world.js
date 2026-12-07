// @ts-check
// Teddy Office world: rooms, walls, furniture types, the default layout, spots where bears sit or stand,
// the walk grid and A* pathfinding. No DOM: unit tests load this file in Node (src/test/world.test.ts).
'use strict';

(function (root) {
  const T = /** @type {any} */ ((root.Teddy = root.Teddy || {}));
  const W = 640;
  const H = 384;
  const CELL = 8;
  const COLS = W / CELL;
  const ROWS = H / CELL;

  const art = () => T.art;
  const d = () => T.art.draw;
  const C = () => T.art.P;

  const ROOMS = [
    { id: 'boss', name: 'Your office', x: 8, y: 52, w: 132, h: 136 },
    { id: 'desks', name: 'Desks', x: 152, y: 52, w: 228, h: 136 },
    { id: 'research', name: 'Research corner', x: 382, y: 52, w: 84, h: 136 },
    { id: 'council', name: 'Council room', x: 478, y: 52, w: 152, h: 136 },
    { id: 'mail', name: 'Mailroom', x: 8, y: 226, w: 188, h: 138 },
    { id: 'meeting', name: 'Meeting room', x: 208, y: 226, w: 194, h: 138 },
    { id: 'kitchen', name: 'Kitchen & lounge', x: 414, y: 226, w: 216, h: 138 },
  ];

  /** Fixtures drawn in the static layer that bears must walk round: [x, y, w, h]. */
  const FIXTURE_BLOCKS = [
    [84, 196, 38, 42],
    [130, 203, 28, 35],
    [262, 204, 124, 52],
    [461, 216, 102, 30],
    [568, 202, 22, 46],
  ];

  /** Places with something to do, independent of the movable furniture. */
  const STATIC_SPOTS = [
    { name: 'coffee', x: 476, y: 256, face: 'back', kind: 'coffee' },
    { name: 'kettle', x: 508, y: 256, face: 'back', kind: 'coffee' },
    { name: 'fridge', x: 579, y: 258, face: 'back', kind: 'snack' },
    { name: 'bookshelf', x: 428, y: 58, face: 'back', kind: 'read' },
    { name: 'corkboard', x: 261, y: 70, face: 'back', kind: 'corkboard' },
    { name: 'window-boss', x: 53, y: 58, face: 'back', kind: 'window' },
    { name: 'window-desks', x: 186, y: 58, face: 'back', kind: 'window' },
    { name: 'window-desks-2', x: 332, y: 58, face: 'back', kind: 'window' },
    { name: 'window-council', x: 607, y: 58, face: 'back', kind: 'window' },
    { name: 'printer', x: 122, y: 248, face: 'back', kind: 'printer' },
    { name: 'pigeonholes', x: 44, y: 236, face: 'back', kind: 'post' },
    { name: 'bigScreen', x: 324, y: 266, face: 'back', kind: 'screen' },
    { name: 'door', x: 144, y: 358, face: 'front', kind: 'door' },
  ];
  const OUTSIDE = { x: 144, y: 380 };

  const CHAIR_COLOURS = ['#ADD0F3', '#F2A3BA', '#9ED9BD', '#FFD84D', '#C8B6EC', '#FFD6BA'];

  function hash(text) {
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
    return Math.abs(h);
  }

  /** Where a bear stands to water a plant: beside it, on whichever side isn't a wall. */
  function plantSpot(item, gap) {
    const candidates = [
      [item.x + gap, item.y - 2],
      [item.x - gap, item.y - 2],
      [item.x, item.y - 22],
      [item.x + gap, item.y - 12],
      [item.x - gap, item.y - 12],
    ];
    const clear = (x, y) => !wallAt(x, y) && !wallAt(x - 4, y) && !wallAt(x + 4, y) && !FIXTURE_BLOCKS.some((f) => inRect(x, y, f));
    const [x, y] = candidates.find(([cx, cy]) => clear(cx, cy)) || candidates[0];
    return { name: `plant:${item.id}`, x, y, face: 'front', kind: 'plant' };
  }

  // ---- furniture types ------------------------------------------------------------------------------
  // parts(item, ctx): [{ key, draw(ax, ay), sortDy }] drawn with the anchor at (item.x, item.y).
  // spots(item): [{ name, x, y, face, kind, seat?: {x, y} }]: x/y is where the bear stands (walkable);
  //   seat is where it's drawn once sat down.  block: [dx, dy, w, h] rects relative to the anchor.

  /** fine.js's detailed pieces while the office is drawn at the HD-2D density, else null (the original art). */
  const fine = () => (T.art && T.art.density === 2 && T.fine) || null;

  /**
   * Plants sway a little with the HD-2D look: four leaf positions (in office pixels, for plantPot) visited back and
   * forth over three seconds, each plant in its own phase so they don't move in step. Each position is its own cached
   * sprite.
   */
  const SWAY = [-0.75, -0.25, 0.25, 0.75];
  const SWAY_STEPS = [0, 1, 2, 3, 3, 2, 1, 0];
  const SWAY_SECONDS = 3;

  /** The sway position to draw a plant at now, or -1 for none: HD off, reduced motion, or no clock (the catalogue). */
  function swayFrame(item, info) {
    if (!info || !info.hd || info.still || typeof info.t !== 'number') return -1;
    const phase = (Math.abs(Math.round(item.x) * 7 + Math.round(item.y) * 13) % 89) / 89;
    const step = Math.floor((info.t / SWAY_SECONDS + phase) * SWAY_STEPS.length);
    return SWAY_STEPS[((step % SWAY_STEPS.length) + SWAY_STEPS.length) % SWAY_STEPS.length];
  }

  /** A plant's part: still (the original key and drawing) or at its sway position. */
  function plantPart(type, item, info, s) {
    const f = swayFrame(item, info);
    if (f < 0) return { key: type, draw: (x, y) => d().plantPot(x, y, s), sortDy: 0 };
    return { key: `${type}|${f}`, draw: (x, y) => d().plantPot(x, y, s, SWAY[f]), sortDy: 0 };
  }

  const TYPES = {
    desk: {
      label: 'Desk',
      catalogue: true,
      block: [[0, 0, 46, 19]],
      bounds: [0, -20, 46, 40],
      parts: (item, ctx) => {
        const chair = CHAIR_COLOURS[hash(item.id) % CHAIR_COLOURS.length];
        const occupied = !!ctx.occupied[item.id];
        const on = !!ctx.screensOn[item.id];
        return [
          {
            key: `chair|${chair}|${occupied}`,
            draw: (x, y) => (occupied ? d().chairBack(x + 28, y - 20, chair) : d().emptyChair(x + 28, y - 18, chair)),
            // Behind the bear's standing spot (y - 6) and its seat (y + 6), so the bear is always in front of the chair.
            sortDy: -8,
          },
          {
            key: `desk|${on}`,
            draw: (x, y) => {
              d().desk(x, y, 46);
              d().monitorBack(x + 2, y + 2, on);
              d().nameplate(x + 23, y + 12);
            },
            sortDy: 19,
          },
        ];
      },
      spots: (item) => [{ name: `seat:${item.id}`, x: item.x + 28, y: item.y - 6, face: 'front', kind: 'desk', seat: { x: item.x + 28, y: item.y + 6 } }],
      nameplate: (item) => ({ x: item.x + 23, y: item.y + 15 }),
    },
    bossDesk: {
      label: 'Your desk',
      block: [[0, 0, 76, 19]],
      bounds: [0, -20, 76, 40],
      parts: (item, ctx) => {
        const tray = Math.min(3, ctx.inTray || 0);
        return [
          { key: 'bossChair', draw: (x, y) => d().emptyChair(x + 38, y - 20, '#ADD0F3'), sortDy: -8 },
          {
            key: `bossDesk|${tray}`,
            draw: (x, y) => {
              d().desk(x, y, 76);
              d().monitorBack(x + 56, y + 2, false);
              const f = fine();
              if (f) f.inTray(x + 6, y - 2, tray);
              else {
                d().box(x + 6, y - 2, 16, 6, C().oakLight, C().oakDark);
                for (let i = 0; i < tray; i++) d().box(x + 8 + i, y - 5 - i * 2, 12, 5, C().white, C().greyDark);
              }
              d().mug(x + 46, y - 3, C().pinkMid);
              d().nameplate(x + 38, y + 12);
            },
            sortDy: 19,
          },
        ];
      },
      spots: (item) => [
        { name: 'inTray', x: item.x + 14, y: item.y + 30, face: 'back', kind: 'inTray' },
        { name: 'boss', x: item.x + 40, y: item.y + 30, face: 'back', kind: 'boss' },
      ],
      nameplate: (item) => ({ x: item.x + 38, y: item.y + 15 }),
      fixed: true,
    },
    visitorChair: {
      label: 'Visitor chair',
      catalogue: true,
      block: [[-8, 0, 16, 18]],
      bounds: [-9, 0, 18, 20],
      parts: () => [{ key: 'visitorChair', draw: (x, y) => d().chairFromBehind(x, y, '#FFD6BA'), sortDy: 18 }],
    },
    trophyCabinet: {
      label: 'Trophy cabinet',
      catalogue: true,
      block: [[0, 0, 34, 18]],
      bounds: [0, -12, 34, 30],
      parts: () => [
        {
          key: 'trophyCabinet',
          draw: (x, y) => {
            d().cabinet(x, y, 34, 18);
            d().trophy(x + 9, y);
            d().trophy(x + 25, y);
          },
          sortDy: 18,
        },
      ],
    },
    sideboard: {
      label: 'Sideboard',
      catalogue: true,
      block: [[0, 0, 70, 12]],
      bounds: [0, -8, 70, 20],
      parts: () => [
        {
          key: 'sideboard',
          draw: (x, y) => {
            d().cabinet(x, y, 70, 12);
            const f = fine();
            if (f) {
              f.vase(x + 9, y + 1);
              f.standingBooks(x + 46, y + 1, [[C().blue, 7], [C().yellow, 6], [C().pinkMid, 7]]);
              return;
            }
            d().rect(x + 7, y - 5, 4, 6, C().white);
            d().oell(x + 9, y - 7, 2.5, 2, C().pinkMid);
            d().rect(x + 46, y - 6, 3, 7, C().blue);
            d().rect(x + 49, y - 5, 3, 6, C().yellow);
            d().rect(x + 52, y - 6, 3, 7, C().pinkMid);
          },
          sortDy: 12,
        },
      ],
    },
    coatStand: {
      label: 'Coat stand',
      catalogue: true,
      block: [[-4, -4, 8, 4]],
      bounds: [-7, -33, 15, 35],
      parts: () => [{ key: 'coatStand', draw: (x, y) => d().coatStand(x, y), sortDy: 0 }],
    },
    plant: {
      label: 'Plant',
      catalogue: true,
      block: [[-5, -5, 10, 5]],
      bounds: [-7, -19, 14, 21],
      parts: (item, info) => [plantPart('plant', item, info, 1)],
      spots: (item) => [plantSpot(item, 12)],
    },
    bigPlant: {
      label: 'Big plant',
      catalogue: true,
      block: [[-6, -6, 12, 6]],
      bounds: [-8, -22, 16, 24],
      parts: (item, info) => [plantPart('bigPlant', item, info, 1.2)],
      spots: (item) => [plantSpot(item, 13)],
    },
    armchair: {
      label: 'Armchair',
      catalogue: true,
      block: [[-15, 0, 30, 26]],
      bounds: [-15, 0, 30, 26],
      parts: () => [
        { key: 'armchairBack', draw: (x, y) => d().armchair(x, y, '#9ED9BD'), sortDy: 23 },
        { key: 'armchairFront', draw: (x, y) => d().armchairFront(x, y, '#9ED9BD'), sortDy: 26 },
      ],
      spots: (item) => [{ name: `armchair:${item.id}`, x: item.x, y: item.y + 34, face: 'front', kind: 'read', seat: { x: item.x, y: item.y + 24 } }],
    },
    sofa: {
      label: 'Sofa',
      catalogue: true,
      block: [[0, 0, 84, 30]],
      bounds: [-1, 0, 86, 30],
      parts: () => [
        { key: 'sofaBack', draw: (x, y) => d().sofaBack(x, y, 84, '#F2A3BA'), sortDy: 24 },
        { key: 'sofaFront', draw: (x, y) => d().sofaFront(x, y, 84, '#F2A3BA'), sortDy: 27 },
      ],
      spots: (item) =>
        [21, 42, 63].map((dx, i) => ({
          name: `sofa:${item.id}:${i}`,
          x: item.x + dx,
          y: item.y + 36,
          face: 'front',
          kind: 'nap',
          seat: { x: item.x + dx, y: item.y + 25 },
        })),
    },
    beanBag: {
      label: 'Bean bag',
      catalogue: true,
      block: [[-9, -7, 18, 14]],
      bounds: [-10, -8, 20, 17],
      parts: () => [{ key: 'beanBag', draw: (x, y) => d().beanBag(x, y, '#FFD84D'), sortDy: 1 }],
      spots: (item) => [{ name: `beanbag:${item.id}`, x: item.x, y: item.y + 14, face: 'front', kind: 'nap', seat: { x: item.x, y: item.y + 3 } }],
    },
    coffeeTable: {
      label: 'Coffee table',
      catalogue: true,
      block: [[0, 0, 40, 12]],
      bounds: [0, 0, 40, 12],
      parts: () => [
        {
          key: 'coffeeTable',
          draw: (x, y) => {
            const f = fine();
            if (f) f.coffeeTable(x, y, 40, 12);
            else {
              d().shadow(x + 20, y + 13, 20, 2);
              d().rbox(x, y, 40, 12, C().oakLight, C().oakDark);
            }
            d().mug(x + 8, y + 2);
            d().mug(x + 26, y + 2, C().yellow);
          },
          sortDy: 12,
        },
      ],
    },
    floorLamp: {
      label: 'Floor lamp',
      catalogue: true,
      block: [[-4, -3, 8, 3]],
      bounds: [-7, -31, 14, 33],
      parts: () => [{ key: 'floorLamp', draw: (x, y) => d().floorLamp(x, y), sortDy: 0 }],
      light: (item) => ({ x: item.x, y: item.y - 26, r: 46 }),
    },
    globe: {
      label: 'Globe',
      catalogue: true,
      block: [[-5, -3, 10, 3]],
      bounds: [-9, -21, 17, 23],
      parts: () => [{ key: 'globe', draw: (x, y) => d().globe(x, y), sortDy: 0 }],
    },
    easel: {
      label: 'Ideas board',
      catalogue: true,
      block: [[0, 14, 26, 13]],
      bounds: [0, 0, 26, 28],
      parts: () => [{ key: 'easel', draw: (x, y) => d().easel(x, y, 26, 18), sortDy: 27 }],
      spots: (item) => [{ name: `easel:${item.id}`, x: item.x + 13, y: item.y + 34, face: 'back', kind: 'think' }],
    },
    parcels: {
      label: 'Parcels',
      catalogue: true,
      block: [[0, 0, 14, 18]],
      bounds: [0, 0, 14, 18],
      parts: () => [
        {
          key: 'parcels',
          draw: (x, y) => {
            d().parcel(x, y + 8, 14, 10);
            d().parcel(x + 2, y, 10, 8);
          },
          sortDy: 18,
        },
      ],
    },
    sortingTable: {
      label: 'Sorting table',
      catalogue: true,
      block: [[0, 0, 58, 18]],
      bounds: [0, -10, 58, 28],
      parts: () => [
        {
          key: 'sortingTable',
          draw: (x, y) => {
            d().sortingTable(x, y, 58);
            d().envelope(x + 6, y - 4);
            d().envelope(x + 16, y - 6, C().butter);
            d().envelope(x + 28, y - 4, C().pink);
            d().parcel(x + 40, y - 10, 12, 10);
          },
          sortDy: 18,
        },
      ],
      spots: (item) => [{ name: `sort:${item.id}`, x: item.x + 29, y: item.y + 26, face: 'back', kind: 'post' }],
    },
    waterCooler: {
      label: 'Water cooler',
      catalogue: true,
      block: [[-5, -4, 10, 4]],
      bounds: [-6, -26, 12, 28],
      parts: () => [{ key: 'waterCooler', draw: (x, y) => d().waterCooler(x, y), sortDy: 0 }],
      spots: (item) => [
        { name: `cooler:${item.id}:a`, x: item.x + 12, y: item.y - 2, face: 'front', kind: 'chat' },
        { name: `cooler:${item.id}:b`, x: item.x + 26, y: item.y - 2, face: 'front', kind: 'chat' },
      ],
    },
    postBox: {
      label: 'Post box',
      fixed: true,
      block: [[-9, -6, 18, 6]],
      bounds: [-10, -36, 20, 38],
      parts: () => [{ key: 'postBox', draw: (x, y) => d().postBox(x, y), sortDy: 0 }],
      spots: (item) => [{ name: 'post', x: item.x - 22, y: item.y + 2, face: 'front', kind: 'post' }],
    },
    councilTable: {
      label: 'Council table',
      fixed: true,
      block: [[-47, -16, 94, 35]],
      bounds: [-47, -46, 94, 66],
      parts: () => [
        {
          key: 'councilChairs',
          draw: (x, y) => {
            d().chairBack(x - 33, y - 38, '#C8B6EC');
            d().chairBack(x + 33, y - 38, '#C8B6EC');
            d().chairBack(x, y - 44, '#FFD84D');
          },
          sortDy: -24,
        },
        {
          key: 'councilTable',
          draw: (x, y) => {
            d().ovalTable(x, y, 46, 15);
            d().papers(x - 25, y - 6);
            d().papers(x + 19, y - 4);
            const f = fine();
            if (f) {
              f.soundBlock(x - 4, y - 3);
              f.glass(x - 15, y - 10);
              f.glass(x + 11, y - 10);
              return;
            }
            d().rbox(x - 4, y - 3, 9, 4, C().oakDark);
            d().rect(x - 15, y - 10, 3, 4, '#D4F1FF');
            d().rect(x + 11, y - 10, 3, 4, '#D4F1FF');
          },
          sortDy: 8,
        },
      ],
      spots: (item) => [
        { name: 'council:0', x: item.x - 33, y: item.y - 24, face: 'front', kind: 'council', seat: { x: item.x - 33, y: item.y - 14 } },
        { name: 'council:1', x: item.x, y: item.y - 26, face: 'front', kind: 'council', seat: { x: item.x, y: item.y - 16 } },
        { name: 'council:2', x: item.x + 33, y: item.y - 24, face: 'front', kind: 'council', seat: { x: item.x + 33, y: item.y - 14 } },
        { name: 'council:3', x: item.x - 57, y: item.y + 14, face: 'front', kind: 'council' },
        { name: 'council:4', x: item.x + 57, y: item.y + 14, face: 'front', kind: 'council' },
      ],
    },
    meetingTable: {
      label: 'Meeting table',
      fixed: true,
      block: [[-35, -14, 70, 31]],
      bounds: [-45, -24, 90, 56],
      parts: () => {
        const stool = (dx, dy, c, sortDy) => ({ key: `stool|${c}`, draw: (x, y) => d().stool(x + dx, y + dy, c), sortDy, offset: [dx, dy] });
        return [
          stool(-21, -20, '#F2A3BA', -19),
          stool(21, -20, '#ADD0F3', -19),
          stool(-43, 0, '#FFD84D', 1),
          stool(43, 0, '#9ED9BD', 1),
          {
            key: 'meetingTable',
            draw: (x, y) => {
              d().ovalTable(x, y, 34, 13);
              const f = fine();
              if (f) f.folder(x - 9, y - 7, 18, 10, C().red);
              else d().rbox(x - 9, y - 7, 18, 10, C().red, C().redDark);
            },
            sortDy: 10,
          },
          stool(-17, 24, '#C8B6EC', 25),
          stool(17, 24, '#FFD6BA', 25),
        ];
      },
      spots: (item) => [
        { name: 'standup:0', x: item.x - 54, y: item.y + 6, face: 'front', kind: 'standup' },
        { name: 'standup:1', x: item.x + 54, y: item.y + 6, face: 'front', kind: 'standup' },
        { name: 'standup:2', x: item.x - 30, y: item.y - 20, face: 'front', kind: 'standup' },
        { name: 'standup:3', x: item.x + 30, y: item.y - 20, face: 'front', kind: 'standup' },
        { name: 'standup:4', x: item.x - 30, y: item.y + 36, face: 'back', kind: 'standup' },
        { name: 'standup:5', x: item.x + 30, y: item.y + 36, face: 'back', kind: 'standup' },
      ],
    },
    bistro: {
      label: 'Bistro table',
      catalogue: true,
      block: [[-11, -6, 22, 12]],
      bounds: [-20, -8, 40, 22],
      parts: () => [
        { key: 'stool|#F2A3BA', draw: (x, y) => d().stool(x - 15, y + 6, '#F2A3BA'), sortDy: 7 },
        { key: 'stool|#ADD0F3', draw: (x, y) => d().stool(x + 15, y + 6, '#ADD0F3'), sortDy: 7 },
        {
          key: 'bistroTable',
          draw: (x, y) => {
            d().ovalTable(x, y, 10, 5, C().white);
            const f = fine();
            if (f) {
              f.cup(x - 3.5, y - 2.5, C().red);
              f.cup(x + 2.5, y - 2, C().yellow);
              return;
            }
            d().oell(x - 3, y - 3, 2, 1.6, C().red);
            d().oell(x + 2, y - 3, 2, 1.6, C().yellow);
          },
          sortDy: 8,
        },
      ],
      spots: (item) => [
        { name: `bistro:${item.id}:a`, x: item.x - 22, y: item.y + 14, face: 'front', kind: 'chat' },
        { name: `bistro:${item.id}:b`, x: item.x + 22, y: item.y + 14, face: 'front', kind: 'chat' },
      ],
    },
    barStools: {
      label: 'Bar stools',
      catalogue: true,
      block: [],
      bounds: [-5, -3, 54, 12],
      parts: () => [
        {
          key: 'barStools',
          draw: (x, y) => {
            d().stool(x, y, '#F2A3BA');
            d().stool(x + 22, y, '#ADD0F3');
            d().stool(x + 44, y, '#FFD84D');
          },
          sortDy: 2,
        },
      ],
      spots: (item) => [
        { name: `bar:${item.id}:a`, x: item.x + 11, y: item.y + 12, face: 'back', kind: 'chat' },
        { name: `bar:${item.id}:b`, x: item.x + 33, y: item.y + 12, face: 'back', kind: 'chat' },
      ],
    },
    rugButter: { label: 'Rug', catalogue: true, flat: true, block: [], bounds: [0, 0, 112, 70], parts: () => [{ key: 'rugButter', draw: (x, y) => d().rug(x, y, 112, 70, '#FFF2C4', '#E7B52B') }] },
    rugMint: { label: 'Big rug', catalogue: true, flat: true, block: [], bounds: [0, 0, 118, 86], parts: () => [{ key: 'rugMint', draw: (x, y) => d().rug(x, y, 118, 86, '#C9EEDB', '#5DB68C') }] },
    roundRugButter: { label: 'Round rug', catalogue: true, flat: true, block: [], bounds: [-37, -18, 74, 36], parts: () => [{ key: 'roundRugButter', draw: (x, y) => d().roundRug(x, y, 36, 17, '#FFF2C4', '#E7B52B') }] },
    roundRugPeach: { label: 'Large round rug', catalogue: true, flat: true, block: [], bounds: [-71, -31, 142, 62], parts: () => [{ key: 'roundRugPeach', draw: (x, y) => d().roundRug(x, y, 70, 30, '#FFD6BA', '#F0B08A') }] },
    roundRugPink: { label: 'Small round rug', catalogue: true, flat: true, block: [], bounds: [-27, -14, 54, 28], parts: () => [{ key: 'roundRugPink', draw: (x, y) => d().roundRug(x, y, 26, 13, '#FFFFFF', '#F2A3BA') }] },
    doormat: {
      label: 'Doormat',
      flat: true,
      block: [],
      bounds: [0, 0, 28, 12],
      parts: () => [
        {
          key: 'doormat',
          draw: (x, y) => {
            const f = fine();
            if (f) f.doormat(x, y, 28, 12, '#FFD6BA', '#F0B08A');
            else d().rug(x, y, 28, 12, '#FFD6BA', '#F0B08A');
          },
        },
      ],
    },
  };

  function defaultLayout() {
    return [
      { id: 'rug-boss', type: 'rugButter', x: 14, y: 100 },
      { id: 'trophies', type: 'trophyCabinet', x: 96, y: 52 },
      { id: 'coat', type: 'coatStand', x: 20, y: 104 },
      { id: 'boss-desk', type: 'bossDesk', x: 34, y: 110 },
      { id: 'visitor-1', type: 'visitorChair', x: 56, y: 142 },
      { id: 'visitor-2', type: 'visitorChair', x: 88, y: 142 },
      { id: 'plant-boss-1', type: 'bigPlant', x: 16, y: 188 },
      { id: 'plant-boss-2', type: 'plant', x: 130, y: 188 },
      { id: 'sideboard', type: 'sideboard', x: 226, y: 50 },
      { id: 'desk-pa', type: 'desk', x: 156, y: 124, owner: 'pa' },
      { id: 'desk-1', type: 'desk', x: 212, y: 124 },
      { id: 'desk-2', type: 'desk', x: 268, y: 124 },
      { id: 'desk-3', type: 'desk', x: 324, y: 124 },
      { id: 'plant-desks', type: 'plant', x: 376, y: 190 },
      { id: 'rug-research', type: 'roundRugButter', x: 424, y: 132 },
      { id: 'lamp-research', type: 'floorLamp', x: 396, y: 128 },
      { id: 'armchair', type: 'armchair', x: 424, y: 106 },
      { id: 'globe', type: 'globe', x: 458, y: 132 },
      { id: 'easel', type: 'easel', x: 386, y: 152 },
      { id: 'council-table', type: 'councilTable', x: 555, y: 134 },
      { id: 'plant-council-1', type: 'plant', x: 486, y: 188 },
      { id: 'plant-council-2', type: 'plant', x: 624, y: 188 },
      { id: 'parcels', type: 'parcels', x: 144, y: 238 },
      { id: 'sorting', type: 'sortingTable', x: 30, y: 272 },
      { id: 'doormat', type: 'doormat', x: 130, y: 354 },
      { id: 'postbox', type: 'postBox', x: 120, y: 344 },
      { id: 'plant-mail', type: 'plant', x: 186, y: 362 },
      { id: 'rug-meeting', type: 'roundRugPeach', x: 305, y: 304 },
      { id: 'meeting-table', type: 'meetingTable', x: 305, y: 304 },
      { id: 'plant-meeting-1', type: 'plant', x: 216, y: 364 },
      { id: 'plant-meeting-2', type: 'plant', x: 396, y: 364 },
      { id: 'bar-stools', type: 'barStools', x: 484, y: 252 },
      { id: 'rug-bistro', type: 'roundRugPink', x: 453, y: 304 },
      { id: 'bistro', type: 'bistro', x: 453, y: 300 },
      { id: 'cooler', type: 'waterCooler', x: 428, y: 358 },
      { id: 'rug-lounge', type: 'rugMint', x: 512, y: 276 },
      { id: 'lamp-lounge', type: 'floorLamp', x: 522, y: 302 },
      { id: 'sofa', type: 'sofa', x: 532, y: 282 },
      { id: 'coffee-table', type: 'coffeeTable', x: 554, y: 332 },
      { id: 'beanbag', type: 'beanBag', x: 612, y: 344 },
      { id: 'plant-lounge', type: 'bigPlant', x: 624, y: 268 },
    ];
  }

  /** Spare spots for extra desks, used when there are more desk bears than desks. */
  const SPARE_DESK_SLOTS = [
    [212, 160],
    [268, 160],
    [324, 160],
    [156, 160],
    [30, 316],
    [230, 340],
  ];

  // ---- walls and the walk grid ----------------------------------------------------------------------

  function wallAt(x, y) {
    if (x < 6 || x >= 634 || y < 48) return true;
    if (y >= 368) return !(x >= 130 && x < 158);
    if (y >= 192 && y < 224) return !((x >= 160 && x < 192) || (x >= 216 && x < 248) || (x >= 424 && x < 456));
    if (x >= 144 && x < 150 && y < 192) return !(y >= 128 && y < 160);
    if (x >= 470 && x < 476 && y < 192) return !(y >= 136 && y < 168);
    if (x >= 200 && x < 206 && y >= 224) return !(y >= 300 && y < 332);
    if (x >= 406 && x < 412 && y >= 224) return !(y >= 290 && y < 322);
    return false;
  }

  function itemBlocks(item) {
    const type = TYPES[item.type];
    return type ? type.block.map(([dx, dy, w, h]) => [item.x + dx, item.y + dy, w, h]) : [];
  }

  function inRect(x, y, r) {
    return x >= r[0] && x < r[0] + r[2] && y >= r[1] && y < r[1] + r[3];
  }

  /** Walkable cells: Uint8Array of COLS x ROWS, 1 = free. Walls block any cell they touch; furniture blocks cells whose centre it covers. */
  function buildGrid(layout) {
    const grid = new Uint8Array(COLS * ROWS);
    const blocks = [...FIXTURE_BLOCKS];
    for (const item of layout) blocks.push(...itemBlocks(item));
    const samples = [[1, 1], [6, 1], [1, 6], [6, 6], [4, 4], [3, 1], [3, 6], [1, 3], [6, 3]];
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const x0 = c * CELL;
        const y0 = r * CELL;
        const wall = samples.some(([sx, sy]) => wallAt(x0 + sx, y0 + sy));
        grid[r * COLS + c] = wall || blocks.some((b) => inRect(x0 + 4, y0 + 4, b)) ? 0 : 1;
      }
    }
    return grid;
  }

  const cellOf = (x, y) => [Math.max(0, Math.min(COLS - 1, Math.floor(x / CELL))), Math.max(0, Math.min(ROWS - 1, Math.floor(y / CELL)))];
  const free = (grid, c, r) => c >= 0 && r >= 0 && c < COLS && r < ROWS && grid[r * COLS + c] === 1;

  function walkable(grid, x, y) {
    const [c, r] = cellOf(x, y);
    return free(grid, c, r);
  }

  /** Nearest free cell centre to (x, y), searching outward. */
  function nearestFree(grid, x, y) {
    const [c0, r0] = cellOf(x, y);
    if (free(grid, c0, r0)) return { x, y };
    for (let radius = 1; radius < 30; radius++) {
      let best = null;
      let bestD = Infinity;
      for (let dr = -radius; dr <= radius; dr++) {
        for (let dc = -radius; dc <= radius; dc++) {
          if (Math.max(Math.abs(dr), Math.abs(dc)) !== radius) continue;
          const c = c0 + dc;
          const r = r0 + dr;
          if (!free(grid, c, r)) continue;
          const px = c * CELL + 4;
          const py = r * CELL + 4;
          const dist = (px - x) ** 2 + (py - y) ** 2;
          if (dist < bestD) {
            bestD = dist;
            best = { x: px, y: py };
          }
        }
      }
      if (best) return best;
    }
    return { x, y };
  }

  /** A* over the grid with 8 directions and no corner cutting. Returns world points ending at the target, or null. */
  function findPath(grid, from, to) {
    const start = nearestFree(grid, from.x, from.y);
    const goal = nearestFree(grid, to.x, to.y);
    const [sc, sr] = cellOf(start.x, start.y);
    const [gc, gr] = cellOf(goal.x, goal.y);
    const startIdx = sr * COLS + sc;
    const goalIdx = gr * COLS + gc;
    if (startIdx === goalIdx) return [{ x: to.x, y: to.y }];
    const g = new Float32Array(COLS * ROWS).fill(Infinity);
    const came = new Int32Array(COLS * ROWS).fill(-1);
    const closed = new Uint8Array(COLS * ROWS);
    const f = new Float32Array(COLS * ROWS).fill(Infinity);
    const heap = [];
    const push = (i) => {
      heap.push(i);
      let k = heap.length - 1;
      while (k > 0) {
        const p = (k - 1) >> 1;
        if (f[heap[p]] <= f[heap[k]]) break;
        [heap[p], heap[k]] = [heap[k], heap[p]];
        k = p;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let k = 0;
        for (;;) {
          const l = 2 * k + 1;
          const r = l + 1;
          let m = k;
          if (l < heap.length && f[heap[l]] < f[heap[m]]) m = l;
          if (r < heap.length && f[heap[r]] < f[heap[m]]) m = r;
          if (m === k) break;
          [heap[m], heap[k]] = [heap[k], heap[m]];
          k = m;
        }
      }
      return top;
    };
    g[startIdx] = 0;
    const h = (i) => {
      const dc = Math.abs((i % COLS) - gc);
      const dr = Math.abs(Math.floor(i / COLS) - gr);
      return Math.max(dc, dr) + 0.414 * Math.min(dc, dr);
    };
    f[startIdx] = h(startIdx);
    push(startIdx);
    const dirs = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]];
    let guard = 0;
    while (heap.length && guard++ < 40000) {
      const cur = pop();
      if (cur === goalIdx) break;
      if (closed[cur]) continue;
      closed[cur] = 1;
      const cc = cur % COLS;
      const cr = Math.floor(cur / COLS);
      for (const [dc, dr, cost] of dirs) {
        const nc = cc + dc;
        const nr = cr + dr;
        if (!free(grid, nc, nr)) continue;
        if (dc && dr && (!free(grid, cc + dc, cr) || !free(grid, cc, cr + dr))) continue;
        const ni = nr * COLS + nc;
        if (closed[ni]) continue;
        const ng = g[cur] + cost;
        if (ng < g[ni]) {
          g[ni] = ng;
          came[ni] = cur;
          f[ni] = ng + h(ni);
          push(ni);
        }
      }
    }
    if (came[goalIdx] === -1) return null;
    const cells = [];
    for (let i = goalIdx; i !== -1 && i !== startIdx; i = came[i]) cells.push(i);
    cells.reverse();
    const points = cells.map((i) => ({ x: (i % COLS) * CELL + 4, y: Math.floor(i / COLS) * CELL + 4 }));
    points[points.length - 1] = { x: to.x, y: to.y };
    return smooth(grid, start, points);
  }

  /** Drops waypoints that can be skipped with a straight walk. */
  function smooth(grid, start, points) {
    const out = [];
    let from = start;
    let i = 0;
    while (i < points.length) {
      let j = points.length - 1;
      while (j > i && !lineFree(grid, from, points[j])) j--;
      out.push(points[j]);
      from = points[j];
      i = j + 1;
    }
    return out;
  }

  function lineFree(grid, a, b) {
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2);
    for (let s = 1; s < steps; s++) {
      const x = a.x + ((b.x - a.x) * s) / steps;
      const y = a.y + ((b.y - a.y) * s) / steps;
      if (!walkable(grid, x, y) || !walkable(grid, x + 3, y) || !walkable(grid, x - 3, y) || wallAt(x, y)) return false;
    }
    return true;
  }

  // ---- spots and homes --------------------------------------------------------------------------------

  /**
   * @typedef {{ name: string, x: number, y: number, face: string, kind: string, seat?: { x: number, y: number } }} Spot
   */

  /** @returns {Spot[]} */
  function spotsFor(layout) {
    /** @type {Spot[]} */
    const spots = STATIC_SPOTS.map((s) => ({ ...s }));
    for (const item of layout) {
      const type = TYPES[item.type];
      if (type && type.spots) spots.push(...type.spots(item));
    }
    return spots;
  }

  /**
   * Gives every bear a home spot. Desks marked owner "pa" go to the PA; other desks go to their owner, then
   * to desk bears in roster order. Missing desks are added at spare slots (the caller saves the new layout).
   * Returns { homes: Map<bearId, spot>, layout, added: boolean }.
   */
  function assignHomes(layout, bears) {
    let items = layout.map((i) => ({ ...i }));
    let added = false;
    const homes = new Map();
    const spots = () => spotsFor(items);
    const deskSpot = (item) => spots().find((s) => s.name === `seat:${item.id}`);
    const desks = () => items.filter((i) => i.type === 'desk');

    const pa = bears.filter((b) => b.home === 'pa');
    const deskBears = bears.filter((b) => b.home === 'desk');
    const takenDesk = new Set();
    const claim = (bear, item) => {
      takenDesk.add(item.id);
      homes.set(bear.id, deskSpot(item));
    };
    for (const bear of [...pa, ...deskBears]) {
      const owned = desks().find((i) => i.owner === bear.id && !takenDesk.has(i.id));
      if (owned) claim(bear, owned);
    }
    for (const bear of pa) {
      if (homes.has(bear.id)) continue;
      const desk = desks().find((i) => i.owner === 'pa' && !takenDesk.has(i.id)) || desks().find((i) => !i.owner && !takenDesk.has(i.id));
      if (desk) claim(bear, desk);
    }
    for (const bear of deskBears) {
      if (homes.has(bear.id)) continue;
      let desk = desks().find((i) => (!i.owner || !bears.some((b) => b.id === i.owner)) && i.owner !== 'pa' && !takenDesk.has(i.id));
      if (!desk) {
        const grid = buildGrid(items);
        const slot = SPARE_DESK_SLOTS.find(([x, y]) => {
          const probe = { id: 'probe', type: 'desk', x, y };
          return itemBlocks(probe).every((b) => cellsFree(grid, b)) && walkable(grid, x + 28, y - 6);
        });
        if (slot) {
          desk = { id: `desk-${bear.id}`, type: 'desk', x: slot[0], y: slot[1], owner: bear.id };
          items = [...items, desk];
          added = true;
        }
      }
      if (desk) claim(bear, desk);
    }
    const all = spots();
    const armchairs = all.filter((s) => s.kind === 'read' && s.seat);
    const council = all.filter((s) => s.kind === 'council');
    let r = 0;
    for (const bear of bears.filter((b) => b.home === 'research')) {
      homes.set(bear.id, armchairs[r++] || all.find((s) => s.kind === 'think') || all.find((s) => s.name === 'bookshelf'));
    }
    const councilBears = bears.filter((b) => b.home === 'council');
    const adjudicator = councilBears.find((b) => b.accessory === 'wig');
    const order = adjudicator ? [adjudicator, ...councilBears.filter((b) => b !== adjudicator)] : councilBears;
    const seatOrder = [1, 0, 2, 3, 4];
    order.forEach((bear, i) => {
      homes.set(bear.id, council[seatOrder[i]] || council[i % Math.max(1, council.length)] || all.find((s) => s.kind === 'standup'));
    });
    for (const bear of bears) {
      if (!homes.get(bear.id)) homes.set(bear.id, all.find((s) => s.kind === 'standup') || STATIC_SPOTS[0]);
    }
    return { homes, layout: items, added };
  }

  function cellsFree(grid, rect) {
    for (let y = rect[1]; y < rect[1] + rect[3]; y += 4) {
      for (let x = rect[0]; x < rect[0] + rect[2]; x += 4) {
        if (!walkable(grid, x, y)) return false;
      }
    }
    return true;
  }

  /** Can this item stand here? Rugs anywhere on the floor; everything else clear of walls, fixtures and other furniture. */
  function canPlace(layout, item) {
    const type = TYPES[item.type];
    if (!type) return false;
    const [bx, by, bw, bh] = type.bounds;
    if (item.x + bx < 6 || item.y + by < 4 || item.x + bx + bw > 634 || item.y + by + bh > 368) return false;
    if (type.flat) return true;
    const others = [...FIXTURE_BLOCKS];
    for (const other of layout) {
      if (other.id !== item.id) others.push(...itemBlocks(other));
    }
    const overlaps = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
    return itemBlocks(item).every((b) => {
      if (others.some((o) => overlaps(b, o))) return false;
      for (let y = b[1]; y < b[1] + b[3]; y += 2) {
        for (let x = b[0]; x < b[0] + b[2]; x += 2) {
          if (wallAt(x, y)) return false;
        }
      }
      return true;
    });
  }

  function roomAt(x, y) {
    return ROOMS.find((r) => inRect(x, y, [r.x, r.y, r.w, r.h])) || null;
  }

  /** Random walkable point in a room, for wandering. */
  function randomPoint(grid, room, rand) {
    for (let i = 0; i < 30; i++) {
      // Round before checking: rounding afterwards can step across a cell edge into furniture.
      const x = Math.round(room.x + 6 + rand() * (room.w - 12));
      const y = Math.round(room.y + 6 + rand() * (room.h - 12));
      if (walkable(grid, x, y)) return { x, y };
    }
    return null;
  }

  function lightsFor(layout) {
    const lights = [];
    for (const item of layout) {
      const type = TYPES[item.type];
      if (type && type.light) lights.push(type.light(item));
    }
    return lights;
  }

  /** Is the office open at this time? hours: { days: [0..6], start, end } in minutes after midnight. */
  function isOpen(date, hours) {
    const minutes = date.getHours() * 60 + date.getMinutes();
    return hours.days.includes(date.getDay()) && minutes >= hours.start && minutes < hours.end;
  }

  T.world = {
    W,
    H,
    CELL,
    COLS,
    ROWS,
    ROOMS,
    TYPES,
    STATIC_SPOTS,
    OUTSIDE,
    FIXTURE_BLOCKS,
    defaultLayout,
    buildGrid,
    walkable,
    nearestFree,
    findPath,
    spotsFor,
    assignHomes,
    canPlace,
    roomAt,
    randomPoint,
    lightsFor,
    isOpen,
    itemBlocks,
    wallAt,
    art,
  };
})(typeof window !== 'undefined' ? window : globalThis);
