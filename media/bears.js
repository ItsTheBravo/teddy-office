// @ts-check
// Teddy Office HD bears: the bears redrawn for the HD-2D look in fine pixels (two per office pixel, so the same size on
// screen with twice the detail). Each body part is a ball lit from the top left in five tones worked out from the
// bear's fur colour (shadows shift towards purple, highlights towards yellow). Outlines are drawn in a marker colour
// that art.js turns into a darker shade of whatever they border (selective outlining), lighter on the lit side.
// Front, back and side views (the side view is mirrored for right), four walking frames, breathing, faces, accessories
// and the things they carry. Drawn once per pose into art.js's sprite cache, never per frame.
'use strict';

(function (root) {
  const T = /** @type {any} */ ((root.Teddy = root.Teddy || {}));

  /** Outline pixels: art.js recolours them from the pixels they border. */
  const MARK = '#FF00FF';
  const CREAM = '#FFF0DD';
  const INNER_EAR = '#F5C6BC';
  const INK = '#2E2228';
  const BLUSH = '#F49AA4';

  // ---- colour ------------------------------------------------------------------------------------

  /** @param {string} hex */
  function rgbOf(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  }

  /** @param {number[]} c */
  function hex(c) {
    return `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
  }

  /** @param {number[]} c @returns {number[]} h 0-360, s and l 0-1 */
  function toHsl([r, g, b]) {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, s, l];
  }

  /** @param {number[]} hsl */
  function fromHsl([h, s, l]) {
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return [f(0) * 255, f(8) * 255, f(4) * 255];
  }

  /** Moves hue h up to `deg` degrees towards `target`, the short way round. */
  function toward(h, target, deg) {
    const diff = ((target - h + 540) % 360) - 180;
    return (h + Math.sign(diff) * Math.min(Math.abs(diff), deg) + 360) % 360;
  }

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  /** @typedef {{ deep: string, shade: string, base: string, light: string, high: string }} Ramp */
  /** @type {Map<string, Ramp>} */
  const ramps = new Map();

  /**
   * Five tones from deep shadow to highlight for one material. Shadows go darker, a little more saturated and towards
   * purple; highlights lighter and towards yellow (hue-shifted ramps, as pixel artists shade).
   * @param {string} base @returns {Ramp}
   */
  function ramp(base) {
    let r = ramps.get(base);
    if (r) return r;
    const [h, s, l] = toHsl(rgbOf(base));
    const tone = (target, deg, ds, dl) => hex(fromHsl([toward(h, target, s < 0.08 ? deg * 0.3 : deg), clamp(s + ds, 0, 1), clamp(l + dl, 0.05, 0.96)]));
    r = {
      deep: tone(275, 20, 0.02, -0.3),
      shade: tone(275, 10, 0.02, -0.14),
      base,
      light: tone(58, 8, -0.03, 0.09),
      high: tone(58, 14, -0.1, l > 0.8 ? 0.05 : 0.19),
    };
    ramps.set(base, r);
    return r;
  }

  /** A darker version of a colour for things further away (the far ear, far arm and far foot). @param {string} c */
  function far(c) {
    const [h, s, l] = toHsl(rgbOf(c));
    return hex(fromHsl([toward(h, 275, 8), s, clamp(l - 0.1, 0.05, 1)]));
  }

  // ---- drawing in fine pixels ----------------------------------------------------------------------

  /** The light comes from the top left and a little in front. */
  const LX = -0.45;
  const LY = -0.6;
  const LZ = 0.66;

  /**
   * Pen for one bear: fine-pixel drawing round the anchor (ax, ay), with s = 1 for facing left (or front/back) and -1
   * for the side view mirrored to face right. dx is measured from the anchor; mirrored pixels land at ax - dx - 1.
   * @param {CanvasRenderingContext2D} g @param {number} ax @param {number} ay @param {number} s
   */
  function pen(g, ax, ay, s) {
    const X = (dx) => (s > 0 ? ax + dx : ax - dx - 1);
    const CX = (dx) => ax + s * dx;
    function px(x, y, c) {
      g.fillStyle = c;
      g.fillRect(x, y, 1, 1);
    }
    function rect(x, y, w, h, c) {
      g.fillStyle = c;
      g.fillRect(x, y, w, h);
    }
    /** An ellipse of plain colour in absolute fine pixels. */
    function ell(cx, cy, rx, ry, c) {
      g.fillStyle = c;
      for (let y = Math.floor(cy - ry - 1); y <= Math.ceil(cy + ry + 1); y++) {
        const v = (y + 0.5 - cy) / ry;
        if (v * v > 1) continue;
        let x0 = Infinity;
        let x1 = -Infinity;
        for (let x = Math.floor(cx - rx - 1); x <= Math.ceil(cx + rx + 1); x++) {
          const u = (x + 0.5 - cx) / rx;
          if (u * u + v * v <= 1) {
            if (x < x0) x0 = x;
            x1 = x;
          }
        }
        if (x1 >= x0) g.fillRect(x0, y, x1 - x0 + 1, 1);
      }
    }
    /**
     * A shaded ball (absolute centre): five tones from the light's angle on a sphere, with a one-pixel outline ring.
     * o.flat flattens the shading (0 round to 1 flat); o.outline false skips the ring; o.clip keeps it inside another
     * ellipse; o.dither softens band edges with a checker (fur).
     * @param {number} cx @param {number} cy @param {number} rx @param {number} ry @param {Ramp} rp
     * @param {{ flat?: number, outline?: boolean, clip?: number[], dither?: number, lift?: number }} [o]
     */
    function ball(cx, cy, rx, ry, rp, o = {}) {
      const flat = o.flat || 0;
      const outline = o.outline !== false;
      const dither = o.dither === undefined ? 0.018 : o.dither;
      const lift = o.lift || 0;
      const clip = o.clip;
      for (let y = Math.floor(cy - ry - 2); y <= Math.ceil(cy + ry + 2); y++) {
        for (let x = Math.floor(cx - rx - 2); x <= Math.ceil(cx + rx + 2); x++) {
          if (clip) {
            const cu = (x + 0.5 - clip[0]) / clip[2];
            const cv = (y + 0.5 - clip[1]) / clip[3];
            if (cu * cu + cv * cv > 1) continue;
          }
          const u = (x + 0.5 - cx) / rx;
          const v = (y + 0.5 - cy) / ry;
          const d = u * u + v * v;
          if (d <= 1) {
            const nz = Math.sqrt(1 - d);
            let i = u * LX + v * LY + nz * LZ;
            i = i * (1 - flat) + flat * 0.5 + lift;
            const t = i + ((x + y) & 1 ? dither : -dither);
            px(x, y, t > 0.93 ? rp.high : t > 0.74 ? rp.light : t > 0.24 ? rp.base : t > -0.1 ? rp.shade : rp.deep);
          } else if (outline) {
            const uo = (x + 0.5 - cx) / (rx + 1);
            const vo = (y + 0.5 - cy) / (ry + 1);
            if (uo * uo + vo * vo <= 1) px(x, y, MARK);
          }
        }
      }
    }
    /** A ring of pixels between radius r0 (not included) and r1, centred on (cx, cy). */
    function ring(cx, cy, r0, r1, c) {
      g.fillStyle = c;
      for (let y = Math.floor(cy - r1 - 1); y <= Math.ceil(cy + r1 + 1); y++) {
        for (let x = Math.floor(cx - r1 - 1); x <= Math.ceil(cx + r1 + 1); x++) {
          const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
          if (d <= r1 && d > r0) g.fillRect(x, y, 1, 1);
        }
      }
    }
    return { g, ax, ay, s, X, CX, px, rect, ell, ball, ring };
  }

  // ---- faces -------------------------------------------------------------------------------------

  /** One eye, 3x4 fine pixels with its top-left at (x, y), drawn the same way round whichever way the bear faces. */
  function eye(p, x, y, kind) {
    const { px, rect } = p;
    if (kind === 'blink') {
      rect(x, y + 2, 3, 1, INK);
    } else if (kind === 'closed') {
      px(x, y + 1, INK);
      px(x + 1, y + 2, INK);
      px(x + 2, y + 1, INK);
    } else if (kind === 'happy') {
      px(x, y + 2, INK);
      px(x + 1, y + 1, INK);
      px(x + 2, y + 2, INK);
    } else if (kind === 'dizzy') {
      px(x, y, INK);
      px(x + 2, y, INK);
      px(x + 1, y + 1, INK);
      px(x, y + 2, INK);
      px(x + 2, y + 2, INK);
    } else {
      rect(x, y, 3, 4, INK);
      px(x, y, '#FFFFFF');
      px(x + 2, y + 3, '#6E5E86');
    }
  }

  /** The nose: a rounded triangle with a shine (front view), centred on the anchor. */
  function noseFront(p, y) {
    const { ax, rect, px } = p;
    rect(ax - 3, y, 6, 1, INK);
    rect(ax - 2, y + 1, 4, 1, INK);
    rect(ax - 1, y + 2, 2, 1, INK);
    px(ax - 2, y, '#7A5C58');
  }

  function mouthFront(p, y, kind) {
    const { ax, rect, px, ell } = p;
    const c = '#6A4036';
    if (kind === 'flat') {
      rect(ax - 1, y, 2, 1, c);
      return;
    }
    if (kind === 'open') {
      ell(ax, y + 1.5, 2.2, 1.6, '#5A2E2A');
      rect(ax - 1, y + 2, 2, 1, '#F08A96');
      return;
    }
    rect(ax - 1, y, 2, 1, c);
    px(ax - 2, y + 1, c);
    px(ax - 3, y + 1, c);
    px(ax - 4, y, c);
    px(ax + 1, y + 1, c);
    px(ax + 2, y + 1, c);
    px(ax + 3, y, c);
  }

  // ---- accessories ---------------------------------------------------------------------------------
  // Each takes the pen, the view ('front', 'back' or 'side'), the head's offset (hb), and the paws (for things held).

  const GOLD = ramp('#E2AE3C');
  const NAVY = ramp('#46527C');
  const PINK = ramp('#F2A3BA');
  const RED = ramp('#E9737E');
  const MINT = ramp('#7CCBA6');
  const WHITE = ramp('#F4F1EC');
  const BANNERM = ramp('#D9A86C');
  const PAPER = ramp('#FBF8F2');

  /** @param {any} p @param {string} view @param {number} hb @param {any} paws @param {number} frame */
  const ACCESSORIES = {
    none: () => undefined,
    glasses: (p, view, hb) => {
      const { ax, ay, rect, X, px } = p;
      const fr = '#3A3346';
      const lens = (x, y) => {
        rect(x, y, 7, 1, fr);
        rect(x, y + 6, 7, 1, fr);
        rect(x, y, 1, 7, fr);
        rect(x + 6, y, 1, 7, fr);
        px(x + 5, y + 1, '#FFFFFF');
        px(x + 4, y + 2, 'rgba(255,255,255,0.55)');
      };
      if (view === 'front') {
        const y = ay - 33 + hb;
        lens(ax - 11, y);
        lens(ax + 4, y);
        rect(ax - 4, y + 2, 8, 1, fr);
      } else if (view === 'side') {
        const y = ay - 34 + hb;
        lens(Math.min(X(-10), X(-4)), y);
        rect(Math.min(X(-3), X(4)), y + 2, 8, 1, fr);
      }
    },
    roundGlasses: (p, view, hb) => {
      const { ax, ay, ring, CX, X, rect, px } = p;
      const lens = (cx, cy) => {
        ring(cx, cy, 3.3, 4.6, GOLD.shade);
        px(Math.floor(cx - 3), Math.floor(cy - 3), GOLD.high);
      };
      if (view === 'front') {
        const y = ay - 29 + hb;
        lens(ax - 7.5, y);
        lens(ax + 7.5, y);
        rect(ax - 3, y - 2, 6, 1, GOLD.base);
      } else if (view === 'side') {
        const y = ay - 30 + hb;
        lens(CX(-6.5), y);
        rect(Math.min(X(-2), X(5)), y - 2, 8, 1, GOLD.base);
      }
    },
    bow: (p, view, hb) => {
      const { ax, ay, ball, rect } = p;
      const y = ay - 41 + hb;
      const bx = view === 'side' ? p.CX(4) : ax + 9;
      ball(bx - 5, y, 4.5, 3.5, PINK, { flat: 0.3 });
      ball(bx + 5, y, 4.5, 3.5, PINK, { flat: 0.3 });
      ball(bx, y + 0.5, 2.2, 2.6, ramp('#DE7F9C'), { flat: 0.2 });
      rect(Math.round(bx) - 1, y - 1, 1, 1, PINK.high);
    },
    bowtie: (p, view) => {
      if (view === 'back') return;
      const { ax, ay, ball, CX } = p;
      const y = ay - 14;
      if (view === 'side') {
        ball(CX(-6), y, 2.5, 2.2, RED, { flat: 0.2 });
        return;
      }
      ball(ax - 5, y, 4, 3, RED, { flat: 0.25 });
      ball(ax + 5, y, 4, 3, RED, { flat: 0.25 });
      ball(ax, y, 2, 2.2, ramp('#C9555F'), { flat: 0.2 });
    },
    headset: (p, view, hb) => headphones(p, view, hb, NAVY, true),
    headphones: (p, view, hb) => headphones(p, view, hb, PINK, false),
    scarf: (p, view, hb, paws, frame) => {
      const { ax, ay, rect, X } = p;
      const y = ay - 16;
      const band = (x0, w) => {
        rect(x0, y, w, 6, MINT.base);
        rect(x0, y, w, 1, MINT.light);
        rect(x0, y + 5, w, 1, MINT.shade);
        for (let x = x0 + 2; x < x0 + w; x += 5) rect(x, y + 1, 2, 4, MINT.light);
      };
      if (view === 'front') {
        band(ax - 12, 24);
        rect(ax + 4, y + 5, 6, 9, MINT.base);
        rect(ax + 4, y + 5, 1, 9, MINT.light);
        rect(ax + 9, y + 5, 1, 9, MINT.shade);
        for (let x = ax + 4; x < ax + 10; x += 2) rect(x, y + 14, 1, 2, MINT.shade);
      } else if (view === 'back') {
        band(ax - 12, 24);
      } else {
        band(Math.min(X(-9), X(10)), 20);
        const sway = frame % 2 ? 1 : 0;
        const tx = Math.min(X(8 + sway), X(13 + sway));
        rect(tx, y + 3, 5, 9, MINT.base);
        rect(tx, y + 3, 5, 1, MINT.light);
        for (let x = tx; x < tx + 5; x += 2) rect(x, y + 12, 1, 2, MINT.shade);
      }
    },
    mortarboard: (p, view, hb) => {
      const { ax, ay, rect, X, px } = p;
      const y = ay - 52 + hb;
      if (view === 'side') {
        const x0 = Math.min(X(-14), X(17));
        rect(x0, y + 3, 32, 3, NAVY.deep);
        rect(x0, y + 3, 32, 1, NAVY.light);
        rect(Math.min(X(-8), X(11)), y + 6, 20, 5, NAVY.shade);
        const tx = X(15);
        rect(tx, y + 5, 1, 7, GOLD.base);
        rect(tx - 1, y + 12, 3, 3, GOLD.shade);
        return;
      }
      rect(ax - 10, y + 6, 20, 6, NAVY.shade);
      rect(ax - 10, y + 6, 20, 1, NAVY.deep);
      rect(ax - 20, y, 40, 6, NAVY.base);
      rect(ax - 20, y, 40, 1, NAVY.light);
      rect(ax - 18, y + 1, 36, 1, NAVY.high);
      rect(ax - 20, y + 5, 40, 1, NAVY.deep);
      px(ax - 1, y - 1, GOLD.light);
      px(ax, y - 1, GOLD.light);
      rect(ax + 16, y + 6, 2, 9, GOLD.base);
      rect(ax + 15, y + 15, 4, 4, GOLD.shade);
      px(ax + 16, y + 15, GOLD.light);
      if (view === 'front') ACCESSORIES.roundGlasses(p, view, hb);
    },
    wig: (p, view, hb) => {
      const { ax, ay, ball, CX } = p;
      const curl = (x, y) => ball(x, y, 3, 3, WHITE, { flat: 0.15 });
      const y = ay + hb;
      if (view === 'side') {
        for (const [dx, dy] of [[2, -39], [8, -37], [12, -32], [13, -26], [12, -20], [9, -15]]) curl(CX(dx), y + dy);
        return;
      }
      if (view === 'back') {
        for (const [dx, dy] of [[-12, -34], [-6, -38], [0, -39], [6, -38], [12, -34], [-14, -27], [-7, -30], [0, -31], [7, -30], [14, -27], [-14, -20], [-7, -22], [0, -23], [7, -22], [14, -20], [-11, -15], [-4, -16], [3, -16], [10, -15]]) curl(ax + dx, y + dy);
        return;
      }
      for (const [dx, dy] of [[-17, -34], [-18, -27], [-17, -20], [-15, -14], [17, -34], [18, -27], [17, -20], [15, -14]]) curl(ax + dx, y + dy);
      for (let dx = -12; dx <= 12; dx += 6) curl(ax + dx, y - 40 + Math.abs(dx) / 4);
    },
    monocle: (p, view, hb) => {
      const { ax, ay, ring, rect, px } = p;
      if (view !== 'front') return;
      const y = ay - 29 + hb;
      ring(ax + 7.5, y, 3.3, 4.7, GOLD.shade);
      px(ax + 5, y - 4, GOLD.high);
      px(ax + 9, y - 2, 'rgba(255,255,255,0.6)');
      for (let i = 0; i < 9; i++) px(ax + 11 + (i >> 2), Math.round(y + 4 + i), GOLD.base);
      rect(ax - 10, y - 6, 5, 1, INK);
      px(ax - 5, y - 7, INK);
    },
    quill: (p, view, hb, paws) => {
      const { px, rect } = p;
      if (!paws || view === 'back') return;
      const [x, y] = paws.r;
      for (let i = 0; i < 12; i++) {
        rect(x - 1 + (i >> 1), y - 3 - i, 3, 1, i % 3 === 0 ? PINK.shade : i % 2 ? PINK.light : WHITE.base);
      }
      px(x - 1, y - 2, INK);
      px(x - 1, y - 1, INK);
    },
    chess: (p, view, hb, paws) => {
      const { ball, rect } = p;
      if (!paws || view === 'back') return;
      const [x, y] = paws.r;
      rect(x - 3, y - 4, 7, 3, WHITE.shade);
      rect(x - 2, y - 9, 5, 5, WHITE.base);
      rect(x - 2, y - 9, 1, 5, WHITE.high);
      ball(x + 0.5, y - 12, 2.5, 2.5, WHITE, { flat: 0.2 });
    },
    clipboard: (p, view, hb, paws) => {
      const { rect } = p;
      if (!paws || view === 'back') return;
      const [x, y] = paws.r;
      rect(x - 5, y - 19, 15, 19, BANNERM.shade);
      rect(x - 4, y - 18, 13, 17, BANNERM.base);
      rect(x - 3, y - 16, 11, 14, PAPER.base);
      rect(x - 3, y - 16, 11, 1, PAPER.high);
      for (let r = 0; r < 5; r++) rect(x - 2, y - 13 + r * 2, r % 2 ? 6 : 8, 1, '#B8B2A8');
      rect(x, y - 21, 5, 3, '#8C8580');
    },
  };

  /** Headphones (and the headset, with its microphone): a band over the head and a cup over each ear. */
  function headphones(p, view, hb, rp, mic) {
    const { ax, ay, rect, ball, X, CX, px } = p;
    const y = ay + hb;
    if (view === 'side') {
      rect(Math.min(X(-4), X(9)), y - 43, 14, 3, rp.shade);
      rect(Math.min(X(-4), X(9)), y - 43, 14, 1, rp.light);
      ball(CX(3), y - 29, 3, 4, rp, { flat: 0.2 });
      if (mic) {
        for (let i = 0; i < 9; i++) px(X(1 - i), y - 22 + (i >> 2), rp.deep);
        ball(CX(-9), y - 20, 1.5, 1.5, PINK, { flat: 0 });
      }
      return;
    }
    for (let dx = -12; dx <= 11; dx++) {
      const yy = y - 41 - Math.round(2.2 - Math.abs(dx + 0.5) / 6);
      rect(ax + dx, yy, 1, 3, rp.shade);
      px(ax + dx, yy, rp.light);
    }
    for (const dx of [-15.5, 15.5]) ball(ax + dx, y - 27, 3.5, 5.5, rp, { flat: 0.15 });
    if (mic && view === 'front') {
      for (let i = 0; i < 9; i++) px(ax - 14 + i, y - 22 + (i >> 1), rp.deep);
      ball(ax - 5, y - 18, 1.6, 1.6, PINK, { flat: 0 });
    }
  }

  // ---- things carried ------------------------------------------------------------------------------

  /** @param {any} p @param {number} x @param {number} y paw centre */
  const HELD = {
    mail: (p, x, y) => {
      const { rect, px } = p;
      rect(x - 5, y - 14, 17, 12, '#C9C2B8');
      rect(x - 4, y - 13, 15, 10, '#FFFDF8');
      for (let i = 0; i < 7; i++) {
        px(x - 4 + i, y - 13 + (i >> 1), '#D8D0C4');
        px(x + 10 - i, y - 13 + (i >> 1), '#D8D0C4');
      }
      rect(x + 6, y - 12, 4, 4, '#E9737E');
      rect(x + 6, y - 12, 4, 1, '#F7B3BA');
      rect(x - 2, y - 20, 15, 8, '#F2E2B0');
      rect(x - 2, y - 20, 15, 1, '#FBF0CC');
    },
    paper: (p, x, y) => {
      const { rect } = p;
      rect(x - 4, y - 20, 14, 19, '#CFC8BE');
      rect(x - 3, y - 19, 12, 17, PAPER.base);
      rect(x - 3, y - 19, 12, 1, PAPER.high);
      for (let r = 0; r < 6; r++) rect(x - 1, y - 16 + r * 2, r % 3 === 2 ? 5 : 8, 1, '#B8B2A8');
    },
    mug: (p, x, y) => {
      const { rect, px } = p;
      rect(x - 3, y - 12, 9, 10, WHITE.shade);
      rect(x - 2, y - 12, 7, 9, WHITE.base);
      rect(x - 2, y - 12, 2, 9, WHITE.high);
      rect(x - 2, y - 12, 7, 2, '#7A4B33');
      rect(x + 6, y - 10, 2, 1, WHITE.shade);
      rect(x + 7, y - 9, 1, 3, WHITE.shade);
      rect(x + 6, y - 6, 2, 1, WHITE.shade);
      for (let i = 0; i < 4; i++) px(x + (i % 2), y - 15 - i * 2, 'rgba(255,255,255,0.7)');
    },
    can: (p, x, y) => {
      const { rect } = p;
      const c = ramp('#7FAEDF');
      rect(x - 3, y - 14, 10, 12, c.shade);
      rect(x - 2, y - 14, 8, 12, c.base);
      rect(x - 2, y - 14, 2, 12, c.light);
      rect(x - 3, y - 15, 10, 2, '#D8DCE2');
      rect(x - 1, y - 10, 6, 4, '#FFFFFF');
    },
    gavel: (p, x, y) => {
      const { rect } = p;
      rect(x, y - 16, 2, 14, BANNERM.deep);
      rect(x - 6, y - 23, 16, 8, BANNERM.shade);
      rect(x - 5, y - 23, 14, 7, BANNERM.base);
      rect(x - 5, y - 23, 14, 1, BANNERM.high);
      rect(x - 6, y - 23, 2, 8, '#C9962E');
      rect(x + 8, y - 23, 2, 8, '#C9962E');
    },
    deck: (p, x, y) => {
      const { rect, ax } = p;
      rect(ax - 12, y - 14, 25, 14, '#CFC8BE');
      rect(ax - 11, y - 13, 23, 12, PAPER.base);
      rect(ax - 10, y - 12, 21, 4, PINK.base);
      rect(ax - 10, y - 12, 21, 1, PINK.light);
      rect(ax - 8, y - 6, 13, 1, '#B8B2A8');
      rect(ax - 8, y - 4, 9, 1, '#B8B2A8');
      rect(ax + 6, y - 7, 4, 4, ramp('#9ED9BD').base);
    },
    book: (p, x, y) => {
      const { rect, ax } = p;
      rect(ax - 11, y - 13, 22, 12, RED.deep);
      rect(ax - 10, y - 12, 20, 10, RED.base);
      rect(ax - 10, y - 12, 20, 1, RED.light);
      rect(ax - 1, y - 13, 2, 12, RED.shade);
      rect(ax - 8, y - 9, 6, 1, '#FFF4E8');
      rect(ax + 2, y - 9, 6, 1, '#FFF4E8');
      rect(ax - 8, y - 7, 5, 1, '#FFF4E8');
      rect(ax + 2, y - 7, 5, 1, '#FFF4E8');
    },
  };

  // ---- poses ---------------------------------------------------------------------------------------

  /** Walking frames, front and back: feet heights (fine pixels up), paw swing and body bob. */
  const FRONT_WALK = {
    1: { lf: 0, rf: 3, lp: -1, rp: 1, bob: 0 },
    2: { lf: 1, rf: 1, lp: 0, rp: 0, bob: -1 },
    3: { lf: 3, rf: 0, lp: 1, rp: -1, bob: 0 },
    4: { lf: 1, rf: 1, lp: 0, rp: 0, bob: -1 },
  };

  /** Walking frames, side view (facing left): near and far foot x, lifts, arm swing and body bob. */
  const SIDE_WALK = {
    0: { nf: -3, ff: 4, nl: 0, fl: 0, na: 0, fa: 0, bob: 0 },
    1: { nf: -6, ff: 6, nl: 0, fl: 0, na: 3, fa: -2, bob: 0 },
    2: { nf: -1, ff: 2, nl: 0, fl: 2, na: 0, fa: 0, bob: -1 },
    3: { nf: 6, ff: -6, nl: 0, fl: 0, na: -3, fa: 2, bob: 0 },
    4: { nf: 2, ff: -1, nl: 2, fl: 0, na: 0, fa: 0, bob: -1 },
  };

  /**
   * Parses a pose name: front (stand, walk1-4, sit, wave1-2, hold, lift1-2), back (back, backWalk1-4) or side (side,
   * sideWalk1-4), plus the old two-frame names (walk2, backWalk2) which still work.
   * @param {string} pose
   */
  function parse(pose) {
    const n = Number((/(\d)$/.exec(pose) || [])[1] || 0);
    if (pose.startsWith('side')) return { view: 'side', frame: n };
    if (pose.startsWith('back')) return { view: 'back', frame: n };
    return { view: 'front', frame: pose.startsWith('walk') ? n : 0 };
  }

  /**
   * Draws one bear with the centre of its feet at (ax, ay), in fine pixels, on g (no transform).
   * look: { fur, accessory, sash }; eyes: open | blink | happy | closed | dizzy; held: mail | paper | mug | can |
   * gavel | deck | book | null; o.facing 'right' mirrors the side view; o.breath 1 breathes out (head and body down a
   * pixel).
   * @param {CanvasRenderingContext2D} g @param {number} ax @param {number} ay @param {any} look @param {string} pose
   * @param {string} eyes @param {string | null} held @param {{ facing?: string, breath?: number }} [o]
   */
  function draw(g, ax, ay, look, pose, eyes, held, o = {}) {
    const { view, frame } = parse(pose);
    const p = pen(g, ax, ay, view === 'side' && o.facing === 'right' ? -1 : 1);
    const fur = ramp(look.fur);
    const breath = o.breath ? 1 : 0;
    if (view === 'side') side(p, look, fur, frame, eyes, held, breath);
    else if (view === 'back') back(p, look, fur, frame, breath);
    else front(p, look, fur, pose, frame, eyes, held, breath);
  }

  /** @param {any} p @param {any} look @param {Ramp} fur @param {string} pose */
  function front(p, look, fur, pose, frame, eyes, held, breath) {
    const { ax, ay, ball, px, ell } = p;
    const cream = ramp(CREAM);
    const inner = ramp(INNER_EAR);
    const sit = pose === 'sit';
    const lifted = pose === 'lift1' || pose === 'lift2';
    const walk = FRONT_WALK[frame];
    const bob = (walk ? walk.bob : 0) + breath;
    const hb = bob;
    const two = held === 'deck' || held === 'book';
    // Paws and arms.
    let lp = [ax - 12, ay - 11 + bob];
    let rp = [ax + 12, ay - 11 + bob];
    if (walk) {
      lp[1] += walk.lp;
      rp[1] += walk.rp;
    }
    let rArm = [ax + 10, ay - 12 + bob, 3.5, 5];
    if (pose === 'wave1' || pose === 'wave2') {
      const up = pose === 'wave2' ? 3 : 0;
      rp = [ax + 15 + (up ? 1 : 0), ay - 24 - up];
      rArm = [ax + 13, ay - 18 - up / 2, 3, 5.5];
    } else if (lifted) {
      lp = [ax - 15, ay - 17];
      rp = [ax + 15, ay - 17];
      rArm = [ax + 13, ay - 14, 3, 5];
    } else if (two) {
      lp = [ax - 9, ay - 11 + bob];
      rp = [ax + 9, ay - 11 + bob];
    } else if (held || pose === 'hold') {
      rp = [ax + 12, ay - 16 + bob];
      rArm = [ax + 11, ay - 13 + bob, 3, 4.5];
    }
    const lArm = lifted ? [ax - 13, ay - 14, 3, 5] : [ax - 10, ay - 12 + bob, 3.5, 5];
    // Ears behind the head.
    for (const dx of [-11, 11]) {
      ball(ax + dx, ay - 38 + hb, 5.5, 5.5, fur);
      ball(ax + dx + (dx < 0 ? 0.5 : -0.5), ay - 37.5 + hb, 3, 3, inner, { outline: false, flat: 0.45, dither: 0 });
    }
    // Body, tummy patch with its seam, the sash.
    const body = [ax, ay - 11 + bob, 11, 10];
    ball(body[0], body[1], body[2], body[3], fur);
    ball(ax, ay - 9 + bob, 6.5, 6, cream, { outline: false, flat: 0.45, clip: body, dither: 0.02 });
    for (let y = ay - 14 + bob; y <= ay - 5 + bob; y += 2) px(ax - 1, y, cream.shade);
    if (look.sash) {
      const sash = ramp(look.sash);
      for (let i = 0; i < 18; i++) {
        const x = ax - 9 + i;
        const y = ay - 19 + bob + i;
        for (let t = 0; t < 4; t++) {
          const yy = y + t - 2;
          const u = (x + 0.5 - body[0]) / body[2];
          const v = (yy + 0.5 - body[1]) / body[3];
          if (u * u + v * v <= 0.92) px(x, yy, t === 0 ? sash.light : t === 3 ? sash.shade : sash.base);
        }
      }
    }
    // Feet.
    if (!sit) {
      let lfy = ay - 3;
      let rfy = ay - 3;
      let lfx = ax - 7;
      let rfx = ax + 7;
      if (walk) {
        lfy -= walk.lf;
        rfy -= walk.rf;
      } else if (lifted) {
        lfy = ay + (pose === 'lift1' ? 3 : 1);
        rfy = ay + (pose === 'lift1' ? 1 : 3);
        lfx -= 1;
        rfx += 1;
      }
      ball(lfx, lfy, 4.5, 3, fur, { flat: 0.2 });
      ball(rfx, rfy, 4.5, 3, fur, { flat: 0.2 });
    }
    // Arms, then the head, then the paws in front.
    ball(lArm[0], lArm[1], lArm[2], lArm[3], fur, { flat: 0.15 });
    ball(rArm[0], rArm[1], rArm[2], rArm[3], fur, { flat: 0.15 });
    const head = [ax, ay - 27 + hb, 15.5, 13.5];
    ball(head[0], head[1], head[2], head[3], fur, { flat: 0.1 });
    // A tuft on top.
    px(ax - 2, Math.floor(head[1] - head[3]) - 1, MARK);
    px(ax - 1, Math.floor(head[1] - head[3]) - 2, MARK);
    px(ax - 1, Math.floor(head[1] - head[3]) - 1, fur.light);
    // The face.
    ball(ax, ay - 21 + hb, 7, 5, cream, { flat: 0.35, dither: 0.02 });
    const ey = ay - 31 + hb;
    eye(p, ax - 9, ey, eyes || 'open');
    eye(p, ax + 6, ey, eyes || 'open');
    noseFront(p, ay - 25 + hb);
    mouthFront(p, ay - 22 + hb, eyes === 'closed' || eyes === 'dizzy' || lifted ? 'flat' : eyes === 'happy' ? 'open' : 'smile');
    ell(ax - 11.5, ay - 23.5 + hb, 2.4, 1.2, BLUSH);
    ell(ax + 11.5, ay - 23.5 + hb, 2.4, 1.2, BLUSH);
    px(ax - 12, ay - 24 + hb, '#FBC6CB');
    px(ax + 11, ay - 24 + hb, '#FBC6CB');
    // Accessories, things carried and the paws holding them.
    const paws = { l: lp, r: rp };
    const accessory = ACCESSORIES[look.accessory] || ACCESSORIES.none;
    const handHeld = look.accessory === 'quill' || look.accessory === 'chess' || look.accessory === 'clipboard';
    if (!(handHeld && held)) accessory(p, 'front', hb, paws, frame);
    if (held && HELD[held]) HELD[held](p, rp[0], rp[1]);
    for (const [x, y] of [lp, rp]) {
      ball(x, y, 3, 3, fur, { flat: 0.2 });
      px(Math.round(x) - 1, Math.round(y), cream.light);
      px(Math.round(x), Math.round(y), cream.base);
    }
  }

  /** @param {any} p @param {any} look @param {Ramp} fur */
  function back(p, look, fur, frame, breath) {
    const { ax, ay, ball, px } = p;
    const walk = FRONT_WALK[frame];
    const bob = (walk ? walk.bob : 0) + breath;
    for (const dx of [-11, 11]) ball(ax + dx, ay - 38 + bob, 5.5, 5.5, fur);
    for (const dx of [-10, 10]) ball(ax + dx, ay - 12 + bob + (walk ? (dx < 0 ? walk.rp : walk.lp) : 0), 3.5, 5, fur, { flat: 0.15 });
    ball(ax, ay - 11 + bob, 11, 10, fur);
    if (look.sash) {
      const sash = ramp(look.sash);
      for (let i = 0; i < 18; i++) for (let t = 0; t < 3; t++) px(ax + 8 - i, ay - 19 + bob + i + t, t === 0 ? sash.light : sash.shade);
    }
    const lfy = ay - 3 - (walk ? walk.rf : 0);
    const rfy = ay - 3 - (walk ? walk.lf : 0);
    ball(ax - 7, lfy, 4.5, 3, fur, { flat: 0.2 });
    ball(ax + 7, rfy, 4.5, 3, fur, { flat: 0.2 });
    ball(ax, ay - 5 + bob, 3, 2.6, ramp(ramp(look.fur).light), { flat: 0.2 });
    ball(ax, ay - 27 + bob, 15.5, 13.5, fur, { flat: 0.1 });
    // The seam down the back of the head.
    for (let y = ay - 39 + bob; y <= ay - 16 + bob; y += 2) px(ax - 1, y, fur.shade);
    const accessory = ACCESSORIES[look.accessory] || ACCESSORIES.none;
    accessory(p, 'back', bob, null, frame);
  }

  /** The side view, facing left (the pen mirrors it to face right). @param {any} p @param {any} look @param {Ramp} fur */
  function side(p, look, fur, frame, eyes, held, breath) {
    const { ay, ball, CX, X, px, rect, ell } = p;
    const cream = ramp(CREAM);
    const inner = ramp(INNER_EAR);
    const farFur = ramp(far(look.fur));
    const w = SIDE_WALK[frame] || SIDE_WALK[0];
    const bob = w.bob + breath;
    const hb = bob;
    // Behind the body: far ear, tail, far arm, far foot.
    ball(CX(6), ay - 37 + hb, 4.5, 5, farFur);
    ball(CX(10), ay - 9 + bob, 3, 3, ramp(fur.light), { flat: 0.2 });
    ball(CX(2 + w.fa), ay - 12 + bob, 3, 5, farFur, { flat: 0.15 });
    ball(CX(w.ff), ay - 3 - w.fl, 4, 2.6, farFur, { flat: 0.2 });
    const body = [CX(1), ay - 11 + bob, 9.5, 10];
    ball(body[0], body[1], body[2], body[3], fur);
    ball(CX(-4.5), ay - 10 + bob, 4, 6, cream, { outline: false, flat: 0.45, clip: body, dither: 0.02 });
    if (look.sash) {
      const sash = ramp(look.sash);
      for (let i = 0; i < 14; i++) for (let t = 0; t < 3; t++) {
        const x = X(-5 + Math.round(i * 0.8));
        const y = ay - 19 + bob + i + t;
        const u = (x + 0.5 - body[0]) / body[2];
        const v = (y + 0.5 - body[1]) / body[3];
        if (u * u + v * v <= 0.92) px(x, y, t === 0 ? sash.light : sash.base);
      }
    }
    ball(CX(w.nf), ay - 3 - w.nl, 4.5, 2.8, fur, { flat: 0.2 });
    // The near arm hangs below the head; the paw swings in front.
    ball(CX(1 + w.na), ay - 12 + bob, 3.5, 5.5, fur, { flat: 0.15 });
    // The head with its snout, the near ear, the face.
    ball(CX(1), ay - 27 + hb, 14, 13.5, fur, { flat: 0.1 });
    ball(CX(3), ay - 38 + hb, 4.6, 4.6, fur);
    ell(CX(2), ay - 37.5 + hb, 2, 2.4, inner.base);
    ball(CX(-10.5), ay - 22 + hb, 5.5, 4.5, cream, { flat: 0.3, dither: 0.02 });
    const nt = ay - 25 + hb;
    const noseX = Math.min(X(-16), X(-14));
    rect(noseX, nt, 3, 3, INK);
    px(noseX, nt, '#7A5C58');
    const mouth = '#6A4036';
    px(X(-13), nt + 4, mouth);
    px(X(-12), nt + 4, mouth);
    px(X(-11), nt + 3, mouth);
    eye(p, Math.min(X(-8), X(-6)), ay - 32 + hb, eyes || 'open');
    ell(CX(-3.5), ay - 23.5 + hb, 2.4, 1.2, BLUSH);
    // The near paw, swinging (or holding what's carried).
    const paw = [CX(-1 + w.na), ay - 7 + bob];
    const paws = { l: paw, r: [CX(-6), ay - 14 + bob] };
    const accessory = ACCESSORIES[look.accessory] || ACCESSORIES.none;
    const handHeld = look.accessory === 'quill' || look.accessory === 'chess' || look.accessory === 'clipboard';
    if (!(handHeld && held)) accessory(p, 'side', hb, paws, frame);
    if (held && HELD[held]) {
      HELD[held](p, paws.r[0], paws.r[1]);
      ball(paws.r[0], paws.r[1], 3, 3, fur, { flat: 0.2 });
    } else {
      ball(paw[0], paw[1], 3, 3, fur, { flat: 0.2 });
    }
  }

  /** Two paws typing on a desk (drawn over the desk top), alternating. @param {CanvasRenderingContext2D} g */
  function paws(g, ax, ay, look, frame) {
    const p = pen(g, ax, ay, 1);
    const fur = ramp(look.fur);
    const cream = ramp(CREAM);
    for (const [dx, up] of [[-10, frame ? 2 : 0], [10, frame ? 0 : 2]]) {
      p.ball(ax + dx, ay - 8 - up, 3.5, 2.8, fur, { flat: 0.2 });
      p.rect(ax + dx - 1, ay - 7 - up, 2, 1, cream.base);
    }
  }

  /** A book held open in both paws, reading. @param {CanvasRenderingContext2D} g */
  function book(g, ax, ay, look) {
    const p = pen(g, ax, ay, 1);
    HELD.book(p, ax, ay - 2);
    const fur = ramp(look.fur);
    p.ball(ax - 10, ay - 8, 3, 3, fur, { flat: 0.2 });
    p.ball(ax + 10, ay - 8, 3, 3, fur, { flat: 0.2 });
  }

  T.bearArt = { draw, paws, book, ramp, MARK };
})(typeof window !== 'undefined' ? window : globalThis);
