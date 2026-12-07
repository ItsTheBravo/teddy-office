// @ts-check
// Scenes for the HD-2D look test (scripts/preview/look-test.js): drawn with the real media/*.js art in a plain page.
'use strict';

(function (root) {
  const T = /** @type {any} */ (root.Teddy);
  const art = T.art;

  const LOOKS = [
    { name: 'Pito', fur: '#E6A65E', accessory: 'headset' },
    { name: 'Barnaby', fur: '#B98657', accessory: 'glasses' },
    { name: 'Beatrix', fur: '#EDCFA6', accessory: 'bow' },
    { name: 'Mortimer', fur: '#8C5E3C', accessory: 'bowtie' },
    { name: 'Beartholemew', fur: '#C2B6A9', accessory: 'mortarboard' },
    { name: 'Bearistotle', fur: '#7E6A5A', accessory: 'scarf' },
    { name: 'Ursula', fur: '#A88B73', accessory: 'monocle', sash: '#7FAEDF' },
    { name: 'Bearyoncé', fur: '#D9B28B', accessory: 'quill', sash: '#F2A3BA' },
    { name: 'Furlock', fur: '#9C7556', accessory: 'clipboard', sash: '#9ED9BD' },
    { name: 'Sun Tzoo', fur: '#C9A27E', accessory: 'chess', sash: '#FFD84D' },
    { name: 'Ruth', fur: '#B07B4F', accessory: 'wig', sash: '#C8B6EC' },
  ];

  /** @param {number} w @param {number} h */
  function page(w, h) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    document.body.appendChild(canvas);
    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#1d1a24';
    ctx.fillRect(0, 0, w, h);
    return ctx;
  }

  /** A sprite anchored at (x, y) on the page, S screen pixels per office pixel. */
  function put(ctx, sp, x, y, S) {
    if (!sp || !sp.canvas) return;
    ctx.drawImage(sp.canvas, Math.round(x + sp.ox * S), Math.round(y + sp.oy * S), Math.round(sp.w * S), Math.round(sp.h * S));
  }

  function label(ctx, text, x, y, size = 15, colour = '#EDE6F2', align = 'left') {
    ctx.fillStyle = colour;
    ctx.font = `${size}px Segoe UI, sans-serif`;
    ctx.textAlign = /** @type {CanvasTextAlign} */ (align);
    ctx.fillText(text, x, y);
  }

  /** A soft ground under a row of bears, so they don't float on the dark page. */
  function ground(ctx, x, y, w, h) {
    ctx.fillStyle = '#EED0A4';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#DFB98C';
    for (let yy = y; yy < y + h; yy += 24) ctx.fillRect(x, yy, w, 3);
  }

  /** The bear sheet: today's bears against the new ones, then one bear's poses and views. */
  function bears(w, h) {
    const ctx = page(w, h);
    const S = 6;
    label(ctx, 'Teddy Office look test: the bears (6 screen pixels per office pixel)', 24, 34, 20, '#FFFFFF');
    // Today.
    label(ctx, 'Today', 24, 78, 17, '#FFD84D');
    ground(ctx, 0, 250, w, 60);
    art.setDetail(true);
    art.setDensity(1);
    LOOKS.forEach((look, i) => {
      put(ctx, art.bearSprite(look, 'stand', 'open', null), 90 + i * 138, 270, S);
    });
    // Proposed.
    label(ctx, 'Proposed: twice the pixels, shading in five tones, faces, selective outlines', 24, 360, 17, '#FFD84D');
    ground(ctx, 0, 532, w, 60);
    art.setDensity(2);
    LOOKS.forEach((look, i) => {
      put(ctx, art.bearSprite(look, 'stand', 'open', null), 90 + i * 138, 552, S);
      label(ctx, look.name, 90 + i * 138, 618, 13, '#CFC6DA', 'center');
    });
    // Poses and views.
    label(ctx, 'One bear: walking front (4 frames), back, side left and right (4 frames), sitting, waving, carrying, picked up, faces', 24, 668, 17, '#FFD84D');
    ground(ctx, 0, 842, w, 60);
    ground(ctx, 0, 1102, w, 60);
    const b = LOOKS[1];
    const row1 = [
      ['walk1', 'open'], ['walk2', 'open'], ['walk3', 'open'], ['walk4', 'open'], ['back', 'open'], ['backWalk1', 'open'], ['backWalk3', 'open'],
      ['side', 'open', 'left'], ['sideWalk1', 'open', 'left'], ['sideWalk2', 'open', 'left'], ['sideWalk3', 'open', 'left'],
    ];
    row1.forEach(([pose, eyes, facing], i) => put(ctx, art.bearSprite(b, pose, eyes, null, facing), 90 + i * 138, 862, S));
    const row2 = [
      ['sideWalk1', 'open', 'right', null, LOOKS[5]], ['sideWalk3', 'open', 'right', null, LOOKS[4]], ['sit', 'open', null, null, LOOKS[0]], ['wave2', 'happy', null, null, LOOKS[2]],
      ['hold', 'open', null, 'mail', LOOKS[0]], ['stand', 'open', null, 'mug', LOOKS[3]], ['lift1', 'happy', null, null, LOOKS[5]], ['stand', 'blink', null, null, LOOKS[6]],
      ['stand', 'closed', null, null, LOOKS[8]], ['stand', 'dizzy', null, null, LOOKS[9]], ['stand', 'open', null, 'book', LOOKS[10]],
    ];
    row2.forEach(([pose, eyes, facing, held, look], i) => put(ctx, art.bearSprite(look, pose, eyes, held, facing), 90 + i * 138, 1122, S));
  }

  T.lookTest = (scene, w, h) => {
    if (scene === 'bears') bears(w, h);
    else if (scene === 'room') room(w, h);
    else if (scene === 'close') close(w, h);
    else if (scene === 'furniture') furniture(w, h);
    else page(w, h);
  };

  // ---- the furniture sheet ------------------------------------------------------------------------------

  const FLOOR = '#E4DACB';
  const INFO = { occupied: {}, screensOn: { 'look-desk': true }, inTray: 3 };

  /** The kitchen run, laid out as in the office: cupboards over the counter, the coffee machine, kettle, sink and fruit. */
  function kitchen(D, fine) {
    D.upperCabinets(4, 3, 90);
    D.counter(4, 28, 100);
    if (fine) {
      fine.fruitBowl(93, 26);
      fine.coffeeMachineBody(12, 28);
    } else {
      D.oell(93, 26, 4, 2, art.P.white);
      D.oell(91, 24, 1.6, 1.6, art.P.red);
      D.oell(95, 24, 1.6, 1.6, art.P.yellow);
    }
    D.coffeeMachine(12, 28, false);
    D.kettle(46, 28);
    D.sink(70, 28);
  }

  /** A doorway through a wall onto bannerm planks, and a partition wall running down from it. */
  function doorwayAndWalls(D) {
    D.doorway(8, 0, 32, D.woodFloor);
    D.vWall(46, 0, 44);
  }

  /** The way out at the bottom of the mailroom, with the doormat inside it (drawStatic draws the strip inline today). */
  function wayOut(D, fine) {
    const P = art.P;
    if (fine) fine.frontWall(0, 16, 64, 16, 16, 32, '#EFE6D6');
    else {
      D.rect(0, 16, 64, 16, P.cap);
      D.rect(0, 16, 64, 1, P.capDark);
      D.rect(16, 16, 32, 16, '#EFE6D6');
      D.rect(14, 16, 2, 16, P.oakDark);
      D.rect(48, 16, 2, 16, P.oakDark);
    }
  }

  /**
   * Every fixture and piece of furniture: its name, size in office pixels, how much wall stands behind it, and either
   * draw(D, fine) for the fixtures drawn into the static layer (fine: fine.js at the HD-2D density, else null) or the
   * world.js types drawn from their parts, sprites as in the office, with the anchor at the given point.
   */
  const PIECES = [
    { name: 'Picture', w: 36, h: 30, wall: 30, draw: (D) => D.picture(6, 7, 24, 20) },
    { name: 'Clock', w: 22, h: 22, wall: 22, draw: (D, fine) => (fine && fine.clockFace(11, 11), D.clock(11, 11, 10, 10)) },
    { name: 'Banner', w: 74, h: 46, wall: 46, draw: (D) => D.banner(5, 3, 64, 38) },
    { name: 'Pigeonholes', w: 70, h: 26, wall: 26, draw: (D) => D.pigeonholes(4, 4, 6, 2) },
    { name: 'Chalkboard', w: 36, h: 24, wall: 24, draw: (D) => D.chalkboard(4, 3, 28, 17) },
    { name: 'Kitchen: cupboards, counter, coffee machine, kettle, sink, fruit', w: 108, h: 54, wall: 30, draw: kitchen },
    { name: 'Coffee machine, brewing', w: 20, h: 20, wall: 10, draw: (D, fine) => (fine && fine.coffeeMachineBody(4, 17), D.coffeeMachine(4, 17, true)) },
    { name: 'Fridge', w: 30, h: 52, wall: 22, draw: (D) => D.fridge(4, 4, 22, 44) },
    { name: 'Big screen', w: 132, h: 66, wall: 42, draw: (D) => D.bigScreen(4, 4, 124, 34) },
    { name: 'Filing cabinets', w: 44, h: 48, wall: 30, draw: (D) => (D.filingCabinet(4, 3), D.filingCabinet(24, 3)) },
    { name: 'Printer on a cabinet', w: 36, h: 42, wall: 24, draw: (D) => (D.cabinet(4, 17, 28, 22), D.printer(5, 6)) },
    { name: 'Doorway and partition wall', w: 56, h: 44, wall: 32, draw: doorwayAndWalls },
    { name: 'The way out, the doormat', w: 64, h: 32, draw: wayOut, parts: [['doormat', 18, 2]] },
    { name: 'Your desk (in-tray full)', w: 84, h: 44, parts: [['bossDesk', 4, 23]] },
    { name: 'A desk, for comparison', w: 52, h: 44, parts: [['desk', 3, 23]] },
    { name: 'Visitor chair', w: 22, h: 24, parts: [['visitorChair', 11, 2]] },
    { name: 'Trophy cabinet', w: 40, h: 34, parts: [['trophyCabinet', 3, 14]] },
    { name: 'Sideboard', w: 76, h: 26, parts: [['sideboard', 3, 11]] },
    { name: 'Coat stand', w: 20, h: 40, parts: [['coatStand', 9, 36]] },
    { name: 'Armchair', w: 34, h: 30, parts: [['armchair', 17, 2]] },
    { name: 'Sofa', w: 92, h: 36, parts: [['sofa', 4, 2]] },
    { name: 'Coffee table', w: 46, h: 18, parts: [['coffeeTable', 3, 2]] },
    { name: 'Bean bag', w: 26, h: 20, parts: [['beanBag', 13, 9]] },
    { name: 'Globe', w: 22, h: 26, parts: [['globe', 11, 23]] },
    { name: 'Ideas board', w: 32, h: 32, parts: [['easel', 3, 2]] },
    { name: 'Floor lamp', w: 18, h: 36, parts: [['floorLamp', 9, 33]] },
    { name: 'Plant, big plant', w: 36, h: 28, parts: [['plant', 9, 24], ['bigPlant', 27, 25]] },
    { name: 'Plant sway: one position today, four with HD-2D', w: 76, h: 26, sway: true },
    { name: 'Parcels', w: 20, h: 22, parts: [['parcels', 3, 2]] },
    { name: 'Sorting table', w: 64, h: 32, parts: [['sortingTable', 3, 12]] },
    { name: 'Post box', w: 26, h: 42, parts: [['postBox', 13, 38]] },
    { name: 'Water cooler', w: 18, h: 32, parts: [['waterCooler', 9, 29]] },
    { name: 'Council table and chairs', w: 100, h: 72, parts: [['councilTable', 50, 49]] },
    { name: 'Meeting table and stools', w: 100, h: 62, parts: [['meetingTable', 50, 26]] },
    { name: 'Bistro table', w: 44, h: 26, parts: [['bistro', 22, 10]] },
    { name: 'Bar stools', w: 58, h: 18, parts: [['barStools', 6, 5]] },
    { name: 'Round rugs', w: 136, h: 40, parts: [['roundRugButter', 40, 20], ['roundRugPink', 106, 20]] },
  ];

  /** Draws a world.js type's parts with the anchor at (ax, ay): flat ones directly, the rest as cached sprites. */
  function drawType(ctx, type, ax, ay, info) {
    const t = T.world.TYPES[type];
    const parts = t.parts({ id: `look-${type}`, type, x: ax, y: ay }, info).slice();
    parts.sort((a, b) => (a.sortDy || 0) - (b.sortDy || 0));
    for (const part of parts) {
      if (t.flat) {
        const prev = art.useContext(ctx);
        part.draw(ax, ay);
        art.useContext(prev);
      } else {
        art.blit(ctx, art.sprite(`look|${type}|${part.key}`, part.draw), ax, ay);
      }
    }
  }

  /** One piece on its own canvas at the current density: the floor, any wall behind it, then the piece. */
  function pieceCanvas(piece) {
    const k = art.density;
    const c = document.createElement('canvas');
    c.width = piece.w * k;
    c.height = piece.h * k;
    const ctx = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
    ctx.imageSmoothingEnabled = false;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.fillStyle = FLOOR;
    ctx.fillRect(0, 0, piece.w, piece.h);
    const prev = art.useContext(ctx);
    if (piece.wall) art.draw.wallFace(0, 0, piece.w, piece.wall);
    if (piece.draw) piece.draw(art.draw, k === 2 ? T.fine : null);
    art.useContext(prev);
    for (const [type, ax, ay] of piece.parts || []) drawType(ctx, type, ax, ay, INFO);
    if (piece.sway) {
      // The plant's sway positions over one cycle, left to right.
      /** @type {Map<string, any>} */
      const frames = new Map();
      for (let t = 0; t < 3; t += 0.125) {
        const [part] = T.world.TYPES.plant.parts({ id: 'sway', type: 'plant', x: 0, y: 0 }, { hd: k === 2, still: false, t });
        if (!frames.has(part.key)) frames.set(part.key, part);
      }
      [...frames.entries()].sort().forEach(([key, part], i) => art.blit(ctx, art.sprite(`look|sway|${key}`, part.draw), 10 + i * 18, 23));
    }
    return c;
  }

  /** Every piece, today (HD off: the original pixel art) beside the HD-2D version, in both palettes. */
  function furniture(w, h) {
    const ctx = page(w, h);
    const S = 3;
    label(ctx, 'Teddy Office look test: the furniture and fixtures, 3 screen pixels per office pixel. Each pair: today (HD off) on the left, HD-2D on the right', 24, 34, 20, '#FFFFFF');
    let y = 56;
    for (const palette of ['pastel', 'rich']) {
      art.setPalette(palette);
      label(ctx, palette === 'pastel' ? 'The pastel palette' : 'The richer palette', 24, y + 20, 18, '#FFD84D');
      y += 34;
      let x = 24;
      let rowH = 0;
      for (const piece of PIECES) {
        art.setDetail(false);
        art.setDensity(1);
        const today = pieceCanvas(piece);
        art.setDetail(true);
        art.setDensity(2);
        const hd = pieceCanvas(piece);
        const pw = piece.w * S;
        const ph = piece.h * S;
        if (x + pw * 2 + 6 > w - 24) {
          x = 24;
          y += rowH + 16;
          rowH = 0;
        }
        label(ctx, piece.name, x, y + 13, 13, '#CFC6DA');
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(today, x, y + 20, pw, ph);
        ctx.drawImage(hd, x + pw + 6, y + 20, pw, ph);
        x += pw * 2 + 6 + 30;
        rowH = Math.max(rowH, ph + 20);
      }
      y += rowH + 30;
    }
    art.setPalette('pastel');
    art.setDensity(1);
    art.setDetail(true);
  }

  // ---- the room ------------------------------------------------------------------------------------

  const VW = 220;
  const VH = 136;
  const LAMP = { x: 206, y: 50 };
  const WINDOW = { x: 36, y: 34 };

  /**
   * A corner of the office (the desks, a corkboard, a bookshelf, a rug, a lamp) with five bears, drawn into a new canvas
   * at the current density. lit: cast shadows and rim light from the lamp and window (the HD-2D tricks).
   * @param {{ lit?: boolean, evening?: boolean }} o
   */
  function vignette(o) {
    const k = art.density;
    const c = document.createElement('canvas');
    c.width = VW * k;
    c.height = VH * k;
    const ctx = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
    ctx.imageSmoothingEnabled = false;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    const D = art.draw;
    const P = art.P;
    const prev = art.useContext(ctx);
    D.woodFloor(0, 48, VW, VH - 48);
    D.wallFace(0, 0, VW, 48);
    D.windowW(16, 9, 40, 28, false, null);
    D.corkboard(92, 7, 62, 32, 7);
    D.bookshelf(168, 5, 46, 40);
    D.rug(36, 96, 148, 34, P.butter, P.yellowDark);
    art.occlusion(0, 48, VW, 7, 'down');
    art.useContext(prev);

    const L = (x, y, look, pose, eyes, held, facing) => ({ x, y, look, pose, eyes, held, facing });
    const bears = [
      L(190, 58, LOOKS[5], 'back', 'open', null, null),
      L(46, 66, LOOKS[1], 'sit', 'open', null, null),
      L(100, 120, LOOKS[0], 'sideWalk1', 'open', 'mail', 'right'),
      L(170, 124, LOOKS[2], 'wave2', 'happy', null, null),
      L(140, 92, LOOKS[3], 'stand', 'open', 'mug', null),
    ];
    /** @type {{ y: number, run: () => void }[]} */
    const list = [];
    const part = (y, draw) => list.push({ y, run: () => { const p = art.useContext(ctx); draw(); art.useContext(p); } });
    part(40, () => D.chairBack(46, 40, '#ADD0F3'));
    part(79, () => {
      D.desk(18, 60, 46);
      D.monitorBack(20, 62, true);
      D.nameplate(41, 72);
    });
    part(42, () => D.emptyChair(140, 42, '#F2A3BA'));
    part(79, () => {
      D.desk(112, 60, 46);
      D.monitorBack(114, 62, false);
      D.nameplate(135, 72);
    });
    part(76, () => D.floorLamp(206, 76));
    part(104, () => D.plantPot(8, 104, 1.1));
    for (const b of bears) {
      const sp = art.bearSprite(b.look, b.pose, b.eyes, b.held, b.facing);
      const standing = b.pose !== 'sit';
      list.push({
        y: b.y,
        run: () => {
          if (standing) {
            const p = art.useContext(ctx);
            D.softShadow(b.x, b.y + 1, 6.5, 2.2, 0.95);
            art.useContext(p);
          }
          if (o.lit && standing) {
            const dl = Math.hypot(b.x - LAMP.x, b.y - LAMP.y - 26);
            art.castShadow(ctx, sp, b.x, b.y, LAMP.x, LAMP.y + 26, Math.max(0, 1 - dl / (o.evening ? 190 : 120)));
            if (!o.evening) art.castShadow(ctx, sp, b.x, b.y, WINDOW.x, WINDOW.y + 14, Math.max(0, 0.8 - Math.hypot(b.x - WINDOW.x, b.y - WINDOW.y) / 160));
          }
          art.blit(ctx, sp, b.x, b.y);
          if (o.lit) {
            const dl = Math.hypot(b.x - LAMP.x, b.y - LAMP.y);
            art.rimLight(ctx, sp, b.x, b.y, LAMP.x, LAMP.y, o.evening ? 'rgb(255,186,110)' : 'rgb(255,214,160)', Math.max(0, 1 - dl / (o.evening ? 170 : 120)) * (o.evening ? 1 : 0.7));
            if (!o.evening) art.rimLight(ctx, sp, b.x, b.y, WINDOW.x, WINDOW.y, 'rgb(255,246,220)', Math.max(0, 0.7 - Math.hypot(b.x - WINDOW.x, b.y - WINDOW.y) / 150));
          }
        },
      });
    }
    list.sort((a, b) => a.y - b.y);
    for (const e of list) e.run();
    if (o.lit) light(ctx, o.evening);
    return c;
  }

  /** A stand-in for the office's HD light pass: ambient tint, pools of light, window shafts and a vignette. */
  function light(ctx, evening) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = evening ? 'rgb(188,170,196)' : 'rgb(238,232,244)';
    ctx.fillRect(0, 0, VW, VH);
    ctx.globalCompositeOperation = 'screen';
    const pool = (x, y, r, colour, a) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(${colour},${a})`);
      g.addColorStop(0.5, `rgba(${colour},${a * 0.4})`);
      g.addColorStop(1, `rgba(${colour},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    };
    pool(LAMP.x, LAMP.y - 2, evening ? 95 : 60, '255,180,100', evening ? 0.55 : 0.28);
    pool(27, 52, 30, '170,210,255', evening ? 0.35 : 0.18);
    if (!evening) {
      // Sunlight through the window: a slanting shaft across the floor.
      const g = ctx.createLinearGradient(0, 40, 0, 130);
      g.addColorStop(0, 'rgba(255,244,214,0.42)');
      g.addColorStop(1, 'rgba(255,244,214,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(16, 37);
      ctx.lineTo(56, 37);
      ctx.lineTo(96, 132);
      ctx.lineTo(44, 132);
      ctx.closePath();
      ctx.fill();
    } else {
      pool(36, 22, 26, '120,150,255', 0.3);
    }
    ctx.globalCompositeOperation = 'multiply';
    const v = ctx.createRadialGradient(VW / 2, VH / 2, VH * 0.45, VW / 2, VH / 2, VW * 0.72);
    v.addColorStop(0, 'rgba(255,255,255,1)');
    v.addColorStop(1, evening ? 'rgba(150,130,170,1)' : 'rgba(205,195,215,1)');
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, VW, VH);
    ctx.restore();
  }

  /** Draws a vignette canvas on the page at S screen pixels per office pixel. */
  function show(ctx, c, x, y, S) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(c, x, y, VW * S, VH * S);
  }

  function room(w, h) {
    const ctx = page(w, h);
    const S = 4;
    art.setDetail(true);
    label(ctx, 'Teddy Office look test: a corner of the office (4 screen pixels per office pixel)', 24, 34, 20, '#FFFFFF');
    art.setPalette('pastel');
    art.setDensity(1);
    label(ctx, 'Today', 24, 70, 17, '#FFD84D');
    show(ctx, vignette({}), 24, 80, S);
    art.setDensity(2);
    label(ctx, 'Proposed: twice the detail, the same layout', 936, 70, 17, '#FFD84D');
    show(ctx, vignette({}), 936, 80, S);
    label(ctx, 'Proposed, lit: shadows cast from the lamp and window, rim light, light pools and shafts', 24, 664, 17, '#FFD84D');
    show(ctx, vignette({ lit: true }), 24, 674, S);
    art.setPalette('rich');
    label(ctx, 'Proposed, lit, with the richer palette (Dragon Quest style)', 936, 664, 17, '#FFD84D');
    show(ctx, vignette({ lit: true }), 936, 674, S);
    art.setPalette('pastel');
  }

  /** Close-ups at 8 screen pixels per office pixel: today against proposed, then the richer palette. */
  function close(w, h) {
    const ctx = page(w, h);
    const S = 8;
    const crop = (c, sx, sy, sw, sh, x, y) => {
      ctx.imageSmoothingEnabled = false;
      const k = c.width / VW;
      ctx.drawImage(c, sx * k, sy * k, sw * k, sh * k, x, y, sw * S, sh * S);
    };
    art.setDetail(true);
    label(ctx, 'Close-up (8 screen pixels per office pixel): what a zoomed-in camera would show', 24, 34, 20, '#FFFFFF');
    art.setPalette('pastel');
    art.setDensity(1);
    const today = vignette({});
    art.setDensity(2);
    const lit = vignette({ lit: true });
    art.setPalette('rich');
    const rich = vignette({ lit: true, evening: true });
    art.setPalette('pastel');
    label(ctx, 'Today', 24, 70, 17, '#FFD84D');
    crop(today, 10, 34, 100, 52, 24, 80);
    label(ctx, 'Proposed, lit', 850, 70, 17, '#FFD84D');
    crop(lit, 10, 34, 100, 52, 850, 80);
    label(ctx, 'Proposed, lit (the rug and the lamp)', 24, 520, 17, '#FFD84D');
    crop(lit, 96, 84, 100, 52, 24, 530);
    label(ctx, 'Richer palette, evening: the lamp takes over', 850, 520, 17, '#FFD84D');
    crop(rich, 96, 84, 100, 52, 850, 530);
  }
})(typeof window !== 'undefined' ? window : globalThis);
