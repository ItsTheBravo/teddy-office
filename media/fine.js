// @ts-check
// Teddy Office HD-2D scenery: floors, walls, windows, boards, shelves, rugs, fixtures and furniture at twice the
// detail, used when the office is drawn at density 2 (art.js hands over to these). Smooth and detailed rather than
// chunky, after Dragon Quest's HD-2D remakes, which "forego pixels in the background" so that the characters read as
// the pixel art: wood grain and knots, woven rugs with borders and fringes, panelled and papered walls, curtains with
// folds, bevelled furniture with drawers and handles, upholstery with piping and buttons, metal with a sheen, desk
// clutter. A little lower in contrast than the bears, so they stay the focus. Positions are in office pixels, with
// half-pixel detail. All of it is drawn once into cached layers and sprites, except the clocks' hands and the coffee
// machine's screen, which are a few squares drawn every frame.
'use strict';

(function (root) {
  const T = /** @type {any} */ ((root.Teddy = root.Teddy || {}));
  const H = 0.5;

  /** art.js's helpers and palette, looked up when drawing (art.js loads first). */
  const A = () => T.art;
  const D = () => T.art.draw;
  const P = () => T.art.P;
  const tone = (c, a) => T.art.tone(c, a);
  const noise = (x, y) => T.art.noise(x, y);
  const snap = (v) => Math.round(v * 2) / 2;

  // ---- floors ---------------------------------------------------------------------------------------

  /** Bannerm planks: staggered lengths, each its own shade, with grain, the odd knot, lit edges and dark seams. */
  function woodFloor(x, y, w, h) {
    const { rect } = D();
    const p = P();
    const seam = p.woodSeam;
    for (let r = 0; r * 8 < h; r++) {
      const yy = y + r * 8;
      const hh = Math.min(8, h - r * 8);
      let px = x - Math.floor(noise(r + Math.floor(x), 3) * 34);
      let id = 0;
      while (px < x + w) {
        const len = 30 + Math.floor(noise(px + 7, r + Math.floor(y)) * 32);
        const x0 = Math.max(x, px);
        const x1 = Math.min(x + w, px + len);
        if (x1 - x0 > 0.5) plank(x0, yy, x1 - x0, hh, r % 2 ? p.wood1 : p.wood2, px * 31 + r * 7 + id, px >= x);
        px += len;
        id++;
      }
      rect(x, yy + hh - H, w, H, seam);
      rect(x, yy + hh - 1, w, H, tone(r % 2 ? p.wood1 : p.wood2, -0.035));
    }
  }

  function plank(x, y, w, h, rowTone, seed, startsHere) {
    const { rect, ell } = D();
    const base = tone(rowTone, (noise(seed, 5) - 0.5) * 0.07);
    rect(x, y, w, h, base);
    rect(x, y, w, H, tone(base, 0.2));
    const lines = 2 + Math.floor(noise(seed, 9) * 3);
    for (let i = 0; i < lines; i++) {
      let gy = snap(y + 1.5 + (i + noise(seed, 13 + i) * 0.6) * ((h - 3) / lines));
      let gx = x + 1 + noise(seed + i, 17) * 8;
      const c = tone(base, -0.045 - noise(seed, 19 + i) * 0.03);
      while (gx < x + w - 2) {
        const seg = Math.min(4 + noise(gx * 3, gy) * 16, x + w - 1 - gx);
        if (seg > 0.5) rect(snap(gx), gy, snap(seg), H, c);
        gx += seg + 1 + noise(gx, seed) * 5;
        if (noise(gx, gy * 2) < 0.3) gy = Math.min(y + h - 1.5, Math.max(y + 1, gy + (noise(gx, 3) < 0.5 ? -H : H)));
      }
    }
    if (w > 20 && noise(seed, 23) < 0.28) {
      const kx = snap(x + 6 + noise(seed, 29) * (w - 12));
      const ky = snap(y + 2.5 + noise(seed, 31) * (h - 5));
      ell(kx, ky, 1.7, 0.9, tone(base, -0.1));
      ell(kx, ky, 0.8, 0.45, tone(base, -0.2));
      rect(kx - 3, ky - 1, 2, H, tone(base, -0.06));
      rect(kx + 1.5, ky + 1, 2, H, tone(base, -0.06));
    }
    if (startsHere) {
      rect(x, y, H, h - H, P().woodSeam);
      rect(x + H, y, H, h - H, tone(base, 0.12));
    }
  }

  /** Glazed tiles with grout, a lit edge and a faint reflection; c1/c2 alternate. */
  function tiles(x, y, w, h, c1, c2) {
    const { rect } = D();
    for (let yy = 0; yy < h; yy += 8) {
      for (let xx = 0; xx < w; xx += 8) {
        const tw = Math.min(8, w - xx);
        const th = Math.min(8, h - yy);
        const c = (xx / 8 + yy / 8) % 2 ? c1 : c2;
        const tx = x + xx;
        const ty = y + yy;
        rect(tx, ty, tw, th, c);
        if (tw < 3 || th < 3) continue;
        rect(tx, ty, tw, H, tone(c, 0.45));
        rect(tx, ty + H, H, th - H, tone(c, 0.3));
        rect(tx + tw - H, ty, H, th, tone(c, -0.1));
        rect(tx, ty + th - H, tw, H, tone(c, -0.14));
        const n = noise(tx, ty);
        if (n < 0.5) rect(snap(tx + 2 + n * 4), snap(ty + 1.5 + n * 3), 2, H, tone(c, 0.32));
        if (n > 0.8) rect(snap(tx + 1.5 + n * 3), snap(ty + 5), H, H, tone(c, -0.08));
      }
    }
  }

  /** Low-pile carpet: a woven texture and a small repeating motif. */
  function carpet(x, y, w, h, c, dot) {
    const { rect } = D();
    rect(x, y, w, h, c);
    const dark = tone(c, -0.035);
    const light = tone(c, 0.3);
    for (let yy = 0; yy < h; yy += H) {
      for (let xx = (yy * 2) % 2 ? H : 0; xx < w; xx += 1) {
        const n = noise(Math.floor((x + xx) * 2), Math.floor((y + yy) * 2));
        if (n < 0.1) rect(x + xx, y + yy, H, H, dark);
        else if (n > 0.95) rect(x + xx, y + yy, H, H, light);
      }
    }
    let row = 0;
    for (let yy = 2; yy < h - 1; yy += 6, row++) {
      for (let xx = row % 2 ? 1 : 4; xx < w - 1; xx += 6) {
        rect(x + xx, y + yy, 1, H, dot);
        rect(x + xx + H / 2 - H / 2, y + yy - H, H, 1.5, tone(dot, 0.1));
      }
    }
  }

  // ---- walls ----------------------------------------------------------------------------------------

  /** A papered wall: crown moulding, sprig wallpaper, a chair rail, raised wainscot panels and a bevelled skirting. */
  function wallFace(x, y, w, h) {
    const { rect } = D();
    const p = P();
    const tall = h >= 40;
    rect(x, y, w, 4, p.cap);
    rect(x, y, w, H, tone(p.cap, 0.38));
    rect(x, y + 1, w, H, tone(p.cap, 0.16));
    rect(x, y + 2, w, H, tone(p.cap, -0.1));
    rect(x, y + 3, w, H, tone(p.cap, 0.1));
    rect(x, y + 3.5, w, H, p.capDark);
    const top = y + 4;
    const rail = y + h - (tall ? 15 : 12);
    rect(x, top, w, rail - top, p.wall);
    for (let xx = x + 3; xx < x + w; xx += 8) {
      rect(xx, top, 1.5, rail - top, p.wallStripe);
      rect(xx + 1.5, top, H, rail - top, tone(p.wallStripe, -0.03));
    }
    const sprig = tone(p.wallStripe, -0.09);
    for (let yy = top + 3, n = 0; yy < rail - 3; yy += 6, n++) {
      for (let xx = x + (n % 2 ? 7 : -1); xx < x + w - 1; xx += 16) {
        if (xx < x + 1) continue;
        rect(xx, yy, H, 1.5, sprig);
        rect(xx - H, yy + H, H, H, sprig);
        rect(xx + H, yy + H, H, H, sprig);
        rect(xx - 1, yy + H, H, H, tone(sprig, 0.05));
      }
    }
    A().occlusion(x, top, w, 3, 'down', 0.1);
    rect(x, rail, w, 2, p.cap);
    rect(x, rail, w, H, tone(p.cap, 0.36));
    rect(x, rail + H, w, H, tone(p.cap, 0.12));
    rect(x, rail + 1.5, w, H, p.capDark);
    const py = rail + 2;
    const ph = y + h - 5 - py;
    const panelBase = tone(p.wall, -0.035);
    rect(x, py, w, ph, panelBase);
    for (let px = x + 2; px + 9 <= x + w - 1; px += 12) {
      const pw = Math.min(10, x + w - 2 - px);
      rect(px, py + 1, pw, ph - 2, tone(panelBase, 0.02));
      rect(px, py + 1, pw, H, tone(panelBase, 0.3));
      rect(px, py + 1, H, ph - 2, tone(panelBase, 0.22));
      rect(px, py + ph - 1.5, pw, H, tone(panelBase, -0.12));
      rect(px + pw - H, py + 1, H, ph - 2, tone(panelBase, -0.1));
    }
    rect(x, y + h - 5, w, 5, p.skirting);
    rect(x, y + h - 5, w, H, p.skirtingLine);
    rect(x, y + h - 4.5, w, H, tone(p.skirting, 0.32));
    rect(x, y + h - 3, w, H, tone(p.skirting, 0.12));
    rect(x, y + h - 1, w, H, tone(p.skirting, -0.12));
    rect(x, y + h - H, w, H, tone(p.skirting, -0.24));
  }

  /** The frame, mullions, curtains, valance and sill of a window (the sky is drawn first by art.js). */
  function windowDressing(x, y, w, h) {
    const { rect, ell } = D();
    const p = P();
    const frameC = p.white;
    // Mullions with a lit side and a shadow on the glass.
    const mx = x + Math.floor(w / 2);
    const my = y + Math.floor(h / 2);
    rect(mx - H, y + 1, 1.5, h - 2, frameC);
    rect(mx - H, y + 1, H, h - 2, tone(frameC, -0.12));
    rect(mx + 1, y + 2, H, h - 4, 'rgba(70,46,32,0.18)');
    rect(x + 1, my - H, w - 2, 1.5, frameC);
    rect(x + 1, my + 1, w - 2, H, 'rgba(70,46,32,0.18)');
    // The frame's bevel.
    rect(x, y, w, H, tone(frameC, -0.06));
    rect(x, y + h - H, w, H, tone(frameC, -0.16));
    rect(x + H, y + H, w - 1, H, '#FFFFFF');
    // Curtains: gathered folds, a tie-back, and a flare below it.
    const fold = [p.pink, tone(p.pink, 0.3), p.pinkMid, tone(p.pink, 0.15), p.pinkDark, p.pink, tone(p.pink, 0.3)];
    for (const side of [-1, 1]) {
      const cx = side < 0 ? x - 6 : x + w - 1;
      const tie = y + Math.floor(h * 0.62);
      for (let i = 0; i < 7; i++) {
        const fx = cx + i;
        rect(fx, y - 3, 1, tie - y + 3, fold[i]);
        const flare = side < 0 ? -Math.max(0, 3 - i) * 0.5 : Math.max(0, i - 3) * 0.5;
        rect(fx + flare, tie + 1.5, 1, y + h + 4 - tie - 1.5, fold[i]);
      }
      rect(cx - (side < 0 ? 1.5 : 0), y + h + 3.5, 8.5, H, p.pinkDark);
      rect(cx, tie, 7, 1.5, tone(p.yellowDark, -0.05));
      rect(cx, tie, 7, H, p.yellow);
      ell(cx + 3.5, tie + 0.75, 1, 1, p.yellowDark);
    }
    // Valance and rod.
    rect(x - 8, y - 5, w + 16, 1.5, p.oakDark);
    rect(x - 8, y - 5, w + 16, H, tone(p.oakDark, 0.3));
    ell(x - 8.5, y - 4.25, 1.4, 1.4, p.yellowDark);
    ell(x + w + 8, y - 4.25, 1.4, 1.4, p.yellowDark);
    for (let vx = x - 6; vx < x + w + 6; vx += 4) {
      rect(vx, y - 3.5, 4, 2, p.pinkMid);
      ell(vx + 2, y - 1.5, 2, 1, p.pinkMid);
      rect(vx + H, y - 3.5, H, 2.5, tone(p.pinkMid, 0.25));
    }
    // The sill: a lit top, a shaded front, a shadow underneath.
    rect(x - 3, y + h, w + 6, 2.5, p.white);
    rect(x - 3, y + h, w + 6, H, '#FFFFFF');
    rect(x - 3, y + h + 1.5, w + 6, 1, tone(p.white, -0.12));
    rect(x - 2, y + h + 2.5, w + 4, 1, 'rgba(70,46,32,0.16)');
  }

  // ---- things on the walls ----------------------------------------------------------------------------

  /** Cork with grain, a bevelled frame, pinned notes with a shadow, lines of writing and a shiny pin. */
  function corkboard(x, y, w, h, count) {
    const { rect, ell } = D();
    const p = P();
    rect(x, y, w, h, p.oakDark);
    rect(x, y, w, H, tone(p.oakDark, 0.35));
    rect(x, y, H, h, tone(p.oakDark, 0.2));
    rect(x + 1.5, y + 1.5, w - 3, h - 3, p.cork);
    for (let i = 0; i < w * h * 0.9; i++) {
      const cx = snap(x + 1.5 + noise(i, 3) * (w - 3.5));
      const cy = snap(y + 1.5 + noise(i, 7) * (h - 3.5));
      rect(cx, cy, H, H, noise(i, 11) < 0.6 ? p.corkDark : tone(p.cork, 0.22));
    }
    A().occlusion(x + 1.5, y + 1.5, w - 3, 2.5, 'down', 0.18);
    const notes = [[5, 4, p.butter], [19, 7, p.pink], [33, 3, p.mint], [47, 8, p.blue], [60, 4, p.butter], [8, 19, p.mint], [24, 20, p.yellow], [40, 19, p.pink], [55, 20, p.lav]];
    notes.slice(0, Math.max(2, Math.min(notes.length, count))).forEach(([nx, ny, c], i) => {
      if (x + nx + 10 > x + w - 1.5) return;
      const lean = i % 3 === 1 ? H : 0;
      rect(x + nx + 1, y + ny + 1, 10, 9, 'rgba(70,40,20,0.22)');
      rect(x + nx, y + ny, 10, 9, c);
      rect(x + nx, y + ny, 10, H, tone(c, 0.3));
      rect(x + nx + 10 - 2, y + ny + 9 - 2, 2, 2, tone(c, -0.12));
      rect(x + nx + 10 - 1.5, y + ny + 9 - 1.5, 1.5, 1.5, tone(c, 0.2));
      for (let l = 0; l < 3; l++) rect(x + nx + 2 + lean, y + ny + 3 + l * 1.5, l === 2 ? 4 : 6, H, p.greyDark);
      ell(x + nx + 5, y + ny + 0.5, 1.2, 1.2, p.redDark);
      rect(x + nx + 4.5, y + ny, H, H, '#FFD3D6');
    });
  }

  /** A bookshelf: bevelled bannerm, shadowed shelves, books of every size with lit spines and title bands, an ornament. */
  function bookshelf(x, y, w, h) {
    const { rect, ell } = D();
    const p = P();
    rect(x, y, w, h, p.oakDark);
    rect(x + 1, y + 1, w - 2, h - 2, p.bannerm);
    rect(x + 1, y + 1, w - 2, H, tone(p.bannerm, 0.3));
    rect(x + 1, y + 1, H, h - 2, tone(p.bannerm, 0.18));
    const colours = [p.red, p.blue, p.yellow, p.mintMid, p.pinkMid, p.lavDark, p.green, p.peachDark, p.navy, p.redDark];
    let i = 0;
    for (let sy = y + 2; sy + 11 <= y + h - 1; sy += 12) {
      rect(x + 1.5, sy, w - 3, 10, tone(p.bannerm, -0.42));
      A().occlusion(x + 1.5, sy, w - 3, 3, 'down', 0.28);
      let bx = x + 2.5;
      const shelfEnd = x + w - 2.5;
      const ornamentAt = (Math.floor(sy) * 3) % 4 === 1 ? shelfEnd - 7 : -1;
      while (bx < shelfEnd - 2) {
        if (ornamentAt > 0 && bx >= ornamentAt) {
          ell(bx + 3, sy + 8, 2.5, 1.2, p.white);
          ell(bx + 3, sy + 6, 2, 2.4, p.mintMid);
          rect(bx + 2, sy + 5, H, 1.5, tone(p.mintMid, 0.35));
          break;
        }
        const bw = 2 + (i % 3) * 0.5 + (i % 5 === 0 ? 1 : 0);
        const bh = 6 + ((i * 7) % 4) * 0.5 + (i % 4 === 0 ? 1 : 0);
        const c = colours[i % colours.length];
        const top = sy + 10 - bh;
        if (bx + bw > shelfEnd) break;
        rect(bx, top, bw, bh, c);
        rect(bx, top, bw, H, tone(c, 0.35));
        rect(bx, top + H, H, bh - H, tone(c, 0.25));
        rect(bx + bw - H, top + H, H, bh - H, tone(c, -0.2));
        rect(bx + H, top + 1.5, bw - 1, H, tone(c, i % 2 ? 0.45 : -0.25));
        if (bh > 7) rect(bx + H, top + bh - 2, bw - 1, H, tone(c, 0.4));
        bx += bw + H;
        i++;
        if (i % 9 === 4 && bx + 4 < shelfEnd) {
          // A book leaning on its neighbour.
          for (let k = 0; k < 4; k++) rect(bx + k * 0.5, sy + 4 + k * 1.5, 2.5, 1.5, colours[(i + 3) % colours.length]);
          bx += 3.5;
        }
      }
      rect(x + 1, sy + 10, w - 2, 2, p.oakDark);
      rect(x + 1, sy + 10, w - 2, H, tone(p.bannerm, 0.25));
    }
  }

  // ---- floor coverings ------------------------------------------------------------------------------

  /** A woven rug: a pinstriped border, a diamond lattice field, a medallion, and fringes at each end. */
  function rug(x, y, w, h, c, border) {
    const { rect, ell } = D();
    const p = P();
    for (let fy = y + 1; fy < y + h - 1; fy += 1) {
      rect(x - 1.5, fy, 1.5, H, tone(border, 0.3));
      rect(x + w, fy, 1.5, H, tone(border, 0.3));
    }
    rect(x, y, w, h, border);
    rect(x, y, w, H, tone(border, 0.25));
    rect(x + 2.5, y + 2.5, w - 5, h - 5, c);
    rect(x + 1.5, y + 1.5, w - 3, H, tone(border, -0.15));
    rect(x + 1.5, y + h - 2, w - 3, H, tone(border, -0.15));
    rect(x + 1.5, y + 1.5, H, h - 3, tone(border, -0.15));
    rect(x + w - 2, y + 1.5, H, h - 3, tone(border, -0.15));
    const lattice = tone(c, -0.07);
    for (let yy = y + 4; yy < y + h - 4; yy += H) {
      for (let xx = x + 4; xx < x + w - 4; xx += H) {
        const u = Math.round((xx - x) * 2);
        const v = Math.round((yy - y) * 2);
        if ((u + v) % 12 === 0 || (u - v + 1200) % 12 === 0) rect(xx, yy, H, H, lattice);
      }
    }
    const mx = x + w / 2;
    const my = y + h / 2;
    // A diamond medallion in the middle.
    const rx = Math.min(w * 0.16, 12);
    const ry = Math.min(h * 0.26, 7);
    for (let yy = -ry; yy <= ry; yy += H) {
      const half = rx * (1 - Math.abs(yy) / ry);
      rect(snap(mx - half), snap(my + yy), H, H, tone(border, 0.05));
      rect(snap(mx + half - H), snap(my + yy), H, H, tone(border, 0.05));
      if (half > 2) rect(snap(mx - half + 1.5), snap(my + yy), snap(half * 2 - 3), H, tone(c, -0.03));
    }
    ell(mx, my, 1.5, 1, tone(border, 0.15));
    for (let yy = y + 3; yy < y + h - 3; yy += H) {
      for (let xx = x + 3; xx < x + w - 3; xx += H) {
        const n = noise(Math.floor(xx * 2), Math.floor(yy * 2));
        if (n < 0.05) rect(xx, yy, H, H, tone(c, -0.05));
        else if (n > 0.97) rect(xx, yy, H, H, tone(c, 0.25));
      }
    }
    void p;
  }

  // ---- furniture ------------------------------------------------------------------------------------

  /** A desk: a bevelled top with a little grain, a front with two drawers and handles, legs, and desk clutter. */
  function desk(x, y, w) {
    const { rect, ell, softShadow } = D();
    const p = P();
    softShadow(x + w / 2, y + 20, w / 2 + 3, 3.2, 1);
    // Legs.
    rect(x + 1, y + 17, 2, 3, tone(p.deskFront, -0.35));
    rect(x + w - 3, y + 17, 2, 3, tone(p.deskFront, -0.35));
    // Top.
    rect(x, y, w, 11, p.deskLine);
    rect(x + H, y + H, w - 1, 10, p.deskTop);
    rect(x + H, y + H, w - 1, H, '#FFFFFF');
    for (let i = 0; i < 4; i++) {
      const gy = snap(y + 2.5 + i * 2.2);
      rect(x + 3 + noise(x, i) * 8, gy, 8 + noise(i, x) * 14, H, tone(p.deskTop, -0.025));
    }
    rect(x + H, y + 10, w - 1, H, tone(p.deskTop, -0.08));
    // Front with drawers.
    rect(x, y + 10.5, w, 9, p.deskLine);
    rect(x + H, y + 11, w - 1, 8, p.deskFront);
    rect(x + H, y + 11, w - 1, H, tone(p.deskFront, 0.25));
    const dw = Math.min(14, (w - 8) / 2);
    for (const dx of [x + 3, x + w - 3 - dw]) {
      rect(dx, y + 12.5, dw, 5, tone(p.deskFront, -0.05));
      rect(dx, y + 12.5, dw, H, tone(p.deskFront, -0.2));
      rect(dx, y + 12.5, H, 5, tone(p.deskFront, -0.16));
      rect(dx, y + 17, dw, H, tone(p.deskFront, 0.18));
      rect(dx + dw / 2 - 2, y + 14.5, 4, 1, p.yellowDark);
      rect(dx + dw / 2 - 2, y + 14.5, 4, H, p.yellow);
    }
    rect(x + H, y + 18.5, w - 1, H, tone(p.deskFront, -0.25));
    // Clutter, different on every desk: a mug, papers, a pen pot or a sticky note.
    const n = noise(Math.floor(x), Math.floor(y));
    const right = x + w - 10;
    if (n < 0.5) {
      mug(right + 2, y + 1.5, n < 0.25 ? p.pinkMid : p.white);
    } else {
      rect(right + 2, y + 1.5, 4, 5, p.navy);
      rect(right + 2, y + 1.5, 4, H, tone(p.navy, 0.35));
      for (const [pxo, c] of [[2.5, p.red], [3.5, p.yellow], [4.5, p.green]]) rect(right + pxo, y, H, 2, c);
    }
    papers(x + 20 + noise(x, 3) * 4, y + 3);
    if (n > 0.3 && n < 0.8) {
      ell(right - 4, y + 7.5, 2.2, 1, 'rgba(70,46,32,0.18)');
      rect(right - 6, y + 4, 4, 3.5, p.butter);
      rect(right - 6, y + 4, 4, H, tone(p.butter, 0.3));
      rect(right - 5.5, y + 5.5, 3, H, p.greyDark);
    }
  }

  function mug(x, y, c) {
    const { rect, ell } = D();
    ell(x + 2.5, y + 5.2, 3.2, 0.9, 'rgba(70,46,32,0.2)');
    rect(x, y, 5, 5, tone(c, -0.18));
    rect(x + H, y, 4, 4.5, c);
    rect(x + H, y, 1, 4.5, tone(c, 0.3));
    ell(x + 2.5, y + 0.6, 2, 0.6, '#7A4B33');
    rect(x + 5, y + 1, 1.5, H, tone(c, -0.2));
    rect(x + 6, y + 1.5, H, 2, tone(c, -0.2));
    rect(x + 5, y + 3.5, 1.5, H, tone(c, -0.2));
  }

  function papers(x, y) {
    const { rect } = D();
    const p = P();
    rect(x + 1, y + 1, 9, 6.5, 'rgba(70,46,32,0.16)');
    rect(x, y, 9, 6, '#F4F0E8');
    rect(x + 2.5, y - 1.5, 8, 6, '#FFFFFF');
    rect(x + 2.5, y - 1.5, 8, H, '#FFFFFF');
    rect(x + 2.5, y + 4, 8, H, '#E3DED5');
    for (let l = 0; l < 3; l++) rect(x + 4, y + l * 1.5, l === 2 ? 3.5 : 5.5, H, p.greyMid);
  }

  /** The back of a monitor: a rounded case with vents and a logo, a stand and a cable; a cool glow when it's on. */
  function monitorBack(x, y, on) {
    const { rect, ell } = D();
    const p = P();
    if (on) {
      ell(x + 7, y - 5, 10, 8.5, 'rgba(189,231,255,0.18)');
      ell(x + 7, y - 5, 8.5, 7, 'rgba(189,231,255,0.18)');
    }
    rect(x + 6, y - 1, 2, 3, p.greyDark);
    rect(x + 6, y - 1, H, 3, tone(p.greyDark, 0.25));
    ell(x + 7, y + 2.2, 4.5, 1.2, p.greyDark);
    ell(x + 7, y + 1.9, 4, 0.9, tone(p.grey, -0.05));
    rect(x + 0.5, y - 11, 13, 11.5, p.greyDark);
    rect(x + 1, y - 11.5, 12, 12.5, p.greyDark);
    rect(x + 1, y - 11, 12, 11.5, p.grey);
    rect(x + 1, y - 11, 12, H, tone(p.grey, 0.4));
    rect(x + 1, y - 11, H, 11.5, tone(p.grey, 0.25));
    rect(x + 12.5, y - 11, H, 11.5, tone(p.grey, -0.12));
    for (let i = 0; i < 4; i++) rect(x + 4 + i * 1.5, y - 9, H, 3, tone(p.grey, -0.16));
    ell(x + 7, y - 4.5, 1, 1, on ? p.screenGlow : p.greyMid);
    rect(x + 9, y - 1, H, 3, '#5A5560');
    rect(x + 9, y + 1.5, 2.5, H, '#5A5560');
  }

  function nameplate(cx, y) {
    const { rect } = D();
    const p = P();
    rect(cx - 14, y, 28, 6, p.oakDark);
    rect(cx - 13.5, y + H, 27, 5, p.butter);
    rect(cx - 13.5, y + H, 27, H, '#FFFDF0');
    rect(cx - 13.5, y + 5, 27, H, tone(p.butter, -0.14));
  }

  /** An office chair seen from behind (a bear sits in it): a padded back with buttons and a lit edge. */
  function chairBack(cx, y, c) {
    const { rect, ell } = D();
    rect(cx - 9, y + 0.5, 18, 14.5, tone(c, -0.35));
    rect(cx - 8.5, y, 17, 15, tone(c, -0.35));
    rect(cx - 8.5, y + H, 17, 14, c);
    rect(cx - 8.5, y + H, 17, 1, tone(c, 0.4));
    rect(cx - 8.5, y + 1.5, H, 13, tone(c, 0.22));
    rect(cx + 8, y + 1.5, H, 13, tone(c, -0.15));
    for (const bx of [cx - 4, cx + 4]) {
      ell(bx, y + 6, 1, 1, tone(c, -0.2));
      rect(bx - H, y + 5.5, H, H, tone(c, 0.3));
    }
    rect(cx - 0.25, y + 2.5, H, 11, tone(c, -0.1));
  }

  /** An empty office chair facing the desk: the back, the seat, its post and wheels. */
  function emptyChair(cx, y, c) {
    const { rect, ell } = D();
    rect(cx - 1, y + 16, 2, 3, '#7D767E');
    ell(cx, y + 19.5, 6, 1.4, '#6B6470');
    for (const wx of [cx - 5.5, cx, cx + 5.5]) ell(wx, y + 20.5, 1, 0.7, '#3E3942');
    chairBack(cx, y, c);
    rect(cx - 8.5, y + 11, 17, 6.5, tone(c, -0.3));
    rect(cx - 8, y + 11.5, 16, 5.5, tone(c, 0.12));
    rect(cx - 8, y + 11.5, 16, H, tone(c, 0.45));
    rect(cx - 8, y + 16.5, 16, H, tone(c, -0.12));
  }

  /** A potted plant: a glazed pot with a band, soil, and layered leaves with veins and light catching them. */
  function plantPot(x, y, s = 1, sway = 0) {
    const { rect, ell, softShadow } = D();
    const p = P();
    softShadow(x, y, 6.5 * s, 2, 1);
    const leaf = (lx, ly, rx, ry, c, vein) => {
      ell(lx, ly, rx + H, ry + H, tone(c, -0.3));
      ell(lx, ly, rx, ry, c);
      ell(lx - rx * 0.3, ly - ry * 0.35, rx * 0.45, ry * 0.35, tone(c, 0.28));
      if (vein) rect(lx - H / 2, ly - ry * 0.4, H, ry * 1.1, tone(c, -0.18));
    };
    const t = sway;
    leaf(x - 4.5 * s + t * 0.5, y - 14 * s, 2.3 * s, 2 * s, tone(p.greenDark, -0.05), false);
    leaf(x + 4.5 * s + t * 0.5, y - 15 * s, 2.3 * s, 2 * s, tone(p.greenDark, -0.05), false);
    leaf(x + 1 * s + t, y - 18 * s, 2 * s, 2.2 * s, tone(p.green, -0.1), false);
    // The pot.
    const pw = 8 * s;
    const ph = 7 * s;
    rect(x - pw / 2, y - ph, pw, ph, p.greyDark);
    rect(x - pw / 2 + H, y - ph + H, pw - 1, ph - 1, p.white);
    rect(x - pw / 2 + H, y - ph + H, pw - 1, 1, '#FFFFFF');
    rect(x - pw / 2 + H, y - ph + 2, pw - 1, 1.5, p.peach);
    rect(x - pw / 2 + H, y - ph + 3.5, pw - 1, H, tone(p.peach, -0.12));
    rect(x - pw / 2 + 1, y - ph + 1, H, ph - 2, '#FFFFFF');
    rect(x + pw / 2 - 1.5, y - ph + 1, 1, ph - 2, tone(p.white, -0.1));
    rect(x - pw / 2 + 1, y - ph, pw - 2, H, '#6B4A35');
    // Front leaves.
    leaf(x - 3 * s + t * 0.3, y - 10 * s, 3 * s, 3 * s, p.leaf, true);
    leaf(x + 3 * s + t * 0.4, y - 11 * s, 3 * s, 3 * s, p.leaf, true);
    leaf(x + t * 0.7, y - 14 * s, 3.5 * s, 3.5 * s, p.green, true);
    rect(x - 1.5 + t * 0.7, y - 16.5 * s, H, H, '#E6FAEA');
  }

  /** A floor lamp: a weighted base, a turned pole with a highlight, a pleated shade glowing from inside. */
  function floorLamp(x, y) {
    const { rect, ell, softShadow } = D();
    const p = P();
    softShadow(x, y, 5.5, 2, 1);
    ell(x, y - 0.5, 5, 1.6, tone(p.oakDark, -0.2));
    ell(x, y - 1, 4.5, 1.2, p.oakDark);
    rect(x - 2.5, y - 1.5, 5, H, tone(p.oakDark, 0.3));
    rect(x - 0.75, y - 22, 1.5, 21, p.oakDark);
    rect(x - 0.75, y - 22, H, 21, tone(p.oakDark, 0.35));
    ell(x, y - 12, 1.3, 0.8, tone(p.oakDark, 0.1));
    // The shade: wider at the bottom, pleats, a warm glow under it.
    for (let r = 0; r < 8; r += H) {
      const half = 4 + r * 0.32;
      rect(x - half, y - 30 + r, half * 2, H, r < H ? tone(p.butter, 0.15) : p.butter);
    }
    for (let k = -3; k <= 3; k++) rect(x + k * 1.3, y - 29.5, H, 7.5, tone(p.butter, -0.07));
    rect(x - 6.5, y - 22.5, 13, 1, p.yellowDark);
    rect(x - 6.5, y - 22.5, 13, H, tone(p.yellowDark, 0.25));
    ell(x, y - 21.2, 4.2, 0.9, '#FFF6D6');
    rect(x - 0.5, y - 31, 1, 1, p.yellowDark);
  }

  // ---- small helpers for the pieces below ---------------------------------------------------------------

  /** A bevelled panel (a door, a drawer, a case): an outline a shade darker, lit top and left edges, shaded bottom and right. */
  function panel(x, y, w, h, c, line = tone(c, -0.3)) {
    const { rect } = D();
    rect(x, y, w, h, line);
    rect(x + H, y + H, w - 1, h - 1, c);
    rect(x + H, y + H, w - 1, H, tone(c, 0.35));
    rect(x + H, y + 1, H, h - 1.5, tone(c, 0.18));
    rect(x + w - 1, y + 1, H, h - 1.5, tone(c, -0.1));
    rect(x + 1, y + h - 1, w - 1.5, H, tone(c, -0.14));
  }

  /** Grain along a wooden surface: broken streaks a little darker than the wood, one every `gap` rows. */
  function grain(x, y, w, h, c, seed = 0, gap = 1.5) {
    const { rect } = D();
    for (let gy = y + H; gy < y + h - H / 2; gy += gap) {
      let gx = x + noise(seed, gy * 4) * 4;
      while (gx < x + w - 1) {
        const len = Math.min(2 + noise(gx * 4 + seed, gy * 4) * 9, x + w - gx);
        if (len >= 1) rect(snap(gx), snap(gy), snap(len), H, tone(c, noise(gy * 4, gx * 4 + seed) < 0.5 ? -0.035 : -0.06));
        gx += len + 1 + noise(gx * 4, gy * 4 + seed) * 5;
      }
    }
  }

  /** A line of handwriting: little words of strokes with the odd tall letter. */
  function scribble(x, y, w, c, seed = 0) {
    const { rect } = D();
    let xx = x;
    for (let i = 0; xx < x + w - H; i++) {
      const len = Math.min(1 + Math.floor(noise(seed + i, 7) * 6) * H, x + w - xx);
      rect(snap(xx), y, snap(len), H, c);
      if (noise(seed + i, 11) < 0.45) rect(snap(xx + noise(seed + i, 13) * (len - H)), y - H, H, H, c);
      xx += len + 1;
    }
  }

  /** A round knob with a glint. */
  function knob(x, y, c) {
    const { rect, ell } = D();
    ell(x, y, 0.9, 0.9, tone(c, -0.3));
    ell(x - 0.15, y - 0.15, 0.6, 0.6, c);
    rect(x - H, y - H, H, H, tone(c, 0.55));
  }

  /** A short chrome bar handle with a lit top and a shadow under it. */
  function pull(x, y, w) {
    const { rect } = D();
    const p = P();
    rect(x, y, w, 1, p.greyDark);
    rect(x + H, y, w - 1, H, p.white);
    rect(x + H, y + H, w - 1, H, p.greyMid);
    rect(x + 1, y + 1, w - 1, H, 'rgba(70,46,32,0.2)');
  }

  /** A run of half-pixel dots from one point to another: seams, pleats, creases. */
  function seam(x0, y0, x1, y1, c) {
    const { rect } = D();
    const n = Math.max(1, Math.round(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2));
    for (let i = 0; i <= n; i++) rect(snap(x0 + ((x1 - x0) * i) / n), snap(y0 + ((y1 - y0) * i) / n), H, H, c);
  }

  // ---- walls, doorways and the way out --------------------------------------------------------------

  /** The top of a partition wall seen from above: a moulded rail, bevelled both sides, with a groove and a little grain. */
  function vWall(x, y, h) {
    const { rect } = D();
    const p = P();
    rect(x, y, 6, h, p.cap);
    rect(x, y, H, h, p.capDark);
    rect(x + H, y, H, h, tone(p.cap, 0.36));
    rect(x + 1, y, 1, h, tone(p.cap, 0.14));
    rect(x + 3, y, H, h, tone(p.cap, -0.08));
    rect(x + 3.5, y, H, h, tone(p.cap, 0.1));
    rect(x + 4.5, y, H, h, tone(p.cap, -0.08));
    rect(x + 5, y, H, h, tone(p.cap, -0.18));
    rect(x + 5.5, y, H, h, p.capDark);
    for (let i = 0, gy = y + 1 + noise(x, y) * 4; gy < y + h - 2; i++) {
      const len = Math.min(3 + noise(x + i, Math.floor(gy)) * 10, y + h - 1 - gy);
      rect(x + (noise(i, x) < 0.5 ? 2 : 4), snap(gy), H, snap(len), tone(p.cap, -0.06));
      gy += len + 2 + noise(Math.floor(gy), i) * 7;
    }
    rect(x + H, y, 5, H, tone(p.cap, 0.28));
    rect(x + H, y + h - H, 5, H, tone(p.cap, -0.25));
  }

  /** Jambs either side of an opening: bevelled timber, lit on the side facing the light. */
  function jambs(x, y, w, h) {
    const { rect } = D();
    const p = P();
    for (const [jx, lit] of [[x - 2, 0.12], [x + w, 0.4]]) {
      rect(jx, y, 2, h, p.capDark);
      rect(jx, y, H, h, tone(p.capDark, lit));
      rect(jx + 1.5, y, H, h, tone(p.capDark, -0.24));
    }
  }

  /** A doorway through a wall: the floor runs on under an bannerm threshold, between jambs that shade the floor a little. */
  function doorway(x, y, w, floor) {
    const { rect } = D();
    const p = P();
    floor(x, y, w, 32);
    A().occlusion(x, y + 4, 4, 28, 'right', 0.18);
    A().occlusion(x + w - 3, y + 4, 3, 28, 'left', 0.1);
    rect(x, y, w, 4, p.bannerm);
    rect(x, y, w, H, tone(p.bannerm, 0.4));
    rect(x, y + H, w, H, tone(p.bannerm, 0.18));
    grain(x, y + 1, w, 2.5, p.bannerm, x, 1);
    rect(x, y + 3, w, H, tone(p.bannerm, -0.16));
    rect(x, y + 3.5, w, H, tone(p.oakDark, -0.12));
    A().occlusion(x, y + 4, w, 3, 'down', 0.16);
    jambs(x, y, w, 32);
  }

  /**
   * The top of the front wall along the bottom of the office, in long boards with grain, and the way out: paving
   * stones in `outside` (the chunky art's day or night colour) behind an bannerm sill, between jambs.
   */
  function frontWall(x, y, w, h, gapX, gapW, outside) {
    const { rect } = D();
    const p = P();
    rect(x, y, w, h, p.cap);
    rect(x, y, w, H, p.capDark);
    rect(x, y + H, w, H, tone(p.cap, 0.34));
    rect(x, y + 1, w, H, tone(p.cap, 0.14));
    for (let by = y + 2, r = 0; by < y + h - 2; by += 4, r++) {
      let bx = x - noise(r, 3) * 60;
      for (let i = 0; bx < x + w; i++) {
        const len = 70 + noise(r, i) * 60;
        const x0 = Math.max(x, bx);
        const x1 = Math.min(x + w, bx + len);
        const c = tone(p.cap, noise(i, r + 5) < 0.5 ? 0.02 : -0.02);
        rect(x0, by, x1 - x0, 4, c);
        grain(x0, by, x1 - x0, 3.5, c, r * 31 + i, 1.5);
        if (bx > x) {
          rect(bx, by, H, 4, tone(p.cap, -0.2));
          rect(bx + H, by, H, 4, tone(p.cap, 0.2));
        }
        bx += len;
      }
      rect(x, by + 3.5, w, H, tone(p.cap, -0.14));
    }
    rect(x, y + h - 1.5, w, H, tone(p.cap, 0.22));
    rect(x, y + h - 1, w, 1, tone(p.cap, -0.08));
    rect(x, y + h - H, w, H, tone(p.cap, -0.22));
    // The way out: paving under an bannerm sill.
    rect(gapX, y, gapW, h, outside);
    for (let r = 0; r * 5 < h; r++) {
      const sy = y + 2 + r * 5;
      rect(gapX, sy, gapW, H, tone(outside, -0.1));
      rect(gapX, sy + H, gapW, H, tone(outside, 0.06));
      for (let sx = gapX + (r % 2 ? 4 : 8); sx < gapX + gapW; sx += 9) {
        rect(sx, sy, H, Math.min(5, y + h - sy), tone(outside, -0.1));
        rect(sx + H, sy + H, H, Math.min(4.5, y + h - sy - H), tone(outside, 0.05));
      }
    }
    for (let i = 0; i < 18; i++) rect(snap(gapX + noise(i, gapX) * (gapW - 1)), snap(y + 3 + noise(gapX, i) * (h - 4)), H, H, tone(outside, noise(i, 9) < 0.5 ? -0.06 : 0.08));
    rect(gapX, y, gapW, 2, p.bannerm);
    rect(gapX, y, gapW, H, tone(p.bannerm, 0.4));
    rect(gapX, y + 1.5, gapW, H, tone(p.oakDark, -0.1));
    A().occlusion(gapX, y + 2, gapW, 2, 'down', 0.18);
    jambs(gapX, y, gapW, h);
  }

  // ---- more things on the walls --------------------------------------------------------------------

  /** A framed honey-pot painting on a wire from a brass nail: a moulded frame with a gilt lip, the pot with a cloth lid, a bee. */
  function picture(x, y, w, h) {
    const { rect, ell } = D();
    const p = P();
    const cx = x + w / 2;
    for (let i = 0; i < 4; i++) {
      rect(cx - 1.5 - i * 1.5, y - 3 + i, 1.5, H, tone(p.greyDark, -0.15));
      rect(cx + i * 1.5, y - 3 + i, 1.5, H, tone(p.greyDark, -0.15));
    }
    ell(cx, y - 3.5, 0.9, 0.9, p.yellowDark);
    rect(cx - H, y - 4, H, H, p.yellow);
    rect(x + 1, y + h, w - H, 1, 'rgba(70,46,32,0.14)');
    rect(x + w, y + 1, 1, h, 'rgba(70,46,32,0.1)');
    // The frame.
    const f = p.oakDark;
    rect(x, y, w, h, tone(f, -0.3));
    rect(x + H, y + H, w - 1, h - 1, f);
    rect(x + H, y + H, w - 1, H, tone(f, 0.45));
    rect(x + H, y + 1, H, h - 1.5, tone(f, 0.3));
    rect(x + w - 1, y + 1, H, h - 1.5, tone(f, -0.15));
    rect(x + 1, y + h - 1, w - 1.5, H, tone(f, -0.22));
    rect(x + 1.5, y + 1.5, w - 3, h - 3, p.yellowDark);
    rect(x + 1.5, y + 1.5, w - 3, H, tone(p.yellowDark, 0.4));
    rect(x + 1.5, y + 2, H, h - 3.5, tone(p.yellowDark, 0.25));
    // The painting: a warm ground, a table, the pot.
    const ix = x + 2;
    const iy = y + 2;
    const iw = w - 4;
    const ih = h - 4;
    rect(ix, iy, iw, ih, p.butter);
    rect(ix, iy, iw, ih / 2, tone(p.butter, 0.25));
    rect(ix, iy, iw, H, tone(p.butter, -0.14));
    rect(ix, iy + H, H, ih - H, tone(p.butter, -0.1));
    rect(ix, iy + ih - 3, iw, 3, tone(p.peach, 0.1));
    rect(ix, iy + ih - 3, iw, H, tone(p.peach, -0.1));
    const py = y + h / 2 + 2;
    ell(cx + 0.5, py + 3.6, 5, 0.9, tone(p.peach, -0.18));
    ell(cx, py, 5.5, 4.5, tone(p.yellowDark, -0.25));
    ell(cx, py, 5, 4, p.yellowDark);
    ell(cx - 0.6, py - 0.6, 4.2, 3.3, p.yellow);
    ell(cx - 2.2, py - 1.6, 1.3, 0.9, tone(p.yellow, 0.6));
    rect(cx - 2, py + 0.5, 4, 2, p.white);
    rect(cx - 1.5, py + 1.5, 3, H, tone(p.yellowDark, -0.1));
    rect(cx + 2.5, py - 2.5, 1, 2.5, p.yellowDark);
    ell(cx + 3, py, 0.6, 0.7, p.yellowDark);
    // The cloth tied over the lid.
    rect(cx - 4.5, py - 5, 9, 2.5, p.red);
    rect(cx - 4.5, py - 5, 9, H, tone(p.red, 0.4));
    for (let gx = 0; gx < 9; gx += 1.5) rect(cx - 4 + gx, py - 4.5, H, H, tone(p.red, 0.55));
    rect(cx - 5, py - 3, 10, 1, tone(p.red, -0.15));
    rect(cx - 4, py - 3.5, 8, H, p.yellowDark);
    // A bee.
    const bx = ix + iw - 3.5;
    const by = iy + 3;
    ell(bx + 0.4, by - 1.2, 0.9, 0.6, p.white);
    ell(bx, by, 1.5, 1, p.yellow);
    rect(bx - H / 2, by - 1, H, 2, p.ink);
    rect(bx + 0.75, by - 0.5, H, 1, p.ink);
  }

  /** A wall clock's face, drawn once into the static layer: a turned wooden rim, a cream dial with a tick for each hour, a glint. */
  function clockFace(cx, cy) {
    const { rect, ell } = D();
    const p = P();
    ell(cx + 0.5, cy + 1, 7, 7, 'rgba(70,46,32,0.14)');
    ell(cx, cy, 7, 7, tone(p.oakDark, -0.3));
    ell(cx - 0.25, cy - 0.25, 6.5, 6.5, tone(p.oakDark, 0.35));
    ell(cx + 0.15, cy + 0.15, 6.4, 6.4, p.oakDark);
    ell(cx, cy, 5.5, 5.5, tone(p.oakDark, -0.25));
    ell(cx, cy, 5, 5, tone(p.cream, -0.12));
    ell(cx + 0.25, cy + 0.35, 4.7, 4.6, p.cream);
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6;
      const px = cx + Math.sin(a) * 4;
      const py = cy - Math.cos(a) * 4;
      if (i === 0) rect(cx - H, cy - 4.5, 1, 1, p.pinkMid);
      else if (i % 3 === 0) rect(snap(px - (i % 6 ? 0.5 : 0.25)), snap(py - (i % 6 ? 0.25 : 0.5)), i % 6 ? 1 : H, i % 6 ? H : 1, p.ink);
      else rect(snap(px - 0.25), snap(py - 0.25), H, H, tone(p.ink, 0.4));
    }
    rect(cx - 3, cy - 3.5, 1.5, H, p.white);
    rect(cx - 3.5, cy - 3, H, 1, p.white);
  }

  /** The clock's hands, drawn every frame over the face in the static layer: a few half-pixel squares. */
  function clock(cx, cy, hours, minutes) {
    const { rect } = D();
    const p = P();
    const hand = (angle, length, size) => {
      const s = Math.sin(angle);
      const k = Math.cos(angle);
      for (let i = H; i <= length; i += H) rect(snap(cx + s * i - size / 2), snap(cy - k * i - size / 2), size, size, p.ink);
    };
    hand(((hours % 12) + minutes / 60) * (Math.PI / 6), 2.5, 1);
    hand(minutes * (Math.PI / 30), 4, H);
    rect(cx - H, cy - H, 1, 1, p.ink);
    rect(cx - H, cy - H, H, H, tone(p.ink, 0.5));
  }

  /** The council's banner: hung by tabs from a rod with brass finials, soft folds, gold braid, a laurel round a paw, a swallowtail hem. */
  function banner(x, y, w, h) {
    const { rect, ell } = D();
    const p = P();
    const c = p.lavMid;
    const cx = x + w / 2;
    const bottom = (xc) => y + h - 6 + Math.min(6, Math.abs(xc - cx) / 2);
    for (let xx = x + 1; xx < x + w + 1; xx += H) rect(xx, y + 3, H, bottom(xx - 1 + H / 2) - y - 2, 'rgba(70,46,32,0.1)');
    for (let xx = x; xx < x + w; xx += H) {
      const u = (xx + H / 2 - x) / w;
      const k = Math.round((Math.sin(u * Math.PI * 5 + 0.7) * 0.08 + (0.5 - u) * 0.06) * 50) / 50;
      const b = bottom(xx + H / 2);
      rect(xx, y + 2, H, b - y - 2, tone(c, k));
      rect(xx, b - H, H, H, tone(c, -0.24));
    }
    rect(x, y + 2, H, h - 2.5, tone(c, -0.28));
    rect(x + H, y + 2, H, h - 3, tone(c, 0.16));
    rect(x + w - H, y + 2, H, h - 2.5, tone(c, -0.32));
    for (const ty of [y + 5, y + h - 9]) {
      rect(x, ty, w, 1, p.yellowDark);
      rect(x, ty, w, H, p.yellow);
      for (let xx = x + H; xx < x + w; xx += 1.5) rect(xx, ty + H, H, H, tone(p.yellowDark, -0.18));
      rect(x, ty + 1, w, H, tone(c, -0.18));
    }
    // A laurel wreath round a paw print.
    const ey = y + (5 + h - 9) / 2 + 0.5;
    for (const side of [-1, 1]) {
      for (let a = 0.5; a < 2.7; a += 0.09) rect(snap(cx + side * Math.sin(a) * 7.2 - H / 2), snap(ey + Math.cos(a) * 6.8 - H / 2), H, H, tone(p.yellowDark, -0.12));
      for (let i = 0, a = 0.62; a < 2.62; a += 0.3, i++) {
        const r = i % 2 ? 8.3 : 6.1;
        const lx = cx + side * Math.sin(a) * r;
        const ly = ey + Math.cos(a) * (r - 0.4);
        ell(lx, ly, 0.95, 0.65, p.yellowDark);
        rect(snap(lx - H / 2), snap(ly - H / 2), H, H, p.yellow);
      }
    }
    ell(cx, ey + 2, 3, 2.4, tone(p.yellowDark, -0.1));
    ell(cx, ey + 2, 2.6, 2, p.yellow);
    rect(cx - 1.5, ey + 1, 1, H, tone(p.yellow, 0.55));
    for (const [tx, ty] of [[-3.1, -1.4], [-1.15, -3.1], [1.15, -3.1], [3.1, -1.4]]) {
      ell(cx + tx, ey + ty, 1.1, 1.2, tone(p.yellowDark, -0.1));
      ell(cx + tx, ey + ty, 0.75, 0.85, p.yellow);
    }
    // Tassels at the points, the rod, its finials and the tabs over it.
    for (const tx of [x + H, x + w - 1.5]) {
      rect(tx, y + h - 1, 1, 1.5, p.yellowDark);
      rect(tx, y + h - 1, H, 1.5, p.yellow);
    }
    rect(x - 3, y + H, w + 6, 1.5, p.oakDark);
    rect(x - 3, y + H, w + 6, H, tone(p.oakDark, 0.4));
    rect(x - 3, y + 1.5, w + 6, H, tone(p.oakDark, -0.22));
    for (const fx of [x - 3.5, x + w + 3.5]) {
      ell(fx, y + 1.25, 1.4, 1.4, p.yellowDark);
      rect(fx - 0.75, y + 0.25, H, H, p.yellow);
    }
    for (let tx = x + 3; tx < x + w - 3; tx += 9) {
      rect(tx, y, 3, 3, tone(c, -0.12));
      rect(tx, y, 3, H, tone(c, 0.25));
      rect(tx + 2.5, y + H, H, 2.5, tone(c, -0.28));
    }
  }

  /** Pigeonholes for the post: a bevelled bannerm frame, shadowed cubbies with letters, a parcel and a rolled paper, brass name labels. */
  function pigeonholes(x, y, cols, rows) {
    const { rect, ell } = D();
    const p = P();
    const cw = 10;
    const ch = 8;
    const w = cols * cw + 2;
    const h = rows * ch + 2;
    rect(x + 1, y + h, w - 1, 1, 'rgba(70,46,32,0.16)');
    rect(x, y, w, h, tone(p.oakDark, -0.15));
    rect(x + H, y + H, w - 1, h - 1, p.oakLight);
    rect(x + H, y + H, w - 1, H, tone(p.oakLight, 0.35));
    rect(x + H, y + 1, H, h - 1.5, tone(p.oakLight, 0.2));
    const letters = [p.white, p.butter, p.pink, p.blue, p.mint, p.white, p.lav, p.butter];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const cx = x + 1 + c * cw;
        const cy = y + 1 + r * ch;
        rect(cx + 1, cy + 1, cw - 1, ch - 1, tone(p.bannerm, -0.45));
        A().occlusion(cx + 1, cy + 1, cw - 1, 3, 'down', 0.3);
        rect(cx + 1, cy + ch - 1.5, cw - 1, 1, tone(p.bannerm, -0.28));
        rect(cx + 1, cy + 1, H, ch - 1, tone(p.bannerm, -0.55));
        if (i % 3 !== 1) {
          const a = letters[i % letters.length];
          const b = letters[(i + 3) % letters.length];
          if (i % 5 === 3) {
            // A small parcel.
            rect(cx + 2, cy + 3, 6, 4.5, tone(p.cork, -0.3));
            rect(cx + 2.5, cy + 3.5, 5, 3.5, p.cork);
            rect(cx + 2.5, cy + 3.5, 5, H, tone(p.cork, 0.3));
            rect(cx + 4.5, cy + 3.5, 1, 3.5, tone(p.cork, 0.45));
          } else {
            rect(cx + 2, cy + 2.5, 7, 5, tone(b, -0.25));
            rect(cx + 2.5, cy + 3, 6, 4.5, tone(b, -0.06));
            rect(cx + 2.5, cy + 3, 6, H, tone(b, 0.3));
            rect(cx + 3, cy + 4, 6, 3.5, tone(a, -0.22));
            rect(cx + 3.5, cy + 4.5, 5, 3, a);
            rect(cx + 3.5, cy + 4.5, 5, H, tone(a, 0.4));
            rect(cx + 4.5, cy + 5.5, 3, H, p.greyMid);
            rect(cx + 4.5, cy + 6.5, 2, H, p.greyMid);
          }
        } else if (i % 4 === 0) {
          // A rolled newspaper, seen end on.
          ell(cx + 5, cy + 5.5, 1.6, 1.6, tone(p.grey, -0.15));
          ell(cx + 5, cy + 5.5, 1, 1, p.white);
          rect(cx + 4.5, cy + 5, H, H, tone(p.grey, -0.2));
        }
        // The dividers' lit edges and a brass label under each cubby.
        rect(cx + H, cy + 1, H, ch - 1, tone(p.oakLight, 0.25));
        rect(cx + 3.5, cy + ch - H, 3, 1, p.yellowDark);
        rect(cx + 4, cy + ch, 2, H, p.white);
      }
    }
    rect(x + w - 1, y + 1, H, h - 1.5, tone(p.oakLight, -0.15));
    rect(x + 1, y + h - 1, w - 1.5, H, tone(p.oakLight, -0.2));
  }

  /** Wall cupboards over the counter: a moulded top, doors with raised panels and chrome pulls, one glazed door with mugs and plates. */
  function upperCabinets(x, y, w) {
    const { rect } = D();
    const p = P();
    const c = p.mint;
    A().occlusion(x, y + 14, w, 3, 'down', 0.2);
    rect(x, y, w, 14, tone(p.mintDark, -0.05));
    rect(x + H, y + H, w - 1, 13, tone(c, -0.08));
    const n = Math.ceil(w / 18);
    for (let i = 0; i < n; i++) {
      const dx = x + i * 18;
      const dw = Math.min(18, x + w - dx);
      if (dw < 4) continue;
      panel(dx + 1, y + 1.5, dw - 1.5, 12, c, tone(c, -0.3));
      if (i === Math.floor(n / 2)) {
        // A glazed door: a shelf of plates, a shelf of mugs, a sheen on the glass.
        const gx = dx + 3;
        const gw = dw - 5.5;
        rect(gx, y + 3.5, gw, 7.5, tone(p.mintDark, -0.4));
        rect(gx, y + 3.5, gw, H, tone(p.mintDark, -0.6));
        for (let k = 0; k < 3; k++) {
          rect(gx + 1 + k * 0.5, y + 5.5 - k * 0.5, 4, H, p.white);
          rect(gx + 1 + k * 0.5, y + 6 - k * 0.5, 4, H, p.grey);
        }
        rect(gx, y + 6.5, gw, H, tone(c, 0.2));
        [p.red, p.yellow, p.blue].forEach((mc, k) => {
          rect(gx + 1 + k * 3.5, y + 8, 2, 2.5, mc);
          rect(gx + 1 + k * 3.5, y + 8, H, 2.5, tone(mc, 0.35));
          rect(gx + 3 + k * 3.5, y + 8.5, H, 1, mc);
        });
        rect(gx, y + 10.5, gw, H, tone(c, 0.2));
        for (let k = 0; k < 4; k++) rect(gx + gw - 4 + k * 0.5, y + 3.5 + k, H, H, 'rgba(255,255,255,0.35)');
        rect(gx - H, y + 3, gw + 1, H, tone(c, -0.3));
      } else {
        rect(dx + 3, y + 3.5, dw - 5.5, 7, tone(c, 0.04));
        rect(dx + 3, y + 3.5, dw - 5.5, H, tone(c, 0.38));
        rect(dx + 3, y + 4, H, 6.5, tone(c, 0.24));
        rect(dx + dw - 3, y + 4, H, 6.5, tone(c, -0.14));
        rect(dx + 3.5, y + 10, dw - 6, H, tone(c, -0.18));
      }
      pull(dx + 8, y + 11.5, 3);
    }
    rect(x - H, y, w + 1, 1.5, tone(c, -0.18));
    rect(x - H, y, w + 1, H, tone(c, 0.38));
    rect(x - H, y + 13.5, w + 1, H, tone(p.mintDark, -0.15));
  }

  /** The kitchen chalkboard: a bevelled frame, a dusty slate with chalk writing and doodles, a ledge with chalk and a duster. */
  function chalkboard(x, y, w, h) {
    const { rect, ell } = D();
    const p = P();
    const f = p.oakDark;
    rect(x + 1, y + h, w - 1, 1, 'rgba(70,46,32,0.16)');
    rect(x, y, w, h, tone(f, -0.3));
    rect(x + H, y + H, w - 1, h - 1, f);
    rect(x + H, y + H, w - 1, H, tone(f, 0.45));
    rect(x + H, y + 1, H, h - 1.5, tone(f, 0.28));
    rect(x + w - 1, y + 1, H, h - 1.5, tone(f, -0.15));
    const sx = x + 1.5;
    const sy = y + 1.5;
    const sw = w - 3;
    const sh = h - 3;
    rect(sx, sy, sw, sh, p.chalk);
    ell(sx + sw * 0.4, sy + sh * 0.55, sw * 0.32, sh * 0.28, tone(p.chalk, 0.04));
    for (let i = 0; i < sw * sh * 0.5; i++) {
      rect(snap(sx + noise(i, x) * (sw - H)), snap(sy + noise(x, i) * (sh - H)), H, H, tone(p.chalk, noise(i, i + 3) < 0.7 ? 0.07 : -0.08));
    }
    rect(sx, sy, sw, H, tone(p.chalk, -0.3));
    rect(sx, sy + H, H, sh - H, tone(p.chalk, -0.18));
    scribble(x + 3, y + 3.5, w - 13, p.white, 1);
    rect(x + 3, y + 4.5, w - 14, H, tone(p.white, -0.25));
    scribble(x + 3, y + 6.5, w - 16, p.pink, 2);
    scribble(x + 3, y + 9, w - 13, p.butter, 3);
    scribble(x + 3, y + 11.5, w - 15, p.mint, 4);
    // A heart and a steaming cup, doodled.
    const hx = x + w - 7;
    rect(hx, y + 3, H, H, p.pink);
    rect(hx + 1, y + 3, H, H, p.pink);
    rect(hx - H, y + 3.5, H, H, p.pink);
    rect(hx + 0.5, y + 3.5, H, H, p.pink);
    rect(hx + 1.5, y + 3.5, H, H, p.pink);
    rect(hx, y + 4, H, H, p.pink);
    rect(hx + 1, y + 4, H, H, p.pink);
    rect(hx + 0.5, y + 4.5, H, H, p.pink);
    const ux = x + w - 7.5;
    const uy = y + 9;
    rect(ux, uy, H, 2.5, p.white);
    rect(ux + 2.5, uy, H, 2.5, p.white);
    rect(ux, uy + 2.5, 3, H, p.white);
    rect(ux + 3, uy + 0.5, 1, H, p.white);
    rect(ux + 3.5, uy + 1, H, 1, p.white);
    rect(ux + 3, uy + 2, H, H, p.white);
    rect(ux + 1, uy - 2, H, 1, tone(p.white, -0.2));
    rect(ux + 1.5, uy - 1, H, H, tone(p.white, -0.2));
    rect(ux + 2, uy - 2.5, H, 1, tone(p.white, -0.2));
    // The ledge.
    rect(x - H, y + h - 2, w + 1, 2.5, tone(p.bannerm, -0.3));
    rect(x - H, y + h - 2, w + 1, 1.5, p.bannerm);
    rect(x - H, y + h - 2, w + 1, H, tone(p.bannerm, 0.38));
    rect(x + 4, y + h - 3, 3, 1, p.white);
    rect(x + 4, y + h - 2.5, 3, H, p.grey);
    rect(x + 8, y + h - 2.75, 1.5, 0.75, p.pink);
    rect(x + w - 9, y + h - 3.5, 4.5, 1, p.butter2);
    rect(x + w - 9, y + h - 3.5, 4.5, H, tone(p.butter2, 0.4));
    rect(x + w - 9, y + h - 2.5, 4.5, H, p.greyMid);
  }

  // ---- built-in fixtures ----------------------------------------------------------------------------

  /** The meeting room's big screen: a glossy bezel, a navy screen, the header bar and three ticket cards (office.js writes over these, so they keep their places and sizes), on a brushed stand. */
  function bigScreen(x, y, w, h) {
    const { rect, ell, softShadow } = D();
    const p = P();
    const cx = x + w / 2;
    softShadow(cx, y + h + 15, 20, 3.2);
    // The stand and its foot.
    rect(cx - 3, y + h, 6, 12, tone(p.greyDark, -0.22));
    rect(cx - 2.5, y + h, 5, 12, p.greyDark);
    rect(cx - 2.5, y + h, 1, 12, tone(p.greyDark, 0.32));
    rect(cx + 1.5, y + h, 1, 12, tone(p.greyDark, -0.15));
    rect(cx - 2.5, y + h, 5, 1, tone(p.greyDark, -0.35));
    rect(cx - 16.5, y + h + 11, 33, 5, tone(p.greyDark, -0.12));
    rect(cx - 17, y + h + 11.5, 34, 4, tone(p.greyDark, -0.12));
    rect(cx - 16.5, y + h + 11.5, 33, 4, p.grey);
    rect(cx - 16.5, y + h + 11.5, 33, 1.5, tone(p.grey, 0.35));
    rect(cx - 16, y + h + 11.5, 32, H, p.white);
    rect(cx - 16.5, y + h + 13, 33, H, tone(p.grey, -0.12));
    rect(cx - 16.5, y + h + 15, 33, H, tone(p.grey, -0.24));
    rect(cx - 2.5, y + h + 11.5, 5, 1, tone(p.greyDark, -0.1));
    // The bezel.
    const bezel = tone(p.ink, 0.12);
    rect(x + H, y, w - 1, h, tone(p.ink, -0.25));
    rect(x, y + H, w, h - 1, tone(p.ink, -0.25));
    rect(x + H, y + H, w - 1, h - 1, bezel);
    rect(x + 1, y + H, w - 2, H, tone(p.ink, 0.5));
    rect(x + H, y + 1, H, h - 2, tone(p.ink, 0.32));
    rect(x + w - 1, y + 1, H, h - 2, tone(p.ink, -0.1));
    // The screen: navy, a little lighter at the top.
    rect(x + 1, y + 1, w - 2, h - 2, p.screen);
    rect(x + 1, y + 1, w - 2, (h - 2) / 3, tone(p.screen, 0.06));
    rect(x + 1, y + 1, w - 2, H, tone(p.screen, -0.25));
    rect(x + 1, y + 1, H, h - 2, tone(p.screen, -0.2));
    // The header bar.
    rect(x + 2, y + 2, w - 4, 7, p.mintDark);
    rect(x + 2, y + 2, w - 4, H, tone(p.mintDark, 0.35));
    rect(x + 2, y + 2.5, w - 4, 2, tone(p.mintDark, 0.08));
    rect(x + 2, y + 8.5, w - 4, H, tone(p.mintDark, -0.22));
    for (let i = 0; i < 3; i++) ell(x + w - 10 + i * 2.5, y + 5.5, 0.7, 0.7, tone(p.mintDark, 0.45));
    // The cards.
    /** @type {[number, string][]} */
    const cards = [[5, p.yellow], [44, p.pinkMid], [83, p.blue]];
    cards.forEach(([dx, c], i) => {
      const kx = x + dx;
      const ky = y + 12;
      rect(kx + 1, ky + 1, 35, h - 15, 'rgba(8,12,28,0.35)');
      rect(kx, ky, 35, h - 15, p.screenMid);
      rect(kx + H, ky + H, 34, h - 16, p.white);
      rect(kx + H, ky + h - 16, 34, H, tone(p.white, -0.1));
      rect(kx + 1, ky + 1, 3, h - 17, c);
      rect(kx + 1, ky + 1, H, h - 17, tone(c, 0.35));
      rect(kx + 3.5, ky + 1, H, h - 17, tone(c, -0.15));
      rect(kx + 6, ky + 4, 24, 1, tone(p.greyDark, -0.1));
      rect(kx + 6, ky + 7, 18, H, p.greyMid);
      rect(kx + 6, ky + 8.5, 13, H, p.greyMid);
      rect(kx + 6, ky + 10, 21, H, p.greyMid);
      if (i < 2) {
        rect(kx + 22.5, ky + 13, 10, 5, p.yellowDark);
        rect(kx + 22, ky + 13.5, 11, 4, p.yellowDark);
        rect(kx + 22.5, ky + 13.5, 10, 4, p.yellow);
        rect(kx + 23, ky + 13.5, 9, H, tone(p.yellow, 0.45));
        rect(kx + 24, ky + 15.5, 6, H, tone(p.yellowDark, -0.1));
      }
    });
    // A sheen across the glass, and the power light.
    for (let r = 0; r < h - 2; r += 1) rect(snap(x + 6 + r * 0.7), y + 1 + r, 5, 1, 'rgba(255,255,255,0.045)');
    rect(x + w - 6, y + h - 1, 1, H, tone(p.mint, 0.3));
  }

  /** The kitchen counter: a pale worktop with a lit edge and a fleck in it, cupboards with raised panels and chrome pulls, drawers at the end, a toe-kick. */
  function counter(x, y, w) {
    const { rect, softShadow } = D();
    const p = P();
    const c = p.mint;
    softShadow(x + w / 2, y + 23.5, w / 2 + 2, 2.4);
    rect(x, y + 5, w, 17, tone(p.mintDark, -0.05));
    rect(x + H, y + 5.5, w - 1, 16, tone(c, -0.1));
    for (let dx = x; dx < x + w - 3; dx += 18) {
      const dw = Math.min(18, x + w - dx);
      if (dw < 14) {
        panel(dx + 1, y + 6.5, dw - 1.5, 6, c, tone(c, -0.3));
        panel(dx + 1, y + 13, dw - 1.5, 6.5, c, tone(c, -0.3));
        pull(dx + dw / 2 - 1.5, y + 9, 3);
        pull(dx + dw / 2 - 1.5, y + 15.5, 3);
      } else {
        panel(dx + 1, y + 6.5, dw - 1.5, 13, c, tone(c, -0.3));
        rect(dx + 3, y + 8.5, dw - 5.5, 9, tone(c, 0.04));
        rect(dx + 3, y + 8.5, dw - 5.5, H, tone(c, 0.38));
        rect(dx + 3, y + 9, H, 8.5, tone(c, 0.24));
        rect(dx + dw - 3, y + 9, H, 8.5, tone(c, -0.14));
        rect(dx + 3.5, y + 17, dw - 6, H, tone(c, -0.18));
        pull(dx + 8, y + 10, 3);
      }
    }
    rect(x + H, y + 19.5, w - 1, 2, tone(c, -0.42));
    rect(x + H, y + 19.5, w - 1, H, tone(c, -0.55));
    A().occlusion(x + H, y + 5.5, w - 1, 2, 'down', 0.25);
    // The worktop.
    rect(x - 1, y, w + 2, 6, tone(p.greyMid, -0.08));
    rect(x - H, y + H, w + 1, 5, p.white);
    rect(x - H, y + H, w + 1, H, tone(p.white, -0.12));
    for (let i = 0; i < w * 0.35; i++) {
      rect(snap(x + noise(i, 3) * (w - 1)), snap(y + 1 + noise(i, 5) * 2.5), H, H, noise(i, 7) < 0.5 ? tone(p.greyMid, 0.45) : tone(p.cream, -0.04));
    }
    rect(x - H, y + 3.5, w + 1, H, p.white);
    rect(x - H, y + 4, w + 1, 1, tone(p.white, -0.07));
    rect(x - H, y + 5, w + 1, H, tone(p.greyMid, -0.05));
  }

  /** The coffee machine's body, drawn once into the static layer: a rounded red case, a chrome band, the brew head over the drip tray, a mug. */
  function coffeeMachineBody(x, y) {
    const { rect, ell } = D();
    const p = P();
    const c = p.redDark;
    ell(x + 6, y + 0.5, 7.5, 1.3, 'rgba(70,46,32,0.22)');
    rect(x + 2.5, y - 14.5, 6, 2, tone(p.ink, 0.12));
    rect(x + 3, y - 14.5, 5, H, tone(p.ink, 0.5));
    rect(x + H, y - 13, 11, 14, tone(c, -0.35));
    rect(x, y - 12.5, 12, 13, tone(c, -0.35));
    rect(x + H, y - 12.5, 11, 13, c);
    rect(x + 1, y - 12.5, 10, H, tone(c, 0.45));
    rect(x + H, y - 12, H, 12, tone(c, 0.3));
    rect(x + 10, y - 12, 1, 12, tone(c, -0.14));
    rect(x + 1.5, y - 11.5, 9, 4, tone(c, -0.3));
    rect(x + H, y - 7.5, 11, 1, p.grey);
    rect(x + H, y - 7.5, 11, H, p.white);
    rect(x + 1.5, y - 6.5, 9, 6, tone(c, -0.62));
    A().occlusion(x + 1.5, y - 6.5, 9, 2.5, 'down', 0.35);
    rect(x + 3, y - 6.5, 6, 1, p.greyDark);
    rect(x + 3, y - 6.5, 6, H, p.grey);
    rect(x + 5, y - 5.5, H, H, p.greyDark);
    rect(x + 6.5, y - 5.5, H, H, p.greyDark);
    rect(x + 1, y - 1, 10, 1.5, p.greyMid);
    rect(x + 1, y - 1, 10, H, tone(p.greyMid, 0.4));
    for (let gx = x + 1.5; gx < x + 10.5; gx += 1) rect(gx, y - 0.5, H, H, p.greyDark);
    mug(x + 3, y - 5, p.white);
  }

  /** The coffee machine's screen, drawn every frame: dark with a dim clock when idle; glowing, with a cup and a filling bar, while it brews. */
  function coffeeMachine(x, y, brewing) {
    const { rect } = D();
    const p = P();
    if (brewing) {
      rect(x + 2, y - 11, 8, 3, p.screenGlow);
      rect(x + 2, y - 11, 8, H, p.white);
      rect(x + 3, y - 10, 1.5, 1.5, p.redDark);
      rect(x + 4.5, y - 9.75, H, H, p.redDark);
      rect(x + 5.5, y - 9.5, 3.5, H, p.screenMid);
      rect(x + 5.5, y - 9.5, 2, H, p.mintDark);
      rect(x + 5.5, y - 5.5, H, 0.75, tone(p.oakDark, -0.35));
    } else {
      rect(x + 2, y - 11, 8, 3, p.screen);
      rect(x + 2, y - 11, 8, H, tone(p.screen, 0.2));
      rect(x + 4.5, y - 10, 3, H, p.screenMid);
      rect(x + 4.5, y - 9.5, H, H, p.screenMid);
    }
  }

  /** The kettle: yellow enamel with a lit side, a handle over its lid, a spout, and its little face. */
  function kettle(x, y) {
    const { rect, ell } = D();
    const p = P();
    const c = p.yellow;
    const cx = x + 4;
    const cy = y - 4;
    ell(cx + 0.5, y + 0.3, 5, 1, 'rgba(70,46,32,0.2)');
    rect(x + 8, y - 6, 2.5, 2, tone(p.yellowDark, -0.25));
    rect(x + 8, y - 5.5, 2, 1, p.yellowDark);
    rect(x + 9.5, y - 6.5, 1.5, 1, tone(p.yellowDark, -0.25));
    const handle = tone(p.yellowDark, -0.38);
    rect(x + 1.5, y - 9.5, 5, 1, handle);
    rect(x + 2, y - 9.5, 4, H, tone(p.yellowDark, -0.08));
    rect(x + 1.5, y - 9, 1, 2, handle);
    rect(x + 5.5, y - 9, 1, 2, handle);
    ell(cx, cy, 4.5, 4, tone(p.yellowDark, -0.28));
    ell(cx, cy, 4, 3.5, p.yellowDark);
    ell(cx - 0.4, cy - 0.4, 3.6, 3.1, c);
    ell(cx - 1.9, cy - 1.9, 1.3, 0.9, tone(c, 0.6));
    ell(cx, cy - 3.1, 2, 0.6, tone(c, -0.15));
    rect(cx - H, cy - 4.5, 1, 1, handle);
    rect(x + H, y - 1, 7, 1, tone(p.greyDark, -0.1));
    rect(x + H, y - 1, 7, H, p.greyMid);
    for (const ex of [x + 2.5, x + 5.5]) {
      ell(ex, y - 4.5, 0.5, 0.7, p.ink);
      rect(ex - H, y - 5, H, H, p.white);
    }
    rect(x + 3.5, y - 2.5, 1, H, p.ink);
    rect(x + 3, y - 3, H, H, p.ink);
    rect(x + 4.5, y - 3, H, H, p.ink);
    rect(x + 1, y - 3.5, 1, H, p.blush);
    rect(x + 6, y - 3.5, 1, H, p.blush);
  }

  /** The sink: a steel basin set into the worktop, a chrome swan-neck tap with hot and cold handles, a drip. */
  function sink(x, y) {
    const { rect, ell } = D();
    const p = P();
    rect(x - H, y + H, 17, 4, p.grey);
    rect(x - H, y + H, 17, H, p.white);
    rect(x, y + 1, 16, 3, tone(p.greyMid, -0.12));
    rect(x, y + 1, 16, 1.5, tone(p.grey, -0.04));
    rect(x, y + 1, 16, H, tone(p.greyMid, -0.32));
    rect(x, y + 1, H, 3, tone(p.greyMid, -0.25));
    rect(x + 2, y + 3, 4, H, tone(p.greyMid, 0.22));
    ell(x + 8, y + 3.25, 0.9, 0.45, p.greyDark);
    rect(x - H, y + 4, 17, H, tone(p.grey, 0.35));
    rect(x + 7, y - 0.5, 2.5, 1.5, p.greyDark);
    rect(x + 7.5, y - 4, 1, 4, p.grey);
    rect(x + 7.5, y - 4, H, 4, p.white);
    rect(x + 8, y - 4, H, 4, p.greyMid);
    rect(x + 7.5, y - 4.5, 4, 1, p.grey);
    rect(x + 7.5, y - 4.5, 4, H, p.white);
    rect(x + 11, y - 4, 1, 1, p.greyMid);
    rect(x + 11.25, y - 2, H, H, tone(p.sky, 0.3));
    ell(x + 5.5, y - 0.25, 0.8, 0.6, p.blueDark);
    rect(x + 5, y - 0.75, H, H, p.blue);
    ell(x + 10.5, y - 0.25, 0.8, 0.6, p.redDark);
    rect(x + 10, y - 0.75, H, H, p.red);
  }

  /** A bowl of fruit on the worktop: an apple with a leaf, a lemon and some grapes. */
  function fruitBowl(cx, cy) {
    const { rect, ell } = D();
    const p = P();
    ell(cx + 0.5, cy + 1.6, 4.6, 1.1, 'rgba(70,46,32,0.18)');
    ell(cx, cy + 0.7, 4.4, 1.9, tone(p.white, -0.3));
    ell(cx, cy + 0.5, 4, 1.6, tone(p.white, -0.12));
    ell(cx, cy, 4, 1.2, p.white);
    ell(cx, cy + 0.1, 3.2, 0.8, tone(p.white, -0.1));
    for (const [gx, gy] of [[-0.6, -1.5], [0.4, -1.9], [0, -1], [1, -1.2]]) {
      ell(cx + gx, cy + gy, 0.75, 0.75, tone(p.lavDark, -0.1));
      rect(snap(cx + gx - H), snap(cy + gy - H), H, H, tone(p.lavDark, 0.4));
    }
    ell(cx - 2, cy - 1.6, 1.8, 1.7, tone(p.red, -0.35));
    ell(cx - 2, cy - 1.6, 1.5, 1.4, p.red);
    ell(cx - 2.4, cy - 2, 0.7, 0.6, tone(p.red, 0.35));
    rect(cx - 2, cy - 3.8, H, 1, p.oakDark);
    rect(cx - 1.5, cy - 3.8, 1, H, p.green);
    ell(cx + 2.2, cy - 1.3, 2, 1.5, tone(p.yellow, -0.3));
    ell(cx + 2.2, cy - 1.3, 1.7, 1.2, p.yellow);
    ell(cx + 1.8, cy - 1.7, 0.7, 0.4, tone(p.yellow, 0.5));
    rect(cx + 3.9, cy - 1.5, H, H, p.yellowDark);
  }

  /** The fridge: cream enamel with rounded corners, chrome handles, the freezer door's gap, magnets, a list, a note and a photo, a grille. */
  function fridge(x, y, w, h) {
    const { rect, ell, softShadow } = D();
    const p = P();
    const c = p.cream;
    softShadow(x + w / 2, y + h + 0.5, w / 2 + 2, 2.4);
    const line = tone(c, -0.36);
    rect(x + 1, y, w - 2, h, line);
    rect(x + H, y + H, w - 1, h - 1, line);
    rect(x, y + 1, w, h - 2, line);
    rect(x + H, y + 1, w - 1, h - 2, c);
    rect(x + 1, y + H, w - 2, h - 1, c);
    rect(x + 1, y + H, w - 2, H, p.white);
    rect(x + 1, y + 1, 1, h - 2, p.white);
    rect(x + w - 3, y + 1, 1, h - 2, tone(c, -0.06));
    rect(x + w - 2, y + 1, 1.5, h - 2, tone(c, -0.12));
    rect(x + 1, y + h - 1.5, w - 2, 1, tone(c, -0.14));
    const gy = y + Math.floor(h * 0.38);
    rect(x + 1, gy - H, w - 2, H, tone(c, -0.1));
    rect(x + H, gy, w - 1, H, tone(c, -0.45));
    rect(x + H, gy + H, w - 1, H, p.white);
    // Handles on stand-offs.
    for (const [hy, hl] of [[y + 4, 6], [gy + 4, 8]]) {
      rect(x + w - 4.5, hy - H, 1.5, hl + 1, tone(p.greyDark, -0.1));
      rect(x + w - 4, hy, H, hl, p.white);
      rect(x + w - 3.5, hy, H, hl, p.greyMid);
      rect(x + w - 3, hy + 1, 1, hl - 1, 'rgba(70,46,32,0.14)');
    }
    // A star and a heart on the freezer door, and a list held by a blue magnet.
    rect(x + 4.5, y + 3.5, 1, 1, p.yellowDark);
    rect(x + 3, y + 4.5, 4, 1, p.yellow);
    rect(x + 3.5, y + 5.5, 3, 1, p.yellow);
    rect(x + 3.5, y + 6.5, 1, H, p.yellowDark);
    rect(x + 5.5, y + 6.5, 1, H, p.yellowDark);
    rect(x + 4.5, y + 4.5, H, H, tone(p.yellow, 0.6));
    ell(x + 4.8, y + 10, 0.9, 0.8, p.pinkMid);
    ell(x + 6.2, y + 10, 0.9, 0.8, p.pinkMid);
    rect(x + 4.25, y + 10.5, 2.5, H, p.pinkMid);
    rect(x + 4.75, y + 11, 1.5, H, p.pinkMid);
    rect(x + 5.25, y + 11.5, H, H, p.pinkDark);
    rect(x + 4.5, y + 9.5, H, H, tone(p.pinkMid, 0.5));
    rect(x + 10, y + 5, 6, 8, 'rgba(70,46,32,0.12)');
    rect(x + 9.5, y + 4.5, 5.5, 7.5, p.white);
    for (let l = 0; l < 4; l++) rect(x + 10.5, y + 6.5 + l * 1.5, l === 3 ? 2 : 3.5, H, l === 0 ? p.redDark : p.greyMid);
    ell(x + 12.25, y + 4.75, 0.9, 0.9, p.blueDark);
    rect(x + 11.75, y + 4.25, H, H, p.blue);
    // On the fridge door: a note under a mint magnet and a photo under a red one.
    rect(x + 3.5, gy + 4.5, 7, 8.5, 'rgba(70,46,32,0.12)');
    rect(x + 3, gy + 4, 6.5, 8, p.butter);
    rect(x + 3, gy + 4, 6.5, H, tone(p.butter, 0.5));
    scribble(x + 4, gy + 6.5, 4.5, p.greyDark, 5);
    scribble(x + 4, gy + 8, 3.5, p.greyDark, 9);
    scribble(x + 4, gy + 9.5, 4, p.greyDark, 13);
    ell(x + 6.25, gy + 4.25, 0.9, 0.9, p.mintDark);
    rect(x + 5.75, gy + 3.75, H, H, p.mint);
    rect(x + 11.5, gy + 8, 6, 5.5, 'rgba(70,46,32,0.12)');
    rect(x + 11, gy + 7.5, 5.5, 5, p.white);
    rect(x + 11.5, gy + 8, 4.5, 3, p.sky);
    rect(x + 11.5, gy + 10, 4.5, 1, p.green);
    ell(x + 14.5, gy + 9, 0.6, 0.6, p.yellow);
    ell(x + 13.75, gy + 7.75, 0.8, 0.8, p.redDark);
    rect(x + 13.25, gy + 7.25, H, H, p.red);
    // The grille at the foot.
    rect(x + 2, y + h - 4, w - 4, 2, tone(c, -0.22));
    for (let gx = x + 2.5; gx < x + w - 2.5; gx += 1) rect(gx, y + h - 3.5, H, 1, tone(c, -0.42));
  }

  /** A steel filing cabinet: a lit top and edge, three drawers with label holders and cup pulls, a lock, a plinth. */
  function filingCabinet(x, y) {
    const { rect, ell, softShadow } = D();
    const p = P();
    const c = p.grey;
    softShadow(x + 9, y + 40.5, 10.5, 2.2);
    rect(x, y, 18, 40, tone(p.greyDark, -0.15));
    rect(x + H, y + H, 17, 39, c);
    rect(x + H, y + H, 17, 1.5, tone(c, 0.4));
    rect(x + H, y + 2, 17, H, tone(c, -0.12));
    rect(x + H, y + 2.5, H, 37, tone(c, 0.3));
    rect(x + 17, y + 2.5, H, 37, tone(c, -0.14));
    rect(x + 1.5, y + 3, H, 35, tone(c, 0.16));
    for (let i = 0; i < 3; i++) {
      const dy = y + 3 + i * 12;
      rect(x + 2, dy, 14, 11, tone(p.greyMid, -0.12));
      rect(x + 2.5, dy + H, 13, 10, tone(c, 0.3));
      rect(x + 2.5, dy + H, 13, H, tone(c, 0.65));
      rect(x + 2.5, dy + 1, H, 9.5, tone(c, 0.5));
      rect(x + 15, dy + 1, H, 9.5, tone(c, 0.05));
      rect(x + 3, dy + 10, 12.5, H, tone(c, -0.02));
      rect(x + 5.5, dy + 1.5, 7, 3, p.greyDark);
      rect(x + 5.5, dy + 1.5, 7, H, tone(p.greyDark, 0.35));
      rect(x + 6, dy + 2, 6, 2, p.butter);
      rect(x + 6, dy + 2, 6, H, tone(p.butter, 0.45));
      scribble(x + 6.5, dy + 3.25, 4.5, tone(p.greyDark, -0.15), x + i * 7);
      rect(x + 6, dy + 6, 6, 1.5, p.greyDark);
      rect(x + 6.5, dy + 6, 5, 1, tone(p.greyDark, -0.35));
      rect(x + 6, dy + 7, 6, H, p.white);
      rect(x + 6.5, dy + 7.5, 5, H, 'rgba(70,46,32,0.18)');
    }
    ell(x + 14, y + 5.5, 0.7, 0.7, p.greyDark);
    rect(x + 13.5, y + 5, H, H, p.white);
    rect(x + H, y + 38.5, 17, 1, tone(c, -0.25));
  }

  /** A wooden cabinet: a top with grain over a shadow line, doors with raised panels and brass knobs (drawers on a low one), a plinth. */
  function cabinet(x, y, w, h) {
    const { rect, softShadow } = D();
    const p = P();
    softShadow(x + w / 2, y + h + 0.5, w / 2 + 1.5, 2.2);
    rect(x, y, w, h, tone(p.oakDark, -0.12));
    rect(x + H, y + H, w - 1, 2.5, p.oakLight);
    rect(x + H, y + H, w - 1, H, tone(p.oakLight, 0.4));
    grain(x + 1, y + 1, w - 2, 2, p.oakLight, x + y);
    rect(x + H, y + 3, w - 1, H, tone(p.oakLight, 0.2));
    rect(x + H, y + 3.5, w - 1, H, tone(p.oakDark, -0.1));
    const fy = y + 4;
    const fh = h - 5.5;
    rect(x + H, fy, w - 1, fh + 1, tone(p.bannerm, -0.06));
    rect(x + H, y + h - 1.5, w - 1, 1, tone(p.bannerm, -0.32));
    const low = fh < 9;
    const n = Math.max(1, Math.round((w - 2) / (low ? 22 : 15)));
    const dw = (w - 2) / n;
    for (let i = 0; i < n; i++) {
      const dx = snap(x + 1 + i * dw);
      const ddw = snap(x + 1 + (i + 1) * dw) - dx - H;
      panel(dx, fy + H, ddw, fh - H, p.oakLight, tone(p.bannerm, -0.28));
      grain(dx + 1, fy + 1, ddw - 2, fh - 2, p.oakLight, x + i * 13, 2);
      if (low) {
        const hx = snap(dx + ddw / 2 - 2);
        const hy = snap(fy + fh / 2 - 0.5);
        rect(hx, hy, 4, 1, tone(p.yellowDark, -0.25));
        rect(hx + H, hy, 3, H, p.yellow);
        rect(hx + H, hy + 1, 3.5, H, 'rgba(70,46,32,0.2)');
      } else {
        if (ddw > 8 && fh > 9) {
          rect(dx + 2, fy + 2, ddw - 4, fh - 4, tone(p.oakLight, 0.05));
          rect(dx + 2, fy + 2, ddw - 4, H, tone(p.oakLight, 0.4));
          rect(dx + 2, fy + 2.5, H, fh - 4.5, tone(p.oakLight, 0.25));
          rect(dx + ddw - 2.5, fy + 2.5, H, fh - 4.5, tone(p.oakLight, -0.14));
          rect(dx + 2.5, fy + fh - 2.5, ddw - 4.5, H, tone(p.oakLight, -0.18));
        }
        const kx = n === 1 || i < n / 2 ? dx + ddw - 1.5 : dx + 1.5;
        knob(snap(n > 2 ? dx + ddw / 2 : kx), snap(fy + Math.min(4, fh * 0.35)), p.yellowDark);
      }
    }
  }

  /** The printer: paper in the tray at the back, a scanner lid with a seam, vents, a little display, two LEDs, a printed page in the tray. */
  function printer(x, y) {
    const { rect, ell } = D();
    const p = P();
    const c = p.grey;
    rect(x + 1, y + 12, 25, 1, 'rgba(70,46,32,0.2)');
    rect(x + 6, y - 2, 12, 3, tone(p.white, -0.2));
    rect(x + 6.5, y - 2, 11, 2.5, p.white);
    rect(x + 6.5, y - 1, 11, H, tone(p.white, -0.08));
    rect(x + H, y, 25, 12, tone(p.greyDark, -0.12));
    rect(x, y + H, 26, 11, tone(p.greyDark, -0.12));
    rect(x + H, y + H, 25, 11, c);
    rect(x + 1, y + 1, 24, 3.5, tone(c, 0.38));
    rect(x + 1, y + 1, 24, H, p.white);
    rect(x + 1, y + 4.5, 24, H, tone(c, -0.28));
    rect(x + 1, y + 5, 24, H, tone(c, 0.15));
    rect(x + H, y + 5, H, 6.5, tone(c, 0.2));
    rect(x + 25, y + 5, H, 6.5, tone(c, -0.16));
    for (let i = 0; i < 3; i++) rect(x + 1.5, y + 6 + i, 2.5, H, tone(c, -0.22));
    rect(x + 11.5, y + 6, 5, 2, tone(p.screen, -0.1));
    rect(x + 12, y + 6.5, 4, 1, p.screenMid);
    rect(x + 12.5, y + 6.75, 2, H, p.screenGlow);
    for (const [lx, on, glow] of [[x + 19, p.mintDark, p.mint], [x + 22, p.redDark, p.red]]) {
      ell(lx, y + 7, 1.1, 1.1, tone(c, 0.25));
      ell(lx, y + 7, 0.8, 0.8, on);
      rect(lx - H, y + 6.5, H, H, tone(glow, 0.5));
    }
    rect(x + 4, y + 9, 14, 1, tone(p.ink, 0.2));
    rect(x + 4, y + 9.5, 14, H, tone(p.ink, 0.45));
    rect(x + 5, y + 10, 12, 6.5, tone(p.greyDark, 0.1));
    rect(x + 5.5, y + 10, 11, 6, p.white);
    rect(x + 5.5, y + 10, 11, H, tone(p.white, -0.15));
    scribble(x + 7, y + 12, 8, p.greyMid, 3);
    scribble(x + 7, y + 13.5, 4, p.greyMid, 9);
    rect(x + 12, y + 13, 1, 2, p.blue);
    rect(x + 13.5, y + 12.5, 1, 2.5, p.pinkMid);
    rect(x + 3.5, y + 15.5, 15, 1.5, tone(c, -0.18));
    rect(x + 3.5, y + 15.5, 15, H, tone(c, 0.3));
  }

  /** The post box's face: shiny eyes, a smile and rosy cheeks. */
  function face(x, y) {
    const { rect, ell } = D();
    const p = P();
    for (const ex of [x - 2.5, x + 2.5]) {
      ell(ex, y + 1, 0.65, 1, p.ink);
      rect(ex - H, y + H, H, H, p.white);
    }
    rect(x - 1, y + 2.5, 2, H, p.ink);
    rect(x - 1.5, y + 2, H, H, p.ink);
    rect(x + 1, y + 2, H, H, p.ink);
    ell(x - 4.25, y + 2.5, 1.1, 0.55, p.blush);
    ell(x + 4.25, y + 2.5, 1.1, 0.55, p.blush);
  }

  /** The post box, the PA bear's mailbox: a green pillar rounded by its shading, a domed cap with a rim, a hooded slot, the yellow plate, its face. */
  function postBox(x, y) {
    const { rect, ell, softShadow } = D();
    const p = P();
    const c = p.post;
    const dark = p.postDark;
    const line = tone(dark, -0.35);
    softShadow(x, y, 10.5, 2.4);
    rect(x - 8.5, y - 5, 17, 5, line);
    rect(x - 9, y - 4.5, 18, 4, line);
    rect(x - 8.5, y - 4.5, 17, 4, dark);
    rect(x - 8.5, y - 4.5, 17, 1, tone(dark, 0.3));
    rect(x - 8.5, y - 4.5, H, 4, tone(dark, 0.2));
    rect(x - 8.5, y - 1, 17, H, tone(dark, -0.2));
    ell(x, y - 30.5, 8, 4.5, line);
    ell(x, y - 30.5, 7.5, 4, c);
    ell(x - 1, y - 31.5, 5.5, 2.6, tone(c, 0.12));
    ell(x - 2.5, y - 32.8, 2, 0.9, tone(c, 0.4));
    ell(x, y - 35.25, 1.1, 0.7, dark);
    rect(x - H, y - 35.75, H, H, tone(c, 0.4));
    rect(x - 8, y - 30, 16, 25.5, line);
    for (let xx = -7.5; xx < 7.5; xx += H) {
      const u = (xx + H / 2) / 7.5;
      const k = Math.round((0.2 * Math.cos(((u + 0.45) * Math.PI) / 2) - 0.05) * 50) / 50;
      rect(x + xx, y - 29.5, H, 25, tone(c, k));
    }
    rect(x - 4.5, y - 27, H, 9, tone(c, 0.42));
    rect(x - 4, y - 26, H, 5, tone(c, 0.3));
    rect(x - 9, y - 31, 18, 2, line);
    rect(x - 8.5, y - 30.5, 17, 1, tone(c, 0.04));
    rect(x - 8.5, y - 30.5, 17, H, tone(c, 0.38));
    rect(x - 7.5, y - 29, 15, 1, tone(c, -0.22));
    // The slot under its hood.
    rect(x - 6, y - 27.5, 12, 1.5, line);
    rect(x - 6, y - 27.5, 12, H, tone(c, 0.32));
    rect(x - 5.5, y - 27, 11, H, dark);
    rect(x - 5, y - 25.5, 10, 2, line);
    rect(x - 4.5, y - 25, 9, 1, tone(p.ink, -0.1));
    rect(x - 5, y - 23.5, 10, H, tone(c, 0.35));
    // The plate.
    rect(x - 2.5, y - 19, 5, 6, tone(p.yellowDark, -0.2));
    rect(x - 3, y - 18.5, 6, 5, tone(p.yellowDark, -0.2));
    rect(x - 2.5, y - 18.5, 5, 5, p.yellow);
    rect(x - 2.5, y - 18.5, 5, H, tone(p.yellow, 0.45));
    rect(x - 2.5, y - 18, H, 4.5, tone(p.yellow, 0.25));
    rect(x - 2, y - 14, 4.5, H, p.yellowDark);
    rect(x - 1.5, y - 17, 3, H, tone(p.yellowDark, -0.1));
    rect(x - 1.5, y - 15.5, 2, H, tone(p.yellowDark, -0.1));
    face(x, y - 12);
  }

  // ---- seating --------------------------------------------------------------------------------------

  /** A visitor chair seen from behind: an upholstered back with piping and two buttons, the seat's edge, wooden legs. */
  function chairFromBehind(cx, y, c) {
    const { rect, ell, softShadow } = D();
    const p = P();
    softShadow(cx, y + 18, 8.5, 2.2);
    for (const lx of [cx - 6.5, cx + 4.5]) {
      rect(lx, y + 14, 2, 4, tone(p.oakDark, -0.25));
      rect(lx + H, y + 14, 1, 3.5, p.oakDark);
      rect(lx + H, y + 14, H, 3.5, tone(p.oakDark, 0.32));
    }
    const line = tone(c, -0.38);
    rect(cx - 8, y + 9.5, 16, 6.5, line);
    rect(cx - 7.5, y + 10, 15, 5.5, tone(c, -0.14));
    rect(cx - 7.5, y + 14.5, 15, 1, tone(c, -0.26));
    rect(cx - 7.5, y, 15, 11, line);
    rect(cx - 8, y + H, 16, 10, line);
    rect(cx - 7.5, y + H, 15, 10, c);
    rect(cx - 7, y + H, 14, 1, tone(c, 0.38));
    rect(cx - 7.5, y + 1, H, 9, tone(c, 0.22));
    rect(cx + 7, y + 1, H, 9, tone(c, -0.15));
    rect(cx - 7.5, y + 10, 15, H, tone(c, -0.22));
    rect(cx - 6, y + 2, 12, H, tone(c, 0.2));
    rect(cx - 6, y + 2.5, H, 6, tone(c, 0.12));
    rect(cx + 5.5, y + 2.5, H, 6, tone(c, -0.1));
    rect(cx - 6, y + 8.5, 12, H, tone(c, -0.12));
    for (const bx of [cx - 3, cx + 3]) {
      ell(bx, y + 5.5, 0.8, 0.8, tone(c, -0.24));
      rect(bx - H, y + 5, H, H, tone(c, 0.38));
    }
  }

  /** A rolled arm seen from the front: a roll with a scrolled face, piping down its front, a lit or shaded side. */
  function rolledArm(x, y, w, h, c, left) {
    const { rect, ell } = D();
    const line = tone(c, -0.38);
    rect(x + H, y, w - 1, h, line);
    rect(x, y + H, w, h - 1, line);
    rect(x + H, y + H, w - 1, h - 1, tone(c, -0.04));
    rect(x + H, y + H, w - 1, 4, tone(c, 0.1));
    rect(x + 1, y + H, w - 2, H, tone(c, 0.42));
    const sx = x + w / 2;
    ell(sx, y + 2.5, w * 0.31, 1.6, tone(c, -0.14));
    ell(sx, y + 2.5, w * 0.21, 1, tone(c, 0.1));
    ell(sx - 0.3, y + 2.2, w * 0.1, 0.45, tone(c, 0.34));
    rect(x + H, y + 4.5, w - 1, H, tone(c, -0.2));
    rect(x + H, y + 5, H, h - 5.5, tone(c, left ? 0.2 : 0.08));
    rect(x + w - 1, y + 5, H, h - 5.5, tone(c, -0.14));
    rect(x + 1.5, y + 5.5, H, h - 6.5, tone(c, 0.14));
    rect(x + H, y + h - 1, w - 1, H, tone(c, -0.22));
  }

  /** An armchair's back, behind the bear sitting in it: a rolled top with piping, buttoned tufting with pleats, the seat cushion. */
  function armchair(cx, y, c) {
    const { rect, ell, softShadow } = D();
    softShadow(cx, y + 25.5, 15.5, 2.6);
    const line = tone(c, -0.38);
    rect(cx - 12.5, y, 25, 16, line);
    rect(cx - 13, y + H, 26, 15, line);
    rect(cx - 12.5, y + H, 25, 15, c);
    rect(cx - 12.5, y + H, 25, 3, tone(c, 0.12));
    rect(cx - 12, y + H, 24, 1, tone(c, 0.42));
    rect(cx - 12.5, y + 3.5, 25, H, tone(c, -0.2));
    rect(cx - 12.5, y + 1, H, 14.5, tone(c, 0.2));
    rect(cx + 12, y + 1, H, 14.5, tone(c, -0.15));
    // Buttoned tufting: three rows of buttons, creased into diamonds.
    /** @type {[number, number[]][]} */
    const rows = [[5.5, [-6, 0, 6]], [9, [-9, -3, 3, 9]], [12.5, [-6, 0, 6]]];
    const crease = tone(c, -0.1);
    for (let r = 0; r < rows.length - 1; r++) {
      for (const ax of rows[r][1]) {
        for (const bx of rows[r + 1][1]) if (Math.abs(bx - ax) === 3) seam(cx + ax, y + rows[r][0], cx + bx, y + rows[r + 1][0], crease);
      }
    }
    for (const [by, bxs] of rows) {
      for (const bx of bxs) {
        ell(cx + bx, y + by, 0.8, 0.7, tone(c, -0.26));
        rect(cx + bx - H, y + by - H, H, H, tone(c, 0.38));
      }
    }
    rect(cx - 9.5, y + 13.5, 19, 4.5, line);
    rect(cx - 9, y + 14, 18, 3.5, tone(c, 0.1));
    rect(cx - 9, y + 14, 18, H, tone(c, 0.42));
    rect(cx - 9, y + 17, 18, H, tone(c, -0.1));
  }

  /** The front of an armchair, in front of the bear: rolled arms, the seat cushion's piped front, a pleated skirt and wooden feet. */
  function armchairFront(cx, y, c) {
    const { rect } = D();
    const p = P();
    const line = tone(c, -0.38);
    for (const fx of [cx - 13.5, cx + 11.5]) {
      rect(fx, y + 24.5, 2, 1.5, p.oakDark);
      rect(fx, y + 24.5, 2, H, tone(p.oakDark, 0.32));
    }
    rect(cx - 9, y + 17, 18, 8, line);
    rect(cx - 8.5, y + 17.5, 17, 3, tone(c, 0.12));
    rect(cx - 8.5, y + 17.5, 17, H, tone(c, 0.4));
    rect(cx - 8.5, y + 20.5, 17, H, tone(c, -0.18));
    rect(cx - 8.5, y + 21, 17, 3.5, tone(c, -0.04));
    for (let px = cx - 6; px < cx + 8; px += 4) rect(px, y + 21, H, 3.5, tone(c, -0.14));
    rolledArm(cx - 15, y + 11, 7, 14, c, true);
    rolledArm(cx + 8, y + 11, 7, 14, c, false);
  }

  /** The sofa's back and seat, behind the bears: a frame with three plump back cushions (piped, buttoned) and three seat cushions. */
  function sofaBack(x, y, w, c) {
    const { rect, ell, softShadow } = D();
    softShadow(x + w / 2, y + 30.5, w / 2 + 3, 3.2);
    const line = tone(c, -0.38);
    rect(x + H, y, w - 1, 16, line);
    rect(x, y + H, w, 15, line);
    rect(x + H, y + H, w - 1, 15, tone(c, -0.08));
    rect(x + 1, y + H, w - 2, H, tone(c, 0.35));
    const cw = (w - 8) / 3;
    for (let i = 0; i < 3; i++) {
      const bx = snap(x + 4 + i * cw);
      const bw = snap(x + 4 + (i + 1) * cw) - bx - H;
      rect(bx, y + 1.5, bw, 12.5, line);
      rect(bx + H, y + 2, bw - 1, 11.5, c);
      rect(bx + 1, y + 2, bw - 2, 1, tone(c, 0.4));
      rect(bx + H, y + 2.5, H, 10.5, tone(c, 0.22));
      rect(bx + bw - 1, y + 2.5, H, 10.5, tone(c, -0.12));
      rect(bx + 1, y + 12.5, bw - 2, 1, tone(c, -0.16));
      rect(bx + 1, y + 10.5, bw - 2, 2, tone(c, -0.05));
      const mx = snap(bx + bw / 2);
      const crease = tone(c, -0.07);
      seam(mx - 2.5, y + 5.5, mx, y + 7.5, crease);
      seam(mx + 2.5, y + 5.5, mx, y + 7.5, crease);
      seam(mx - 2.5, y + 9.5, mx, y + 7.5, crease);
      seam(mx + 2.5, y + 9.5, mx, y + 7.5, crease);
      ell(mx, y + 7.5, 0.9, 0.8, tone(c, -0.26));
      rect(mx - H, y + 7, H, H, tone(c, 0.38));
    }
    const sw = (w - 12) / 3;
    for (let i = 0; i < 3; i++) {
      const sx = snap(x + 6 + i * sw);
      const sww = snap(x + 6 + (i + 1) * sw) - sx - H;
      rect(sx, y + 13, sww, 9, line);
      rect(sx + H, y + 13.5, sww - 1, 8, tone(c, 0.14));
      rect(sx + 1, y + 13.5, sww - 2, H, tone(c, 0.42));
      rect(sx + H, y + 14, H, 7, tone(c, 0.28));
      rect(sx + H, y + 18.5, sww - 1, H, tone(c, 0.32));
      rect(sx + H, y + 19, sww - 1, 2.5, tone(c, 0.02));
    }
  }

  /** The sofa's front, in front of the bears: the base with piping and a pleated skirt, rolled arms, wooden feet. */
  function sofaFront(x, y, w, c) {
    const { rect } = D();
    const p = P();
    const line = tone(c, -0.38);
    for (const fx of [x + 5, x + w - 7]) {
      rect(fx, y + 28.5, 2, 1.5, p.oakDark);
      rect(fx, y + 28.5, 2, H, tone(p.oakDark, 0.32));
    }
    rect(x + 4, y + 20, w - 8, 9, line);
    rect(x + 4.5, y + 20.5, w - 9, 8, tone(c, -0.08));
    rect(x + 4.5, y + 20.5, w - 9, H, tone(c, 0.3));
    rect(x + 4.5, y + 23, w - 9, H, tone(c, 0.15));
    rect(x + 4.5, y + 23.5, w - 9, H, tone(c, -0.2));
    for (let px = x + 8; px < x + w - 6; px += 5) rect(px, y + 24, H, 4.5, tone(c, -0.18));
    rect(x + 4.5, y + 28, w - 9, H, tone(c, -0.22));
    rolledArm(x - 1, y + 8, 9, 21, c, true);
    rolledArm(x + w - 8, y + 8, 9, 21, c, false);
  }

  /** A bar stool: a padded round seat with a piped edge and a button, a chrome post with a foot ring, a round foot. */
  function stool(cx, y, c) {
    const { rect, ell, softShadow } = D();
    const p = P();
    softShadow(cx, y + 9, 5, 1.8);
    ell(cx, y + 8.5, 3, 0.9, tone(p.greyDark, -0.12));
    ell(cx, y + 8.25, 2.6, 0.6, p.grey);
    rect(cx - 2.5, y + 5, 5, H, p.greyDark);
    rect(cx - 0.75, y + 2, 1.5, 6.5, p.greyMid);
    rect(cx - 0.75, y + 2, H, 6.5, p.white);
    rect(cx + 0.25, y + 2, H, 6.5, p.greyDark);
    rect(cx - 2.5, y + 6, 5, H, p.greyMid);
    rect(cx - 3, y + 5.5, H, H, p.greyMid);
    rect(cx + 2.5, y + 5.5, H, H, p.greyDark);
    const line = tone(c, -0.42);
    ell(cx, y + 0.75, 4.5, 2.7, line);
    ell(cx, y - 0.5, 4.5, 2.7, line);
    ell(cx, y + 0.75, 4, 2.2, tone(c, -0.2));
    ell(cx, y - 0.5, 4, 2.2, tone(c, 0.3));
    ell(cx + 0.25, y - 0.25, 3.75, 1.95, c);
    ell(cx - 1.5, y - 1.2, 1.4, 0.55, tone(c, 0.35));
    ell(cx, y - 0.5, 0.6, 0.4, tone(c, -0.26));
  }

  /** A bean bag: a slouchy shape with a dent where you sit, curved panel seams, a lit top and a label. */
  function beanBag(cx, cy, c) {
    const { rect, ell, softShadow } = D();
    const p = P();
    softShadow(cx, cy + 6.5, 10.5, 2.4);
    const line = tone(c, -0.38);
    ell(cx, cy + 1.5, 9.5, 5.5, line);
    ell(cx + 0.5, cy - 2, 8.3, 5.2, line);
    ell(cx, cy + 1.5, 9, 5, tone(c, -0.16));
    ell(cx + 0.5, cy - 2, 7.8, 4.7, tone(c, -0.1));
    ell(cx - 0.8, cy - 1.4, 7, 4.6, c);
    ell(cx - 3, cy - 3.6, 3.4, 1.9, tone(c, 0.3));
    ell(cx - 3.6, cy - 4.2, 1.5, 0.75, tone(c, 0.55));
    // The dent: shaded under the back, a lit lip in front.
    ell(cx + 0.5, cy + 0.4, 5, 2.4, tone(c, -0.15));
    ell(cx + 0.5, cy + 1.1, 4.6, 1.9, tone(c, -0.04));
    ell(cx, cy + 2.6, 3.2, 0.8, tone(c, 0.1));
    seam(cx - 7.5, cy - 1.5, cx - 5, cy + 5.5, tone(c, -0.22));
    seam(cx + 7.8, cy - 3, cx + 7, cy + 4.5, tone(c, -0.24));
    seam(cx - 2.5, cy - 6.8, cx + 3.5, cy - 7, tone(c, -0.1));
    rect(cx - 8, cy + 3.5, 2, H, tone(c, -0.22));
    rect(cx + 2.5, cy + 5.5, 3, H, tone(c, -0.26));
    rect(cx + 8, cy + 1.5, 1, 1.5, p.white);
    rect(cx + 8, cy + 1.5, H, 1.5, p.grey);
  }

  // ---- tables ----------------------------------------------------------------------------------------

  /** An oval table: a polished top with a lit rim and grain (a white one just shines), a rounded edge in three tones, its legs. */
  function ovalTable(cx, cy, rx, ry, c = P().bannerm) {
    const { rect, ell, softShadow } = D();
    const p = P();
    const k = A().pc(c);
    const wood = k === p.bannerm || k === p.oakLight || k === p.oakDark;
    softShadow(cx, cy + ry + 5, rx + 1, 3.2);
    const legC = wood ? tone(c, -0.38) : p.greyDark;
    for (const lx of rx > 20 ? [cx - rx * 0.45, cx + rx * 0.45] : [cx]) {
      const lxs = snap(lx);
      rect(lxs - 1.5, cy + ry + 1, 3, 4, legC);
      rect(lxs - 1.5, cy + ry + 1, 1, 4, tone(legC, 0.3));
      ell(lxs, cy + ry + 5, rx > 20 ? 3.5 : 3, 0.8, tone(legC, -0.15));
    }
    ell(cx, cy + 3, rx + H, ry + H, tone(c, -0.45));
    ell(cx, cy + 3, rx, ry, tone(c, -0.3));
    ell(cx, cy + 2, rx, ry, tone(c, -0.2));
    ell(cx, cy + 1, rx, ry, tone(c, -0.1));
    ell(cx, cy, rx + H, ry + H, tone(c, -0.38));
    ell(cx, cy, rx, ry, tone(c, -0.08));
    ell(cx - 0.25, cy - 0.25, rx - 0.25, ry - 0.25, tone(c, 0.3));
    ell(cx, cy, rx - 0.5, ry - 0.5, c);
    if (wood) {
      for (let gy = cy - ry + 1.5; gy < cy + ry - 1; gy += 1.5) {
        const t = (gy + H / 2 - cy) / (ry - 0.5);
        const half = (rx - 0.5) * Math.sqrt(Math.max(0, 1 - t * t)) - 1;
        let gx = cx - half + noise(cx, gy * 4) * 3;
        while (gx < cx + half - 1) {
          const len = Math.min(3 + noise(gx * 4, gy * 4) * 12, cx + half - gx);
          if (len >= 1) rect(snap(gx), snap(gy), snap(len), H, tone(c, noise(gy * 4, gx * 4) < 0.5 ? -0.04 : -0.065));
          gx += len + 1 + noise(gy * 4, gx * 4 + 1) * 6;
        }
      }
    }
    ell(cx - rx * 0.3, cy - ry * 0.35, rx * 0.42, ry * 0.32, 'rgba(255,255,255,0.08)');
    ell(cx - rx * 0.34, cy - ry * 0.42, rx * 0.22, ry * 0.16, 'rgba(255,255,255,0.1)');
  }

  /** A low coffee table: a top with grain and a lit back edge, a bevelled front edge, stubby legs. */
  function coffeeTable(x, y, w, h) {
    const { rect, softShadow } = D();
    const p = P();
    const c = p.oakLight;
    softShadow(x + w / 2, y + h + 0.5, w / 2 + 1, 2.2);
    for (const lx of [x + 1.5, x + w - 3.5]) {
      rect(lx, y + h - 2.5, 2, 3, tone(p.oakDark, -0.15));
      rect(lx + H, y + h - 2.5, H, 2.5, tone(p.oakDark, 0.2));
    }
    rect(x, y, w, h - 1.5, tone(p.oakDark, -0.15));
    rect(x + H, y + H, w - 1, h - 2.5, c);
    rect(x + H, y + H, w - 1, H, tone(c, 0.4));
    rect(x + H, y + 1, H, h - 5.5, tone(c, 0.22));
    grain(x + 1, y + 1, w - 2, h - 5.5, c, x * 3 + y);
    rect(x + H, y + h - 5, w - 1, H, tone(c, 0.28));
    rect(x + H, y + h - 4.5, w - 1, 2, tone(c, -0.12));
    rect(x + H, y + h - 2.5, w - 1, H, tone(c, -0.28));
  }

  /** The sorting table: a planked top with grain, a front with three drawers, labels and brass pulls, bevelled legs. */
  function sortingTable(x, y, w) {
    const { rect, softShadow } = D();
    const p = P();
    softShadow(x + w / 2, y + 18, w / 2 + 2.5, 2.4);
    for (const lx of [x + 2, x + w - 4]) {
      rect(lx, y + 14, 2, 4.5, tone(p.oakDark, -0.2));
      rect(lx + H, y + 14, H, 4, tone(p.oakDark, 0.28));
      rect(lx + 1, y + 14, H, 4, p.oakDark);
    }
    rect(x, y, w, 9, tone(p.oakDark, -0.12));
    for (let b = 0; b < 3; b++) {
      const by = y + H + b * 2.5;
      const c = tone(p.oakLight, b === 1 ? 0.04 : -0.01);
      rect(x + H, by, w - 1, 2.5, c);
      grain(x + 1, by, w - 2, 2.5, c, x + b * 17, 1);
      rect(x + H, by + 2, w - 1, H, tone(p.oakLight, -0.12));
    }
    rect(x + H, y + H, w - 1, H, tone(p.oakLight, 0.4));
    rect(x + H, y + 8, w - 1, H, tone(p.oakLight, 0.25));
    rect(x, y + 8.5, w, 6.5, tone(p.oakDark, -0.12));
    rect(x + H, y + 8.5, w - 1, 6, p.bannerm);
    rect(x + H, y + 8.5, w - 1, H, tone(p.oakDark, -0.05));
    const dw = (w - 3) / 3;
    for (let i = 0; i < 3; i++) {
      const dx = snap(x + 1.5 + i * dw);
      const ddw = snap(x + 1.5 + (i + 1) * dw) - dx - H;
      panel(dx, y + 9.5, ddw, 4.5, tone(p.bannerm, 0.06), tone(p.bannerm, -0.3));
      const mx = snap(dx + ddw / 2);
      rect(mx - 2.5, y + 10.5, 2, 1.5, p.white);
      rect(mx - 2.5, y + 10.5, 2, H, tone(p.white, -0.1));
      rect(mx + 0.5, y + 11, 2.5, 1, tone(p.yellowDark, -0.25));
      rect(mx + 1, y + 11, 1.5, H, p.yellow);
    }
  }

  // ---- floor coverings ------------------------------------------------------------------------------

  /** An oval rug: a braided border, a woven field with a ring of stitches, a flower in the middle. */
  function roundRug(cx, cy, rx, ry, c, border) {
    const { rect, ell } = D();
    ell(cx, cy, rx + 1, ry + 1, tone(border, -0.18));
    ell(cx, cy, rx + 0.5, ry + 0.5, border);
    const steps = Math.round(Math.PI * (rx + ry) * 1.3);
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const bx = cx + Math.cos(a) * (rx - 0.25);
      const by = cy + Math.sin(a) * (ry - 0.25);
      rect(snap(bx - H / 2), snap(by - H / 2), H, H, tone(border, i % 2 ? 0.25 : -0.12));
    }
    ell(cx, cy, rx - 1.5, ry - 1.5, tone(border, -0.12));
    ell(cx, cy, rx - 2, ry - 2, c);
    ell(cx, cy, rx - 4, ry - 3, border);
    ell(cx, cy, rx - 4.5, ry - 3.5, tone(c, 0.12));
    ell(cx, cy, rx - 5, ry - 4, c);
    const ring = Math.round(Math.PI * (rx + ry) * 0.35);
    for (let i = 0; i < ring; i++) {
      const a = (i / ring) * Math.PI * 2;
      rect(snap(cx + Math.cos(a) * (rx - 7) - H / 2), snap(cy + Math.sin(a) * (ry - 5.5) - H / 2), H, H, tone(border, 0.12));
    }
    for (let yy = cy - ry + 2; yy < cy + ry - 2; yy += H) {
      const t = (yy + H / 2 - cy) / (ry - 2);
      const half = (rx - 2) * Math.sqrt(Math.max(0, 1 - t * t));
      for (let xx = snap(cx - half); xx < cx + half - H; xx += H) {
        const n = noise(Math.floor(xx * 2), Math.floor(yy * 2));
        if (n < 0.05) rect(xx, yy, H, H, tone(c, -0.06));
        else if (n > 0.97) rect(xx, yy, H, H, tone(c, 0.25));
      }
    }
    const fr = Math.min(rx * 0.22, ry * 0.4, 9);
    if (fr >= 3) {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        ell(cx + Math.cos(a) * fr * 0.55, cy + Math.sin(a) * fr * 0.3, fr * 0.32, fr * 0.2, tone(border, 0.08));
      }
      ell(cx, cy, fr * 0.24, fr * 0.16, tone(border, -0.12));
    } else {
      ell(cx, cy, 1.5, 1, tone(border, 0.05));
    }
  }

  /** A coir doormat: bristles in a border, a paw print in the middle. */
  function doormat(x, y, w, h, c, border) {
    const { rect, ell } = D();
    rect(x, y, w, h, tone(border, -0.2));
    rect(x + H, y + H, w - 1, h - 1, border);
    rect(x + H, y + H, w - 1, H, tone(border, 0.3));
    rect(x + 2, y + 2, w - 4, h - 4, c);
    for (let yy = y + H; yy < y + h - H; yy += H) {
      for (let xx = x + H; xx < x + w - H; xx += H) {
        const n = noise(Math.floor(xx * 2), Math.floor(yy * 2));
        const inner = xx >= x + 2 && xx < x + w - 2 && yy >= y + 2 && yy < y + h - 2;
        if (n < 0.22) rect(xx, yy, H, H, tone(inner ? c : border, -0.08));
        else if (n > 0.88) rect(xx, yy, H, H, tone(inner ? c : border, 0.16));
      }
    }
    const px = x + w / 2;
    const py = y + h / 2;
    const paw = tone(border, -0.05);
    ell(px, py + 0.9, 2, 1.3, paw);
    for (const [tx, ty] of [[-2.3, -1], [-0.8, -2.1], [0.8, -2.1], [2.3, -1]]) ell(px + tx, py + ty, 0.7, 0.7, paw);
  }

  // ---- things -----------------------------------------------------------------------------------------

  /** A coat stand: a turned pole with a finial and pegs, a round foot, a blue coat with collar and buttons, a striped red scarf. */
  function coatStand(x, y) {
    const { rect, ell, softShadow } = D();
    const p = P();
    const wood = p.oakDark;
    softShadow(x, y, 6.5, 2);
    ell(x, y - 0.6, 5.5, 1.6, tone(wood, -0.25));
    ell(x, y - 1, 5, 1.2, wood);
    rect(x - 3, y - 1.75, 6, H, tone(wood, 0.32));
    rect(x - 0.75, y - 32, 1.5, 31, wood);
    rect(x - 0.75, y - 32, H, 31, tone(wood, 0.35));
    rect(x + 0.25, y - 32, H, 31, tone(wood, -0.2));
    for (const ry of [y - 6, y - 17]) {
      rect(x - 1.25, ry, 2.5, 1, tone(wood, 0.08));
      rect(x - 1.25, ry, 2.5, H, tone(wood, 0.38));
    }
    ell(x, y - 33, 1.3, 1.1, wood);
    rect(x - 0.75, y - 33.75, H, H, tone(wood, 0.45));
    rect(x - 6, y - 31.5, 12, 1, wood);
    rect(x - 6, y - 31.5, 12, H, tone(wood, 0.3));
    rect(x - 6.5, y - 32.5, 1, 1.5, wood);
    rect(x + 5.5, y - 32.5, 1, 1.5, wood);
    // The scarf.
    const r = p.red;
    for (const [sx, top, len] of [[x - 6, y - 31, 12], [x - 4.25, y - 31, 13.5]]) {
      rect(sx, top, 1.75, len, tone(r, -0.32));
      rect(sx + H, top, 1.25, len - H, r);
      rect(sx + H, top, H, len - H, tone(r, 0.25));
      for (let sy = top + 3; sy < top + len - 2; sy += 3) rect(sx + H, sy, 1.25, 1, p.butter);
      for (let fx = sx; fx < sx + 1.75; fx += 0.5) rect(fx, top + len, H, 1, tone(r, -0.1));
    }
    // The coat.
    const b = p.blue;
    rect(x + 1, y - 30, 6, 12, tone(b, -0.35));
    rect(x + 1.5, y - 29.5, 5, 11, b);
    rect(x + 1.5, y - 29.5, H, 11, tone(b, 0.25));
    rect(x + 6, y - 29.5, H, 11, tone(b, -0.15));
    rect(x + 1.5, y - 29.5, 5, 1.5, tone(b, -0.18));
    rect(x + 2, y - 29.5, 1.5, 2.5, tone(b, 0.18));
    rect(x + 4.5, y - 29.5, 1.5, 2.5, tone(b, 0.1));
    rect(x + 3.75, y - 27, H, 8.5, tone(b, -0.22));
    for (const by of [y - 25.5, y - 22.5]) rect(x + 4.5, by, H, H, p.yellowDark);
    rect(x + 1.5, y - 22, 2, H, tone(b, -0.2));
    rect(x + 1.5, y - 19, 5, H, tone(b, -0.22));
  }

  /** A desk globe: a shaded sphere with continents and a glint, a brass meridian half-ring, a turned wooden stand. */
  function globe(x, y) {
    const { rect, ell, softShadow } = D();
    const p = P();
    softShadow(x, y, 6, 2);
    ell(x, y - 1, 5, 1.6, tone(p.bannerm, -0.32));
    ell(x, y - 1.4, 4.6, 1.2, p.bannerm);
    rect(x - 2.5, y - 2.25, 5, H, tone(p.bannerm, 0.35));
    rect(x - 0.75, y - 8, 1.5, 6.5, p.oakDark);
    rect(x - 0.75, y - 8, H, 6.5, tone(p.oakDark, 0.35));
    ell(x, y - 5, 1.2, 0.7, tone(p.oakDark, 0.15));
    const gy = y - 14;
    for (let a = Math.PI * 0.5; a <= Math.PI * 1.5; a += 0.06) {
      const mx = x + Math.cos(a) * 7.25;
      const my = gy - Math.sin(a) * 7.25;
      rect(snap(mx - 0.5), snap(my - 0.5), 1, 1, p.yellowDark);
    }
    for (let a = Math.PI * 0.55; a <= Math.PI * 1.05; a += 0.08) {
      rect(snap(x + Math.cos(a) * 7.5 - 0.25), snap(gy - Math.sin(a) * 7.5 - 0.25), H, H, p.yellow);
    }
    const blue = p.blue;
    ell(x, gy, 6.5, 6.5, tone(blue, -0.4));
    ell(x, gy, 6, 6, tone(blue, -0.14));
    ell(x - 0.7, gy - 0.7, 5.1, 5.1, blue);
    ell(x - 1.8, gy - 2, 2.8, 2.4, tone(blue, 0.16));
    const land = (lx, ly, rx, ry) => {
      const shade = (lx - x + ly - gy) / 8;
      ell(lx, ly, rx, ry, tone(p.green, shade < -0.3 ? 0.14 : shade > 0.3 ? -0.2 : 0));
    };
    land(x - 2.5, gy - 3, 2, 1.4);
    land(x - 3, gy - 1.2, 1.2, 1.4);
    land(x - 2.2, gy + 1.5, 1, 1.6);
    land(x + 1.5, gy - 2.2, 1.6, 1);
    land(x + 1.8, gy, 1.3, 1.6);
    land(x + 2.3, gy + 2.2, 0.8, 1);
    land(x + 3.8, gy - 2.6, 1.2, 0.8);
    ell(x - 2.6, gy - 3.3, 0.9, 0.6, 'rgba(255,255,255,0.7)');
    rect(x - H, gy - 7.25, 1, 1, p.yellowDark);
    rect(x - H, gy + 6.25, 1, 1.25, p.yellowDark);
  }

  /** The ideas board on its easel: an aluminium frame, a whiteboard with a lightbulb and notes in marker, a tray of pens, wooden legs. */
  function easel(x, y, w, h) {
    const { rect, ell, softShadow } = D();
    const p = P();
    softShadow(x + w / 2, y + h + 9, w / 2 + 1, 2);
    const wood = p.oakDark;
    rect(x + w / 2 - 0.75, y + h, 1.5, 7, tone(wood, -0.2));
    for (const [lx, dir] of [[x + 3.5, -1], [x + w - 5, 1]]) {
      for (let i = 0; i < 9; i += H) {
        const sx = snap(lx + dir * i * 0.16);
        rect(sx, y + h + i, 1.5, H, wood);
        rect(sx, y + h + i, H, H, tone(wood, 0.32));
      }
    }
    rect(x, y, w, h, tone(p.greyDark, -0.12));
    rect(x + H, y + H, w - 1, h - 1, p.grey);
    rect(x + H, y + H, w - 1, H, p.white);
    rect(x + H, y + 1, H, h - 1.5, tone(p.grey, 0.3));
    rect(x + 1.5, y + 1.5, w - 3, h - 4, p.white);
    rect(x + 1.5, y + 1.5, w - 3, H, tone(p.white, -0.12));
    for (let i = 0; i < 7; i++) rect(x + 14 + i * 0.5, y + 2 + i * 1.5, 2.5, H, 'rgba(189,207,222,0.25)');
    // A lightbulb, with rays.
    const bx = x + 7;
    const by = y + 7;
    ell(bx, by, 3.2, 3.2, p.yellowDark);
    ell(bx, by, 2.6, 2.6, p.yellow);
    ell(bx - 1, by - 1, 1, 0.8, tone(p.yellow, 0.55));
    rect(bx - 1, by + 3, 2, 1.5, p.greyDark);
    rect(bx - 1, by + 3.5, 2, H, p.greyMid);
    for (const [rx0, ry0, rx1, ry1] of [[-5, -1, -4, -1], [4, -1, 5, -1], [-3.5, -4.5, -3, -4], [3, -4, 3.5, -4.5], [0, -5.5, 0, -4.5]]) {
      seam(bx + rx0, by + ry0, bx + rx1, by + ry1, p.yellowDark);
    }
    scribble(x + 13, y + 4, 9, p.blueDark, 1);
    scribble(x + 13, y + 7, 7, p.pinkDark, 2);
    scribble(x + 13, y + 10, 9, p.mintDark, 3);
    seam(x + 3, y + 14, x + w - 4, y + 14, p.greyMid);
    // The pen tray.
    rect(x + 1, y + h - 2.5, w - 2, 1.5, tone(p.grey, -0.15));
    rect(x + 1, y + h - 2.5, w - 2, H, p.white);
    [p.redDark, p.blueDark, p.mintDark].forEach((pc, i) => rect(x + 4 + i * 3, y + h - 3, 2.5, 1, pc));
    rect(x + w - 8, y + h - 3.5, 4, 1.5, p.navy);
    rect(x + w - 8, y + h - 3.5, 4, H, tone(p.navy, 0.35));
  }

  /** A gold trophy: a bowl with a bright side and a darker one, curled handles, a stem with a knot, a wooden plinth with a plaque. */
  function trophy(x, y) {
    const { rect, ell } = D();
    const p = P();
    const wood = p.oakDark;
    rect(x - 4, y - 3, 8, 3, tone(wood, -0.3));
    rect(x - 3.5, y - 2.5, 7, 2.5, wood);
    rect(x - 3.5, y - 2.5, 7, H, tone(wood, 0.35));
    rect(x - 1.5, y - 1.75, 3, 1, p.yellowDark);
    rect(x - 1.5, y - 1.75, 3, H, p.yellow);
    ell(x, y - 3.2, 2.2, 0.7, p.yellowDark);
    rect(x - 0.75, y - 6, 1.5, 3, p.yellowDark);
    rect(x - 0.75, y - 6, H, 3, p.yellow);
    ell(x, y - 4.8, 1.1, 0.55, p.yellow);
    for (const s of [-1, 1]) {
      const hx = x + s * 4.5;
      rect(snap(hx - (s < 0 ? 1 : 0)), y - 11.5, 1, H, p.yellowDark);
      rect(snap(hx + (s < 0 ? -1.5 : 0.5)), y - 11, 1, 2.5, p.yellowDark);
      rect(snap(hx + (s < 0 ? -1 : 0)), y - 8.5, 1, H, p.yellowDark);
      rect(snap(hx + (s < 0 ? -1.5 : 0.5)), y - 11, H, 2.5, s < 0 ? p.yellow : tone(p.yellowDark, -0.15));
    }
    ell(x, y - 9, 4, 3.5, tone(p.yellowDark, -0.25));
    ell(x, y - 9, 3.5, 3, p.yellowDark);
    ell(x - 0.6, y - 9.4, 2.6, 2.4, p.yellow);
    ell(x - 1.5, y - 10, 0.9, 1.1, tone(p.yellow, 0.6));
    ell(x, y - 11.6, 3.2, 0.7, tone(p.yellowDark, -0.2));
    rect(x - 3, y - 12.5, 6, H, tone(p.yellow, 0.4));
    rect(x + 2, y - 10.5, H, H, p.white);
  }

  /** A cardboard parcel: a lit top, shaded sides, shiny tape, and a shipping label on a big one. Cardboard from the cork colour. */
  function parcel(x, y, w, h) {
    const { rect } = D();
    const p = P();
    const card = tone(p.cork, -0.04);
    const top = Math.max(2, Math.round(h * 0.7) / 2);
    rect(x, y, w, h, tone(card, -0.38));
    rect(x + H, y + H, w - 1, h - 1, card);
    rect(x + H, y + H, w - 1, top - H, tone(card, 0.16));
    rect(x + H, y + H, w - 1, H, tone(card, 0.34));
    rect(x + H, y + top, w - 1, H, tone(card, -0.16));
    rect(x + w - 1, y + top + H, H, h - top - 1, tone(card, -0.12));
    rect(x + H, y + h - 1, w - 1, H, tone(card, -0.18));
    const tx = x + Math.floor(w / 2) - 1;
    rect(tx, y + H, 2, h - 1, tone(card, 0.4));
    rect(tx, y + H, H, h - 1, tone(card, 0.6));
    rect(tx + 1.5, y + H, H, h - 1, tone(card, 0.26));
    if (w >= 10 && h >= 7) {
      const lx = x + 1.5;
      const ly = y + top + 1;
      const lw = Math.min(4, tx - lx - 0.5);
      rect(lx, ly, lw, 3, p.white);
      rect(lx + H, ly + 1, lw - 1, H, p.greyMid);
      for (let bx = lx + H; bx < lx + lw - H; bx += 1) rect(bx, ly + 2, H, H, p.ink);
    }
  }

  /** An envelope seen from the back: the flap's V with its shading, a heart seal at the point, a shadow under it. */
  function envelope(x, y, c = P().white) {
    const { rect, ell } = D();
    const p = P();
    rect(x + H, y + 6, 8, H, 'rgba(70,46,32,0.18)');
    rect(x, y, 8, 6, tone(c, -0.3));
    rect(x + H, y + H, 7, 5, c);
    rect(x + H, y + 3.5, 3.5, 2, tone(c, 0.06));
    rect(x + 4, y + 3.5, 3.5, 2, tone(c, -0.05));
    for (let r = 0; r < 3; r += H) rect(x + H + r, y + H + r, 7 - r * 2, H, tone(c, -0.06));
    for (let k = 0; k < 7; k++) {
      rect(snap(x + H + k * 0.5), snap(y + H + k * 0.5), H, H, tone(c, -0.24));
      rect(snap(x + 7 - k * 0.5), snap(y + H + k * 0.5), H, H, tone(c, -0.24));
    }
    ell(x + 4, y + 3.75, 0.9, 0.75, p.redDark);
    rect(x + 3.5, y + 3.25, H, H, p.red);
  }

  /** The water cooler: a big bottle of water with ridges, a glint and bubbles, a white body with taps over a drip tray. */
  function waterCooler(x, y) {
    const { rect, softShadow } = D();
    const p = P();
    const body = p.white;
    softShadow(x, y, 6, 2);
    rect(x - 4.5, y - 14, 9, 14, tone(p.greyMid, -0.1));
    rect(x - 5, y - 13.5, 10, 13, tone(p.greyMid, -0.1));
    rect(x - 4.5, y - 13.5, 9, 13, body);
    rect(x - 4.5, y - 13.5, H, 13, p.white);
    rect(x + 3.5, y - 13.5, 1, 13, tone(body, -0.1));
    rect(x - 4.5, y - 13.5, 9, 1, tone(body, -0.08));
    rect(x - 3.5, y - 11, 7, 5, tone(body, -0.22));
    rect(x - 3.5, y - 11, 7, H, tone(body, -0.4));
    for (const [tx, tc] of [[x - 2, p.blueDark], [x + 2, p.redDark]]) {
      rect(tx - 0.75, y - 10.5, 1.5, 1.5, tc);
      rect(tx - 0.75, y - 10.5, H, H, tone(tc, 0.45));
      rect(tx - H / 2, y - 9, H, 0.75, p.greyDark);
    }
    rect(x - 3.5, y - 6.5, 7, 1, p.greyMid);
    rect(x - 3.5, y - 6.5, 7, H, tone(p.greyMid, 0.4));
    for (let gx = x - 3; gx < x + 3.5; gx += 1) rect(gx, y - 6, H, H, p.greyDark);
    rect(x - 3.5, y - 5, 7, 3.5, tone(body, -0.05));
    rect(x - 3.5, y - 5, 7, H, p.white);
    rect(x - 3.5, y - 1.5, 7, H, tone(body, -0.18));
    // The bottle.
    const water = tone(p.sky, 0.25);
    rect(x - 2.5, y - 15, 5, 1.5, p.greyMid);
    rect(x - 2.5, y - 15, 5, H, tone(p.greyMid, 0.4));
    rect(x - 1.5, y - 16.5, 3, 1.5, tone(water, -0.2));
    rect(x - 4, y - 24.5, 8, 8.5, tone(p.sky, -0.3));
    rect(x - 4.5, y - 24, 9, 7.5, tone(p.sky, -0.3));
    rect(x - 4, y - 24, 8, 7.5, water);
    rect(x - 3.5, y - 25, 7, 1, tone(p.sky, -0.3));
    rect(x - 3.5, y - 24.5, 7, H, tone(water, 0.3));
    rect(x - 4, y - 24, 8, 1.5, tone(water, 0.22));
    for (const ry of [y - 21, y - 18.5]) {
      rect(x - 4, ry, 8, H, tone(water, -0.12));
      rect(x - 4, ry + H, 8, H, tone(water, 0.2));
    }
    rect(x + 2.5, y - 23.5, 1, 6.5, tone(water, -0.1));
    rect(x - 3, y - 23.5, H, 6, p.white);
    rect(x - 2.5, y - 22.5, H, 3, tone(water, 0.5));
    for (const [bx, by] of [[1, -19.5], [0, -17.5], [1.5, -22.5]]) rect(x + bx, y + by, H, H, p.white);
  }

  /** The in-tray on your desk: a wooden tray with a little label, and up to three papers stacked in it. */
  function inTray(x, y, n) {
    const { rect } = D();
    const p = P();
    rect(x, y, 16, 6, tone(p.oakDark, -0.12));
    rect(x + H, y + H, 15, 5, p.oakLight);
    rect(x + H, y + H, 15, H, tone(p.oakLight, 0.4));
    rect(x + 1, y + 1, 14, 2, tone(p.bannerm, -0.3));
    for (let i = 0; i < n; i++) {
      const px = x + 2 + i;
      const py = y - 3 - i * 2;
      rect(px, py, 12, 5, tone(p.greyDark, 0.15));
      rect(px + H, py + H, 11, 4, p.white);
      rect(px + H, py + H, 11, H, tone(p.white, -0.06));
      scribble(px + 2, py + 2, 7, p.greyMid, i * 5 + 1);
      if (i === n - 1) rect(px + 9, py - H, 1.5, 2, p.pinkMid);
    }
    rect(x + H, y + 3, 15, 2.5, p.oakLight);
    rect(x + H, y + 3, 15, H, tone(p.oakLight, 0.42));
    grain(x + 1, y + 3.5, 14, 2, p.oakLight, x, 1);
    rect(x + 6, y + 3.75, 4, 1.25, p.butter);
    rect(x + 6.5, y + 4.25, 3, H, p.greyDark);
    rect(x + H, y + 5.5, 15, H, tone(p.oakLight, -0.22));
  }

  /** A white vase with a pink peony and two leaves, its foot at y. */
  function vase(cx, y) {
    const { rect, ell } = D();
    const p = P();
    ell(cx + 0.5, y + 0.3, 2.8, 0.7, 'rgba(70,46,32,0.2)');
    rect(cx - 2, y - 6, 4, 6, tone(p.white, -0.25));
    rect(cx - 1.5, y - 5.5, 3, 5.5, p.white);
    rect(cx + 0.5, y - 5.5, 1, 5.5, tone(p.white, -0.1));
    rect(cx - 1.5, y - 3.5, 3, 1, p.peach);
    rect(cx - 1.5, y - 3.5, 3, H, tone(p.peach, 0.3));
    rect(cx - 2.5, y - 6, 5, 1, tone(p.white, -0.18));
    rect(cx - 2.5, y - 6, 5, H, p.white);
    ell(cx - 2.5, y - 7, 1.4, 0.6, p.green);
    ell(cx + 2.6, y - 6.8, 1.3, 0.6, p.greenDark);
    ell(cx, y - 8, 2.6, 2.1, tone(p.pinkMid, -0.28));
    ell(cx, y - 8, 2.2, 1.7, p.pinkMid);
    ell(cx - 0.6, y - 8.6, 1.3, 1, tone(p.pinkMid, 0.3));
    ell(cx + 0.4, y - 7.8, 0.7, 0.5, tone(p.pinkMid, -0.15));
  }

  /** Books standing in a row with their feet at y: a lit spine edge and a title band each. colours: [colour, height] pairs. */
  function standingBooks(x, y, books) {
    const { rect } = D();
    let bx = x;
    for (const [c, bh] of books) {
      rect(bx, y - bh, 3, bh, tone(c, -0.3));
      rect(bx + H, y - bh + H, 2, bh - H, c);
      rect(bx + H, y - bh + H, H, bh - H, tone(c, 0.3));
      rect(bx + H, y - bh + 1.5, 2, H, tone(c, 0.45));
      rect(bx + H, y - 2, 2, H, tone(c, -0.2));
      bx += 3;
    }
  }

  /** A gavel's round sound block with the gavel lying across it (on the council table). */
  function soundBlock(x, y) {
    const { rect, ell } = D();
    const p = P();
    const wood = p.oakDark;
    ell(x + 4.5, y + 3, 4.8, 1.4, 'rgba(70,46,32,0.22)');
    ell(x + 4.5, y + 2, 4.5, 1.8, tone(wood, -0.35));
    ell(x + 4.5, y + 1.6, 4.2, 1.4, tone(wood, -0.15));
    ell(x + 4.5, y + 1.1, 4.2, 1.3, wood);
    ell(x + 3.5, y + 0.8, 2, 0.5, tone(wood, 0.25));
    rect(x + 2, y + 0.5, 6, H, tone(p.bannerm, 0.1));
    rect(x + 2, y + 1, 6, H, tone(p.bannerm, -0.25));
    rect(x + 6.5, y - 1, 2.5, 3, tone(p.bannerm, -0.35));
    rect(x + 7, y - 0.5, 1.5, 2, p.bannerm);
    rect(x + 7, y - 0.5, 1.5, H, tone(p.bannerm, 0.4));
  }

  /** A glass of water: a rim, the water inside, a glint down its side, its shadow. */
  function glass(x, y) {
    const { rect } = D();
    const p = P();
    const water = tone(p.sky, 0.25);
    rect(x + 1, y + 4, 3, H, 'rgba(70,46,32,0.2)');
    rect(x, y, 3, 4, tone(p.sky, -0.25));
    rect(x + H, y + H, 2, 3, tone(water, 0.3));
    rect(x + H, y + 1.5, 2, 2, water);
    rect(x + H, y + 1.5, 2, H, tone(water, -0.12));
    rect(x + H, y + H, H, 3, p.white);
  }

  /** A cup of coffee on a saucer, seen from above. */
  function cup(cx, cy, c) {
    const { rect, ell } = D();
    const p = P();
    ell(cx + 0.3, cy + 0.7, 2.4, 1.2, tone(p.white, -0.3));
    ell(cx + 0.3, cy + 0.5, 2.2, 1, p.white);
    ell(cx, cy, 1.7, 1.3, tone(c, -0.35));
    ell(cx, cy, 1.4, 1, c);
    ell(cx, cy - 0.1, 0.9, 0.6, tone(p.oakDark, -0.35));
    rect(cx - 0.5, cy - 0.5, H, H, tone(p.oakDark, 0.1));
    rect(cx + 1.5, cy - H, 1, 1, tone(c, -0.1));
    rect(cx - 1.25, cy - 1, H, H, tone(c, 0.4));
  }

  /** A closed folder on the meeting table: a stitched border, a label window, an elastic band, a pen beside it. */
  function folder(x, y, w, h, c) {
    const { rect } = D();
    const p = P();
    rect(x + 1, y + 1, w, h, 'rgba(70,46,32,0.16)');
    rect(x, y, w, h, tone(c, -0.35));
    rect(x + H, y + H, w - 1, h - 1, c);
    rect(x + H, y + H, w - 1, H, tone(c, 0.35));
    rect(x + H, y + 1, H, h - 1.5, tone(c, 0.2));
    for (let sx = x + 1.5; sx < x + w - 1.5; sx += 1) {
      rect(sx, y + 1.25, H, H, tone(c, 0.3));
      rect(sx, y + h - 1.75, H, H, tone(c, 0.3));
    }
    rect(x + 3, y + 3, 6, 3, p.butter);
    rect(x + 3, y + 3, 6, H, tone(p.butter, 0.4));
    scribble(x + 4, y + 4.5, 4, p.greyDark, 3);
    rect(x + w - 4, y + H, 1, h - 1, tone(c, -0.5));
    rect(x + w - 4, y + H, H, h - 1, tone(c, -0.25));
    for (let i = 0; i < 6; i++) rect(x + w - 2.5 + i * 0.5, y + 2 + i, 1, H, i < 1 ? p.redDark : p.navy);
  }

  T.fine = {
    woodFloor,
    tiles,
    carpet,
    wallFace,
    windowDressing,
    corkboard,
    bookshelf,
    rug,
    desk,
    mug,
    papers,
    monitorBack,
    nameplate,
    chairBack,
    emptyChair,
    plantPot,
    floorLamp,
    vWall,
    doorway,
    frontWall,
    picture,
    clockFace,
    clock,
    banner,
    pigeonholes,
    upperCabinets,
    chalkboard,
    bigScreen,
    counter,
    coffeeMachineBody,
    coffeeMachine,
    kettle,
    sink,
    fruitBowl,
    fridge,
    filingCabinet,
    cabinet,
    printer,
    face,
    postBox,
    chairFromBehind,
    armchair,
    armchairFront,
    sofaBack,
    sofaFront,
    stool,
    beanBag,
    ovalTable,
    coffeeTable,
    sortingTable,
    roundRug,
    doormat,
    coatStand,
    globe,
    easel,
    trophy,
    parcel,
    envelope,
    waterCooler,
    inTray,
    vase,
    standingBooks,
    soundBlock,
    glass,
    cup,
    folder,
  };
})(typeof window !== 'undefined' ? window : globalThis);
