// @ts-check
// Teddy Office pixel art: palette, pixel helpers, the static rooms, furniture and bears, all drawn from code.
// Ported from the approved mock-up (docs/design/mockup). Sprites are drawn once into small canvases and cached.
'use strict';

(function (root) {
  const T = /** @type {any} */ ((root.Teddy = root.Teddy || {}));

  const W = 640;
  const H = 384;

  const P = {
    line: '#5A4031', ink: '#3B2A21', white: '#FFFFFF', cream: '#FFF8EC',
    wall: '#FFF5E6', wallStripe: '#FBEBD4', cap: '#CDA581', capDark: '#A9805D', skirting: '#E6C49B', skirtingLine: '#CFA477',
    wood1: '#F4DAB4', wood2: '#EED0A4', woodSeam: '#DFB98C',
    bannerm: '#D9A86C', oakDark: '#B7834F', oakLight: '#EDC793',
    deskTop: '#FFFDF7', deskFront: '#F1E6D5', deskLine: '#DCCBB2',
    butter: '#FFF2C4', butter2: '#FCE7A6', yellow: '#FFD84D', yellowDark: '#E7B52B',
    mint: '#C9EEDB', mint2: '#B9E6CF', mintMid: '#9ED9BD', mintDark: '#5DB68C',
    green: '#7ACB8E', greenDark: '#4C9C66', leaf: '#9BDCA9',
    post: '#3FA36C', postDark: '#2C7C50',
    pink: '#F9C3D3', pinkMid: '#F2A3BA', pinkDark: '#DE8BA4', blush: '#F5A3A6', earInner: '#F5C6BC',
    sky: '#C6E8F9', skyTop: '#B2DDF6', blue: '#ADD0F3', blueDark: '#7FAEDF', carpetBlue: '#DCEBFA', carpetBlue2: '#C9DEF5',
    lav: '#E8DFF8', lav2: '#DCD0F3', lavMid: '#C8B6EC', lavDark: '#A48ED9',
    peach: '#FFD6BA', peachDark: '#F0B08A', cork: '#E0B47F', corkDark: '#C99660',
    grey: '#E0DBD5', greyMid: '#C4BDB5', greyDark: '#9F978E', screen: '#2F3B55', screenMid: '#41506F', screenGlow: '#BDE7FF',
    red: '#F28E93', redDark: '#D66C75', navy: '#46527C', navyDark: '#323C5E', chalk: '#3F4C47',
    night: '#24305A', nightTop: '#1B2448', moon: '#F7EFC9',
  };

  /**
   * The palettes: the soft kawaii pastels the office was designed in, and a richer, warmer one after Dragon Quest's
   * HD-2D remakes (honey woods, walnut trim, deeper rugs and accents). setPalette swaps P's colours in place.
   */
  const PASTEL = { ...P };
  const RICH = {
    ...PASTEL,
    line: '#4A3226', ink: '#2E2228',
    wall: '#F6E8D2', wallStripe: '#EEDABD', cap: '#B98656', capDark: '#8A5E38', skirting: '#C49165', skirtingLine: '#9E6E44',
    wood1: '#E7BD86', wood2: '#DCAE74', woodSeam: '#B5834F',
    bannerm: '#C88D52', oakDark: '#93603A', oakLight: '#E0AE74',
    deskTop: '#EBCB9E', deskFront: '#D1A06A', deskLine: '#9E6E44',
    butter: '#FBE7AE', butter2: '#F6D88C', yellow: '#FFCF3D', yellowDark: '#D9A21E',
    mint: '#BFE7D2', mint2: '#AADCC3', mintMid: '#86CFAE', mintDark: '#3E9C73',
    green: '#62B979', greenDark: '#3B8452', leaf: '#8AD39C',
    pink: '#F4B0C3', pinkMid: '#E98AA6', pinkDark: '#C9668A', blush: '#F2949C', earInner: '#F2B8AE',
    sky: '#B9E2F8', skyTop: '#9FD4F4', blue: '#97C1EE', blueDark: '#5F92CF', carpetBlue: '#C3D7F1', carpetBlue2: '#ADC8EB',
    lav: '#DCCFF4', lav2: '#CBBBEE', lavMid: '#B39BE3', lavDark: '#8C70CC',
    peach: '#FFC9A6', peachDark: '#E6996C', cork: '#D9A469', corkDark: '#B88148',
    grey: '#D9D2CA', greyMid: '#B9B0A6', greyDark: '#8F857B',
    red: '#E9737E', redDark: '#C2505C', navy: '#3E4A78', navyDark: '#2B3458',
  };
  const PALETTES = { pastel: PASTEL, rich: RICH };
  let paletteName = 'pastel';
  /**
   * The pastel colours written into layouts and parts (world.js passes hex codes such as a chair's '#F2A3BA'), shown
   * as the current palette's equivalents. null with the pastels. No rich colour is also a pastel one, so a colour
   * already swapped passes through unchanged.
   * @type {Map<string, string> | null}
   */
  let remap = null;

  /** A colour in the current palette: a pastel palette colour becomes its equivalent, anything else is kept. @param {string} c */
  function pc(c) {
    if (!remap || typeof c !== 'string') return c;
    return remap.get(c) || remap.get(c.toUpperCase()) || c;
  }

  /** @param {string} name pastel | rich */
  function setPalette(name) {
    const next = PALETTES[name] ? name : 'pastel';
    if (next === paletteName) return;
    paletteName = next;
    Object.assign(P, PALETTES[next]);
    remap = null;
    if (next !== 'pastel') {
      remap = new Map();
      for (const [key, value] of Object.entries(PASTEL)) if (PALETTES[next][key] !== value) remap.set(value.toUpperCase(), PALETTES[next][key]);
    }
    tones.clear();
    cache.clear();
  }

  /** @type {CanvasRenderingContext2D} */
  let g;

  /**
   * Fine pixels per office pixel: 1, or 2 for the HD-2D detail (the office is then drawn at 1280×768). The helpers
   * below round to this grid, so code written in office pixels can place detail on half pixels.
   */
  let density = 1;

  /** @param {number} d */
  function setDensity(d) {
    density = d >= 2 ? 2 : 1;
  }

  /**
   * The richer HD-2D detail, on with the HD look (office.js): textured floors, panelled walls, windows with a sky that
   * follows the time of day, fuller plants, soft shadows and sprites lit from the top left. Off draws exactly the
   * original pixel art (sprites made with it on are cached under their own keys).
   */
  let detail = false;

  /** @param {boolean} on */
  function setDetail(on) {
    detail = !!on;
  }

  /** The four windows on the back wall: drawStatic draws them, hd.js lets the sun in through them. */
  const WINDOWS = [
    { x: 30, y: 9, w: 46, h: 28 },
    { x: 166, y: 9, w: 40, h: 28 },
    { x: 312, y: 9, w: 40, h: 28 },
    { x: 590, y: 9, w: 34, h: 28 },
  ];

  /**
   * The two wall clocks and the coffee machine, which drawLive draws every frame. With the HD-2D detail drawStatic
   * draws the clock faces and the machine's body once, so only the hands and the screen are drawn per frame.
   */
  const CLOCKS = [[372, 22], [396, 208]];
  const COFFEE = { x: 470, y: 222 };

  function useContext(ctx) {
    const previous = g;
    g = ctx;
    return previous;
  }

  // ---- pixel helpers ----------------------------------------------------------------------------

  function rect(x, y, w, h, c) {
    const k = density;
    g.fillStyle = remap ? pc(c) : c;
    g.fillRect(Math.round(x * k) / k, Math.round(y * k) / k, Math.round(w * k) / k, Math.round(h * k) / k);
  }

  function frame(x, y, w, h, c) {
    rect(x, y, w, 1, c);
    rect(x, y + h - 1, w, 1, c);
    rect(x, y, 1, h, c);
    rect(x + w - 1, y, 1, h, c);
  }

  /** A filled pixel ellipse on the current grid (fine pixels whose centres fall inside), one fill per row. */
  function ell(cx, cy, rx, ry, c) {
    const k = density;
    const s = 1 / k;
    g.fillStyle = remap ? pc(c) : c;
    for (let y = Math.floor((cy - ry - 1) * k); y <= Math.ceil((cy + ry + 1) * k); y++) {
      const dy = ((y + 0.5) * s - cy) / ry;
      if (dy * dy > 1) continue;
      let x0 = Infinity;
      let x1 = -Infinity;
      for (let x = Math.floor((cx - rx - 1) * k); x <= Math.ceil((cx + rx + 1) * k); x++) {
        const dx = ((x + 0.5) * s - cx) / rx;
        if (dx * dx + dy * dy <= 1) {
          if (x < x0) x0 = x;
          x1 = x;
        }
      }
      if (x1 >= x0) g.fillRect(x0 * s, y * s, (x1 - x0 + 1) * s, s);
    }
  }

  function oell(cx, cy, rx, ry, fill, line = P.line) {
    ell(cx, cy, rx + 1, ry + 1, line);
    ell(cx, cy, rx, ry, fill);
  }

  function box(x, y, w, h, fill, line = P.line) {
    rect(x, y, w, h, line);
    rect(x + 1, y + 1, w - 2, h - 2, fill);
  }

  function rbox(x, y, w, h, fill, line = P.line) {
    rect(x + 1, y, w - 2, h, line);
    rect(x, y + 1, w, h - 2, line);
    rect(x + 1, y + 1, w - 2, h - 2, fill);
  }

  function shadow(cx, cy, rx, ry) {
    if (detail) {
      softShadow(cx, cy, rx, ry);
      return;
    }
    g.globalAlpha = 0.16;
    ell(cx, cy, rx, ry, P.line);
    g.globalAlpha = 1;
  }

  /** A soft contact shadow: darkest in the middle, fading out a little past the ellipse. */
  function softShadow(cx, cy, rx, ry, strength = 1) {
    g.save();
    g.translate(cx, cy);
    g.scale(1, ry / rx);
    const r = rx * 1.3;
    const gr = g.createRadialGradient(0, 0, 0, 0, 0, r);
    gr.addColorStop(0, `rgba(62,40,28,${0.32 * strength})`);
    gr.addColorStop(0.45, `rgba(62,40,28,${0.24 * strength})`);
    gr.addColorStop(0.78, `rgba(62,40,28,${0.09 * strength})`);
    gr.addColorStop(1, 'rgba(62,40,28,0)');
    g.fillStyle = gr;
    g.fillRect(-r, -r, r * 2, r * 2);
    g.restore();
  }

  function shade(hex, amount) {
    const n = parseInt(pc(hex).slice(1), 16);
    const target = amount < 0 ? 0 : 255;
    const p = Math.abs(amount);
    return (
      '#' +
      [n >> 16, (n >> 8) & 255, n & 255]
        .map((c) => Math.round((target - c) * p + c).toString(16).padStart(2, '0'))
        .join('')
    );
  }

  function clip(x, y, w, h, draw) {
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    draw();
    g.restore();
  }

  // ---- detail helpers (only used with detail on) ----------------------------------------------------

  const tones = new Map();
  /** shade(), remembered: the detail pass asks for the same few hundred shades over and over. */
  function tone(hex, amount) {
    const key = hex + amount;
    let c = tones.get(key);
    if (!c) {
      c = shade(hex, amount);
      tones.set(key, c);
    }
    return c;
  }

  /** A repeatable "random" number in [0, 1) for a position, so textures come out the same every time. */
  function noise(x, y) {
    let n = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    n ^= n >>> 16;
    return (n >>> 0) / 4294967296;
  }

  /** @param {number[]} c @param {number} [a] */
  function css(c, a = 1) {
    return `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a})`;
  }

  /** @param {number[]} a @param {number[]} b @param {number} t */
  function mixRgb(a, b, t) {
    return a.map((v, i) => v + (b[i] - v) * t);
  }

  /** The floor darkening a little where it meets a wall. dir: which way the shadow fades (down, up, left, right). */
  function occlusion(x, y, w, h, dir, strength = 0.2) {
    const gr =
      dir === 'down' ? g.createLinearGradient(0, y, 0, y + h)
      : dir === 'up' ? g.createLinearGradient(0, y + h, 0, y)
      : dir === 'right' ? g.createLinearGradient(x, 0, x + w, 0)
      : g.createLinearGradient(x + w, 0, x, 0);
    gr.addColorStop(0, `rgba(72,46,30,${strength})`);
    gr.addColorStop(0.45, `rgba(72,46,30,${strength * 0.4})`);
    gr.addColorStop(1, 'rgba(72,46,30,0)');
    g.fillStyle = gr;
    g.fillRect(x, y, w, h);
  }

  // ---- floors and walls -------------------------------------------------------------------------

  function woodFloor(x, y, w, h) {
    if (density === 2 && T.fine) return void T.fine.woodFloor(x, y, w, h);
    if (detail) {
      woodFloorDetailed(x, y, w, h);
      return;
    }
    for (let r = 0; r * 8 < h; r++) {
      const yy = y + r * 8;
      const hh = Math.min(8, h - r * 8);
      rect(x, yy, w, hh, r % 2 ? P.wood1 : P.wood2);
      rect(x, yy + hh - 1, w, 1, P.woodSeam);
      for (let xx = x + (r % 2 ? 12 : 36); xx < x + w; xx += 48) rect(xx, yy, 1, hh - 1, P.woodSeam);
    }
  }

  /** The same planks, each its own shade, with a lit edge, grain and the odd knot. */
  function woodFloorDetailed(x, y, w, h) {
    for (let r = 0; r * 8 < h; r++) {
      const yy = y + r * 8;
      const hh = Math.min(8, h - r * 8);
      const rowTone = r % 2 ? P.wood1 : P.wood2;
      const edges = [x];
      for (let xx = x + (r % 2 ? 12 : 36); xx < x + w; xx += 48) edges.push(xx);
      edges.push(x + w);
      for (let i = 0; i < edges.length - 1; i++) {
        const px = edges[i];
        const pw = edges[i + 1] - px;
        if (pw <= 0) continue;
        const c = tone(rowTone, (Math.floor(noise(px, yy) * 5) - 2) * 0.016);
        rect(px, yy, pw, hh, c);
        if (hh > 3) rect(px, yy, pw, 1, tone(c, 0.24));
        for (let k = 0; k < 2; k++) {
          const len = 8 + Math.floor(noise(px + k * 17, yy + 3) * 22);
          if (len > pw - 5 || hh < 5) continue;
          const gx = px + 2 + Math.floor(noise(px + 1, yy + k * 5) * (pw - len - 3));
          const gy = yy + 2 + Math.floor(noise(px + 5, yy + k * 7) * (hh - 4));
          rect(gx, gy, len, 1, tone(c, -0.045));
        }
        if (pw > 16 && hh > 5 && noise(px + 3, yy + 9) < 0.2) {
          const kx = px + 5 + Math.floor(noise(px, yy + 11) * (pw - 12));
          rect(kx, yy + 3, 3, 1, tone(c, -0.09));
          rect(kx + 1, yy + 4, 1, 1, tone(c, -0.15));
        }
      }
      rect(x, yy + hh - 1, w, 1, P.woodSeam);
      for (let i = 1; i < edges.length - 1; i++) rect(edges[i], yy, 1, hh - 1, P.woodSeam);
    }
  }

  function checker(x, y, w, h, c1, c2) {
    if (density === 2 && T.fine) return void T.fine.tiles(x, y, w, h, c1, c2);
    for (let yy = 0; yy < h; yy += 8) {
      for (let xx = 0; xx < w; xx += 8) {
        const tw = Math.min(8, w - xx);
        const th = Math.min(8, h - yy);
        const c = (xx / 8 + yy / 8) % 2 ? c1 : c2;
        rect(x + xx, y + yy, tw, th, c);
        if (detail && tw > 3 && th > 3) {
          // Glazed tiles: a lit top and left edge, a shaded grout line, a speck or two.
          rect(x + xx, y + yy, tw, 1, tone(c, 0.4));
          rect(x + xx, y + yy + 1, 1, th - 1, tone(c, 0.22));
          rect(x + xx, y + yy + th - 1, tw, 1, tone(c, -0.05));
          rect(x + xx + tw - 1, y + yy, 1, th - 1, tone(c, -0.03));
          const n = noise(x + xx, y + yy);
          if (n < 0.45) rect(x + xx + 2 + Math.floor(n * 9), y + yy + 2 + Math.floor(n * 31) % 4, 1, 1, tone(c, -0.06));
        }
      }
    }
  }

  function carpet(x, y, w, h, c, dot) {
    if (density === 2 && T.fine) return void T.fine.carpet(x, y, w, h, c, dot);
    rect(x, y, w, h, c);
    if (detail) {
      // A soft woven texture under the pattern.
      const dark = tone(c, -0.03);
      const light = tone(c, 0.35);
      for (let yy = 0; yy < h; yy++) {
        for (let xx = yy % 2; xx < w; xx += 2) {
          const n = noise(x + xx, y + yy);
          if (n < 0.12) rect(x + xx, y + yy, 1, 1, dark);
          else if (n > 0.94) rect(x + xx, y + yy, 1, 1, light);
        }
      }
    }
    let row = 0;
    for (let yy = 2; yy < h; yy += 4, row++) {
      for (let xx = row % 2 ? 0 : 2; xx < w; xx += 4) rect(x + xx, y + yy, 1, 1, dot);
    }
  }

  const mintFloor = (x, y, w, h) => checker(x, y, w, h, P.mint, P.mint2);
  const butterFloor = (x, y, w, h) => checker(x, y, w, h, P.butter, P.butter2);

  function wallFace(x, y, w, h) {
    if (density === 2 && T.fine) return void T.fine.wallFace(x, y, w, h);
    rect(x, y, w, h, P.wall);
    for (let xx = x + 4; xx < x + w - 1; xx += 8) rect(xx, y + 4, 2, h - 9, P.wallStripe);
    rect(x, y, w, 3, P.cap);
    rect(x, y + 3, w, 1, P.capDark);
    rect(x, y + h - 5, w, 5, P.skirting);
    rect(x, y + h - 5, w, 1, P.skirtingLine);
    if (detail) {
      // Sprigs on the paper, a panelled dado under a rail, a shadow under the cornice, the skirting's foot.
      for (let yy = y + 8, n = 0; yy < y + h - 14; yy += 6, n++) {
        for (let xx = x + (n % 2 ? 8 : 0); xx < x + w - 1; xx += 16) rect(xx, yy, 1, 1, tone(P.wallStripe, -0.05));
      }
      const rail = y + h - 11;
      rect(x, rail + 2, w, y + h - 7 - rail, '#F8E7D0');
      for (let xx = x + 5; xx < x + w; xx += 10) rect(xx, rail + 3, 1, y + h - 9 - rail, '#EBD3B4');
      rect(x, rail, w, 1, tone(P.cap, 0.3));
      rect(x, rail + 1, w, 1, P.cap);
      rect(x, rail + 2, w, 1, tone(P.wall, -0.08));
      rect(x, y, w, 1, tone(P.cap, 0.32));
      rect(x, y + 4, w, 1, tone(P.wall, -0.07));
      rect(x, y + h - 4, w, 1, tone(P.skirting, 0.3));
      rect(x, y + h - 1, w, 1, tone(P.skirting, -0.16));
    }
  }

  function vWall(x, y, h) {
    if (density === 2 && T.fine) return void T.fine.vWall(x, y, h);
    rect(x, y, 6, h, P.cap);
    rect(x, y, 1, h, P.capDark);
    rect(x + 5, y, 1, h, P.capDark);
  }

  function doorway(x, y, w, floor) {
    if (density === 2 && T.fine) return void T.fine.doorway(x, y, w, floor);
    floor(x, y, w, 32);
    rect(x - 2, y, 2, 32, P.capDark);
    rect(x + w, y, 2, 32, P.capDark);
  }

  // ---- things on the walls ----------------------------------------------------------------------

  function windowW(x, y, w, h, night, sky) {
    if (detail) {
      windowDetailed(x, y, w, h, sky || (night ? NIGHT_SKY : DAY_SKY));
      return;
    }
    rect(x - 6, y - 3, w + 12, 2, P.oakDark);
    box(x, y, w, h, P.white);
    clip(x + 2, y + 2, w - 4, h - 4, () => {
      if (night) {
        rect(x + 2, y + 2, w - 4, h - 4, P.night);
        rect(x + 2, y + 2, w - 4, 4, P.nightTop);
        oell(x + w - 10, y + 9, 3, 3, P.moon, '#D9CFA0');
        ell(x + w - 8, y + 8, 2.2, 2.2, P.night);
        for (const [sx, sy] of [[6, 6], [13, 12], [20, 5], [27, 10], [9, 16]]) {
          if (sx < w - 14) rect(x + sx, y + sy, 1, 1, P.white);
        }
        ell(x + w * 0.3, y + h + 2, w * 0.45, 8, '#2F4E46');
        ell(x + w * 0.85, y + h + 4, w * 0.35, 8, '#35574C');
      } else {
        rect(x + 2, y + 2, w - 4, h - 4, P.sky);
        rect(x + 2, y + 2, w - 4, 4, P.skyTop);
        oell(x + w - 10, y + 9, 3, 3, P.yellow, '#F3C537');
        ell(x + 11, y + 11, 4.5, 2.2, P.white);
        ell(x + 15, y + 9.5, 3.2, 2.4, P.white);
        ell(x + w * 0.3, y + h + 2, w * 0.45, 8, P.green);
        ell(x + w * 0.85, y + h + 4, w * 0.35, 8, P.leaf);
      }
    });
    rect(x + Math.floor(w / 2), y + 1, 1, h - 2, P.white);
    rect(x + 1, y + Math.floor(h / 2), w - 2, 1, P.white);
    rbox(x - 5, y - 2, 6, h + 4, P.pink, P.pinkDark);
    rbox(x + w - 1, y - 2, 6, h + 4, P.pink, P.pinkDark);
    rect(x - 2, y + h, w + 4, 2, P.white);
    rect(x - 2, y + h + 2, w + 4, 1, P.greyMid);
  }

  /** What the windows show when hd.js hasn't said (sky colours 0-255, as hd.skyAt gives them). */
  const DAY_SKY = {
    top: [178, 221, 246], low: [214, 238, 251], sun: { x: 0.74, y: 0.3, colour: [255, 216, 77], up: 1 }, moon: { x: 0.7, y: 0.3, up: 0 },
    stars: 0, lit: 0, cloud: 1, cloudCol: [255, 255, 255], hillA: [122, 203, 142], hillB: [155, 220, 169], city: [168, 190, 214],
  };
  const NIGHT_SKY = {
    top: [27, 36, 72], low: [36, 48, 90], sun: { x: 0.74, y: 0.3, colour: [255, 216, 77], up: 0 }, moon: { x: 0.72, y: 0.32, up: 1 },
    stars: 1, lit: 1, cloud: 0, cloudCol: [64, 74, 116], hillA: [47, 78, 70], hillB: [53, 87, 76], city: [30, 36, 64],
  };

  /** A window with depth: the sky for the time of day, the sun or moon, clouds, a little town, hills, a sheen. */
  function windowDetailed(x, y, w, h, sky) {
    if (density !== 2 || !T.fine) {
      rect(x - 6, y - 3, w + 12, 2, P.oakDark);
      rect(x - 7, y - 4, 2, 4, P.oakDark);
      rect(x + w + 5, y - 4, 2, 4, P.oakDark);
    }
    box(x, y, w, h, P.white);
    const gx = x + 2;
    const gy = y + 2;
    const gw = w - 4;
    const gh = h - 4;
    const skyRow = (r) => mixRgb(sky.top, sky.low, Math.pow(clamp01(r / (gh - 1)), 1.4));
    clip(gx, gy, gw, gh, () => {
      for (let r = 0; r < gh; r++) rect(gx, gy + r, gw, 1, css(skyRow(r)));
      if (sky.stars > 0.05) {
        for (let i = 0; i < 10; i++) {
          g.globalAlpha = sky.stars * (0.45 + 0.55 * noise(x + i, 7));
          rect(gx + Math.floor(noise(x + i, 3) * gw), gy + Math.floor(noise(x, i + 5) * gh * 0.62), 1, 1, P.white);
        }
        g.globalAlpha = 1;
      }
      if (sky.sun.up > 0.02) {
        const sx = gx + sky.sun.x * gw;
        const sy = gy + sky.sun.y * gh;
        g.globalAlpha = 0.28 * sky.sun.up;
        ell(sx, sy, 6.5, 6.5, css(sky.sun.colour));
        g.globalAlpha = sky.sun.up;
        oell(sx, sy, 3, 3, css(sky.sun.colour), css(mixRgb(sky.sun.colour, [214, 120, 40], 0.3)));
        rect(sx - 1, sy - 2, 1, 1, '#FFF7D6');
        g.globalAlpha = 1;
      }
      if (sky.moon.up > 0.02) {
        const mx = gx + sky.moon.x * gw;
        const my = gy + sky.moon.y * gh;
        g.globalAlpha = 0.18 * sky.moon.up;
        ell(mx, my, 6, 6, P.moon);
        g.globalAlpha = sky.moon.up;
        oell(mx, my, 3, 3, P.moon, '#D9CFA0');
        ell(mx + 2, my - 1, 2.2, 2.2, css(skyRow(my - gy)));
        g.globalAlpha = 1;
      }
      if (sky.cloud > 0.05) {
        const cloud = (cx, cy, s) => {
          ell(cx, cy, 4.5 * s, 2.2 * s, css(mixRgb(sky.cloudCol, sky.top, 0.18)));
          ell(cx + 3 * s, cy - 1.2 * s, 3.2 * s, 2.4 * s, css(sky.cloudCol));
          ell(cx - 2 * s, cy - 0.8 * s, 2.6 * s, 1.8 * s, css(sky.cloudCol));
          rect(cx + 2 * s, cy - 3 * s, 2, 1, css(mixRgb(sky.cloudCol, [255, 255, 255], 0.6)));
        };
        g.globalAlpha = sky.cloud;
        cloud(gx + 8 + noise(x, 1) * (gw - 22), gy + 6 + noise(x, 2) * 4, 1);
        if (gw > 34) cloud(gx + 20 + noise(x, 4) * (gw - 26), gy + 12 + noise(x, 5) * 3, 0.7);
        g.globalAlpha = 1;
      }
      // A little town on the horizon, its windows lit after dark.
      for (let bx = gx - 1, i = 0; bx < gx + gw; i++) {
        const bw = 3 + Math.floor(noise(x + i, 11) * 5);
        const bh = 5 + Math.floor(noise(x + i, 13) * 8);
        const top = gy + gh - bh;
        rect(bx, top, bw, bh, css(sky.city));
        rect(bx, top, bw, 1, css(mixRgb(sky.city, sky.low, 0.35)));
        if (sky.lit > 0.05) {
          g.globalAlpha = sky.lit;
          for (let wy = top + 2; wy < gy + gh - 3; wy += 2) {
            for (let wx = bx + 1; wx < bx + bw - 1; wx += 2) if (noise(wx, wy) < 0.4) rect(wx, wy, 1, 1, '#FFD98A');
          }
          g.globalAlpha = 1;
        }
        bx += bw + 1 + Math.floor(noise(x + i, 17) * 3);
      }
      ell(x + w * 0.3, y + h + 2, w * 0.45, 8, css(sky.hillA));
      ell(x + w * 0.85, y + h + 4, w * 0.35, 8, css(sky.hillB));
      for (let i = 0; i < 5; i++) rect(x + 4 + noise(x, i + 21) * (w - 8), y + h - 6 + noise(x, i + 23) * 2, 1, 1, css(mixRgb(sky.hillA, [255, 255, 255], 0.25)));
      // The glass: a sheen, and a little shadow under the top of the frame.
      g.globalAlpha = 0.2;
      for (let r = 0; r < gh; r++) rect(gx + gw * 0.12 + (gh - r) * 0.42, gy + r, 2, 1, P.white);
      g.globalAlpha = 1;
      rect(gx, gy, gw, 1, 'rgba(70,46,32,0.2)');
    });
    if (density === 2 && T.fine) {
      T.fine.windowDressing(x, y, w, h);
      return;
    }
    rect(x + Math.floor(w / 2), y + 1, 1, h - 2, P.white);
    rect(x + 1, y + Math.floor(h / 2), w - 2, 1, P.white);
    rect(x + Math.floor(w / 2) + 1, y + 2, 1, h - 4, 'rgba(70,46,32,0.16)');
    rect(x + 2, y + Math.floor(h / 2) + 1, w - 4, 1, 'rgba(70,46,32,0.16)');
    // Curtains with folds and tie-backs.
    for (const cx of [x - 5, x + w - 1]) {
      rbox(cx, y - 2, 6, h + 4, P.pink, P.pinkDark);
      rect(cx + 2, y - 1, 1, h + 2, P.pinkMid);
      rect(cx + 4, y - 1, 1, h + 2, tone(P.pink, 0.35));
      rect(cx, y + Math.floor(h * 0.62), 6, 2, P.pinkDark);
    }
    rect(x - 2, y + h, w + 4, 2, P.white);
    rect(x - 2, y + h, w + 4, 1, '#FFFDF6');
    rect(x - 2, y + h + 2, w + 4, 1, P.greyMid);
    rect(x - 1, y + h + 3, w + 2, 1, 'rgba(70,46,32,0.14)');
  }

  /** @param {number} v */
  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  function picture(x, y, w, h) {
    if (density === 2 && T.fine) return void T.fine.picture(x, y, w, h);
    rect(x + w / 2 - 1, y - 4, 2, 4, P.oakDark);
    box(x, y, w, h, P.butter, P.oakDark);
    oell(x + w / 2, y + h / 2 + 2, 5, 4, P.yellow, P.yellowDark);
    rect(x + w / 2 - 4, y + h / 2 - 4, 8, 2, P.oakDark);
    rect(x + w / 2 - 2, y + h / 2 + 1, 4, 1, P.yellowDark);
  }

  /** A wall clock. With the HD-2D detail only its hands are drawn here (every frame): drawStatic draws the face once. */
  function clock(cx, cy, hours, minutes) {
    if (density === 2 && T.fine) return void T.fine.clock(cx, cy, hours, minutes);
    oell(cx, cy, 6, 6, P.white);
    rect(cx - 1, cy - 6, 2, 1, P.pinkMid);
    const line = (angle, length) => {
      for (let i = 1; i <= length; i++) {
        rect(cx - 0.5 + Math.round(Math.sin(angle) * i), cy - 0.5 - Math.round(Math.cos(angle) * i), 1, 1, P.ink);
      }
    };
    line(((hours % 12) + minutes / 60) * (Math.PI / 6), 3);
    line(minutes * (Math.PI / 30), 5);
    rect(cx - 1, cy - 1, 2, 2, P.ink);
  }

  function corkboard(x, y, w, h, count) {
    if (density === 2 && T.fine) return void T.fine.corkboard(x, y, w, h, count);
    box(x, y, w, h, P.cork, P.oakDark);
    for (let i = 0; i < 60; i++) rect(x + 2 + ((i * 37) % (w - 4)), y + 2 + ((i * 53) % (h - 4)), 1, 1, P.corkDark);
    const notes = [[5, 4, P.butter], [19, 7, P.pink], [33, 3, P.mint], [47, 8, P.blue], [60, 4, P.butter], [8, 19, P.mint], [24, 20, P.yellow], [40, 19, P.pink], [55, 20, P.lav]];
    notes.slice(0, Math.max(2, Math.min(notes.length, count))).forEach(([nx, ny, c]) => {
      box(x + nx, y + ny, 10, 9, c);
      rect(x + nx + 2, y + ny + 3, 6, 1, P.greyDark);
      rect(x + nx + 2, y + ny + 5, 4, 1, P.greyDark);
      rect(x + nx + 4, y + ny - 1, 2, 2, P.redDark);
    });
  }

  function bookshelf(x, y, w, h) {
    if (density === 2 && T.fine) return void T.fine.bookshelf(x, y, w, h);
    box(x, y, w, h, P.bannerm, P.oakDark);
    const colours = [P.red, P.blue, P.yellow, P.mintMid, P.pinkMid, P.lavDark, P.green, P.peachDark, P.navy];
    let i = 0;
    for (let sy = y + 2; sy + 11 <= y + h - 1; sy += 12) {
      rect(x + 1, sy, w - 2, 10, shade(P.bannerm, -0.25));
      rect(x + 1, sy + 10, w - 2, 2, P.oakDark);
      let bx = x + 3;
      while (bx < x + w - 6) {
        const bw = 3 + (i % 3);
        const bh = 6 + ((i * 7) % 4);
        rect(bx, sy + 10 - bh, bw, bh, colours[i % colours.length]);
        rect(bx, sy + 10 - bh, bw, 1, P.line);
        if (detail && bh > 2) {
          rect(bx, sy + 11 - bh, 1, bh - 1, tone(colours[i % colours.length], 0.3));
          if (bw > 3) rect(bx + 1, sy + 12 - bh + (i % 3), bw - 2, 1, tone(colours[i % colours.length], -0.18));
        }
        bx += bw + 1;
        i++;
        if (i % 7 === 0) bx += 4;
      }
    }
  }

  function banner(x, y, w, h) {
    if (density === 2 && T.fine) return void T.fine.banner(x, y, w, h);
    rect(x - 3, y, w + 6, 2, P.oakDark);
    rect(x, y + 2, w, h - 8, P.lavMid);
    rect(x, y + 2, 1, h - 8, P.lavDark);
    rect(x + w - 1, y + 2, 1, h - 8, P.lavDark);
    for (let i = 0; i < 6; i++) {
      rect(x, y + h - 6 + i, w / 2 - i * 2, 1, P.lavMid);
      rect(x + w / 2 + i * 2, y + h - 6 + i, w / 2 - i * 2, 1, P.lavMid);
    }
    rect(x, y + 5, w, 1, P.yellow);
    rect(x, y + h - 9, w, 1, P.yellow);
  }

  function pigeonholes(x, y, cols, rows) {
    if (density === 2 && T.fine) return void T.fine.pigeonholes(x, y, cols, rows);
    const cw = 10;
    const ch = 8;
    box(x, y, cols * cw + 2, rows * ch + 2, P.oakLight, P.oakDark);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = x + 1 + c * cw;
        const cy = y + 1 + r * ch;
        rect(cx, cy, cw, ch, P.oakDark);
        rect(cx + 1, cy + 1, cw - 1, ch - 1, shade(P.bannerm, -0.22));
        if ((r * cols + c) % 3 !== 1) {
          rect(cx + 2, cy + 3, cw - 3, ch - 4, P.white);
          rect(cx + 3, cy + 4, cw - 5, 1, P.greyMid);
        }
      }
    }
  }

  function upperCabinets(x, y, w) {
    if (density === 2 && T.fine) return void T.fine.upperCabinets(x, y, w);
    box(x, y, w, 14, P.mint, P.mintDark);
    for (let i = 1; i < w / 18; i++) rect(x + i * 18, y + 1, 1, 12, P.mintDark);
    for (let i = 0; i < w / 18; i++) rect(x + i * 18 + 8, y + 10, 3, 1, P.mintDark);
  }

  function chalkboard(x, y, w, h) {
    if (density === 2 && T.fine) return void T.fine.chalkboard(x, y, w, h);
    box(x, y, w, h, P.chalk, P.oakDark);
    rect(x + 3, y + 3, w - 10, 1, P.white);
    rect(x + 3, y + 6, w - 14, 1, P.pink);
    rect(x + 3, y + 9, w - 8, 1, P.butter);
    rect(x + 3, y + 12, w - 12, 1, P.mint);
  }

  // ---- built-in fixtures --------------------------------------------------------------------------

  function bigScreen(x, y, w, h) {
    if (density === 2 && T.fine) return void T.fine.bigScreen(x, y, w, h);
    shadow(x + w / 2, y + h + 15, 18, 3);
    rect(x + w / 2 - 3, y + h, 6, 12, P.greyDark);
    rbox(x + w / 2 - 17, y + h + 11, 34, 5, P.grey);
    rbox(x, y, w, h, P.screen, P.ink);
    rect(x + 2, y + 2, w - 4, 7, P.mintDark);
    [[5, P.yellow], [44, P.pinkMid], [83, P.blue]].forEach(([dx, c], i) => {
      const cx = x + dx;
      const cy = y + 12;
      box(cx, cy, 35, h - 15, P.white, P.screenMid);
      rect(cx + 1, cy + 1, 3, h - 17, c);
      rect(cx + 6, cy + 4, 24, 1, P.greyMid);
      rect(cx + 6, cy + 7, 18, 1, P.greyMid);
      rect(cx + 6, cy + 10, 21, 1, P.greyMid);
      if (i < 2) rbox(cx + 22, cy + 13, 11, 5, P.yellow, P.yellowDark);
    });
  }

  function counter(x, y, w) {
    if (density === 2 && T.fine) return void T.fine.counter(x, y, w);
    shadow(x + w / 2, y + 24, w / 2, 2);
    box(x, y + 5, w, 17, P.mint, P.mintDark);
    for (let i = 1; i < w / 18; i++) rect(x + i * 18, y + 6, 1, 15, P.mintDark);
    for (let i = 0; i < w / 18; i++) rect(x + i * 18 + 8, y + 10, 3, 1, P.mintDark);
    box(x - 1, y, w + 2, 6, P.white);
  }

  /** The coffee machine. With the HD-2D detail only its screen is drawn here (every frame): drawStatic draws the body once. */
  function coffeeMachine(x, y, brewing) {
    if (density === 2 && T.fine) return void T.fine.coffeeMachine(x, y, brewing);
    rbox(x, y - 13, 12, 14, P.redDark);
    rect(x + 2, y - 11, 8, 3, brewing ? P.screenGlow : P.screen);
    rect(x + 3, y - 6, 6, 1, P.ink);
    mug(x + 3, y - 5);
  }

  function kettle(x, y) {
    if (density === 2 && T.fine) return void T.fine.kettle(x, y);
    oell(x + 4, y - 4, 4, 3.5, P.yellow);
    rect(x + 2, y - 9, 4, 1, P.line);
    rect(x + 9, y - 5, 2, 1, P.line);
    rect(x + 2, y - 5, 1, 1, P.ink);
    rect(x + 5, y - 5, 1, 1, P.ink);
    rect(x + 3, y - 3, 2, 1, P.ink);
  }

  function sink(x, y) {
    if (density === 2 && T.fine) return void T.fine.sink(x, y);
    rect(x, y + 1, 16, 3, P.greyMid);
    rect(x + 7, y - 4, 2, 5, P.greyDark);
    rect(x + 7, y - 4, 5, 1, P.greyDark);
  }

  function fridge(x, y, w, h) {
    if (density === 2 && T.fine) return void T.fine.fridge(x, y, w, h);
    shadow(x + w / 2, y + h + 1, w / 2 + 1, 2);
    rbox(x, y, w, h, P.white);
    rect(x + 1, y + Math.floor(h * 0.38), w - 2, 1, P.line);
    rect(x + w - 4, y + 4, 1, 6, P.greyDark);
    rect(x + w - 4, y + Math.floor(h * 0.38) + 4, 1, 8, P.greyDark);
    rect(x + 3, y + 4, 4, 3, P.yellow);
    rect(x + 4, y + 9, 3, 3, P.pinkMid);
  }

  function filingCabinet(x, y) {
    if (density === 2 && T.fine) return void T.fine.filingCabinet(x, y);
    shadow(x + 9, y + 41, 10, 2);
    box(x, y, 18, 40, P.grey, P.greyDark);
    for (let i = 0; i < 3; i++) {
      box(x + 2, y + 3 + i * 12, 14, 11, P.white, P.greyMid);
      rect(x + 6, y + 5 + i * 12, 6, 2, P.butter);
      rect(x + 6, y + 9 + i * 12, 6, 1, P.greyDark);
    }
  }

  function cabinet(x, y, w, h) {
    if (density === 2 && T.fine) return void T.fine.cabinet(x, y, w, h);
    shadow(x + w / 2, y + h + 1, w / 2, 2);
    box(x, y, w, h, P.oakLight, P.oakDark);
    rect(x + 2, y + 3, w - 4, 1, P.oakDark);
  }

  function printer(x, y) {
    if (density === 2 && T.fine) return void T.fine.printer(x, y);
    rbox(x, y, 26, 12, P.grey);
    rect(x + 2, y + 2, 22, 2, P.white);
    rect(x + 18, y + 6, 2, 2, P.mintDark);
    rect(x + 21, y + 6, 2, 2, P.redDark);
    rect(x + 4, y + 9, 14, 1, P.ink);
    box(x + 5, y + 10, 12, 7, P.white, P.greyDark);
    rect(x + 7, y + 12, 8, 1, P.greyMid);
    rect(x + 7, y + 14, 6, 1, P.greyMid);
  }

  function face(x, y) {
    if (density === 2 && T.fine) return void T.fine.face(x, y);
    rect(x - 3, y, 1, 2, P.ink);
    rect(x + 2, y, 1, 2, P.ink);
    rect(x - 1, y + 2, 2, 1, P.ink);
    rect(x - 5, y + 2, 2, 1, P.blush);
    rect(x + 3, y + 2, 2, 1, P.blush);
  }

  function postBox(x, y) {
    if (density === 2 && T.fine) return void T.fine.postBox(x, y);
    shadow(x, y, 10, 2);
    rbox(x - 9, y - 5, 18, 5, P.postDark);
    ell(x, y - 30, 8, 5, P.line);
    rect(x - 8, y - 30, 16, 26, P.line);
    ell(x, y - 30, 7, 4, P.post);
    rect(x - 7, y - 30, 14, 25, P.post);
    rect(x - 5, y - 25, 10, 2, P.ink);
    rect(x - 6, y - 27, 12, 1, P.postDark);
    rbox(x - 3, y - 19, 6, 6, P.yellow, P.yellowDark);
    rect(x - 5, y - 31, 2, 10, shade(P.post, 0.25));
    face(x, y - 12);
  }

  /** Everything that never moves: floors, walls, doorways, what hangs on the walls, built-in fixtures. */
  function drawStatic(ctx, opts) {
    const previous = useContext(ctx);
    const night = !!opts.night;
    carpet(0, 48, 147, 144, P.carpetBlue, P.carpetBlue2);
    woodFloor(147, 48, 326, 144);
    carpet(473, 48, 167, 144, P.lav, P.lav2);
    mintFloor(0, 224, 203, 144);
    woodFloor(203, 224, 205, 144);
    butterFloor(408, 224, 232, 144);
    wallFace(0, 0, W, 48);
    wallFace(0, 192, W, 32);
    doorway(160, 192, 32, mintFloor);
    doorway(216, 192, 32, woodFloor);
    doorway(424, 192, 32, butterFloor);
    if (detail) {
      // Ambient occlusion: the floor darkens a little where it meets the walls (not across the doorways).
      occlusion(0, 48, W, 7, 'down');
      for (const [x0, x1] of [[0, 160], [192, 216], [248, 424], [456, W]]) occlusion(x0, 224, x1 - x0, 7, 'down');
      for (const [x0, x1] of [[0, 128], [160, W]]) occlusion(x0, 361, x1 - x0, 7, 'up', 0.14);
      for (const [x, y0, y1] of [[144, 48, 128], [144, 160, 192], [470, 48, 136], [470, 168, 192], [200, 224, 300], [200, 332, 368], [406, 224, 290], [406, 322, 368]]) {
        occlusion(x - 5, y0, 5, y1 - y0, 'left', 0.16);
        occlusion(x + 6, y0, 5, y1 - y0, 'right', 0.16);
      }
      for (const y0 of [48, 224]) {
        occlusion(6, y0, 5, 144, 'right', 0.16);
        occlusion(629, y0, 5, 144, 'left', 0.16);
      }
    }
    const win = (i) => windowW(WINDOWS[i].x, WINDOWS[i].y, WINDOWS[i].w, WINDOWS[i].h, night, opts.sky);
    win(0);
    picture(98, 12, 24, 20);
    win(1);
    corkboard(224, 7, 74, 32, opts.notes || 0);
    win(2);
    bookshelf(392, 5, 72, 40);
    banner(510, 4, 64, 38);
    win(3);
    pigeonholes(14, 197, 6, 2);
    upperCabinets(462, 197, 90);
    chalkboard(598, 198, 28, 17);
    vWall(144, 0, 128);
    vWall(144, 160, 32);
    vWall(470, 0, 136);
    vWall(470, 168, 24);
    vWall(200, 192, 108);
    vWall(200, 332, 36);
    vWall(406, 192, 98);
    vWall(406, 322, 46);
    filingCabinet(84, 196);
    filingCabinet(104, 196);
    cabinet(130, 214, 28, 22);
    printer(131, 203);
    bigScreen(262, 204, 124, 34);
    counter(462, 222, 100);
    kettle(504, 222);
    sink(528, 222);
    if (density === 2 && T.fine) {
      T.fine.fruitBowl(551, 220);
      T.fine.coffeeMachineBody(COFFEE.x, COFFEE.y);
      for (const [cx, cy] of CLOCKS) T.fine.clockFace(cx, cy);
    } else {
      oell(551, 220, 4, 2, P.white);
      oell(549, 218, 1.6, 1.6, P.red);
      oell(553, 218, 1.6, 1.6, P.yellow);
    }
    fridge(568, 202, 22, 44);
    if (density === 2 && T.fine) {
      T.fine.frontWall(0, 368, W, 16, 128, 32, night ? '#5B5F73' : '#EFE6D6');
    } else {
      rect(0, 368, W, 16, P.cap);
      rect(0, 368, W, 1, P.capDark);
      rect(128, 368, 32, 16, night ? '#5B5F73' : '#EFE6D6');
      rect(126, 368, 2, 16, P.oakDark);
      rect(160, 368, 2, 16, P.oakDark);
      if (detail) {
        rect(0, 369, 126, 1, tone(P.cap, 0.28));
        rect(162, 369, W - 162, 1, tone(P.cap, 0.28));
        for (let i = 0; i < 44; i++) {
          const gx = Math.floor(noise(i, 31) * (W - 24));
          const len = 6 + Math.floor(noise(i, 41) * 16);
          if (gx + len > 122 && gx < 166) continue;
          rect(gx, 371 + Math.floor(noise(i, 37) * 11), len, 1, tone(P.cap, -0.07));
        }
      }
    }
    vWall(0, 0, H);
    vWall(634, 0, H);
    useContext(previous);
  }

  /** Things drawn every frame on top of the static layer: the clocks and the coffee machine's screen. */
  function drawLive(ctx, now, brewing) {
    const previous = useContext(ctx);
    for (const [cx, cy] of CLOCKS) clock(cx, cy, now.getHours(), now.getMinutes());
    coffeeMachine(COFFEE.x, COFFEE.y, brewing);
    useContext(previous);
  }

  // ---- furniture --------------------------------------------------------------------------------

  function desk(x, y, w) {
    if (density === 2 && T.fine) return void T.fine.desk(x, y, w);
    shadow(x + w / 2, y + 20, w / 2 + 2, 3);
    box(x, y, w, 11, P.deskTop);
    box(x, y + 10, w, 9, P.deskFront);
    rect(x + 4, y + 13, w - 8, 1, P.deskLine);
  }

  function nameplate(cx, y) {
    if (density === 2 && T.fine) return void T.fine.nameplate(cx, y);
    rbox(cx - 14, y, 28, 6, P.butter, P.oakDark);
  }

  function monitorBack(x, y, on) {
    if (density === 2 && T.fine) return void T.fine.monitorBack(x, y, on);
    rect(x + 5, y, 4, 3, P.greyDark);
    rbox(x, y - 11, 14, 12, P.grey);
    rect(x + 3, y - 8, 8, 1, on ? P.screenGlow : P.greyMid);
    rect(x + 3, y - 6, 8, 1, on ? P.screenGlow : P.greyMid);
  }

  function mug(x, y, c = P.white) {
    if (density === 2 && T.fine) return void T.fine.mug(x, y, c);
    rbox(x, y, 5, 5, c);
    rect(x + 5, y + 1, 1, 3, P.line);
  }

  function papers(x, y) {
    if (density === 2 && T.fine) return void T.fine.papers(x, y);
    box(x, y, 8, 6, P.white, P.greyDark);
    box(x + 2, y - 2, 8, 6, P.white, P.greyDark);
    rect(x + 4, y, 4, 1, P.greyMid);
  }

  function plantPot(x, y, s = 1, sway = 0) {
    if (density === 2 && T.fine) return void T.fine.plantPot(x, y, s, sway);
    if (detail) {
      plantPotDetailed(x, y, s);
      return;
    }
    shadow(x, y, 6 * s, 2);
    rbox(x - 4 * s, y - 7 * s, 8 * s, 7 * s, P.white);
    rect(x - 4 * s + 1, y - 7 * s + 2, 8 * s - 2, 1, P.peach);
    oell(x - 3 * s, y - 10 * s, 3 * s, 3 * s, P.leaf, P.greenDark);
    oell(x + 3 * s, y - 11 * s, 3 * s, 3 * s, P.leaf, P.greenDark);
    oell(x, y - 14 * s, 3.5 * s, 3.5 * s, P.green, P.greenDark);
    rect(x - 1, y - 16 * s, 1, 1, '#D6F5DC');
  }

  /** A fuller plant: darker leaves behind, lit leaves in front with a vein each, a shaded pot. */
  function plantPotDetailed(x, y, s) {
    shadow(x, y, 6 * s, 2);
    const deep = tone(P.greenDark, -0.18);
    oell(x - 4.5 * s, y - 14 * s, 2.3 * s, 2 * s, P.greenDark, deep);
    oell(x + 4.5 * s, y - 15 * s, 2.3 * s, 2 * s, P.greenDark, deep);
    oell(x + 1 * s, y - 17.5 * s, 2 * s, 2 * s, tone(P.green, -0.08), P.greenDark);
    rbox(x - 4 * s, y - 7 * s, 8 * s, 7 * s, P.white);
    rect(x - 4 * s + 1, y - 7 * s + 2, 8 * s - 2, 1, P.peach);
    rect(x - 4 * s + 1, y - 7 * s + 3, 8 * s - 2, 1, tone(P.peach, -0.08));
    rect(x + 4 * s - 2, y - 7 * s + 1, 1, 7 * s - 2, P.grey);
    oell(x - 3 * s, y - 10 * s, 3 * s, 3 * s, P.leaf, P.greenDark);
    oell(x + 3 * s, y - 11 * s, 3 * s, 3 * s, P.leaf, P.greenDark);
    oell(x, y - 14 * s, 3.5 * s, 3.5 * s, P.green, P.greenDark);
    const lit = '#D6F5DC';
    rect(x - 4 * s, y - 12 * s, 1, 1, lit);
    rect(x + 2 * s, y - 13 * s, 1, 1, lit);
    rect(x - 1, y - 16 * s, 1, 1, lit);
    rect(x - 2 * s, y - 16 * s, 1, 1, '#B8EBC3');
    rect(x - 3 * s, y - 10 * s, 1, 2, tone(P.leaf, -0.18));
    rect(x + 3 * s, y - 11 * s, 1, 2, tone(P.leaf, -0.18));
    rect(x, y - 14 * s, 1, 3, tone(P.green, -0.2));
  }

  function chairBack(cx, y, c) {
    if (density === 2 && T.fine) return void T.fine.chairBack(cx, y, c);
    rbox(cx - 9, y, 18, 15, c);
    rect(cx - 7, y + 2, 14, 2, shade(c, 0.35));
  }

  function emptyChair(cx, y, c) {
    if (density === 2 && T.fine) return void T.fine.emptyChair(cx, y, c);
    rbox(cx - 9, y, 18, 13, c);
    rect(cx - 7, y + 2, 14, 2, shade(c, 0.35));
    rbox(cx - 8, y + 11, 16, 6, shade(c, 0.12));
  }

  function chairFromBehind(cx, y, c) {
    if (density === 2 && T.fine) return void T.fine.chairFromBehind(cx, y, c);
    shadow(cx, y + 18, 8, 2);
    rect(cx - 6, y + 15, 2, 3, P.greyDark);
    rect(cx + 4, y + 15, 2, 3, P.greyDark);
    rbox(cx - 8, y + 9, 16, 7, shade(c, -0.1));
    rbox(cx - 8, y, 16, 11, c);
    rect(cx - 6, y + 2, 12, 1, shade(c, 0.3));
  }

  function armchair(cx, y, c) {
    if (density === 2 && T.fine) return void T.fine.armchair(cx, y, c);
    rbox(cx - 13, y, 26, 16, c);
    rect(cx - 11, y + 2, 22, 2, shade(c, 0.35));
  }

  function armchairFront(cx, y, c) {
    if (density === 2 && T.fine) return void T.fine.armchairFront(cx, y, c);
    rbox(cx - 9, y + 17, 18, 8, shade(c, 0.12));
    rbox(cx - 15, y + 11, 7, 14, shade(c, -0.06));
    rbox(cx + 8, y + 11, 7, 14, shade(c, -0.06));
  }

  function sofaBack(x, y, w, c) {
    if (density === 2 && T.fine) return void T.fine.sofaBack(x, y, w, c);
    shadow(x + w / 2, y + 31, w / 2 + 2, 3);
    rbox(x, y, w, 16, c);
    rect(x + 2, y + 2, w - 4, 2, shade(c, 0.35));
    rbox(x + 6, y + 13, w - 12, 9, shade(c, 0.15));
  }

  function sofaFront(x, y, w, c) {
    if (density === 2 && T.fine) return void T.fine.sofaFront(x, y, w, c);
    rbox(x + 4, y + 20, w - 8, 9, shade(c, -0.08));
    rbox(x - 1, y + 8, 9, 21, c);
    rbox(x + w - 8, y + 8, 9, 21, c);
  }

  function ovalTable(cx, cy, rx, ry, c = P.bannerm) {
    if (density === 2 && T.fine) return void T.fine.ovalTable(cx, cy, rx, ry, c);
    shadow(cx, cy + ry + 5, rx, 3);
    ell(cx, cy + 3, rx + 1, ry + 1, P.line);
    ell(cx, cy + 3, rx, ry, shade(c, -0.2));
    ell(cx, cy, rx + 1, ry + 1, P.line);
    ell(cx, cy, rx, ry, c);
    ell(cx - rx * 0.3, cy - ry * 0.35, rx * 0.4, ry * 0.3, shade(c, 0.22));
  }

  function stool(cx, y, c) {
    if (density === 2 && T.fine) return void T.fine.stool(cx, y, c);
    shadow(cx, y + 9, 5, 2);
    rect(cx - 1, y + 2, 2, 7, P.greyDark);
    oell(cx, y, 4, 2.5, c);
  }

  function rug(x, y, w, h, c, border) {
    if (density === 2 && T.fine) return void T.fine.rug(x, y, w, h, c, border);
    rbox(x, y, w, h, c, border);
    frame(x + 3, y + 3, w - 6, h - 6, border);
  }

  function roundRug(cx, cy, rx, ry, c, border) {
    if (density === 2 && T.fine) return void T.fine.roundRug(cx, cy, rx, ry, c, border);
    ell(cx, cy, rx + 1, ry + 1, border);
    ell(cx, cy, rx, ry, c);
    ell(cx, cy, rx - 4, ry - 3, border);
    ell(cx, cy, rx - 5, ry - 4, c);
  }

  function coatStand(x, y) {
    if (density === 2 && T.fine) return void T.fine.coatStand(x, y);
    shadow(x, y, 6, 2);
    rect(x - 1, y - 32, 2, 32, P.oakDark);
    rbox(x - 6, y - 2, 12, 3, P.oakDark);
    rect(x - 6, y - 32, 12, 1, P.oakDark);
    rbox(x + 1, y - 30, 6, 12, P.blue);
    rbox(x - 6, y - 31, 4, 13, P.red);
  }

  function floorLamp(x, y) {
    if (density === 2 && T.fine) return void T.fine.floorLamp(x, y);
    shadow(x, y, 5, 2);
    rect(x - 1, y - 22, 2, 22, P.oakDark);
    rbox(x - 5, y - 2, 10, 3, P.oakDark);
    oell(x, y - 26, 6, 4, P.butter, P.yellowDark);
  }

  function globe(x, y) {
    if (density === 2 && T.fine) return void T.fine.globe(x, y);
    shadow(x, y, 6, 2);
    rect(x - 1, y - 8, 2, 8, P.oakDark);
    rbox(x - 5, y - 2, 10, 3, P.bannerm);
    oell(x, y - 14, 6, 6, P.blue);
    rect(x - 3, y - 17, 3, 2, P.green);
    rect(x + 1, y - 14, 3, 3, P.green);
    rect(x - 4, y - 12, 2, 2, P.green);
    rect(x - 8, y - 16, 1, 6, P.yellowDark);
  }

  function easel(x, y, w, h) {
    if (density === 2 && T.fine) return void T.fine.easel(x, y, w, h);
    shadow(x + w / 2, y + h + 9, w / 2, 2);
    rect(x + 3, y + h, 2, 9, P.oakDark);
    rect(x + w - 5, y + h, 2, 9, P.oakDark);
    box(x, y, w, h, P.white);
    oell(x + 7, y + 7, 3, 3, P.yellow, P.yellowDark);
    rect(x + 6, y + 11, 3, 2, P.greyDark);
    rect(x + 13, y + 4, 9, 1, P.blueDark);
    rect(x + 13, y + 7, 7, 1, P.pinkDark);
    rect(x + 13, y + 10, 9, 1, P.mintDark);
    rect(x + 3, y + 14, w - 6, 1, P.greyMid);
  }

  function trophy(x, y) {
    if (density === 2 && T.fine) return void T.fine.trophy(x, y);
    rbox(x - 4, y - 3, 8, 3, P.oakDark);
    rect(x - 1, y - 6, 2, 3, P.yellowDark);
    rect(x - 6, y - 11, 2, 3, P.yellowDark);
    rect(x + 4, y - 11, 2, 3, P.yellowDark);
    oell(x, y - 9, 3.5, 3, P.yellow, P.yellowDark);
  }

  function parcel(x, y, w, h) {
    if (density === 2 && T.fine) return void T.fine.parcel(x, y, w, h);
    box(x, y, w, h, '#D8A777', P.oakDark);
    rect(x + Math.floor(w / 2) - 1, y + 1, 2, h - 2, '#F3D9A8');
  }

  function envelope(x, y, c = P.white) {
    if (density === 2 && T.fine) return void T.fine.envelope(x, y, c);
    box(x, y, 8, 6, c);
    rect(x + 1, y + 1, 1, 1, P.greyMid);
    rect(x + 2, y + 2, 1, 1, P.greyMid);
    rect(x + 3, y + 3, 2, 1, P.greyMid);
    rect(x + 5, y + 2, 1, 1, P.greyMid);
    rect(x + 6, y + 1, 1, 1, P.greyMid);
  }

  function sortingTable(x, y, w) {
    if (density === 2 && T.fine) return void T.fine.sortingTable(x, y, w);
    shadow(x + w / 2, y + 18, w / 2 + 2, 2);
    rect(x + 2, y + 14, 2, 4, P.oakDark);
    rect(x + w - 4, y + 14, 2, 4, P.oakDark);
    box(x, y, w, 9, P.oakLight, P.oakDark);
    box(x, y + 8, w, 7, P.bannerm, P.oakDark);
  }

  function beanBag(cx, cy, c) {
    if (density === 2 && T.fine) return void T.fine.beanBag(cx, cy, c);
    shadow(cx, cy + 7, 10, 2);
    oell(cx, cy, 9, 7, c);
    ell(cx - 2, cy - 2, 5, 3, shade(c, 0.3));
  }

  function waterCooler(x, y) {
    if (density === 2 && T.fine) return void T.fine.waterCooler(x, y);
    shadow(x, y, 6, 2);
    rbox(x - 5, y - 14, 10, 14, P.white);
    oell(x, y - 20, 4, 5, '#D4F1FF', P.blueDark);
    rect(x - 3, y - 10, 2, 2, P.blueDark);
    rect(x + 1, y - 10, 2, 2, P.redDark);
  }

  // ---- bears ------------------------------------------------------------------------------------

  function eyes(x, y, kind) {
    if (kind === 'closed' || kind === 'blink') {
      rect(x - 5, y - 14, 3, 1, P.ink);
      rect(x + 2, y - 14, 3, 1, P.ink);
    } else if (kind === 'happy') {
      rect(x - 5, y - 14, 1, 1, P.ink);
      rect(x - 4, y - 15, 2, 1, P.ink);
      rect(x - 2, y - 14, 1, 1, P.ink);
      rect(x + 1, y - 14, 1, 1, P.ink);
      rect(x + 2, y - 15, 2, 1, P.ink);
      rect(x + 4, y - 14, 1, 1, P.ink);
    } else if (kind === 'dizzy') {
      for (const ex of [x - 4, x + 2]) {
        rect(ex - 1, y - 16, 1, 1, P.ink);
        rect(ex + 2, y - 16, 1, 1, P.ink);
        rect(ex, y - 15, 2, 1, P.ink);
        rect(ex - 1, y - 14, 1, 1, P.ink);
        rect(ex + 2, y - 14, 1, 1, P.ink);
      }
    } else {
      rect(x - 4, y - 15, 2, 2, P.ink);
      rect(x + 2, y - 15, 2, 2, P.ink);
      rect(x - 4, y - 15, 1, 1, P.white);
      rect(x + 2, y - 15, 1, 1, P.white);
    }
  }

  const ACCESSORIES = {
    none: () => undefined,
    glasses: (x, y) => {
      frame(x - 5, y - 16, 4, 4, P.ink);
      frame(x + 1, y - 16, 4, 4, P.ink);
      rect(x - 1, y - 15, 2, 1, P.ink);
    },
    roundGlasses: (x, y) => {
      frame(x - 5, y - 16, 4, 4, P.yellowDark);
      frame(x + 1, y - 16, 4, 4, P.yellowDark);
      rect(x - 1, y - 15, 2, 1, P.yellowDark);
    },
    bow: (x, y) => {
      oell(x + 3, y - 21, 2.2, 1.8, P.pinkMid);
      oell(x + 8, y - 21, 2.2, 1.8, P.pinkMid);
      rect(x + 4, y - 22, 3, 3, P.pinkDark);
    },
    bowtie: (x, y) => {
      oell(x - 3, y - 6, 2, 1.4, P.red);
      oell(x + 3, y - 6, 2, 1.4, P.red);
      rect(x - 1, y - 7, 2, 2, P.redDark);
    },
    headset: (x, y) => {
      rect(x - 3, y - 22, 6, 1, P.navy);
      rbox(x - 11, y - 15, 4, 6, P.navy, P.navyDark);
      rbox(x + 7, y - 15, 4, 6, P.navy, P.navyDark);
      rect(x - 8, y - 10, 1, 2, P.navyDark);
      rect(x - 7, y - 9, 3, 1, P.navyDark);
      rect(x - 5, y - 10, 2, 2, P.pinkMid);
    },
    headphones: (x, y) => {
      rect(x - 3, y - 22, 6, 1, P.pinkDark);
      rbox(x - 11, y - 16, 4, 7, P.pinkMid, P.pinkDark);
      rbox(x + 7, y - 16, 4, 7, P.pinkMid, P.pinkDark);
    },
    scarf: (x, y) => {
      rect(x - 6, y - 8, 12, 3, P.mintDark);
      rect(x - 6, y - 8, 12, 1, P.mintMid);
      rect(x + 2, y - 6, 3, 5, P.mintDark);
    },
    mortarboard: (x, y) => {
      rect(x - 5, y - 23, 10, 3, P.navyDark);
      rect(x - 10, y - 26, 20, 3, P.navy);
      rect(x - 10, y - 26, 20, 1, '#6B78A6');
      rect(x - 1, y - 27, 2, 1, P.yellow);
      rect(x + 8, y - 23, 1, 5, P.yellow);
      rect(x + 7, y - 19, 3, 2, P.yellowDark);
      ACCESSORIES.roundGlasses(x, y);
    },
    wig: (x, y) => {
      for (const [dx, dy] of [[-8.5, -17], [-9, -13], [-8, -9], [8.5, -17], [9, -13], [8, -9]]) {
        oell(x + dx, y + dy, 2.2, 2.2, P.white, P.greyMid);
      }
      oell(x, y - 20, 7, 3, P.white, P.greyMid);
    },
    monocle: (x, y) => {
      frame(x + 1, y - 16, 4, 4, P.yellowDark);
      rect(x + 4, y - 12, 1, 3, P.yellowDark);
      rect(x - 5, y - 18, 3, 1, P.ink);
    },
    quill: (x, y, rp) => {
      const [px, py] = rp;
      for (let i = 0; i < 7; i++) rect(px - 1 + Math.floor(i / 2), py - 2 - i, 2, 1, i % 2 ? P.pinkMid : P.white);
      rect(px - 1, py - 1, 1, 2, P.ink);
    },
    chess: (x, y, rp) => {
      const [px, py] = rp;
      oell(px + 1, py - 8, 1.6, 1.6, P.white);
      rbox(px - 1, py - 6, 5, 5, P.white);
    },
    clipboard: (x, y, rp) => {
      const [px, py] = rp;
      rbox(px - 2, py - 9, 8, 10, P.bannerm, P.oakDark);
      rect(px - 1, py - 7, 6, 7, P.white);
      rect(px, py - 10, 4, 2, P.greyDark);
      rect(px, py - 5, 4, 1, P.greyMid);
      rect(px, py - 3, 4, 1, P.greyMid);
    },
  };

  const HELD = {
    mail: (x, y, rp, fur) => {
      const [px, py] = rp;
      box(px - 3, py - 8, 10, 7, P.white);
      rect(px - 1, py - 6, 1, 1, P.greyMid);
      rect(px, py - 5, 4, 1, P.greyMid);
      rect(px + 4, py - 6, 1, 1, P.greyMid);
      box(px, py - 12, 10, 7, P.butter);
      rect(px + 6, py - 11, 2, 2, P.red);
      oell(px, py, 1.6, 1.6, fur);
    },
    paper: (x, y, rp, fur) => {
      const [px, py] = rp;
      box(px - 2, py - 10, 9, 11, P.white);
      rect(px, py - 8, 5, 1, P.greyMid);
      rect(px, py - 6, 4, 1, P.greyMid);
      rect(px, py - 4, 5, 1, P.greyMid);
      oell(px, py, 1.6, 1.6, fur);
    },
    mug: (x, y, rp, fur) => {
      const [px, py] = rp;
      mug(px - 1, py - 6, P.white);
      rect(px, py - 9, 1, 2, P.greyMid);
      oell(px, py, 1.6, 1.6, fur);
    },
    can: (x, y, rp, fur) => {
      const [px, py] = rp;
      rbox(px - 2, py - 7, 7, 6, P.blue, P.blueDark);
      rect(px + 5, py - 7, 3, 1, P.blueDark);
      oell(px, py, 1.6, 1.6, fur);
    },
    gavel: (x, y, rp, fur) => {
      const [px, py] = rp;
      rect(px, py - 8, 1, 7, P.oakDark);
      rbox(px - 3, py - 12, 8, 5, P.bannerm, P.oakDark);
      oell(px, py, 1.6, 1.6, fur);
    },
    deck: (x, y, rp, fur) => {
      box(x - 6, y - 7, 12, 7, P.white);
      rect(x - 5, y - 6, 10, 2, P.pinkMid);
      rect(x - 4, y - 3, 7, 1, P.greyMid);
      oell(x - 6, y - 4, 1.6, 1.6, fur);
      oell(x + 6, y - 4, 1.6, 1.6, fur);
    },
    book: (x, y, rp, fur) => {
      rbox(x - 5, y - 7, 10, 6, P.red, P.redDark);
      rect(x - 1, y - 7, 1, 6, P.redDark);
      rect(x - 4, y - 5, 3, 1, P.white);
      rect(x + 1, y - 5, 3, 1, P.white);
      oell(x - 5, y - 4, 1.6, 1.6, fur);
      oell(x + 5, y - 4, 1.6, 1.6, fur);
    },
  };

  /** Paw positions for a pose: [left, right], relative to the feet. */
  function pawsFor(pose) {
    switch (pose) {
      case 'wave1':
        return [[-6, -5], [8, -12]];
      case 'wave2':
        return [[-6, -5], [9, -15]];
      case 'hold':
        return [[-6, -5], [8, -10]];
      case 'lift1':
        return [[-8, -8], [8, -8]];
      case 'lift2':
        return [[-8, -9], [8, -9]];
      default:
        return [[-6, -5], [6, -5]];
    }
  }

  /**
   * Draws one bear with its feet at (x, y). b: { fur, accessory, sash }.
   * pose: stand | walk1 | walk2 | sit | back | backWalk1 | backWalk2 | wave1 | wave2 | hold | lift1 | lift2
   * eyes: open | blink | happy | closed | dizzy;  held: mail | paper | mug | can | gavel | deck | book | null
   */
  function bear(x, y, b, pose, eyesKind, held) {
    const f = b.fur;
    const dark = shade(f, -0.2);
    const light = shade(f, 0.3);
    const muzzle = '#FFF0DD';
    const seated = pose === 'sit';
    const back = pose === 'back' || pose === 'backWalk1' || pose === 'backWalk2';
    const lifted = pose === 'lift1' || pose === 'lift2';
    const [lpo, rpo] = pawsFor(held && !lifted && pose !== 'wave1' && pose !== 'wave2' ? (held === 'deck' || held === 'book' ? 'stand' : 'hold') : pose);
    const lp = [x + lpo[0], y + lpo[1]];
    const rp = [x + rpo[0], y + rpo[1]];
    let lf = -3;
    let rf = 3;
    let lfy = -1;
    let rfy = -1;
    if (pose === 'walk1' || pose === 'backWalk1') {
      lfy = 0;
      rfy = -2;
    } else if (pose === 'walk2' || pose === 'backWalk2') {
      lfy = -2;
      rfy = 0;
    } else if (pose === 'lift1') {
      lf = -4;
      rf = 3;
      lfy = 2;
      rfy = 0;
    } else if (pose === 'lift2') {
      lf = -3;
      rf = 4;
      lfy = 0;
      rfy = 2;
    }
    ell(x, y - 5, 6, 5.5, P.line);
    ell(x - 5, y - 18, 3.5, 3.5, P.line);
    ell(x + 5, y - 18, 3.5, 3.5, P.line);
    if (!back) {
      ell(lp[0], lp[1], 2.6, 2.6, P.line);
      ell(rp[0], rp[1], 2.6, 2.6, P.line);
    }
    if (!seated) {
      ell(x + lf, y + lfy, 2.4, 1.6, P.line);
      ell(x + rf, y + rfy, 2.4, 1.6, P.line);
    }
    ell(x, y - 5, 5, 4.5, f);
    if (!back) ell(x, y - 4, 3, 2.6, muzzle);
    if (b.sash && !back) for (let i = 0; i < 8; i++) rect(x - 4 + i, y - 9 + i, 2, 1, b.sash);
    if (!seated) {
      ell(x + lf, y + lfy - 0.2, 1.6, 0.9, dark);
      ell(x + rf, y + rfy - 0.2, 1.6, 0.9, dark);
    }
    ell(x - 5, y - 18, 2.5, 2.5, f);
    ell(x + 5, y - 18, 2.5, 2.5, f);
    if (!back) {
      ell(x - 5, y - 18, 1.2, 1.2, P.earInner);
      ell(x + 5, y - 18, 1.2, 1.2, P.earInner);
      ell(lp[0], lp[1], 1.6, 1.6, f);
      ell(rp[0], rp[1], 1.6, 1.6, f);
    }
    ell(x, y - 13, 8, 7, P.line);
    ell(x, y - 13, 7, 6, f);
    if (back) {
      rect(x - 4, y - 18, 8, 1, light);
      ell(x, y - 3, 1.6, 1.4, light);
      if (b.accessory === 'bow') ACCESSORIES.bow(x, y);
      if (b.accessory === 'mortarboard') {
        rect(x - 10, y - 26, 20, 3, P.navy);
        rect(x - 5, y - 23, 10, 3, P.navyDark);
      }
      if (b.accessory === 'wig') ACCESSORIES.wig(x, y);
      return;
    }
    rect(x - 5, y - 18, 2, 1, light);
    rect(x - 6, y - 17, 1, 2, light);
    rect(x + 3, y - 8, 2, 1, dark);
    ell(x, y - 10, 3.3, 2.4, muzzle);
    eyes(x, y, eyesKind || 'open');
    rect(x - 1, y - 11, 2, 1, P.ink);
    if (eyesKind === 'closed' || eyesKind === 'dizzy' || lifted) {
      rect(x - 1, y - 9, 2, 1, P.ink);
    } else {
      rect(x - 2, y - 10, 1, 1, P.ink);
      rect(x + 1, y - 10, 1, 1, P.ink);
      rect(x - 1, y - 9, 2, 1, P.ink);
    }
    rect(x - 6, y - 12, 2, 1, P.blush);
    rect(x + 4, y - 12, 2, 1, P.blush);
    const acc = ACCESSORIES[b.accessory] || ACCESSORIES.none;
    const handAccessory = b.accessory === 'quill' || b.accessory === 'chess' || b.accessory === 'clipboard';
    if (!(handAccessory && held)) acc(x, y, rp);
    if (held && HELD[held]) HELD[held](x, y, rp, f);
  }

  // ---- sprite cache -------------------------------------------------------------------------------

  const PAD_X = 120;
  const PAD_Y = 120;
  const SCRATCH_W = 320;
  const SCRATCH_H = 200;
  const scratch = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  const cache = new Map();

  /**
   * Draws once into a scratch canvas and crops to the pixels used. The returned sprite is drawn with its top-left at
   * (anchorX + ox, anchorY + oy) and size (w, h), in office pixels; its canvas holds `k` fine pixels per office pixel.
   * native: draw(ctx, ax, ay) works directly in fine pixels with no transform (the HD bears), and its marker outlines
   * are recoloured from what they border.
   * @param {(a: any, b: any, c?: any) => void} draw @param {boolean} [native]
   */
  function makeSprite(draw, native = false) {
    if (!scratch) return null;
    const k = density;
    const sw = SCRATCH_W * k;
    const sh = SCRATCH_H * k;
    if (scratch.width !== sw || scratch.height !== sh) {
      scratch.width = sw;
      scratch.height = sh;
    }
    const sctx = /** @type {CanvasRenderingContext2D} */ (scratch.getContext('2d', { willReadFrequently: true }));
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.clearRect(0, 0, sw, sh);
    if (native) {
      draw(sctx, PAD_X * k, PAD_Y * k);
    } else {
      sctx.setTransform(k, 0, 0, k, 0, 0);
      const previous = useContext(sctx);
      draw(PAD_X, PAD_Y);
      useContext(previous);
      sctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    const img = sctx.getImageData(0, 0, sw, sh);
    const data = img.data;
    let minX = sw;
    let minY = sh;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        if (data[(y * sw + x) * 4 + 3] !== 0) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return { canvas: null, ox: 0, oy: 0, w: 0, h: 0, k };
    const w = maxX - minX + 1;
    const h = maxY - minY + 1;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const cctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
    if (native) {
      finishOutlines(data, sw, minX, minY, maxX, maxY);
      cctx.putImageData(img, -minX, -minY, minX, minY, w, h);
    } else if (detail) {
      litEdges(data, sw, minX, minY, maxX, maxY);
      cctx.putImageData(img, -minX, -minY, minX, minY, w, h);
    } else {
      cctx.drawImage(scratch, minX, minY, w, h, 0, 0, w, h);
    }
    return { canvas, ox: minX / k - PAD_X, oy: minY / k - PAD_Y, w: w / k, h: h / k, k };
  }

  /**
   * Selective outlining for native sprites: every marker pixel (#FF00FF) becomes a darker shade of the pixels it
   * borders. On the silhouette it's lighter where it faces the light (top and left) and darker away from it; between
   * two parts it's a soft line in between.
   * @param {Uint8ClampedArray} d @param {number} stride
   */
  function finishOutlines(d, stride, minX, minY, maxX, maxY) {
    const isMark = (i) => d[i] === 255 && d[i + 1] === 0 && d[i + 2] === 255 && d[i + 3] === 255;
    const at = (x, y) => (x < minX || x > maxX || y < minY || y > maxY ? -1 : (y * stride + x) * 4);
    /** @type {number[]} */
    const marks = [];
    for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) if (isMark((y * stride + x) * 4)) marks.push(x, y);
    const out = [];
    for (let m = 0; m < marks.length; m += 2) {
      const x = marks[m];
      const y = marks[m + 1];
      let r = 0;
      let gg = 0;
      let b = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const i = at(x + dx, y + dy);
          if (i < 0 || d[i + 3] < 200 || isMark(i)) continue;
          r += d[i];
          gg += d[i + 1];
          b += d[i + 2];
          n++;
        }
      }
      const empty = (dx, dy) => {
        const i = at(x + dx, y + dy);
        return i < 0 || d[i + 3] === 0;
      };
      const litSide = empty(0, -1) || empty(-1, 0);
      const outer = litSide || empty(0, 1) || empty(1, 0);
      const f = !outer ? 0.48 : litSide ? 0.4 : 0.62;
      if (!n) {
        out.push([x, y, 90, 64, 49]);
        continue;
      }
      r /= n;
      gg /= n;
      b /= n;
      out.push([x, y, r * (1 - f) + 46 * f * 0.3, gg * (1 - f) + 22 * f * 0.3, b * (1 - f) + 44 * f * 0.3]);
    }
    for (const [x, y, r, gg, b] of out) {
      const i = (y * stride + x) * 4;
      d[i] = r;
      d[i + 1] = gg;
      d[i + 2] = b;
    }
  }

  /**
   * Light from the top left: edges facing it catch a warm highlight (dark outlines most), edges facing away darken a
   * little. Soft shadows (mostly see-through pixels) are left alone and count as empty.
   * @param {Uint8ClampedArray} d @param {number} stride
   */
  function litEdges(d, stride, minX, minY, maxX, maxY) {
    const solid = (x, y) => x >= minX && x <= maxX && y >= minY && y <= maxY && d[(y * stride + x) * 4 + 3] >= 128;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const i = (y * stride + x) * 4;
        if (d[i + 3] < 250) continue;
        const r = d[i];
        const gg = d[i + 1];
        const b = d[i + 2];
        const dark = r * 0.3 + gg * 0.59 + b * 0.11 < 110;
        if (!solid(x, y - 1) || !solid(x - 1, y)) {
          const k = dark ? 0.3 : 0.13;
          d[i] = r + (255 - r) * k;
          d[i + 1] = gg + (236 - gg) * k;
          d[i + 2] = b + (204 - b) * k;
        } else if (!solid(x, y + 1) || !solid(x + 1, y)) {
          const k = dark ? 0.12 : 0.11;
          d[i] = r + (36 - r) * k;
          d[i + 1] = gg + (22 - gg) * k;
          d[i + 2] = b + (16 - b) * k;
        }
      }
    }
  }

  function sprite(key, draw) {
    const k = density === 2 ? `hd2|${key}` : detail ? `hd|${key}` : key;
    let s = cache.get(k);
    if (!s) {
      s = makeSprite(draw);
      cache.set(k, s);
    }
    return s;
  }

  /** A sprite drawn directly in fine pixels: draw(ctx, ax, ay). */
  function nativeSprite(key, draw) {
    const k = `hd${density}n|${key}`;
    let s = cache.get(k);
    if (!s) {
      s = makeSprite(draw, true);
      cache.set(k, s);
    }
    return s;
  }

  /** The original bear's pose for the new pose names: it has no side view, and walks in two frames. @param {string} pose */
  function legacyPose(pose) {
    if (pose === 'side') return 'stand';
    const m = /^(side|back)?[wW]alk(\d)$/.exec(pose);
    if (!m) return pose;
    const odd = Number(m[2]) % 2 === 1;
    return m[1] === 'back' ? (odd ? 'backWalk1' : 'backWalk2') : odd ? 'walk1' : 'walk2';
  }

  /**
   * A bear's sprite. With the HD-2D detail (density 2) it's the new bear from bears.js, which also has side views
   * (facing 'left' or 'right') and breathing; otherwise the original pixel bear.
   */
  function bearSprite(look, pose, eyesKind, held, facing, breath) {
    if (density === 2 && T.bearArt) {
      const key = `bear|${look.fur}|${look.accessory}|${look.sash || ''}|${pose}|${eyesKind}|${held || ''}|${facing || ''}|${breath ? 1 : 0}`;
      return nativeSprite(key, (ctx, ax, ay) => T.bearArt.draw(ctx, ax, ay, look, pose, eyesKind, held, { facing, breath }));
    }
    const p = legacyPose(pose);
    const key = `bear|${look.fur}|${look.accessory}|${look.sash || ''}|${p}|${eyesKind}|${held || ''}`;
    return sprite(key, (x, y) => bear(x, y, look, p, eyesKind, held));
  }

  /** Draws a sprite anchored at (x, y), in office pixels, whatever its density. */
  function blit(ctx, sp, x, y) {
    if (sp && sp.canvas) ctx.drawImage(sp.canvas, x + sp.ox, y + sp.oy, sp.w, sp.h);
  }

  // ---- light on sprites (HD-2D) -------------------------------------------------------------------

  /**
   * Made once per sprite: a soft silhouette for the shadow it casts, and its edges facing left, right, up and down for
   * rim light.
   */
  function masksOf(sp) {
    if (sp.masks) return sp.masks;
    const src = sp.canvas;
    const w = src.width;
    const h = src.height;
    const k = sp.k || 1;
    const data = /** @type {CanvasRenderingContext2D} */ (src.getContext('2d')).getImageData(0, 0, w, h).data;
    const solid = (x, y) => x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * 4 + 3] >= 128;
    const pad = 3 * k;
    const flat = document.createElement('canvas');
    flat.width = w;
    flat.height = h;
    const fctx = /** @type {CanvasRenderingContext2D} */ (flat.getContext('2d'));
    fctx.drawImage(src, 0, 0);
    fctx.globalCompositeOperation = 'source-in';
    fctx.fillStyle = '#2A1A14';
    fctx.fillRect(0, 0, w, h);
    const shadow = document.createElement('canvas');
    shadow.width = w + pad * 2;
    shadow.height = h + pad * 2;
    const shctx = /** @type {CanvasRenderingContext2D} */ (shadow.getContext('2d'));
    shctx.filter = `blur(${k}px)`;
    shctx.drawImage(flat, pad, pad);
    /** @type {Record<string, HTMLCanvasElement>} */
    const rims = {};
    for (const [name, dx, dy] of /** @type {[string, number, number][]} */ ([['l', -1, 0], ['r', 1, 0], ['u', 0, -1], ['d', 0, 1]])) {
      const m = document.createElement('canvas');
      m.width = w;
      m.height = h;
      const mctx = /** @type {CanvasRenderingContext2D} */ (m.getContext('2d'));
      const id = mctx.createImageData(w, h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (solid(x, y) && (!solid(x + dx, y + dy) || (k > 1 && !solid(x + dx * 2, y + dy * 2) && name !== 'd'))) {
            const i = (y * w + x) * 4;
            id.data[i] = 255;
            id.data[i + 1] = 255;
            id.data[i + 2] = 255;
            id.data[i + 3] = solid(x + dx, y + dy) ? 120 : 255;
          }
        }
      }
      mctx.putImageData(id, 0, 0);
      rims[name] = m;
    }
    sp.masks = { shadow, pad: pad / k, rims };
    return sp.masks;
  }

  /**
   * The shadow a sprite standing at (x, y) casts on the floor away from a light at (lx, ly), as the HD-2D games do with
   * a point light: its silhouette laid down along the floor, longer the further the light, fading with strength (0-1).
   */
  function castShadow(ctx, sp, x, y, lx, ly, strength) {
    if (!sp || !sp.canvas || strength <= 0.02) return;
    const m = masksOf(sp);
    let dx = x - lx;
    let dy = y - ly;
    const dist = Math.hypot(dx, dy) || 1;
    dx /= dist;
    dy /= dist;
    const len = Math.min(1.3, Math.max(0.3, dist / 46));
    ctx.save();
    ctx.globalAlpha = Math.min(0.42, strength * 0.42);
    ctx.transform(dy, -0.6 * dx, -len * dx, -0.6 * len * dy, x, y);
    ctx.drawImage(m.shadow, sp.ox - m.pad, sp.oy - m.pad, sp.w + m.pad * 2, sp.h + m.pad * 2);
    ctx.restore();
  }

  const tint = typeof document !== 'undefined' ? document.createElement('canvas') : null;

  /**
   * Rim light: the edges of a sprite at (x, y) facing a coloured light at (lx, ly) catch that colour. strength 0-1.
   * @param {CanvasRenderingContext2D} ctx @param {any} sp @param {string} colour a CSS colour
   */
  function rimLight(ctx, sp, x, y, lx, ly, colour, strength) {
    if (!tint || !sp || !sp.canvas || strength <= 0.03) return;
    const m = masksOf(sp);
    const cx = x;
    const cy = y + sp.oy + sp.h / 2;
    let ux = lx - cx;
    let uy = ly - cy;
    const d = Math.hypot(ux, uy) || 1;
    ux /= d;
    uy /= d;
    const parts = /** @type {[string, number][]} */ ([
      [ux < 0 ? 'l' : 'r', Math.abs(ux)],
      [uy < 0 ? 'u' : 'd', Math.abs(uy) * (uy < 0 ? 0.8 : 0.35)],
    ]);
    const w = sp.canvas.width;
    const h = sp.canvas.height;
    if (tint.width < w || tint.height < h) {
      tint.width = Math.max(tint.width, w);
      tint.height = Math.max(tint.height, h);
    }
    const tctx = /** @type {CanvasRenderingContext2D} */ (tint.getContext('2d'));
    for (const [name, weight] of parts) {
      const a = strength * weight;
      if (a < 0.04) continue;
      tctx.globalCompositeOperation = 'copy';
      tctx.drawImage(m.rims[name], 0, 0);
      tctx.globalCompositeOperation = 'source-in';
      tctx.fillStyle = colour;
      tctx.fillRect(0, 0, w, h);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = Math.min(1, a);
      ctx.drawImage(tint, 0, 0, w, h, x + sp.ox, y + sp.oy, sp.w, sp.h);
      ctx.restore();
    }
  }

  function clearCache(prefix) {
    for (const key of [...cache.keys()]) {
      const bare = key.replace(/^hd\d?n?\|/, '');
      if (!prefix || bare.startsWith(prefix)) cache.delete(key);
    }
  }

  T.art = {
    W,
    H,
    P,
    WINDOWS,
    shade,
    setDetail,
    setDensity,
    setPalette,
    pc,
    PALETTE_NAMES: Object.keys(PALETTES),
    get density() {
      return density;
    },
    get palette() {
      return paletteName;
    },
    tone,
    noise,
    occlusion,
    useContext,
    drawStatic,
    drawLive,
    sprite,
    nativeSprite,
    bearSprite,
    blit,
    castShadow,
    rimLight,
    clearCache,
    ACCESSORY_NAMES: Object.keys(ACCESSORIES),
    draw: {
      rect,
      frame,
      ell,
      oell,
      box,
      rbox,
      shadow,
      softShadow,
      woodFloor,
      carpet,
      wallFace,
      windowW,
      picture,
      corkboard,
      bookshelf,
      desk,
      nameplate,
      monitorBack,
      mug,
      papers,
      plantPot,
      chairBack,
      emptyChair,
      chairFromBehind,
      armchair,
      armchairFront,
      sofaBack,
      sofaFront,
      ovalTable,
      stool,
      rug,
      roundRug,
      coatStand,
      floorLamp,
      globe,
      easel,
      trophy,
      parcel,
      envelope,
      sortingTable,
      beanBag,
      waterCooler,
      cabinet,
      postBox,
      filingCabinet,
      vWall,
      doorway,
      clock,
      banner,
      pigeonholes,
      upperCabinets,
      chalkboard,
      bigScreen,
      counter,
      coffeeMachine,
      kettle,
      sink,
      fridge,
      printer,
      bear,
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
