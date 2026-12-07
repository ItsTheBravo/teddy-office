// @ts-check
// Teddy Office's HD-2D look (the HD button in the top bar): the pixel office as a lit diorama. Time-of-day lighting
// on the real clock (dawn, day, golden hour, dusk, night), sunlight falling through the windows with dust drifting in
// it, a soft bloom, a tilt-shift focus, and the diorama itself: a wooden base with a cut-away front edge and a drop
// shadow on a soft bokeh backdrop that follows the VS Code theme.
// Built to be cheap on a busy laptop. The office stays a crisp 640x384 pixel picture; the light, bloom and focus are
// applied to that picture before it is scaled up (one 1:1 'hard-light' pass both darkens and brightens). The light map
// is only redrawn when the time, the lamps or the screens change (its bloom twice a second), the backdrop once per
// size and theme, and only the dust motes are drawn at screen resolution. Never calls Math.random: the bears' lives
// (and the preview's seeded checks) keep their own random numbers.
'use strict';

(function (root) {
  const T = /** @type {any} */ ((root.Teddy = root.Teddy || {}));

  const W = 640;
  const H = 384;
  /** Where the back wall meets the floor (art.js drawStatic). */
  const FLOOR = 48;
  /** Room kept round the office for the diorama, in world pixels (less if that gives whole screen pixels). */
  const MARGIN = { top: 8, bottom: 24, side: 12 };
  /** The base's cut-away front edge, in world pixels. */
  const SLAB = 11;
  /** Bloom is redrawn this often (ms); the focus bands every frame. */
  const BLOOM_EVERY = 500;
  const SAMPLES = 600;

  // ---- small helpers ------------------------------------------------------------------------------

  /** @param {number} v @param {number} lo @param {number} hi */
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  /** @param {number} t */
  const smoothstep = (t) => t * t * (3 - 2 * t);
  /** @param {number[]} c @param {number} [a] */
  const rgba = (c, a = 1) => `rgba(${Math.round(clamp(c[0], 0, 255))},${Math.round(clamp(c[1], 0, 255))},${Math.round(clamp(c[2], 0, 255))},${a})`;
  /**
   * Light ("1 is a colour as drawn") to light-map colour. The map is applied with 'hard-light': 0.5 leaves a pixel as
   * it is, below darkens it (multiply by twice the value), above brightens it (screen).
   * @param {number[]} e @param {number} [k]
   */
  const toMap = (e, k = 1) => e.map((v) => v * 127.5 * k);
  /** @param {number[]} a @param {number[]} b @param {number} t */
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

  /** @param {number} w @param {number} h */
  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  /** @param {HTMLCanvasElement} c */
  function ctxOf(c) {
    return /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  }

  /** @param {number} seed */
  function seeded(seed) {
    let s = seed;
    return () => (s = (s * 16807) % 2147483647) / 2147483647;
  }

  /** @param {string} colour any CSS colour (the stage background can be a color-mix()) @returns {number[]} */
  function parseColour(colour) {
    const c = makeCanvas(1, 1);
    const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d', { willReadFrequently: true }));
    g.fillStyle = '#FFF4E5';
    g.fillStyle = colour;
    g.fillRect(0, 0, 1, 1);
    const d = g.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2]];
  }

  // ---- the day: keyframes on the real clock ------------------------------------------------------------
  // Night runs from 19:00 to 07:00, as the pixel windows have it (skyIsNight in office.js). Light values are "E":
  // 1 shows a colour as drawn, less darkens, more brightens. amb: the office with its lights on (open); dark: with
  // them off (closed); sun: what the sun (or the moon) adds where it falls through a window; beam: how much of that
  // hangs in the air as a shaft; len/slant: how far into the room and which way the light falls; lamp/lampOpen: the
  // floor lamps closed/open; glow: screens; bloomThr/bloomA: what counts as bright and how much it glows; vig:
  // vignette. Sky colours (0-255) are for the windows.

  const NIGHT = {
    amb: [0.9, 0.88, 0.92], dark: [0.43, 0.46, 0.63], sun: [0.07, 0.09, 0.16], beam: 0.55, len: 1.1, slant: 0.15,
    lamp: 0.95, lampOpen: 0.35, glow: 0.7, bloomThr: 0.55, bloomA: 0.6, vig: 0.24,
    skyTop: [18, 24, 54], skyLow: [44, 58, 104], sunCol: [255, 214, 77], hillA: [32, 52, 46], hillB: [40, 64, 54],
    city: [26, 32, 60], stars: 1, lit: 1, sunUp: 0, moonUp: 1, cloud: 0.18, cloudCol: [64, 74, 116],
  };
  const PREDAWN = {
    amb: [0.95, 0.9, 0.9], dark: [0.62, 0.57, 0.65], sun: [0.24, 0.13, 0.12], beam: 0.8, len: 2.6, slant: 1.1,
    lamp: 0.6, lampOpen: 0.3, glow: 0.45, bloomThr: 0.7, bloomA: 0.45, vig: 0.22,
    skyTop: [56, 62, 116], skyLow: [222, 146, 140], sunCol: [255, 170, 120], hillA: [44, 66, 58], hillB: [54, 78, 66],
    city: [50, 52, 88], stars: 0.35, lit: 0.6, sunUp: 0.2, moonUp: 0.3, cloud: 0.45, cloudCol: [214, 150, 156],
  };
  const DAWN = {
    amb: [0.97, 0.935, 0.91], dark: [0.78, 0.72, 0.73], sun: [0.42, 0.27, 0.18], beam: 1, len: 2, slant: 0.9,
    lamp: 0.35, lampOpen: 0.18, glow: 0.3, bloomThr: 0.8, bloomA: 0.34, vig: 0.18,
    skyTop: [128, 170, 222], skyLow: [255, 198, 162], sunCol: [255, 184, 104], hillA: [100, 172, 112], hillB: [134, 198, 142],
    city: [128, 142, 178], stars: 0, lit: 0.1, sunUp: 0.75, moonUp: 0, cloud: 0.85, cloudCol: [255, 226, 214],
  };
  const MORNING = {
    amb: [0.965, 0.955, 0.935], dark: [0.83, 0.81, 0.8], sun: [0.42, 0.36, 0.22], beam: 1, len: 1.4, slant: 0.6,
    lamp: 0.22, lampOpen: 0.12, glow: 0.15, bloomThr: 0.88, bloomA: 0.24, vig: 0.15,
    skyTop: [150, 207, 245], skyLow: [214, 238, 251], sunCol: [255, 216, 77], hillA: [122, 203, 142], hillB: [155, 220, 169],
    city: [168, 190, 214], stars: 0, lit: 0, sunUp: 1, moonUp: 0, cloud: 1, cloudCol: [255, 255, 255],
  };
  const NOON = {
    amb: [0.97, 0.965, 0.95], dark: [0.86, 0.85, 0.84], sun: [0.36, 0.34, 0.26], beam: 0.8, len: 0.75, slant: 0,
    lamp: 0.2, lampOpen: 0.1, glow: 0.12, bloomThr: 0.9, bloomA: 0.22, vig: 0.14,
    skyTop: [146, 204, 245], skyLow: [208, 236, 252], sunCol: [255, 222, 92], hillA: [122, 203, 142], hillB: [155, 220, 169],
    city: [168, 192, 216], stars: 0, lit: 0, sunUp: 1, moonUp: 0, cloud: 1, cloudCol: [255, 255, 255],
  };
  const AFTERNOON = {
    amb: [0.97, 0.945, 0.9], dark: [0.84, 0.78, 0.72], sun: [0.46, 0.36, 0.2], beam: 1, len: 1.5, slant: -0.55,
    lamp: 0.3, lampOpen: 0.12, glow: 0.18, bloomThr: 0.85, bloomA: 0.27, vig: 0.16,
    skyTop: [146, 194, 236], skyLow: [238, 226, 198], sunCol: [255, 206, 90], hillA: [118, 190, 128], hillB: [150, 206, 150],
    city: [170, 176, 198], stars: 0, lit: 0, sunUp: 0.95, moonUp: 0, cloud: 0.95, cloudCol: [255, 246, 232],
  };
  const GOLDEN = {
    amb: [0.98, 0.9, 0.8], dark: [0.86, 0.75, 0.66], sun: [0.55, 0.33, 0.12], beam: 1.2, len: 2.4, slant: -0.95,
    lamp: 0.45, lampOpen: 0.2, glow: 0.3, bloomThr: 0.74, bloomA: 0.4, vig: 0.2,
    skyTop: [120, 146, 204], skyLow: [255, 184, 108], sunCol: [255, 146, 58], hillA: [100, 136, 84], hillB: [136, 156, 94],
    city: [150, 110, 112], stars: 0, lit: 0.2, sunUp: 0.8, moonUp: 0, cloud: 0.9, cloudCol: [255, 200, 150],
  };
  const DUSK = {
    amb: [0.95, 0.88, 0.86], dark: [0.62, 0.55, 0.64], sun: [0.28, 0.13, 0.13], beam: 0.75, len: 3, slant: -1.15,
    lamp: 0.75, lampOpen: 0.3, glow: 0.5, bloomThr: 0.62, bloomA: 0.5, vig: 0.22,
    skyTop: [72, 70, 134], skyLow: [242, 130, 98], sunCol: [255, 110, 70], hillA: [58, 70, 68], hillB: [74, 84, 78],
    city: [60, 50, 82], stars: 0.15, lit: 0.6, sunUp: 0.35, moonUp: 0.2, cloud: 0.7, cloudCol: [222, 132, 142],
  };
  const EVENING = {
    amb: [0.92, 0.89, 0.92], dark: [0.45, 0.47, 0.63], sun: [0.07, 0.09, 0.16], beam: 0.55, len: 1.2, slant: 0.2,
    lamp: 0.9, lampOpen: 0.35, glow: 0.65, bloomThr: 0.57, bloomA: 0.55, vig: 0.24,
    skyTop: [28, 34, 76], skyLow: [78, 62, 114], sunCol: [255, 214, 77], hillA: [34, 54, 48], hillB: [42, 64, 56],
    city: [32, 36, 68], stars: 0.6, lit: 0.9, sunUp: 0, moonUp: 0.8, cloud: 0.3, cloudCol: [82, 82, 132],
  };
  /** @type {[number, any][]} */
  const KEYS = [
    [0, NIGHT],
    [405, NIGHT],
    [435, PREDAWN],
    [480, DAWN],
    [570, MORNING],
    [750, NOON],
    [960, AFTERNOON],
    [1050, GOLDEN],
    [1095, DUSK],
    [1140, EVENING],
    [1215, NIGHT],
    [1440, NIGHT],
  ];

  /** @param {number} m minutes after midnight */
  function phaseName(m) {
    if (m < 420 || m >= 1140) return 'night';
    if (m < 510) return 'dawn';
    if (m < 1005) return 'day';
    if (m < 1095) return 'golden';
    return 'dusk';
  }

  /** The look of the office at a time of day. @param {number} m minutes after midnight */
  function lookAt(m) {
    let i = 0;
    while (i < KEYS.length - 2 && KEYS[i + 1][0] <= m) i++;
    const [m0, a] = KEYS[i];
    const [m1, b] = KEYS[i + 1];
    const t = smoothstep(clamp((m - m0) / (m1 - m0), 0, 1));
    /** @type {any} */
    const out = {};
    for (const key of Object.keys(a)) {
      const va = a[key];
      const vb = b[key];
      out[key] = Array.isArray(va) ? mix(va, vb, t) : va + (vb - va) * t;
    }
    out.minutes = m;
    out.name = phaseName(m);
    const day = clamp((m - 420) / 720, 0, 1); // 07:00 to 19:00
    out.sunX = 0.2 + 0.6 * day;
    out.sunY = 0.88 - 0.6 * Math.sin(Math.PI * day);
    const night = clamp((((m - 1140) % 1440) + 1440) % 1440 / 720, 0, 1); // 19:00 to 07:00
    out.moonX = 0.24 + 0.52 * night;
    out.moonY = 0.7 - 0.42 * Math.sin(Math.PI * night);
    return out;
  }

  /** @param {Date} date */
  const minutesOf = (date) => date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;

  /**
   * What the windows show, for art.drawStatic: the sky, sun or moon, clouds, hills and a little town. Changes every
   * five minutes (the cached static layer is redrawn then).
   * @param {Date} date
   */
  function skyAt(date) {
    const m = Math.floor(minutesOf(date) / 5) * 5;
    const k = lookAt(m);
    return {
      key: `sky${m}`,
      phase: k.name,
      top: k.skyTop,
      low: k.skyLow,
      sun: { x: k.sunX, y: k.sunY, colour: k.sunCol, up: k.sunUp },
      moon: { x: k.moonX, y: k.moonY, up: k.moonUp },
      stars: k.stars,
      lit: k.lit,
      cloud: k.cloud,
      cloudCol: k.cloudCol,
      hillA: k.hillA,
      hillB: k.hillB,
      city: k.city,
      night: k.stars > 0.5,
    };
  }

  // ---- the renderer --------------------------------------------------------------------------------

  /** @param {{ world: any, art: any }} opts */
  function create(opts) {
    const world = opts.world;
    const art = opts.art;
    const WINDOWS = art.WINDOWS || [];
    const motionQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    let still = !!(motionQuery && motionQuery.matches);
    if (motionQuery && motionQuery.addEventListener) motionQuery.addEventListener('change', () => (still = motionQuery.matches));

    let enabled = true;
    /** @type {any} */
    let look = null;
    let lookMinute = -1;
    let baseKey = '';
    let bloomAt = -Infinity;
    let bloomReady = false;
    let bloomAlpha = 0;
    let foldPending = false;
    let focusY = H / 2;
    let time = 0;
    let frameDt = 0;
    let lastTs = 0;
    /** @type {any[]} */
    let shafts = [];
    /** @type {any[]} */
    let motes = [];

    // Canvases, made the first time they're needed.
    /** @type {any} */
    let cv = null;
    function canvases() {
      if (cv) return cv;
      const mk = (w, h) => {
        const c = makeCanvas(w, h);
        return { c, g: ctxOf(c) };
      };
      cv = {
        base: mk(W, H), // the light map without bloom: redrawn when the time, lamps or screens change
        map: mk(W, H), // the light map this frame: base + bloom (+ glows round the bears at night)
        baseQ: mk(W / 4, H / 4), // the base at quarter size, to light the bloom's source
        b1: mk(W / 2, H / 2),
        b2: mk(W / 4, H / 4),
        bloom: mk(W / 4, H / 4),
        d1: mk(W / 2, H / 2),
        mote: mk(16, 16),
      };
      const g = cv.mote.g;
      const gr = g.createRadialGradient(8, 8, 0, 8, 8, 8);
      gr.addColorStop(0, 'rgba(255,250,232,1)');
      gr.addColorStop(0.35, 'rgba(255,240,205,0.55)');
      gr.addColorStop(1, 'rgba(255,230,190,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, 16, 16);
      return cv;
    }

    // ---- measuring (the preview's frame-cost check) ----

    let measuring = false;
    let frameCost = 0;
    /** @type {number[]} */
    let samples = [];
    /** @type {Record<string, number[]>} */
    let parts = { light: [], lens: [], backdrop: [], overlay: [] };
    /** @param {CanvasRenderingContext2D} g */
    const flush = (g) => g.getImageData(0, 0, 1, 1);
    /** @param {CanvasRenderingContext2D} g */
    function begin(g) {
      if (!measuring) return 0;
      flush(g);
      return performance.now();
    }
    /** @param {CanvasRenderingContext2D} g @param {number} t0 @param {string} part */
    function end(g, t0, part) {
      if (!measuring) return;
      flush(g);
      const ms = performance.now() - t0;
      frameCost += ms;
      const list = parts[part];
      list.push(ms);
      if (list.length > SAMPLES) list.shift();
    }

    // ---- the light map ----

    /** Light shafts and the patches of light on the floor, from each window, for this look. @param {any} k */
    function shaftsFor(k) {
      return WINDOWS.map((w, i) => {
        const gx0 = w.x + 2;
        const gx1 = w.x + w.w - 2;
        const gy0 = w.y + 2;
        const gy1 = w.y + w.h - 2;
        const zTop = FLOOR - gy0;
        const zBot = FLOOR - gy1;
        const at = (x, z) => [x + z * k.slant * 0.9, FLOOR + z * k.len * 0.9];
        const near = [at(gx0, zBot), at(gx1, zBot)];
        const far = [at(gx0, zTop), at(gx1, zTop)];
        const mx = w.x + Math.floor(w.w / 2);
        const my = w.y + Math.floor(w.h / 2);
        return { i, gx0, gx1, gy0, gy1, near, far, mx, my, zTop, zBot, at };
      });
    }

    /** @param {number[][]} pts */
    function hull(pts) {
      const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
      /** @type {number[][]} */
      const lower = [];
      for (const q of p) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
        lower.push(q);
      }
      /** @type {number[][]} */
      const upper = [];
      for (let i = p.length - 1; i >= 0; i--) {
        const q = p[i];
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
        upper.push(q);
      }
      return lower.slice(0, -1).concat(upper.slice(0, -1));
    }

    /** @param {CanvasRenderingContext2D} g @param {number[][]} pts */
    function path(g, pts) {
      g.beginPath();
      g.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
      g.closePath();
    }

    /**
     * A soft pool of light. flat < 1 squashes it onto the floor.
     * @param {CanvasRenderingContext2D} g @param {number} x @param {number} y @param {number} r @param {number[]} c colour
     * @param {number} [flat] @param {number} [alpha]
     */
    function pool(g, x, y, r, c, flat = 1, alpha = 1) {
      g.save();
      g.translate(x, y);
      g.scale(1, flat);
      const gr = g.createRadialGradient(0, 0, 0, 0, 0, r);
      gr.addColorStop(0, rgba(c, alpha));
      gr.addColorStop(0.35, rgba(c, 0.72 * alpha));
      gr.addColorStop(0.7, rgba(c, 0.26 * alpha));
      gr.addColorStop(1, rgba(c, 0));
      g.fillStyle = gr;
      g.fillRect(-r, -r, r * 2, r * 2);
      g.restore();
    }

    /**
     * The light map without bloom: ambient light for the time of day (lights on or off), the sun or moon through the
     * windows, lamps, screens, and a warm vignette.
     * @param {any} k @param {boolean} open @param {any[]} lights @param {number[][]} screens
     */
    function drawBase(k, open, lights, screens) {
      const { g } = cv.base;
      g.save();
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 1;
      const amb = open ? k.amb : k.dark;
      g.fillStyle = rgba(toMap(amb));
      g.fillRect(0, 0, W, H);
      g.globalCompositeOperation = 'lighter';

      // Sun (or moon) through the windows: a glow round each window, the shaft in the air, the patch on the floor.
      const sunMap = toMap(k.sun);
      shafts = shaftsFor(k);
      for (const s of shafts) {
        pool(g, s.mx, s.my + 4, 34, toMap(k.sun, 0.55), 0.8);
        const beam = hull([[s.gx0, s.gy0], [s.gx1, s.gy0], [s.gx0, s.gy1], [s.gx1, s.gy1], s.near[0], s.near[1], s.far[0], s.far[1]]);
        const fx = (s.far[0][0] + s.far[1][0]) / 2;
        const fy = s.far[0][1];
        const lin = g.createLinearGradient(s.mx, s.gy0, fx, fy);
        lin.addColorStop(0, rgba(sunMap, 0.62 * k.beam));
        lin.addColorStop(0.55, rgba(sunMap, 0.4 * k.beam));
        lin.addColorStop(1, rgba(sunMap, 0.06 * k.beam));
        g.fillStyle = lin;
        path(g, beam);
        g.fill();
        // The patch: four panes with the window's cross bars between them, a softer rim round it.
        const pane = (x0, x1, z0, z1) => [s.at(x0, z0), s.at(x1, z0), s.at(x1, z1), s.at(x0, z1)];
        g.fillStyle = rgba(sunMap, 0.42);
        path(g, pane(s.gx0 - 1.5, s.gx1 + 1.5, s.zBot - 1.5, s.zTop + 1.5));
        g.fill();
        g.fillStyle = rgba(sunMap, 0.9);
        const midX = s.mx;
        const midZ = FLOOR - s.my;
        for (const [x0, x1] of [[s.gx0, midX - 0.5], [midX + 1.5, s.gx1]]) {
          for (const [z0, z1] of [[s.zBot, midZ - 0.5], [midZ + 1.5, s.zTop]]) {
            path(g, pane(x0, x1, z0, z1));
            g.fill();
          }
        }
      }

      // Lamps: a warm pool on the floor and a glow round the shade.
      const lampK = open ? k.lampOpen : k.lamp;
      for (const l of lights) {
        pool(g, l.x, l.y + 22, l.r + 6, toMap([1, 0.78, 0.48], lampK * 0.85), 0.62);
        pool(g, l.x, l.y + 2, l.r * 0.58, toMap([1, 0.8, 0.52], lampK * 0.7));
      }
      // Screens: a cool glow from each desk monitor that's on, and the big meeting-room screen.
      const glowK = k.glow * (open ? 0.55 : 1);
      for (const [x, y] of screens) pool(g, x + 9, y - 2, 30, toMap([0.42, 0.6, 0.85], glowK), 0.9);
      pool(g, 324, 224, 60, toMap([0.46, 0.62, 0.8], glowK * 0.8), 0.7);
      pool(g, 324, 252, 58, toMap([0.4, 0.55, 0.72], glowK * 0.5), 0.3);

      // What gives off its own light keeps its colour, whatever the room's light: the windows and the big screen.
      g.globalCompositeOperation = 'source-over';
      g.fillStyle = rgba(toMap([1.03, 1.03, 1.03]));
      for (const s of shafts) g.fillRect(s.gx0, s.gy0, s.gx1 - s.gx0, s.gy1 - s.gy0);
      g.fillRect(264, 206, 120, 30);

      // A warm vignette.
      g.globalCompositeOperation = 'multiply';
      const v = k.vig;
      const vg = g.createRadialGradient(W / 2, H * 0.52, H * 0.42, W / 2, H * 0.52, W * 0.66);
      vg.addColorStop(0, 'rgb(255,255,255)');
      vg.addColorStop(1, rgba([255 * (1 - v * 0.85), 255 * (1 - v * 1.0), 255 * (1 - v * 1.12)]));
      g.fillStyle = vg;
      g.fillRect(0, 0, W, H);
      g.restore();

      const q = cv.baseQ.g;
      q.imageSmoothingEnabled = true;
      q.clearRect(0, 0, W / 4, H / 4);
      q.drawImage(cv.base.c, 0, 0, W / 4, H / 4);
      makeMotes();
    }

    /**
     * Bloom: the bright parts of the lit office, blurred. Lit from the base map (not last frame's picture), so the
     * glow never feeds on itself. @param {HTMLCanvasElement} worldCanvas the unlit office @param {any} k
     */
    function makeBloom(worldCanvas, k) {
      const { b1, b2, bloom, baseQ } = cv;
      b1.g.imageSmoothingEnabled = true;
      b1.g.drawImage(worldCanvas, 0, 0, W / 2, H / 2);
      b2.g.imageSmoothingEnabled = true;
      b2.g.globalCompositeOperation = 'source-over';
      b2.g.drawImage(b1.c, 0, 0, W / 4, H / 4);
      b2.g.globalCompositeOperation = 'hard-light';
      b2.g.drawImage(baseQ.c, 0, 0);
      b2.g.globalCompositeOperation = 'source-over';
      // brightness then contrast: thr maps to black and white to 0.95, so only what's brighter than thr glows.
      const thr = k.bloomThr;
      const contrast = (0.45 * thr + 0.5) / (0.5 * (1 - thr));
      const brightness = 0.5 + 0.45 / contrast;
      bloom.g.clearRect(0, 0, W / 4, H / 4);
      bloom.g.filter = `brightness(${brightness.toFixed(3)}) contrast(${contrast.toFixed(3)}) blur(2px)`;
      bloom.g.drawImage(b2.c, 0, 0);
      bloom.g.filter = 'none';
      bloomAlpha = 0.5 * k.bloomA;
      bloomReady = true;
    }

    /** The map for this frame: the base plus the bloom. */
    function fold() {
      const { g } = cv.map;
      g.save();
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 1;
      g.clearRect(0, 0, W, H);
      g.drawImage(cv.base.c, 0, 0);
      if (bloomReady) {
        g.globalCompositeOperation = 'lighter';
        g.globalAlpha = bloomAlpha;
        g.imageSmoothingEnabled = true;
        g.drawImage(cv.bloom.c, 0, 0, W, H);
      }
      g.restore();
    }

    /** Puts a corner of the map back after a bear's glow. @param {number} x @param {number} y @param {number} w @param {number} h */
    function unglow(x, y, w, h) {
      const x0 = clamp(Math.floor(x / 4) * 4 - 4, 0, W);
      const y0 = clamp(Math.floor(y / 4) * 4 - 4, 0, H);
      const x1 = clamp(Math.ceil((x + w) / 4) * 4 + 4, 0, W);
      const y1 = clamp(Math.ceil((y + h) / 4) * 4 + 4, 0, H);
      if (x1 <= x0 || y1 <= y0) return;
      const { g } = cv.map;
      g.save();
      g.clearRect(x0, y0, x1 - x0, y1 - y0);
      g.drawImage(cv.base.c, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
      if (bloomReady) {
        g.globalCompositeOperation = 'lighter';
        g.globalAlpha = bloomAlpha;
        g.imageSmoothingEnabled = true;
        g.drawImage(cv.bloom.c, x0 / 4, y0 / 4, (x1 - x0) / 4, (y1 - y0) / 4, x0, y0, x1 - x0, y1 - y0);
      }
      g.restore();
    }

    /**
     * Lights the office: call after the furniture, bears and particles, before the icons over their heads.
     * scene: { now: Date, open: boolean, layout: any[], screensOn: Record<string, boolean>, drawables: any[] }
     * @param {CanvasRenderingContext2D} wctx @param {any} scene
     */
    function light(wctx, scene) {
      const t0 = begin(wctx);
      canvases();
      const ts = performance.now();
      frameDt = lastTs ? Math.min(0.25, Math.max(0, (ts - lastTs) / 1000)) : 0;
      time += frameDt;
      lastTs = ts;
      const m = minutesOf(scene.now);
      if (Math.floor(m) !== lookMinute || !look) {
        lookMinute = Math.floor(m);
        look = lookAt(m);
      }
      const lights = world.lightsFor(scene.layout);
      /** @type {number[][]} */
      const screens = [];
      for (const item of scene.layout) if (item.type === 'desk' && scene.screensOn[item.id]) screens.push([item.x, item.y]);
      const key = `${lookMinute}|${scene.open}|${JSON.stringify(lights)}|${JSON.stringify(screens)}`;
      if (key !== baseKey) {
        baseKey = key;
        drawBase(look, scene.open, lights, screens);
        fold();
        foldPending = false;
      } else if (ts - bloomAt > BLOOM_EVERY) {
        bloomAt = ts;
        makeBloom(wctx.canvas, look);
        foldPending = true;
      } else if (foldPending) {
        fold();
        foldPending = false;
      }

      // With the lights off, a little light round each bear so they can still be seen (as the plain look does).
      const map = cv.map.g;
      /** @type {number[][]} */
      const glows = [];
      if (!scene.open) {
        map.save();
        map.globalCompositeOperation = 'lighter';
        for (const d of scene.drawables) {
          const x = d.x;
          const y = d.y - 10;
          pool(map, x, y, 16, toMap([0.34, 0.32, 0.27]), 1.15);
          glows.push([x - 16, y - 19, 32, 38]);
        }
        map.restore();
      }
      wctx.save();
      wctx.globalCompositeOperation = 'hard-light';
      wctx.imageSmoothingEnabled = false;
      wctx.globalAlpha = 1;
      wctx.drawImage(cv.map.c, 0, 0, W, H);
      // Lamp shades glow, and flicker a touch like a real bulb (not with reduced motion).
      const lampK = scene.open ? look.lampOpen : look.lamp;
      wctx.globalCompositeOperation = 'lighter';
      for (const l of lights) {
        const flicker = still ? 1 : 1 + 0.07 * Math.sin(time * 7.3 + l.x) + 0.05 * Math.sin(time * 12.7 + l.y * 0.3);
        pool(wctx, l.x, l.y, 11, [255, 214, 150], 1, clamp(0.38 * lampK * flicker, 0, 1));
      }
      wctx.restore();
      for (const [x, y, w, h] of glows) unglow(x, y, w, h);
      end(wctx, t0, 'light');
    }

    /**
     * Tilt-shift: softens the top and bottom of the office, keeping a band round the chosen bear (or the middle of
     * the office) sharp. A half-size copy of each band, scaled back up smoothly, is a gentle blur that keeps shapes.
     * Zoomed in (the camera), the sharp band narrows with the view, so a close-up looks like a miniature.
     * Call after the icons. @param {CanvasRenderingContext2D} wctx @param {number | null} targetY @param {number} [zoom]
     */
    function lens(wctx, targetY, zoom = 1) {
      const t0 = begin(wctx);
      canvases();
      const z = Math.max(1, zoom);
      const close = z > 1.0001;
      const target = targetY === null ? H / 2 : close ? clamp(targetY, 0, H) : clamp(targetY, 150, 236);
      const ease = still ? 1 : 1 - Math.exp(-2.5 * frameDt);
      focusY += (target - focusY) * ease;
      const sharpTop = focusY - 158 / z;
      const sharpBottom = focusY + 138 / z;
      /** @type {[number, number][]} */
      const bands = [];
      if (sharpTop > 2) bands.push([0, Math.ceil(sharpTop / 2) * 2]);
      if (sharpBottom < H - 2) bands.push([Math.floor(sharpBottom / 2) * 2, H]);
      if (bands.length) {
        const { d1 } = cv;
        const g = d1.g;
        // The office's picture may be drawn at a higher density (2 fine pixels per office pixel with the HD detail).
        const k = wctx.canvas.width / W;
        g.imageSmoothingEnabled = true;
        g.globalCompositeOperation = 'source-over';
        g.clearRect(0, 0, W / 2, H / 2);
        for (const [y0, y1] of bands) {
          const a = Math.max(0, y0 - 4);
          const b = Math.min(H, y1 + 4);
          g.drawImage(wctx.canvas, 0, a * k, W * k, (b - a) * k, 0, a / 2, W / 2, (b - a) / 2);
        }
        // How much of the soft copy shows, by height: none in the sharp band, easing in towards the edges (over the
        // whole way to the edge with the whole office shown; over a short ramp zoomed in, inside what's on screen).
        const mask = g.createLinearGradient(0, 0, 0, H / 2);
        const at = (y) => clamp(y / H, 0, 1);
        const topA = 0.7 * smoothstep(clamp(sharpTop / 40, 0, 1));
        const bottomA = 0.8 * smoothstep(clamp((H - sharpBottom) / 46, 0, 1));
        const rampTop = close ? Math.min(sharpTop, 70 / z) : sharpTop;
        const rampBottom = close ? Math.min(H - sharpBottom, 70 / z) : H - sharpBottom;
        mask.addColorStop(0, `rgba(0,0,0,${topA.toFixed(3)})`);
        if (close && sharpTop - rampTop > 0) mask.addColorStop(at(sharpTop - rampTop), `rgba(0,0,0,${topA.toFixed(3)})`);
        if (sharpTop > 0) mask.addColorStop(at(sharpTop), 'rgba(0,0,0,0)');
        if (sharpBottom < H) mask.addColorStop(at(sharpBottom), 'rgba(0,0,0,0)');
        if (close && sharpBottom + rampBottom < H) mask.addColorStop(at(sharpBottom + rampBottom), `rgba(0,0,0,${bottomA.toFixed(3)})`);
        mask.addColorStop(1, `rgba(0,0,0,${bottomA.toFixed(3)})`);
        g.globalCompositeOperation = 'destination-in';
        g.fillStyle = mask;
        g.fillRect(0, 0, W / 2, H / 2);
        g.globalCompositeOperation = 'source-over';
        wctx.save();
        wctx.imageSmoothingEnabled = true;
        for (const [y0, y1] of bands) wctx.drawImage(d1.c, 0, y0 / 2, W / 2, (y1 - y0) / 2, 0, y0, W, y1 - y0);
        wctx.restore();
      }
      end(wctx, t0, 'lens');
    }

    // ---- the diorama: backdrop, base and drop shadow ----

    /** @type {any} */
    let backdrop = null;
    let backdropKey = '';
    let stageKey = '';
    let stageRgb = [255, 244, 229];

    /** @param {number[]} c @param {number} amount -1 (black) .. 1 (white) */
    function shadeRgb(c, amount) {
      const target = amount < 0 ? 0 : 255;
      const p = Math.abs(amount);
      return c.map((v) => v + (target - v) * p);
    }

    /** @param {number} cw @param {number} ch @param {any} view @param {boolean} dark @param {boolean} plain */
    function buildBackdrop(cw, ch, view, dark, plain) {
      const c = makeCanvas(cw, ch);
      const g = ctxOf(c);
      const base = stageRgb;
      const ww = W * view.s;
      const wh = H * view.s;
      g.fillStyle = rgba(base);
      g.fillRect(0, 0, cw, ch);
      if (!plain) {
        const glow = g.createRadialGradient(cw / 2, ch * 0.42, 0, cw / 2, ch * 0.42, Math.max(cw, ch) * 0.75);
        glow.addColorStop(0, rgba(shadeRgb(base, dark ? 0.07 : 0.35)));
        glow.addColorStop(0.55, rgba(base));
        glow.addColorStop(1, rgba(shadeRgb(base, dark ? -0.42 : -0.1)));
        g.fillStyle = glow;
        g.fillRect(0, 0, cw, ch);
        // Bokeh: out-of-focus lights round the diorama (warm glints on a dark theme, soft warm discs on a light one).
        const rand = seeded(7919);
        const colours = dark
          ? [[255, 196, 120], [255, 170, 96], [255, 222, 160], [240, 140, 110], [180, 200, 255]]
          : [[255, 255, 255], [246, 196, 150], [240, 178, 160], [196, 220, 190], [255, 226, 170]];
        const unit = Math.max(cw, ch) / 1400;
        for (let i = 0; i < 46; i++) {
          const r = (10 + rand() * rand() * 70) * unit;
          let x = rand() * cw;
          let y = rand() * ch;
          // Most of them where they show: round the edges.
          if (i % 3) {
            if (rand() < 0.5) x = rand() < 0.5 ? rand() * view.ox * 1.3 : cw - rand() * view.ox * 1.3;
            else y = rand() < 0.4 ? rand() * view.oy * 1.6 : view.oy + wh + rand() * (ch - view.oy - wh) * 1.4;
          }
          const ci = Math.floor(rand() * colours.length);
          const col = colours[ci];
          const a = dark ? 0.1 + rand() * 0.16 : ci === 0 ? 0.35 + rand() * 0.35 : 0.1 + rand() * 0.14;
          const gr = g.createRadialGradient(x, y, 0, x, y, r);
          gr.addColorStop(0, rgba(col, a * 0.55));
          gr.addColorStop(0.72, rgba(col, a * 0.75));
          gr.addColorStop(0.88, rgba(col, a));
          gr.addColorStop(1, rgba(col, 0));
          g.globalCompositeOperation = dark ? 'lighter' : 'source-over';
          g.fillStyle = gr;
          g.fillRect(x - r, y - r, r * 2, r * 2);
        }
        g.globalCompositeOperation = 'source-over';
        const vig = g.createRadialGradient(cw / 2, ch / 2, Math.min(cw, ch) * 0.45, cw / 2, ch / 2, Math.hypot(cw, ch) * 0.6);
        vig.addColorStop(0, 'rgba(0,0,0,0)');
        vig.addColorStop(1, dark ? 'rgba(0,0,0,0.42)' : 'rgba(90,60,40,0.16)');
        g.fillStyle = vig;
        g.fillRect(0, 0, cw, ch);
      }

      // The diorama's drop shadow: a wide soft one and a tight one where it meets the table.
      const s = view.s;
      const slab = Math.round(SLAB * s);
      g.save();
      g.fillStyle = rgba(base);
      g.shadowColor = dark ? 'rgba(0,0,0,0.62)' : 'rgba(70,42,24,0.34)';
      g.shadowBlur = 26 * s;
      g.shadowOffsetY = 9 * s;
      g.fillRect(view.ox + 4 * s, view.oy + 10 * s, ww - 8 * s, wh + slab - 10 * s);
      g.shadowColor = dark ? 'rgba(0,0,0,0.7)' : 'rgba(60,36,20,0.45)';
      g.shadowBlur = 5 * s;
      g.shadowOffsetY = 2 * s;
      g.fillRect(view.ox + s, view.oy + wh, ww - 2 * s, slab);
      g.restore();

      // The base's cut-away front edge, in world pixels: a lit lip, floorboards in section, a dark joint, then a
      // walnut plinth with a little grain and a bevelled foot.
      const edge = makeCanvas(Math.ceil(ww), slab + 2);
      const e = ctxOf(edge);
      const row = (y, h, colour) => {
        e.fillStyle = colour;
        e.fillRect(0, Math.round(y * s), Math.ceil(ww), Math.round((y + h) * s) - Math.round(y * s));
      };
      row(0, 1, '#EBCFA6');
      row(1, 2, '#B98A5E');
      row(3, 1, '#6E4630');
      row(4, 6, '#7A5238');
      row(7, 3, '#6A4530');
      row(10, 1, '#3B261A');
      const grain = seeded(1201);
      e.fillStyle = '#5C3B27';
      for (let x = 6 + Math.floor(grain() * 10); x < W; x += 14 + Math.floor(grain() * 22)) e.fillRect(Math.round(x * s), Math.round(1 * s), Math.max(1, Math.round(s)), Math.round(2 * s));
      for (let i = 0; i < 34; i++) {
        e.fillStyle = i % 2 ? 'rgba(255,220,180,0.12)' : 'rgba(40,20,10,0.16)';
        e.fillRect(Math.round(grain() * W * s), Math.round((4 + Math.floor(grain() * 6)) * s), Math.round((8 + grain() * 46) * s), Math.max(1, Math.round(s * 0.5)));
      }
      e.fillStyle = 'rgba(255,230,200,0.18)';
      e.fillRect(0, Math.round(4 * s), Math.ceil(ww), Math.max(1, Math.round(s * 0.5)));
      const ends = e.createLinearGradient(0, 0, ww, 0);
      ends.addColorStop(0, 'rgba(30,16,8,0.5)');
      ends.addColorStop(0.035, 'rgba(30,16,8,0)');
      ends.addColorStop(0.965, 'rgba(30,16,8,0)');
      ends.addColorStop(1, 'rgba(30,16,8,0.5)');
      e.fillStyle = ends;
      e.fillRect(0, 0, ww, slab + 2);
      if (dark) {
        e.fillStyle = 'rgba(20,12,8,0.22)';
        e.fillRect(0, 0, ww, slab + 2);
      }
      // Nearest the eye, so a touch out of focus like the bottom of the office.
      g.filter = `blur(${(0.4 * s).toFixed(2)}px)`;
      g.drawImage(edge, 0, 0, Math.ceil(ww), slab, view.ox, view.oy + wh, Math.ceil(ww), slab);
      g.filter = 'none';
      return c;
    }

    /**
     * The stage round the office (replaces the flat fill): only the margins are copied each frame.
     * @param {CanvasRenderingContext2D} ctx @param {any} view @param {string} stageBg
     */
    function drawBackdrop(ctx, view, stageBg) {
      const t0 = begin(ctx);
      const cw = ctx.canvas.width;
      const ch = ctx.canvas.height;
      if (stageBg !== stageKey) {
        stageKey = stageBg;
        stageRgb = parseColour(stageBg);
      }
      const lum = (0.2126 * stageRgb[0] + 0.7152 * stageRgb[1] + 0.0722 * stageRgb[2]) / 255;
      const dark = lum < 0.45;
      const plain = document.body.classList.contains('vscode-high-contrast') || document.body.classList.contains('vscode-high-contrast-light');
      const key = `${cw}x${ch}|${view.s}|${view.ox}|${view.oy}|${stageRgb.join(',')}|${plain}`;
      if (key !== backdropKey || !backdrop) {
        backdropKey = key;
        backdrop = buildBackdrop(cw, ch, view, dark, plain);
      }
      const x0 = Math.max(0, Math.floor(view.ox));
      const y0 = Math.max(0, Math.floor(view.oy));
      const x1 = Math.min(cw, Math.ceil(view.ox + W * view.s));
      const y1 = Math.min(ch, Math.ceil(view.oy + H * view.s));
      const blit = (x, y, w, h) => {
        if (w > 0 && h > 0) ctx.drawImage(backdrop, x, y, w, h, x, y, w, h);
      };
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      blit(0, 0, cw, y0);
      blit(0, y1, cw, ch - y1);
      blit(0, y0, x0, y1 - y0);
      blit(x1, y0, cw - x1, y1 - y0);
      ctx.restore();
      end(ctx, t0, 'backdrop');
    }

    // ---- dust motes in the sunlight (screen resolution) ----

    function makeMotes() {
      if (motes.length === shafts.length * 9) return;
      const rand = seeded(4243);
      motes = [];
      for (const s of shafts) {
        for (let i = 0; i < 9; i++) {
          motes.push({ s: s.i, u: rand(), w: rand(), v: rand(), dv: 0.01 + rand() * 0.018, ph: rand() * Math.PI * 2, tw: 0.6 + rand() * 1.4, size: 0.55 + rand() * 0.6 });
        }
      }
    }

    /** @param {CanvasRenderingContext2D} ctx @param {any} view */
    function drawOverlay(ctx, view) {
      const t0 = begin(ctx);
      if (!still && look && motes.length) {
        const sunAmount = Math.max(look.sun[0], look.sun[1], look.sun[2]) * look.beam;
        const strength = clamp(sunAmount * 2.2, 0, 1);
        if (strength > 0.06) {
          const sprite = cv.mote.c;
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.imageSmoothingEnabled = true;
          for (const p of motes) {
            const s = shafts[p.s];
            if (!s) continue;
            // Each mote drifts down one ray of sunlight, from a point on the glass to where that ray meets the floor.
            const v = (p.v + time * p.dv) % 1;
            const u = clamp(p.u + Math.sin(time * 0.35 + p.ph) * 0.06, 0.03, 0.97);
            const w = clamp(p.w + Math.sin(time * 0.23 + p.ph * 1.7) * 0.05, 0, 1);
            const gx = s.gx0 + (s.gx1 - s.gx0) * u;
            const gy = s.gy0 + (s.gy1 - s.gy0) * w;
            const floor = s.at(gx, FLOOR - gy);
            const x = gx + (floor[0] - gx) * v;
            const y = gy + (floor[1] - gy) * v;
            const fade = Math.sin(Math.PI * v);
            const twinkle = 0.55 + 0.45 * Math.sin(time * p.tw + p.ph);
            const r = p.size * view.s * 1.25;
            ctx.globalAlpha = clamp(strength * fade * twinkle * 0.85, 0, 1);
            ctx.drawImage(sprite, view.ox + x * view.s - r, view.oy + y * view.s - r, r * 2, r * 2);
          }
          ctx.restore();
        }
      }
      end(ctx, t0, 'overlay');
      if (measuring) {
        samples.push(frameCost);
        if (samples.length > SAMPLES) samples.shift();
      }
      frameCost = 0;
    }

    // ---- layout: room for the diorama ----

    /**
     * Shrinks the office a little to leave room for the base, its shadow and the backdrop. Prefers a whole number of
     * screen pixels per world pixel (every pixel the same size, so crisper) when one fits with slightly tighter
     * margins or loses less than a tenth of the size.
     * @param {any} view @param {number} cw @param {number} ch
     */
    function fitView(view, cw, ch) {
      if (!enabled) return;
      const fit = Math.min(cw / (W + MARGIN.side * 2), ch / (H + MARGIN.top + MARGIN.bottom));
      const up = Math.ceil(fit);
      const tight = up >= 2 && up - fit < 0.25 && up * (W + 8) <= cw && up * (H + SLAB + 10) <= ch;
      const whole = Math.floor(fit);
      const s = tight ? up : whole >= 2 && whole >= fit * 0.9 ? whole : fit;
      view.s = s;
      view.ox = Math.round((cw - W * s) / 2);
      const spare = ch - (H + SLAB) * s;
      view.oy = Math.round(Math.max(Math.min(MARGIN.top * s, spare * 0.4), (spare - 13 * s) / 2));
    }

    /** @param {number[]} list */
    function stats(list) {
      if (!list.length) return { n: 0, median: 0, p95: 0 };
      const sorted = list.slice().sort((a, b) => a - b);
      const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
      return { n: sorted.length, median: +at(0.5).toFixed(2), p95: +at(0.95).toFixed(2) };
    }

    return {
      get enabled() {
        return enabled;
      },
      /** @param {boolean} on */
      setEnabled(on) {
        enabled = !!on;
        baseKey = '';
        backdropKey = '';
      },
      get phase() {
        return look ? look.name : phaseName(minutesOf(new Date()));
      },
      get reducedMotion() {
        return still;
      },
      /** How strongly the sun shines in through the windows now, 0-1 (for the shadows the bears cast). */
      sunLevel() {
        if (!look) return 0;
        return clamp(Math.max(look.sun[0], look.sun[1], look.sun[2]) * look.beam * 2.2, 0, 1);
      },
      /** How bright the lamps are now, 0-1. @param {boolean} open */
      lampLevel(open) {
        if (!look) return 0;
        return clamp(open ? look.lampOpen : look.lamp, 0, 1);
      },
      skyAt,
      fitView,
      light,
      lens,
      drawBackdrop,
      drawOverlay,
      /** Turns frame-cost measuring on (and clears what was measured) or off. @param {boolean} on */
      measure(on) {
        measuring = !!on;
        if (on) {
          samples = [];
          parts = { light: [], lens: [], backdrop: [], overlay: [] };
        }
      },
      /** What the HD passes cost per frame while measuring, in ms (each pass flushed, so drawing is counted too). */
      costs() {
        return { total: stats(samples), light: stats(parts.light), lens: stats(parts.lens), backdrop: stats(parts.backdrop), overlay: stats(parts.overlay) };
      },
    };
  }

  T.hd = { create, lookAt, skyAt, phaseName };
})(typeof window !== 'undefined' ? window : globalThis);
