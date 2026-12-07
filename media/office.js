// @ts-check
// Teddy Office webview app: draws the pixel office every frame, runs the bears' little lives (life.js), and
// handles the bars, overlays, side panel, bear maker, picking bears up, build mode and sounds.
// CSP-safe: no inline handlers; all text is set with textContent; dynamic styles go through the CSSOM.
'use strict';

(function () {
  const vscode = acquireVsCodeApi();
  const T = window.Teddy;
  const art = T.art;
  const world = T.world;
  const P = art.P;
  const D = art.draw;

  const STATUS_LABEL = { idle: 'Idle', thinking: 'Thinking', working: 'Working', waiting: 'Needs you', error: 'Something went wrong', sleeping: 'Dozing' };
  const DEFAULT_TEXT = { idle: 'Pottering about.', thinking: 'Hmm…', working: 'Busy, busy…', waiting: 'Could you take a look?', error: 'Oh dear.', sleeping: 'Zzz…' };
  const TASK_LABEL = {
    proposed: 'Waiting for your OK',
    queued: 'Queued',
    in_progress: 'In progress',
    done: 'Done',
    failed: 'Failed',
    stopped: 'Stopped',
    interrupted: 'Interrupted',
    waiting: 'Waiting',
  };
  const SOURCE_LABEL = { email: 'from email', datadesk: 'Data Desk', bear: 'from a bear', you: 'your task', carryover: 'carried over' };
  const KIND_LABEL = { handoff: 'Handoff', post: 'Note', done: 'Done', system: 'Office' };
  const FURS = ['#B98657', '#EDCFA6', '#8C5E3C', '#E6A65E', '#C2B6A9', '#A88B73', '#D9B28B', '#9C7556', '#C9A27E', '#B07B4F', '#F2E3CF', '#7A5A44'];
  const ACCESSORY_LABEL = {
    none: 'None', glasses: 'Glasses', roundGlasses: 'Round glasses', bow: 'Bow', bowtie: 'Bow tie', headset: 'Headset', headphones: 'Headphones',
    scarf: 'Scarf', mortarboard: 'Mortarboard', wig: "Judge's wig", monocle: 'Monocle', quill: 'Quill', clipboard: 'Clipboard', chess: 'Chess piece',
  };

  /** @param {string} id */
  function byId(id) {
    const found = document.getElementById(id);
    if (!found) throw new Error(`Missing element #${id}`);
    return found;
  }

  const els = {
    stage: byId('stage'),
    canvas: /** @type {HTMLCanvasElement} */ (byId('world')),
    tooltip: byId('tooltip'),
    clockText: byId('clock-text'),
    officeState: byId('office-state'),
    usage: byId('usage'),
    usageText: byId('usage-text'),
    usageFill: byId('usage-fill'),
    buildBtn: byId('build-btn'),
    demoBtn: byId('demo-btn'),
    soundBtn: byId('sound-btn'),
    stopAllBtn: /** @type {HTMLButtonElement} */ (byId('stop-all-btn')),
    banner: byId('banner'),
    bannerText: byId('banner-text'),
    bannerResume: byId('banner-resume'),
    catalogue: byId('catalogue'),
    catalogueItems: byId('catalogue-items'),
    bin: byId('bin'),
    boardPill: byId('board-pill'),
    workPill: byId('work-pill'),
    intrayPill: byId('intray-pill'),
    hint: byId('hint'),
    boardOverlay: byId('board-overlay'),
    boardList: byId('board-list'),
    boardEmpty: byId('board-empty'),
    workOverlay: byId('work-overlay'),
    workBody: byId('work-body'),
    workUsage: byId('work-usage'),
    trayOverlay: byId('intray-overlay'),
    ddOverlay: byId('datadesk-overlay'),
    ddList: byId('dd-list'),
    ddEmpty: byId('dd-empty'),
    ddStatus: byId('dd-status'),
    trayList: byId('tray-list'),
    trayEmpty: byId('tray-empty'),
    drawer: byId('drawer'),
    drawerAvatar: /** @type {HTMLCanvasElement} */ (byId('drawer-avatar')),
    drawerName: byId('drawer-name'),
    drawerRole: byId('drawer-role'),
    drawerStatus: byId('drawer-status'),
    drawerMood: byId('drawer-mood'),
    drawerStatusText: byId('drawer-status-text'),
    drawerStop: byId('drawer-stop'),
    drawerContinue: byId('drawer-continue'),
    drawerClear: byId('drawer-clear'),
    drawerModel: byId('drawer-model'),
    drawerTokens: byId('drawer-tokens'),
    drawerShift: byId('drawer-shift'),
    drawerCurrentTitle: byId('drawer-current-title'),
    drawerCurrent: byId('drawer-current'),
    drawerQueued: byId('drawer-queued'),
    drawerRecent: byId('drawer-recent'),
    drawerLog: byId('drawer-log'),
    drawerNotes: byId('drawer-notes'),
    drawerNotesSize: byId('drawer-notes-size'),
    furSwatches: byId('fur-swatches'),
    accessoryPicker: byId('accessory-picker'),
    taskLabel: byId('task-label'),
    replyBar: byId('reply-to'),
    replyText: byId('reply-to-text'),
    taskInput: /** @type {HTMLTextAreaElement} */ (byId('task-input')),
    sendBtn: /** @type {HTMLButtonElement} */ (byId('send-btn')),
    askBtn: /** @type {HTMLButtonElement} */ (byId('ask-btn')),
    sendHint: byId('send-hint'),
  };

  // ---- state ------------------------------------------------------------------------------------

  const saved = /** @type {any} */ (vscode.getState()) || {};
  /** @type {string | null} */
  let selected = typeof saved.selected === 'string' ? saved.selected : null;
  /** @type {Record<string, string>} */
  const drafts = saved.drafts && typeof saved.drafts === 'object' ? saved.drafts : {};
  /** @type {any[]} */
  let bears = [];
  /** @type {any[]} */
  let board = [];
  /** @type {any[]} */
  let inTray = [];
  /** Pito's post box. */
  let mail = { enabled: false, checking: false, lastCheckedAt: null, lastError: null, today: 0, tidy: false };
  /** The meeting-room screen. */
  let dataDesk = { enabled: false, mode: '', checking: false, checkedAt: null, lastError: null, tickets: [] };
  /** The Work board, sent while it's open. @type {any} */
  let work = null;
  let activityShown = 80;
  let office = { paused: false, demo: false, hasWorkspace: true, notice: null, hours: { days: [1, 2, 3, 4, 5], start: 540, end: 1020 }, sound: false, palette: saved.palette === 'pastel' ? 'pastel' : 'rich', cinematic: true };
  let usage = { used: 0, budget: 1, date: '' };
  /** @type {any[]} */
  let layout = world.defaultLayout();
  let buildMode = false;
  let layoutDirty = false;
  /** @type {Record<string, string>} */
  let detailKeys = {};
  /** Set while the panel's text box replies about a task instead of sending a new one. @type {{ bearId: string, taskId: string, title: string, status: string } | null} */
  let replyTo = null;

  const sim = new T.life.Office({
    onSound: (name) => sound(name),
    onLayoutChanged: (items) => {
      layout = items;
      saveLayout();
    },
  });
  // Needs (energy, social, fun) saved last time; applied once the bears arrive with the first snapshot.
  let pendingRestore = saved.sim || null;

  function persist() {
    vscode.setState({ selected, drafts, sim: sim.serialize(), hd: hd.enabled, palette: office.palette });
  }
  setInterval(persist, 10000);

  // ---- small helpers -------------------------------------------------------------------------------

  /**
   * @param {string} tag
   * @param {string} [className]
   * @param {string} [text]
   */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /** @param {number} n */
  function fmt(n) {
    if (n < 1000) return String(Math.round(n));
    if (n < 100000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    if (n < 1000000) return Math.round(n / 1000) + 'k';
    return (n / 1000000).toFixed(2).replace(/\.?0+$/, '') + 'M';
  }

  /** @param {string} iso */
  function timeOf(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const sameDay = d.toDateString() === new Date().toDateString();
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return sameDay ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
  }

  /** @param {number} minutes */
  function hhmm(minutes) {
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  }

  function hoursText() {
    const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const days = office.hours.days;
    const span = days.length === 5 && days.join() === '1,2,3,4,5' ? 'Mon–Fri' : days.map((d) => names[d]).join(', ');
    return `${span}, ${hhmm(office.hours.start)}–${hhmm(office.hours.end)}`;
  }

  /**
   * @param {string} label
   * @param {string} action
   * @param {string} taskId
   * @param {string} [variant]
   */
  function actionButton(label, action, taskId, variant) {
    const button = el('button', `btn small ${variant || 'secondary'}`, label);
    button.dataset.action = action;
    button.dataset.task = taskId;
    return button;
  }

  // ---- sound (synthesised; off unless you turn it on) -----------------------------------------------------

  /** @type {AudioContext | null} */
  let audio = null;
  /**
   * @param {number} freq
   * @param {number} start
   * @param {number} dur
   * @param {OscillatorType} type
   * @param {number} vol
   */
  function tone(freq, start, dur, type, vol) {
    if (!audio) return;
    const t0 = audio.currentTime + start;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(audio.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }
  /** @param {string} name */
  function sound(name) {
    if (!office.sound || !audio) return;
    if (name === 'pop') {
      tone(520, 0, 0.08, 'sine', 0.05);
      tone(780, 0.05, 0.08, 'sine', 0.04);
    } else if (name === 'chime') {
      tone(1047, 0, 0.25, 'triangle', 0.05);
      tone(1319, 0.12, 0.25, 'triangle', 0.05);
      tone(1568, 0.24, 0.4, 'triangle', 0.05);
    } else if (name === 'kettle') {
      tone(1180, 0, 0.9, 'sine', 0.012);
      tone(1240, 0.3, 0.7, 'sine', 0.01);
    } else if (name === 'type') {
      tone(1800 + Math.random() * 600, 0, 0.025, 'square', 0.006);
    }
  }

  // ---- canvas and drawing ----------------------------------------------------------------------------

  const ctx = /** @type {CanvasRenderingContext2D} */ (els.canvas.getContext('2d'));
  const worldCanvas = document.createElement('canvas');
  const wctx = /** @type {CanvasRenderingContext2D} */ (worldCanvas.getContext('2d'));
  const staticCanvas = document.createElement('canvas');
  const sctx = /** @type {CanvasRenderingContext2D} */ (staticCanvas.getContext('2d'));
  const darkCanvas = document.createElement('canvas');
  const dctx = /** @type {CanvasRenderingContext2D} */ (darkCanvas.getContext('2d'));
  /** The HD-2D look (hd.js): light for the time of day, bloom, focus, the diorama. Off draws the plain pixel office. */
  const hd = T.hd.create({ world, art });
  hd.setEnabled(saved.hd !== false);
  art.setDetail(hd.enabled);
  let staticKey = '';

  /**
   * The office's canvases at the drawing density: 2 fine pixels per office pixel with the HD-2D look (1280×768, the
   * bears and rooms with twice the detail), 1 without it (today's 640×384). Everything is drawn in office pixels.
   * @param {number} k
   */
  function setDensity(k) {
    art.setDensity(k);
    for (const [c, g] of /** @type {[HTMLCanvasElement, CanvasRenderingContext2D][]} */ ([[worldCanvas, wctx], [staticCanvas, sctx], [darkCanvas, dctx]])) {
      c.width = world.W * k;
      c.height = world.H * k;
      g.setTransform(k, 0, 0, k, 0, 0);
      g.imageSmoothingEnabled = false;
    }
    staticKey = '';
  }
  setDensity(hd.enabled ? 2 : 1);

  /** The HD look's colours (the teddyOffice.palette setting); with HD off the office is the original pastels. */
  function applyPalette() {
    const want = hd.enabled ? office.palette : 'pastel';
    if (art.palette === want) return;
    art.setPalette(want);
    staticKey = '';
    // Redraws the light map and the diorama's base too.
    hd.setEnabled(hd.enabled);
  }
  applyPalette();

  /** A position on the drawing grid (half office pixels with the HD-2D look), so bears glide smoothly. @param {number} v */
  const snap = (v) => Math.round(v * art.density) / art.density;
  /** Where the office is drawn on the canvas now: base (the whole office, fitted) with the camera's zoom applied. */
  const view = { s: 1, ox: 0, oy: 0, dpr: 1 };
  /** The whole office, fitted to the canvas (the camera's zoom 1). */
  const base = { s: 1, ox: 0, oy: 0 };
  let stageBg = '#FFF8EC';

  function readStageBg() {
    stageBg = getComputedStyle(document.body).getPropertyValue('--stage-bg').trim() || '#FFF8EC';
  }
  readStageBg();
  // VS Code swaps the body's theme class when you change theme.
  new MutationObserver(readStageBg).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  // ---- the camera: zoom in on a room or a bear and back out (HD-2D's dynamic camera) ---------------------

  /**
   * z: zoom over the whole office (1 to ZOOM_MAX); fx, fy: the office point in the middle of the canvas; tz, tx, ty:
   * where the camera is gliding to. follow: a bear it keeps in the middle. cine: a short cinematic move (a bear
   * bringing work to your in-tray). pan: dragging the floor while zoomed in. room: the room it zoomed to.
   */
  const cam = {
    z: 1,
    fx: 0,
    fy: 0,
    tz: 1,
    tx: 0,
    ty: 0,
    /** @type {string | null} */ follow: null,
    /** @type {any} */ cine: null,
    /** @type {any} */ pan: null,
    /** @type {string | null} */ room: null,
  };
  const ZOOM_MAX = 3;
  const camBtn = document.getElementById('cam-btn');

  /** The office point in the middle of the canvas at zoom 1. */
  function camHome() {
    return { x: (els.canvas.width / 2 - base.ox) / base.s, y: (els.canvas.height / 2 - base.oy) / base.s };
  }

  /**
   * Keeps the camera over the office: at zoom 1 exactly the whole office; zoomed in, no further out than the office's
   * edges (a little margin).
   * @param {number} z @param {number} x @param {number} y
   */
  function camClamp(z, x, y) {
    const h = camHome();
    if (z <= 1.0001) return { x: h.x, y: h.y };
    const s = base.s * z;
    const halfW = els.canvas.width / 2 / s;
    const halfH = els.canvas.height / 2 / s;
    const loX = Math.min(h.x, halfW - 6);
    const hiX = Math.max(h.x, world.W - halfW + 6);
    const loY = Math.min(h.y, halfH - 6);
    const hiY = Math.max(h.y, world.H + 8 - halfH);
    return { x: Math.max(loX, Math.min(hiX, x)), y: Math.max(loY, Math.min(hiY, y)) };
  }

  /** view from base and the camera. At zoom 1 it is base exactly. */
  function applyCamera() {
    const p = camClamp(cam.z, cam.fx, cam.fy);
    cam.fx = p.x;
    cam.fy = p.y;
    view.s = base.s * cam.z;
    view.ox = cam.z <= 1.0001 ? base.ox : Math.round(els.canvas.width / 2 - p.x * view.s);
    view.oy = cam.z <= 1.0001 ? base.oy : Math.round(els.canvas.height / 2 - p.y * view.s);
    const zoomed = cam.tz > 1.0001 || cam.z > 1.0001;
    if (camBtn && camBtn.hidden === zoomed) camBtn.hidden = !zoomed;
  }

  /** Glides to zoom z over office point (x, y). @param {number} z @param {number} x @param {number} y */
  function camGlide(z, x, y) {
    cam.tz = Math.max(1, Math.min(ZOOM_MAX, z));
    const p = camClamp(cam.tz, x, y);
    cam.tx = p.x;
    cam.ty = p.y;
  }

  /** Back to the whole office. */
  function camHomeGlide() {
    cam.follow = null;
    cam.cine = null;
    cam.room = null;
    const h = camHome();
    camGlide(1, h.x, h.y);
  }

  /** @param {any} room */
  function camToRoom(room) {
    const z = Math.min(els.canvas.width / ((room.w + 26) * base.s), els.canvas.height / ((room.h + 34) * base.s));
    cam.follow = null;
    cam.cine = null;
    cam.room = room.id;
    camGlide(Math.max(1.4, z), room.x + room.w / 2, room.y + room.h / 2 - 4);
  }

  /** @param {string} id @param {number} [z] */
  function camToBear(id, z = 2.4) {
    const b = sim.bears.get(id);
    if (!b) return;
    cam.follow = id;
    cam.room = null;
    camGlide(Math.max(cam.tz, z), b.x, b.y - 16);
  }

  /** Zooms in or out about the middle of the canvas (or the bear it follows). @param {number} factor */
  function camZoomBy(factor) {
    const z = Math.max(1, Math.min(ZOOM_MAX, cam.tz * factor));
    if (z <= 1.0001) camHomeGlide();
    else camGlide(z, cam.tx, cam.ty);
  }

  /** The camera is moving (or following a bear), so the office is drawn every frame. */
  function camMoving() {
    return cam.follow !== null || !!cam.pan || Math.abs(cam.tz - cam.z) > 0.0005 || Math.abs(cam.tx - cam.fx) > 0.02 || Math.abs(cam.ty - cam.fy) > 0.02;
  }

  let camSelected = /** @type {string | null} */ (null);

  /** Each frame: follow a bear, time a cinematic move, ease towards the target. @param {number} dt */
  function updateCamera(dt) {
    // Clicking a bear while zoomed in follows it; closing its panel stops following.
    if (selected !== camSelected) {
      camSelected = selected;
      if (!cam.cine) {
        if (selected && cam.tz > 1.02) camToBear(selected, cam.tz);
        else if (!selected && cam.follow) cam.follow = null;
      }
    }
    if (cam.cine) {
      const b = sim.bears.get(cam.cine.id);
      const nowMs = performance.now();
      // It ends when the bear has delivered (its walk over), and in any case after a while.
      if (b && b.planKind === 'event') cam.cine.doneAt = 0;
      else if (!cam.cine.doneAt) cam.cine.doneAt = nowMs;
      const delivered = cam.cine.doneAt && nowMs - cam.cine.doneAt > 1200 && nowMs > cam.cine.minUntil;
      if (!b || !b.present || delivered || nowMs > cam.cine.until) camHomeGlide();
    }
    if (cam.follow) {
      const b = sim.bears.get(cam.follow);
      if (b && b.present) {
        const p = camClamp(cam.tz, b.x, b.y - 16);
        cam.tx = p.x;
        cam.ty = p.y;
      } else cam.follow = null;
    }
    const k = hd.reducedMotion ? 1 : 1 - Math.exp(-dt * 4.5);
    cam.z += (cam.tz - cam.z) * k;
    cam.fx += (cam.tx - cam.fx) * k;
    cam.fy += (cam.ty - cam.fy) * k;
    if (Math.abs(cam.tz - cam.z) < 0.0005) cam.z = cam.tz;
    if (Math.abs(cam.tx - cam.fx) < 0.02) cam.fx = cam.tx;
    if (Math.abs(cam.ty - cam.fy) < 0.02) cam.fy = cam.ty;
    applyCamera();
  }

  /** When you last used the office (pointer, wheel or keys): cinematic moves wait until you've been away a while. */
  let lastInputAt = -Infinity;
  let lastCineAt = -Infinity;
  const CINE_GAP_MS = 60000;
  const CINE_IDLE_MS = 8000;
  function noteInput() {
    lastInputAt = performance.now();
    if (cam.cine) camHomeGlide();
  }

  /**
   * A short cinematic move: the camera glides in to follow a bear bringing finished work (or the council's verdict)
   * to your in-tray, holds while it delivers, then glides back out. Only when you're not using the office, at most
   * once a minute, and never with reduced motion or the setting off.
   * @param {string} bearId
   */
  function cinematic(bearId) {
    const nowMs = performance.now();
    if (!office.cinematic || !hd.enabled || hd.reducedMotion || document.visibilityState !== 'visible') return;
    if (buildMode || pointer || dragFurniture || cam.pan || selected || anyOverlayOpen()) return;
    if (cam.tz > 1.0001 || cam.z > 1.0001 || cam.cine) return;
    if (nowMs - lastInputAt < CINE_IDLE_MS || nowMs - lastCineAt < CINE_GAP_MS) return;
    const b = sim.bears.get(bearId);
    if (!b || !b.present || b.lifted) return;
    lastCineAt = nowMs;
    camToBear(bearId, 2.2);
    cam.cine = { id: bearId, until: nowMs + 16000, minUntil: nowMs + 4000, doneAt: 0 };
  }

  /** The canvas fills the stage, less the build catalogue and (on wide screens) the open side panel. */
  function resize() {
    const dpr = window.devicePixelRatio || 1;
    let free = els.stage.clientWidth;
    if (!els.catalogue.hidden) free -= els.catalogue.offsetWidth;
    if (!els.drawer.hidden && window.innerWidth >= 900) free -= els.drawer.offsetWidth;
    const w = Math.max(200, free);
    const h = Math.max(150, els.stage.clientHeight);
    els.canvas.width = Math.round(w * dpr);
    els.canvas.height = Math.round(h * dpr);
    els.canvas.style.width = `${w}px`;
    els.canvas.style.height = `${h}px`;
    const s = Math.min(els.canvas.width / world.W, els.canvas.height / world.H);
    base.s = s;
    base.ox = Math.round((els.canvas.width - world.W * s) / 2);
    base.oy = Math.round((els.canvas.height - world.H * s) / 2);
    hd.fitView(base, els.canvas.width, els.canvas.height);
    view.dpr = dpr;
    // A new size moves the whole office's middle: keep the camera's targets over the office.
    if (cam.tz <= 1.0001) {
      const h0 = camHome();
      cam.tx = h0.x;
      cam.ty = h0.y;
    }
    applyCamera();
  }
  new ResizeObserver(resize).observe(els.stage);
  window.addEventListener('resize', resize);
  resize();

  const hdBtn = document.getElementById('hd-btn');
  /** The HD button: redraws the static layer, refits the office round its base and remembers the choice. @param {boolean} on */
  function setHd(on) {
    hd.setEnabled(on);
    art.setDetail(on);
    setDensity(on ? 2 : 1);
    applyPalette();
    staticKey = '';
    resize();
    if (hdBtn) hdBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    persist();
  }
  if (hdBtn) {
    hdBtn.setAttribute('aria-pressed', hd.enabled ? 'true' : 'false');
    hdBtn.addEventListener('click', () => setHd(!hd.enabled));
  }

  function skyIsNight(now) {
    const h = now.getHours();
    return h < 7 || h >= 19;
  }

  function renderStatic(now) {
    const notes = Math.min(9, board.length);
    const sky = hd.enabled ? hd.skyAt(now) : null;
    const key = `${sky ? sky.key : skyIsNight(now)}|${notes}|${JSON.stringify(layout.filter((i) => world.TYPES[i.type] && world.TYPES[i.type].flat))}`;
    if (key === staticKey) return;
    staticKey = key;
    sctx.clearRect(0, 0, world.W, world.H);
    art.drawStatic(sctx, { night: skyIsNight(now), notes, sky });
    const previous = art.useContext(sctx);
    for (const item of layout) {
      const type = world.TYPES[item.type];
      if (type && type.flat) for (const part of type.parts(item, {})) part.draw(item.x, item.y);
    }
    art.useContext(previous);
  }

  /** @param {any} item @param {any} part */
  function drawPart(item, part) {
    art.blit(wctx, art.sprite(`${item.type}|${part.key}`, part.draw), item.x, item.y);
  }

  /** @param {any} d */
  function drawBear(d) {
    // The HD bears have side views and four walking frames; the plain look draws the original two, front or back.
    const pose = art.density === 2 ? d.pose : d.plainPose || d.pose;
    art.blit(wctx, art.bearSprite(d.look, pose, d.eyes, d.held, d.facing, d.breath), snap(d.x), snap(d.y));
  }

  /** HD: a soft shadow under a bear on its feet. @param {any} d */
  function drawContactShadow(d) {
    art.blit(wctx, art.sprite('contactShadow', (x, y) => D.softShadow(x, y, 6.5, 2.2, 0.95)), snap(d.x), snap(d.y) + 1);
  }

  /** @param {any} d @param {number} t */
  function drawPaws(d, t) {
    const frame = Math.floor(t / 0.12) % 2;
    if (art.density === 2 && T.bearArt) {
      art.blit(wctx, art.nativeSprite(`paws|${d.look.fur}|${frame}`, (g, ax, ay) => T.bearArt.paws(g, ax, ay, d.look, frame)), snap(d.x), snap(d.y));
      return;
    }
    const sp = art.sprite(`paws|${d.look.fur}|${frame}`, (x, y) => {
      D.oell(x - 5, y - 4 - frame, 2, 1.5, d.look.fur);
      D.oell(x + 5, y - 5 + frame, 2, 1.5, d.look.fur);
    });
    art.blit(wctx, sp, Math.round(d.x), Math.round(d.y));
  }

  /** @param {any} d */
  function drawBook(d) {
    if (art.density === 2 && T.bearArt) {
      art.blit(wctx, art.nativeSprite(`book|${d.look.fur}`, (g, ax, ay) => T.bearArt.book(g, ax, ay, d.look)), snap(d.x), snap(d.y));
      return;
    }
    const sp = art.sprite(`book|${d.look.fur}`, (x, y) => {
      D.rbox(x - 5, y - 7, 10, 6, P.red, P.redDark);
      D.rect(x - 1, y - 7, 1, 6, P.redDark);
      D.rect(x - 4, y - 5, 3, 1, P.white);
      D.rect(x + 1, y - 5, 3, 1, P.white);
      D.oell(x - 5, y - 4, 1.6, 1.6, d.look.fur);
      D.oell(x + 5, y - 4, 1.6, 1.6, d.look.fur);
    });
    art.blit(wctx, sp, Math.round(d.x), Math.round(d.y));
  }

  /**
   * HD: steam curling up from a hot drink a bear holds (facing you) and from the coffee machine's cup while it
   * brews. A few tiny wisps that rise, sway and fade; none with reduced motion (the mug's still steam stays).
   * @param {any[]} drawables @param {number} t
   */
  function drawSteam(drawables, t) {
    if (hd.reducedMotion) return;
    /** @param {number} x @param {number} y @param {number} seed */
    const wisp = (x, y, seed) => {
      for (let i = 0; i < 3; i++) {
        const u = (t * 0.5 + i / 3 + seed) % 1;
        wctx.globalAlpha = 0.45 * Math.sin(Math.PI * u);
        wctx.fillRect(snap(x + Math.sin(u * 5 + seed * 7 + i) * 1.2), snap(y - u * 9), 1, 1.5);
      }
    };
    wctx.fillStyle = '#FFFFFF';
    for (const d of drawables) {
      if (d.held !== 'mug' || d.lifted || d.pose === 'sit' || /side|back/i.test(d.pose)) continue;
      wisp(d.x + 6.5, d.y - 16, Math.abs(d.x * 0.137) % 1);
    }
    if (t < brewUntil) wisp(476, 214, 0.3);
    wctx.globalAlpha = 1;
  }

  const GLYPHS = {
    '?': ['01110', '10001', '00010', '00100', '00100', '00000', '00100'],
    '!': ['1', '1', '1', '1', '1', '0', '1'],
    z: ['111', '001', '010', '100', '111'],
  };
  /** @param {string} ch @param {number} x @param {number} y @param {string} c */
  function glyph(ch, x, y, c) {
    const rows = GLYPHS[ch];
    wctx.fillStyle = c;
    rows.forEach((row, r) => {
      for (let i = 0; i < row.length; i++) if (row[i] === '1') wctx.fillRect(Math.round(x) + i, Math.round(y) + r, 1, 1);
    });
  }

  /** @param {any} d @param {number} t */
  function drawIcon(d, t) {
    const hx = Math.round(d.x);
    const hy = Math.round(d.y) - (d.look.accessory === 'mortarboard' ? 34 : 30);
    art.useContext(wctx);
    if (d.icon === 'think') {
      for (let i = 0; i < 3; i++) {
        const on = Math.floor(t / 0.3) % 3 === i;
        D.oell(hx - 4 + i * 4, hy + 2, 1.2, 1.2, on ? P.white : P.greyMid, P.line);
      }
    } else if (d.icon === 'question' || d.icon === 'note') {
      const bob = Math.round(Math.sin(t * 5) * 1.5);
      D.rbox(hx - 4, hy - 3 + bob, 9, 11, d.icon === 'note' ? P.pink : P.yellow, P.line);
      glyph(d.icon === 'note' ? '!' : '?', d.icon === 'note' ? hx : hx - 2, hy - 1 + bob, P.ink);
    } else if (d.icon === 'stars') {
      for (let i = 0; i < 3; i++) {
        const a = t * 4 + (i * Math.PI * 2) / 3;
        const sx = hx + Math.cos(a) * 8;
        const sy = hy + 8 + Math.sin(a) * 3;
        D.rect(sx, sy - 1, 1, 3, P.yellowDark);
        D.rect(sx - 1, sy, 3, 1, P.yellowDark);
      }
    } else if (d.icon === 'zzz') {
      for (let i = 0; i < 3; i++) {
        const phase = (t * 0.6 + i / 3) % 1;
        glyph('z', hx + 6 + phase * 8, hy + 6 - phase * 12, phase < 0.85 ? P.navy : P.greyMid);
      }
    }
  }

  /** @param {Date} now @param {any} deskStates */
  function drawNight(now, deskStates) {
    if (world.isOpen(now, office.hours)) return;
    dctx.globalCompositeOperation = 'source-over';
    dctx.clearRect(0, 0, world.W, world.H);
    dctx.fillStyle = 'rgba(20, 24, 58, 0.52)';
    dctx.fillRect(0, 0, world.W, world.H);
    dctx.globalCompositeOperation = 'destination-out';
    /** @param {number} x @param {number} y @param {number} r @param {number} a */
    const glow = (x, y, r, a) => {
      const gr = dctx.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, `rgba(0,0,0,${a})`);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      dctx.fillStyle = gr;
      dctx.fillRect(x - r, y - r, r * 2, r * 2);
    };
    for (const light of world.lightsFor(layout)) glow(light.x, light.y + 14, light.r, 0.9);
    for (const item of layout) {
      if (item.type === 'desk' && deskStates.screensOn[item.id]) glow(item.x + 9, item.y + 2, 26, 0.75);
    }
    glow(324, 222, 46, 0.6);
    for (const p of sim.drawables()) glow(p.x, p.y - 10, 12, 0.35);
    dctx.globalCompositeOperation = 'source-over';
    wctx.drawImage(darkCanvas, 0, 0, world.W, world.H);
  }

  let lastTs = performance.now();
  let typeTimer = 0;
  let brewUntil = 0;
  let clockShown = '';

  // ---- HD-2D light on the bears: the shadows they cast and rim light ----------------------------------

  /**
   * This frame's lights for the bears: lamps (their foot for shadows, their shade for rim light), desk screens that
   * are on, and the sun through the back windows.
   * @param {Date} now @param {any} deskStates
   */
  function sceneLights(now, deskStates) {
    const open = world.isOpen(now, office.hours);
    const lamp = hd.lampLevel(open);
    const sun = hd.sunLevel();
    return {
      lamps: world.lightsFor(layout).map((l) => ({ x: l.x, y: l.y, foot: l.y + 26, k: lamp })),
      screens: layout.filter((i) => i.type === 'desk' && deskStates.screensOn[i.id]).map((i) => ({ x: i.x + 9, y: i.y - 2 })),
      windows: sun > 0.08 ? art.WINDOWS.map((w) => ({ x: w.x + w.w / 2, y: w.y + w.h, k: sun })) : [],
    };
  }

  const LAMP_RIM = 'rgb(255,190,120)';
  const SCREEN_RIM = 'rgb(140,196,255)';
  const SUN_RIM = 'rgb(255,240,214)';

  /**
   * The shadows a standing bear casts away from the two strongest lights near it, as the HD-2D games do with a point
   * light: long and faint from a lamp across the room, short and dark from one close by.
   * @param {any} d @param {any} lights
   */
  function castShadows(d, lights) {
    /** @type {[number, number, number][]} */
    const casts = [];
    for (const l of lights.lamps) {
      const k = l.k * Math.max(0, 1 - Math.hypot(d.x - l.x, d.y - l.foot) / 120);
      if (k > 0.05) casts.push([l.x, l.foot, k]);
    }
    // The sun only reaches the rooms along the back wall.
    if (d.y < 192) {
      for (const w of lights.windows) {
        const k = w.k * 0.8 * Math.max(0, 1 - Math.hypot(d.x - w.x, d.y - w.y) / 150);
        if (k > 0.05) casts.push([w.x, w.y - 12, k]);
      }
    }
    if (!casts.length) return;
    casts.sort((a, b) => b[2] - a[2]);
    const sp = art.bearSprite(d.look, d.pose, d.eyes, d.held, d.facing, d.breath);
    for (const [lx, ly, k] of casts.slice(0, 2)) art.castShadow(wctx, sp, snap(d.x), snap(d.y), lx, ly, k);
  }

  /** Rim light: the edge of a bear facing the nearest lamp, screen or sunny window catches its colour. @param {any} d @param {any} lights */
  function rimLights(d, lights) {
    let best = null;
    let bestK = 0.08;
    for (const l of lights.lamps) {
      const k = l.k * Math.max(0, 1 - Math.hypot(d.x - l.x, d.y - 10 - l.y) / 110);
      if (k > bestK) [best, bestK] = [[l.x, l.y, LAMP_RIM], k];
    }
    for (const s of lights.screens) {
      const k = 0.55 * Math.max(0, 1 - Math.hypot(d.x - s.x, d.y - 10 - s.y) / 40);
      if (k > bestK) [best, bestK] = [[s.x, s.y, SCREEN_RIM], k];
    }
    if (d.y < 192) {
      for (const w of lights.windows) {
        const k = w.k * 0.7 * Math.max(0, 1 - Math.hypot(d.x - w.x, d.y - w.y) / 120);
        if (k > bestK) [best, bestK] = [[w.x, w.y, SUN_RIM], k];
      }
    }
    if (!best) return;
    const sp = art.bearSprite(d.look, d.pose, d.eyes, d.held, d.facing, d.breath);
    art.rimLight(wctx, sp, snap(d.x), snap(d.y), best[0], best[1], best[2], Math.min(1, bestK));
  }

  /**
   * Drawing about 30 times a second is plenty when nothing is being dragged and the camera is still (the bears walk
   * on 8-12 frame cycles), and saves the machine's effort; while you drag something or the camera moves, every frame.
   */
  const STEADY_MS = 1000 / 30;
  let drawnAt = -Infinity;

  /** @param {number} ts */
  function frame(ts) {
    if (!pointer && !dragFurniture && !camMoving() && ts - drawnAt < STEADY_MS - 3) {
      requestAnimationFrame(frame);
      return;
    }
    drawnAt = ts;
    const dt = Math.min(0.25, Math.max(0, (ts - lastTs) / 1000));
    lastTs = ts;
    sim.setHours(office.hours);
    sim.update(dt);
    updateCamera(dt);
    const now = new Date();
    const t = sim.time;
    renderStatic(now);
    wctx.drawImage(staticCanvas, 0, 0, world.W, world.H);
    art.drawLive(wctx, now, t < brewUntil);
    const deskStates = sim.deskStates();
    const info = { occupied: deskStates.occupied, screensOn: deskStates.screensOn, inTray: inTray.length, t, hd: hd.enabled, still: hd.reducedMotion };
    const drawables = sim.drawables();
    const lights = hd.enabled ? sceneLights(now, deskStates) : null;
    /** @type {{ sortY: number, run: () => void }[]} */
    const list = [];
    for (const item of layout) {
      const type = world.TYPES[item.type];
      if (!type || type.flat) continue;
      for (const part of type.parts(item, info)) list.push({ sortY: item.y + (part.sortDy || 0), run: () => drawPart(item, part) });
    }
    for (const d of drawables) {
      if (d.shadow) list.push({ sortY: d.shadow.y, run: () => (art.useContext(wctx), D.shadow(d.shadow.x, d.shadow.y, 7, 2)) });
      else if (hd.enabled && !d.seatKind) list.push({ sortY: d.y - 0.6, run: () => drawContactShadow(d) });
      if (lights && !d.seatKind && !d.lifted) list.push({ sortY: d.y - 0.7, run: () => castShadows(d, lights) });
      if (d.id === selected && !d.lifted) {
        list.push({
          sortY: d.y - 0.5,
          run: () => {
            wctx.strokeStyle = '#FFD84D';
            wctx.lineWidth = 1;
            wctx.beginPath();
            wctx.ellipse(Math.round(d.x), Math.round(d.y), 9, 3, 0, 0, Math.PI * 2);
            wctx.stroke();
          },
        });
      }
      list.push({ sortY: d.sortY, run: () => (drawBear(d), lights && rimLights(d, lights)) });
      if (d.typing) list.push({ sortY: d.y + 14, run: () => drawPaws(d, t) });
      if (d.reading) list.push({ sortY: d.y + 3, run: () => drawBook(d) });
    }
    if (dragFurniture) list.push({ sortY: 99999, run: drawFurnitureGhost });
    list.sort((a, b) => a.sortY - b.sortY);
    for (const entry of list) entry.run();
    for (const p of sim.particles) {
      wctx.globalAlpha = Math.min(1, p.life * 1.5);
      wctx.fillStyle = p.c;
      wctx.fillRect(Math.round(p.x), Math.round(p.y), 2, 2);
    }
    wctx.globalAlpha = 1;
    if (hd.enabled) hd.light(wctx, { now, open: world.isOpen(now, office.hours), layout, screensOn: deskStates.screensOn, drawables });
    else drawNight(now, deskStates);
    if (hd.enabled) drawSteam(drawables, t);
    for (const d of drawables) if (d.icon) drawIcon(d, t);
    if (hd.enabled) {
      // The sharp band follows the bear you're looking at, or the middle of what the camera shows.
      const focusId = cam.follow || selected;
      const focus = focusId ? drawables.find((d) => d.id === focusId) : null;
      hd.lens(wctx, focus ? focus.y - 8 : cam.z > 1.0001 ? cam.fy : null, cam.z);
    }

    ctx.imageSmoothingEnabled = false;
    if (hd.enabled) {
      if (cam.z > 1.0001) {
        // The backdrop is made for the whole office: zoomed in, it's drawn scaled with the office.
        ctx.fillStyle = stageBg;
        ctx.fillRect(0, 0, els.canvas.width, els.canvas.height);
        ctx.setTransform(cam.z, 0, 0, cam.z, view.ox - cam.z * base.ox, view.oy - cam.z * base.oy);
        ctx.imageSmoothingEnabled = true;
        hd.drawBackdrop(ctx, base, stageBg);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.imageSmoothingEnabled = false;
      } else hd.drawBackdrop(ctx, view, stageBg);
    } else {
      ctx.fillStyle = stageBg;
      ctx.fillRect(0, 0, els.canvas.width, els.canvas.height);
    }
    ctx.drawImage(worldCanvas, view.ox, view.oy, world.W * view.s, world.H * view.s);
    if (hd.enabled) hd.drawOverlay(ctx, view);
    drawText(drawables);

    if (office.sound && audio) {
      typeTimer -= dt;
      if (typeTimer <= 0 && drawables.some((d) => d.typing)) {
        sound('type');
        typeTimer = 0.12 + Math.random() * 0.2;
      }
    }
    const clockText = now.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    if (clockText !== clockShown) {
      clockShown = clockText;
      els.clockText.textContent = clockText;
    }
    renderOfficeState(now);
    requestAnimationFrame(frame);
  }

  // ---- crisp text on top -------------------------------------------------------------------------------

  /** @param {number} x @param {number} y */
  function toScreen(x, y) {
    return { x: view.ox + x * view.s, y: view.oy + y * view.s };
  }

  /**
   * @param {number} x @param {number} y @param {number} w @param {number} h @param {number} r
   */
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  const FONT = '"Segoe UI", system-ui, -apple-system, sans-serif';

  /** @param {string} text @param {number} max */
  function clip(text, max) {
    return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
  }

  const PRIORITY_COLOUR = { Urgent: '#D66C75', Important: '#E7A23B', Medium: '#5DB68C', Low: '#9F978E' };

  /** Your Data Desk tickets on the meeting-room screen, over the three cards drawn by art.js. */
  function drawScreen() {
    if (!dataDesk.enabled) return;
    const s = view.s;
    const n = dataDesk.tickets.length;
    const head = toScreen(265, 206);
    ctx.textAlign = 'left';
    ctx.font = `700 ${Math.max(7, 3.1 * s)}px ${FONT}`;
    ctx.fillStyle = '#FFFFFF';
    const label = dataDesk.lastError ? 'DATA DESK · OFFLINE' : `DATA DESK${dataDesk.mode === 'test' ? ' · TEST' : ''} · ${n} TICKET${n === 1 ? '' : 'S'}`;
    ctx.fillText(label, head.x, head.y + 3.4 * s);
    [267, 306, 345].forEach((cx, i) => {
      const t = dataDesk.tickets[i];
      const tl = toScreen(cx + 4, 217);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(tl.x, tl.y, 30 * s, 17 * s);
      if (!t) {
        if (i === 1 && n === 0 && !dataDesk.lastError) {
          ctx.fillStyle = P.ink;
          ctx.font = `600 ${Math.max(7, 3.4 * s)}px ${FONT}`;
          ctx.fillText('All clear ✓', tl.x + 1.5 * s, tl.y + 8.5 * s);
        }
        return;
      }
      ctx.fillStyle = P.ink;
      ctx.font = `700 ${Math.max(8, 4 * s)}px ${FONT}`;
      ctx.fillText(t.ticketId, tl.x + 1.5 * s, tl.y + 5 * s);
      ctx.fillStyle = PRIORITY_COLOUR[t.priority] || P.greyDark;
      ctx.font = `700 ${Math.max(7, 3.3 * s)}px ${FONT}`;
      ctx.fillText(clip(t.priority || t.status, 10), tl.x + 1.5 * s, tl.y + 12 * s);
    });
  }

  /** Today's new mail on the post box ("!" when it couldn't be read). */
  function drawPostBadge() {
    if (!mail.enabled || (!mail.lastError && !mail.checking && !mail.today)) return;
    const s = view.s;
    const c = toScreen(129, 308);
    const r = Math.max(6, 3.6 * s);
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.fillStyle = mail.lastError ? '#D66C75' : mail.checking ? '#FFD84D' : '#F2A3BA';
    ctx.fill();
    ctx.lineWidth = Math.max(1, 0.5 * s);
    ctx.strokeStyle = P.line;
    ctx.stroke();
    ctx.fillStyle = P.ink;
    ctx.textAlign = 'center';
    ctx.font = `700 ${Math.max(7, 3.4 * s)}px ${FONT}`;
    ctx.fillText(mail.lastError ? '!' : mail.checking ? '…' : String(Math.min(mail.today, 99)), c.x, c.y + 0.5);
  }

  /** @param {any[]} drawables */
  function drawText(drawables) {
    const s = view.s;
    const dpr = view.dpr;
    const small = Math.max(9 * dpr, Math.min(14 * dpr, 4 * s));
    ctx.textBaseline = 'middle';
    // room labels
    ctx.font = `700 ${small}px ${FONT}`;
    for (const room of world.ROOMS) {
      const p = toScreen(room.x + 1, room.y + 1);
      const w = ctx.measureText(room.name).width + small * 1.2;
      const h = small * 1.6;
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = '#FFF8EC';
      ctx.strokeStyle = P.line;
      ctx.lineWidth = Math.max(1, s * 0.5);
      roundRect(p.x, p.y, w, h, h / 2);
      ctx.fill();
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = P.ink;
      ctx.textAlign = 'left';
      ctx.fillText(room.name, p.x + small * 0.6, p.y + h / 2 + 0.5);
    }
    // nameplates
    const tiny = Math.max(7 * dpr, Math.min(11 * dpr, 2.9 * s));
    ctx.font = `700 ${tiny}px ${FONT}`;
    ctx.textAlign = 'center';
    for (const item of layout) {
      const type = world.TYPES[item.type];
      if (!type || !type.nameplate) continue;
      const owner = item.type === 'bossDesk' ? 'You' : nameplateFor(item);
      if (!owner) continue;
      const pos = type.nameplate(item);
      // A bear standing in front of the desk hides its nameplate.
      const deskFront = item.y + 19;
      if (drawables.some((d) => d.sortY > deskFront && Math.abs(d.x - pos.x) < 18 && pos.y > d.y - 28 && pos.y < d.y + 3)) continue;
      const p = toScreen(pos.x, pos.y);
      ctx.fillStyle = P.ink;
      ctx.fillText(clip(owner, 9), p.x, p.y);
    }
    drawScreen();
    drawPostBadge();
    // the corkboard and in-tray counts
    const bubbleFont = Math.max(10 * dpr, Math.min(16 * dpr, 3.9 * s));
    ctx.font = `600 ${bubbleFont}px ${FONT}`;
    for (const d of drawables) {
      const text = d.alert || d.bubble;
      if (!text) continue;
      const head = toScreen(d.x, d.y - (d.look.accessory === 'mortarboard' ? 30 : 26) - (d.icon ? 12 : 0));
      const label = clip(text, 46);
      const padX = bubbleFont * 0.7;
      const h = bubbleFont * 1.9;
      const w = ctx.measureText(label).width + padX * 2;
      const bx = Math.max(4, Math.min(els.canvas.width - w - 4, head.x - w / 2));
      const by = head.y - h - bubbleFont * 0.5;
      ctx.fillStyle = 'rgba(90,64,49,0.22)';
      roundRect(bx + 2 * dpr, by + 3 * dpr, w, h, h / 2.4);
      ctx.fill();
      ctx.fillStyle = d.alert ? (d.icon === 'stars' ? '#FFE4E6' : '#FFF6D6') : '#FFFFFF';
      ctx.strokeStyle = d.alert ? (d.icon === 'stars' ? '#D66C75' : '#E7B52B') : P.line;
      ctx.lineWidth = 2 * dpr;
      roundRect(bx, by, w, h, h / 2.4);
      ctx.fill();
      ctx.stroke();
      const tail = Math.max(bx + h / 2, Math.min(bx + w - h / 2, head.x));
      ctx.beginPath();
      ctx.moveTo(tail - 5 * dpr, by + h - 1);
      ctx.lineTo(head.x, head.y - 2 * dpr);
      ctx.lineTo(tail + 5 * dpr, by + h - 1);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillRect(tail - 4 * dpr, by + h - 3 * dpr, 8 * dpr, 4 * dpr);
      ctx.fillStyle = P.ink;
      ctx.textAlign = 'left';
      ctx.fillText(label, bx + padX, by + h / 2 + 0.5);
    }
  }

  /** @param {any} item */
  function nameplateFor(item) {
    for (const [id, spot] of sim.homes.entries()) {
      if (spot && spot.name === `seat:${item.id}`) {
        const bear = bears.find((b) => b.id === id);
        if (bear) return bear.name.split(' ')[0];
      }
    }
    return '';
  }

  // ---- input: hover, click, pick up, drop, build ------------------------------------------------------

  /** @param {PointerEvent | MouseEvent} e */
  function toWorld(e) {
    const rect = els.canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * view.dpr;
    const y = (e.clientY - rect.top) * view.dpr;
    return { x: (x - view.ox) / view.s, y: (y - view.oy) / view.s };
  }

  /** @type {any} */
  let pointer = null;
  /** @type {any} */
  let dragFurniture = null;

  /** @param {string} text @param {PointerEvent | MouseEvent} e */
  function showTooltip(text, e) {
    if (!text) {
      els.tooltip.hidden = true;
      return;
    }
    const rect = els.stage.getBoundingClientRect();
    els.tooltip.textContent = text;
    els.tooltip.hidden = false;
    els.tooltip.style.left = `${Math.min(rect.width - 220, e.clientX - rect.left + 14)}px`;
    els.tooltip.style.top = `${Math.max(4, e.clientY - rect.top - 34)}px`;
  }

  /** @param {string | null} iso */
  function sinceText(iso) {
    if (!iso) return 'not yet';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? 'not yet' : `at ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  }

  function postTip() {
    if (!mail.enabled) return 'The post box: email is off (teddyOffice.mail.enabled).';
    if (mail.checking) return 'Pito is checking the post now…';
    if (mail.lastError) return `The post box is stuck: ${mail.lastError}. Click to try again.`;
    return `The post box: Pito last checked ${sinceText(mail.lastCheckedAt)} (${mail.today} new today). Click to check now.`;
  }

  function screenTip() {
    if (!dataDesk.enabled) return 'The Data Desk screen: the Data Desk is off (teddyOffice.dataDesk.enabled).';
    if (dataDesk.lastError) return `The Data Desk screen: ${dataDesk.lastError} Click for your tickets.`;
    const n = dataDesk.tickets.length;
    return `The Data Desk${dataDesk.mode === 'test' ? ' (TEST mode)' : ''}: ${n} open ticket${n === 1 ? '' : 's'} assigned to you, checked ${sinceText(dataDesk.checkedAt)}. Click to see them.`;
  }

  const HOTSPOTS = [
    { name: 'corkboard', rect: [224, 7, 74, 32], tip: () => 'The corkboard: click to see handoffs and notes', act: () => openOverlay('board') },
    { name: 'bigScreen', rect: [262, 204, 124, 46], tip: screenTip, act: () => openOverlay('dd') },
    { name: 'post', rect: [110, 306, 20, 40], tip: postTip, act: () => mail.enabled && vscode.postMessage({ type: 'command', command: 'checkMail' }) },
  ];

  /** @param {{x:number,y:number}} p */
  function hotspotAt(p) {
    const boss = layout.find((i) => i.type === 'bossDesk');
    if (boss && p.x >= boss.x && p.x < boss.x + 76 && p.y >= boss.y - 8 && p.y < boss.y + 19) {
      return { tip: `Your desk and in-tray: ${inTray.length ? `${inTray.length} waiting` : 'empty'}. Click to open.`, act: () => openOverlay('tray') };
    }
    const hit = HOTSPOTS.find((h) => p.x >= h.rect[0] && p.x < h.rect[0] + h.rect[2] && p.y >= h.rect[1] && p.y < h.rect[1] + h.rect[3]);
    return hit ? { tip: hit.tip(), act: hit.act } : null;
  }

  /** @param {number} pointerId */
  function capture(pointerId) {
    try {
      els.canvas.setPointerCapture(pointerId);
    } catch {
      // The pointer has already gone (or is synthetic); dragging still works while it stays over the canvas.
    }
  }

  els.canvas.addEventListener('pointerdown', (e) => {
    noteInput();
    const p = toWorld(e);
    if (buildMode) {
      const item = furnitureAt(p);
      if (item) {
        dragFurniture = { item, start: { x: item.x, y: item.y }, grab: { x: p.x - item.x, y: p.y - item.y }, valid: true, overBin: false };
        capture(e.pointerId);
      } else if (cam.z > 1.0001) startPan(e);
      return;
    }
    const id = sim.hitTest(p.x, p.y);
    if (id) {
      pointer = { kind: 'pending', id, x0: e.clientX, y0: e.clientY };
      capture(e.pointerId);
      return;
    }
    const spot = hotspotAt(p);
    if (spot && spot.act) spot.act();
    else if (cam.z > 1.0001) startPan(e);
  });

  /** Zoomed in, dragging the floor moves the camera. @param {PointerEvent} e */
  function startPan(e) {
    cam.pan = { x0: e.clientX, y0: e.clientY, fx: cam.fx, fy: cam.fy };
    cam.follow = null;
    cam.room = null;
    capture(e.pointerId);
    els.canvas.classList.add('dragging');
  }

  els.canvas.addEventListener('pointermove', (e) => {
    // Looking round the office counts as using it: no cinematic moves just then.
    lastInputAt = performance.now();
    if (cam.pan) {
      const s = view.s / view.dpr;
      const p = camClamp(cam.z, cam.pan.fx - (e.clientX - cam.pan.x0) / s, cam.pan.fy - (e.clientY - cam.pan.y0) / s);
      cam.fx = cam.tx = p.x;
      cam.fy = cam.ty = p.y;
      return;
    }
    const p = toWorld(e);
    if (dragFurniture) {
      const item = dragFurniture.item;
      item.x = Math.round(p.x - dragFurniture.grab.x);
      item.y = Math.round(p.y - dragFurniture.grab.y);
      dragFurniture.valid = world.canPlace(layout, item);
      const bin = els.bin.getBoundingClientRect();
      dragFurniture.overBin = e.clientX >= bin.left && e.clientX <= bin.right && e.clientY >= bin.top && e.clientY <= bin.bottom;
      els.bin.classList.toggle('hot', dragFurniture.overBin);
      showTooltip(dragFurniture.overBin ? 'Drop to remove' : dragFurniture.valid ? '' : "Doesn't fit here", e);
      return;
    }
    if (pointer && pointer.kind === 'pending' && Math.hypot(e.clientX - pointer.x0, e.clientY - pointer.y0) > 5) {
      if (sim.pick(pointer.id)) {
        pointer.kind = 'drag';
        els.canvas.classList.add('dragging');
      }
    }
    if (pointer && pointer.kind === 'drag') {
      sim.moveLifted(pointer.id, p.x, p.y);
      const target = sim.dropTarget(pointer.id, p.x, p.y);
      showTooltip(target.kind === 'floor' ? 'Drop anywhere' : `Drop: ${target.kind === 'bear' ? `chat with ${target.name}` : target.name}`, e);
      return;
    }
    if (buildMode) {
      const item = furnitureAt(p);
      els.canvas.classList.toggle('grab', !!item);
      showTooltip(item ? `${world.TYPES[item.type].label}: drag to move` : '', e);
      return;
    }
    const id = sim.hitTest(p.x, p.y);
    els.canvas.classList.toggle('grab', !!id);
    if (id) {
      const bear = bears.find((b) => b.id === id);
      if (bear) showTooltip(`${bear.name} · ${STATUS_LABEL[bear.status] || bear.status}${bear.statusText ? `: ${bear.statusText}` : ''}`, e);
      return;
    }
    const spot = hotspotAt(p);
    els.canvas.classList.toggle('clickable', !!(spot && spot.act));
    showTooltip(spot ? spot.tip : '', e);
  });

  els.canvas.addEventListener('pointerup', (e) => {
    if (cam.pan) {
      cam.pan = null;
      els.canvas.classList.remove('dragging');
      return;
    }
    const p = toWorld(e);
    if (dragFurniture) {
      finishFurnitureDrag();
      return;
    }
    if (pointer && pointer.kind === 'pending') openDrawer(pointer.id);
    else if (pointer && pointer.kind === 'drag') {
      const target = sim.dropTarget(pointer.id, p.x, p.y);
      const dropped = bears.find((b) => b.id === pointer.id);
      sim.drop(pointer.id, p.x, p.y);
      // The PA dropped at the post box checks the mail now.
      if (target.kind === 'spot' && target.target && target.target.kind === 'post' && dropped && dropped.home === 'pa' && mail.enabled) {
        vscode.postMessage({ type: 'command', command: 'checkMail' });
      }
    }
    pointer = null;
    els.canvas.classList.remove('dragging');
    showTooltip('', e);
  });

  els.canvas.addEventListener('pointerleave', (e) => {
    if (!pointer && !dragFurniture) showTooltip('', e);
  });

  els.canvas.addEventListener('pointercancel', () => {
    cam.pan = null;
    if (pointer && pointer.kind === 'drag') {
      const bear = sim.bears.get(pointer.id);
      if (bear) sim.drop(pointer.id, bear.x, bear.y - 22);
    }
    pointer = null;
    els.canvas.classList.remove('dragging');
    if (dragFurniture) finishFurnitureDrag();
  });

  // The wheel zooms in and out, keeping the spot under the pointer where it is (or about the bear it follows).
  els.canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      noteInput();
      const z = Math.max(1, Math.min(ZOOM_MAX, cam.z * Math.exp(-e.deltaY * 0.0016)));
      if (Math.abs(z - cam.z) < 0.0001) return;
      if (z <= 1.0001) {
        camHomeGlide();
        cam.z = cam.tz;
        cam.fx = cam.tx;
        cam.fy = cam.ty;
        applyCamera();
        return;
      }
      let x = cam.fx;
      let y = cam.fy;
      if (!cam.follow) {
        const under = toWorld(e);
        const rect = els.canvas.getBoundingClientRect();
        const s = base.s * z;
        x = under.x - ((e.clientX - rect.left) * view.dpr - els.canvas.width / 2) / s;
        y = under.y - ((e.clientY - rect.top) * view.dpr - els.canvas.height / 2) / s;
        cam.room = null;
      }
      const p = camClamp(z, x, y);
      cam.z = cam.tz = z;
      cam.fx = cam.tx = p.x;
      cam.fy = cam.ty = p.y;
      // Now, so the next wheel event in this frame zooms about the right spot.
      applyCamera();
    },
    { passive: false },
  );

  // Double-click a room to go and look at it (again to come back out), or a bear to follow it.
  els.canvas.addEventListener('dblclick', (e) => {
    if (buildMode) return;
    const p = toWorld(e);
    const id = sim.hitTest(p.x, p.y);
    if (id) {
      camToBear(id);
      return;
    }
    const room = world.ROOMS.find((r) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h);
    if (!room || (cam.room === room.id && cam.tz > 1.0001)) camHomeGlide();
    else camToRoom(room);
  });

  // ---- build mode ---------------------------------------------------------------------------------------

  /** @param {{x:number,y:number}} p */
  function furnitureAt(p) {
    let best = null;
    let bestScore = -Infinity;
    for (const item of layout) {
      const type = world.TYPES[item.type];
      if (!type || type.fixed) continue;
      const [bx, by, bw, bh] = type.bounds;
      if (p.x >= item.x + bx && p.x < item.x + bx + bw && p.y >= item.y + by && p.y < item.y + by + bh) {
        const score = (type.flat ? -1000 : 0) + item.y;
        if (score > bestScore) {
          bestScore = score;
          best = item;
        }
      }
    }
    return best;
  }

  function drawFurnitureGhost() {
    const df = dragFurniture;
    if (!df) return;
    const type = world.TYPES[df.item.type];
    const [bx, by, bw, bh] = type.bounds;
    wctx.fillStyle = df.overBin ? 'rgba(214,108,117,0.35)' : df.valid ? 'rgba(126,203,142,0.25)' : 'rgba(214,108,117,0.35)';
    wctx.fillRect(df.item.x + bx, df.item.y + by, bw, bh);
  }

  function finishFurnitureDrag() {
    const df = dragFurniture;
    dragFurniture = null;
    els.bin.classList.remove('hot');
    els.tooltip.hidden = true;
    if (!df) return;
    const type = world.TYPES[df.item.type];
    if (df.overBin) {
      const owned = df.item.type === 'desk' && [...sim.homes.values()].some((s) => s && s.name === `seat:${df.item.id}`);
      if (owned) {
        df.item.x = df.start.x;
        df.item.y = df.start.y;
        els.hint.textContent = "That desk belongs to a bear, so it stays. Move it instead.";
      } else {
        layout = layout.filter((i) => i !== df.item);
        layoutChanged();
      }
      return;
    }
    if (!df.valid) {
      df.item.x = df.start.x;
      df.item.y = df.start.y;
      els.hint.textContent = `The ${type.label.toLowerCase()} didn't fit there, so it went back.`;
      return;
    }
    layoutChanged();
  }

  function layoutChanged() {
    layoutDirty = true;
    staticKey = '';
    sim.setLayout(layout);
    layout = sim.layout;
  }

  function saveLayout() {
    vscode.postMessage({ type: 'saveLayout', layout: { version: 1, items: layout } });
    layoutDirty = false;
  }

  /** @param {boolean} on */
  function setBuildMode(on) {
    buildMode = on;
    els.catalogue.hidden = !on;
    els.buildBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    document.body.classList.toggle('building', on);
    els.hint.textContent = on ? 'Build mode: drag furniture to move it, or drop it on the bin. Bears carry on meanwhile.' : "Click a bear to see what it's doing. Pick bears up and drop them where you want them. Scroll or double-click to zoom in.";
    if (!on && layoutDirty) saveLayout();
    if (on) renderCatalogue();
    resize();
  }

  function renderCatalogue() {
    if (els.catalogueItems.childElementCount) return;
    for (const [typeName, type] of Object.entries(world.TYPES)) {
      if (!type.catalogue) continue;
      const button = el('button', 'cat-item');
      button.dataset.action = 'add-item';
      button.dataset.type = typeName;
      button.title = `Add a ${type.label.toLowerCase()}`;
      const preview = document.createElement('canvas');
      preview.className = 'cat-preview';
      const parts = type.parts({ id: 'preview', type: typeName, x: 0, y: 0 }, { occupied: {}, screensOn: {}, inTray: 0 });
      const sprites = parts.map((part) => ({ part, sp: art.sprite(`${typeName}|${part.key}`, part.draw) })).filter((x) => x.sp && x.sp.canvas);
      if (sprites.length) {
        const k = sprites[0].sp.k || 1;
        const minX = Math.min(...sprites.map((x) => x.sp.ox));
        const minY = Math.min(...sprites.map((x) => x.sp.oy));
        const maxX = Math.max(...sprites.map((x) => x.sp.ox + x.sp.w));
        const maxY = Math.max(...sprites.map((x) => x.sp.oy + x.sp.h));
        preview.width = Math.ceil((maxX - minX) * k);
        preview.height = Math.ceil((maxY - minY) * k);
        const pctx = /** @type {CanvasRenderingContext2D} */ (preview.getContext('2d'));
        for (const { sp } of sprites) pctx.drawImage(sp.canvas, Math.round((sp.ox - minX) * k), Math.round((sp.oy - minY) * k));
      }
      button.append(preview, el('span', 'cat-label', type.label));
      els.catalogueItems.append(button);
    }
  }

  /** @param {string} typeName */
  function addItem(typeName) {
    const type = world.TYPES[typeName];
    if (!type) return;
    const id = `${typeName}-${Date.now().toString(36)}`;
    const candidates = [];
    for (const room of world.ROOMS) {
      for (let y = room.y + 10; y < room.y + room.h - 4; y += 8) {
        for (let x = room.x + 10; x < room.x + room.w - 4; x += 8) candidates.push({ x, y });
      }
    }
    candidates.sort((a, b) => (a.x - 320) ** 2 + (a.y - 200) ** 2 - ((b.x - 320) ** 2 + (b.y - 200) ** 2));
    for (const c of candidates) {
      const item = { id, type: typeName, x: c.x, y: c.y };
      if (world.canPlace(layout, item)) {
        layout = [...layout, item];
        layoutChanged();
        els.hint.textContent = `Added a ${type.label.toLowerCase()}. Drag it where you want it.`;
        return;
      }
    }
    els.hint.textContent = `There's no room for a ${type.label.toLowerCase()}. Move or remove something first.`;
  }

  let resetArmed = false;
  function resetLayout() {
    if (!resetArmed) {
      resetArmed = true;
      els.hint.textContent = 'Click "Default office" again to put all the furniture back where it started.';
      setTimeout(() => (resetArmed = false), 4000);
      return;
    }
    resetArmed = false;
    layout = world.defaultLayout();
    layoutChanged();
    els.hint.textContent = 'The office is back to its default furniture.';
  }

  // ---- bars, overlays ---------------------------------------------------------------------------------

  /** @param {Date} now */
  function renderOfficeState(now) {
    const open = world.isOpen(now, office.hours);
    const inCount = sim.drawables().length;
    const text = office.paused ? `Paused · ${inCount} in` : open ? `Open · ${inCount} in` : `Night shift · ${inCount} in`;
    if (els.officeState.textContent !== text) {
      els.officeState.textContent = text;
      els.officeState.className = `state-pill ${office.paused ? 'paused' : open ? 'open' : 'night'}`;
    }
  }

  function renderUsage() {
    // A budget of 0 means none: the count without a meter.
    const capped = usage.budget > 0;
    const pct = capped ? Math.min(100, (usage.used / usage.budget) * 100) : 0;
    els.usageText.textContent = capped ? `Today: ${fmt(usage.used)} / ${fmt(usage.budget)} tokens` : `Today: ${fmt(usage.used)} tokens`;
    els.usageFill.style.width = `${pct}%`;
    els.usage.classList.toggle('uncapped', !capped);
    els.usage.classList.toggle('warn', pct >= 75 && pct < 100);
    els.usage.classList.toggle('full', pct >= 100);
    els.usage.title = capped
      ? `${usage.used.toLocaleString()} of ${usage.budget.toLocaleString()} tokens used today (all bears, estimated). The budget resets at midnight.`
      : `${usage.used.toLocaleString()} tokens used today (all bears, estimated). There's no daily budget: each task has its own allowance.`;
  }

  function renderOffice() {
    let text = '';
    if (!office.hasWorkspace && office.notice) text = office.notice;
    else if (office.paused) text = 'The office is paused: queued tasks wait until you resume.';
    else if (office.demo) text = 'Demo mode: pretend work so you can watch the bears. Nothing is sent to Copilot. Click Demo again to stop.';
    els.banner.hidden = !text;
    els.bannerText.textContent = text;
    els.bannerResume.hidden = !office.paused;
    els.banner.classList.toggle('demo', !!office.demo && !office.paused);
    els.demoBtn.setAttribute('aria-pressed', office.demo ? 'true' : 'false');
    els.soundBtn.setAttribute('aria-pressed', office.sound ? 'true' : 'false');
    els.soundBtn.textContent = office.sound ? '🔊' : '🔇';
    els.stopAllBtn.disabled = !office.hasWorkspace;
    els.sendBtn.disabled = !office.hasWorkspace;
    els.askBtn.disabled = !office.hasWorkspace;
  }

  function renderPills() {
    els.boardPill.textContent = `📌 Corkboard${board.length ? ` · ${Math.min(board.length, 30)}` : ''}`;
    const waiting = inTray.length;
    els.intrayPill.textContent = `📥 In-tray${waiting ? ` · ${waiting}` : ''}`;
    els.intrayPill.classList.toggle('attention', inTray.some(needsDecision));
  }

  /** A task that needs you, something to OK, or a plan with work waiting for your OK (a briefing alone doesn't count). @param {any} item */
  function needsDecision(item) {
    if (item.kind === 'needsYou' || item.kind === 'approval') return true;
    return item.kind === 'plan' && item.plan.items.some((/** @type {any} */ i) => i.status === 'proposed' || i.status === 'interrupted');
  }

  /** @param {'board' | 'tray' | 'dd' | 'work'} which */
  function openOverlay(which) {
    const wasWork = !els.workOverlay.hidden;
    els.boardOverlay.hidden = which !== 'board';
    els.trayOverlay.hidden = which !== 'tray';
    els.ddOverlay.hidden = which !== 'dd';
    els.workOverlay.hidden = which !== 'work';
    if (which === 'board') renderBoardList();
    else if (which === 'tray') renderTrayList();
    else if (which === 'dd') renderDataDesk();
    else renderWork();
    // The Work board reads every bear's log, so the extension only keeps it up to date while it's open.
    if ((which === 'work') !== wasWork) vscode.postMessage({ type: 'workOpen', open: which === 'work' });
  }

  function closeOverlays() {
    const wasWork = !els.workOverlay.hidden;
    els.boardOverlay.hidden = true;
    els.trayOverlay.hidden = true;
    els.ddOverlay.hidden = true;
    els.workOverlay.hidden = true;
    if (wasWork) vscode.postMessage({ type: 'workOpen', open: false });
  }

  function anyOverlayOpen() {
    return !els.boardOverlay.hidden || !els.trayOverlay.hidden || !els.ddOverlay.hidden || !els.workOverlay.hidden;
  }

  /** @param {{id:string,name:string,fur:string|null}} party */
  function avatar(party) {
    const span = el('span', 'mini-avatar');
    if (party.fur) {
      span.style.setProperty('--fur', party.fur);
      span.style.setProperty('--fur-light', art.shade(party.fur, 0.45));
      span.classList.add('is-bear');
    } else span.textContent = party.name.slice(0, 1).toUpperCase();
    return span;
  }

  function renderBoardList() {
    els.boardList.replaceChildren(
      ...board
        .slice()
        .reverse()
        .map((item) => {
          const li = el('li', `board-card kind-${item.kind}`);
          const who = el('div', 'board-who');
          who.append(avatar(item.from), el('span', 'who', item.from.name));
          if (item.to) who.append(el('span', 'arrow', '→'), avatar(item.to), el('span', 'who', item.to.name));
          li.append(who, el('p', 'board-text', item.text), el('div', 'board-meta', [KIND_LABEL[item.kind] || item.kind, item.taskId, timeOf(item.ts)].filter(Boolean).join(' · ')));
          return li;
        }),
    );
    els.boardEmpty.hidden = board.length > 0;
  }

  /** @param {any} item */
  function planCard(item) {
    const plan = item.plan;
    const li = el('li', 'tray-item tray-plan');
    const toOk = plan.items.filter((/** @type {any} */ i) => i.status === 'proposed' || i.status === 'interrupted').map((/** @type {any} */ i) => i.taskId);
    li.append(el('div', 'tray-head', `📋 ${item.title}`));
    // The decision first, so it isn't buried under the briefing.
    const actions = el('div', 'task-actions');
    const okBtn = el('button', `btn small ${toOk.length ? 'primary' : 'secondary'}`, toOk.length ? (toOk.length === 1 ? 'OK it' : `OK all ${toOk.length}`) : 'Seen');
    okBtn.dataset.action = 'ok-plan';
    okBtn.dataset.tasks = toOk.join(',');
    okBtn.title = toOk.length ? 'Let these go ahead now' : 'Put the briefing away (it stays on the Work board)';
    const work = el('button', 'btn small secondary', 'Work board');
    work.dataset.action = 'work';
    actions.append(okBtn, work);
    li.append(actions);
    const groups = [
      ['proposed', 'Waiting for your OK'],
      ['interrupted', 'Carried over (VS Code closed mid-task): OK to start again'],
      ['queued', 'Your own tasks (already going ahead)'],
    ];
    for (const [status, label] of groups) {
      const rows = plan.items.filter((/** @type {any} */ i) => i.status === status);
      if (!rows.length) continue;
      const section = el('div', 'plan-section');
      section.append(el('div', 'plan-label', label));
      const ul = el('ul', 'plan-items');
      for (const row of rows) {
        const line = el('li', 'plan-item');
        line.append(el('span', 'plan-bear', row.bearName), el('span', 'plan-title', `${row.taskId} · ${row.title}`), el('span', 'plan-source', SOURCE_LABEL[row.source] || row.source));
        if (status === 'proposed') {
          const drop = el('button', 'icon-btn small', '✕');
          drop.dataset.action = 'drop-proposal';
          drop.dataset.task = row.taskId;
          drop.title = 'Leave this out of the plan';
          drop.setAttribute('aria-label', `Leave ${row.taskId} out`);
          line.append(drop);
        }
        ul.append(line);
      }
      section.append(ul);
      li.append(section);
    }
    if (plan.briefing.length) {
      const brief = /** @type {HTMLDetailsElement} */ (el('details', 'plan-section plan-briefing'));
      brief.open = plan.briefing.length <= 5 && !toOk.length;
      brief.append(el('summary', 'plan-label', `Pito's briefing (${plan.briefing.length})`));
      const ul = el('ul', 'plan-notes');
      for (const note of plan.briefing.slice(-20)) ul.append(el('li', '', `${timeOf(note.ts)} · ${note.text}${note.emailId ? ` (${note.emailId})` : ''}`));
      brief.append(ul);
      li.append(brief);
    }
    if (!plan.items.length && !plan.briefing.length) {
      li.append(el('p', 'task-note', 'Nothing to OK and no briefing notes yet.'));
    }
    return li;
  }

  /** The council's verdict on an in-tray item, with a button for the whole case. @param {HTMLElement} li @param {any} council @param {HTMLElement} actions */
  function councilLine(li, council, actions) {
    if (!council) return;
    const rounds = council.rounds > 1 ? ` after ${council.rounds} rounds` : '';
    const words = { SHIP: 'passed it', REVISE: 'still wants changes', HOLD: 'held it back', failed: "couldn't finish its review", skipped: 'stood down' };
    const p = el('p', `council-line verdict-${String(council.verdict).toLowerCase()}`, `⚖️ The council ${words[council.verdict] || council.verdict}${rounds}${council.summary ? `: ${council.summary}` : '.'}`);
    li.append(p);
    const b = el('button', 'btn small secondary', "Council's review");
    b.dataset.action = 'open-council';
    b.dataset.case = council.caseId;
    b.title = 'Every review, the verdict and the brief';
    actions.append(b);
  }

  /** A council bear's check of an answer: fine, or what looks wrong. @param {{ by: string, ok: boolean, note: string }} check */
  function checkLine(check) {
    return el('p', `check-line ${check.ok ? 'check-ok' : 'check-flag'}`, check.ok ? `✓ Checked by ${check.by}${check.note ? `: ${check.note}` : ''}` : `⚠️ ${check.by} flags: ${check.note}`);
  }

  /** @param {any} item The files a bear made for the result, each with an Open button. */
  function filesBlock(item) {
    const list = el('ul', 'file-list');
    for (const f of item.files) {
      const li = el('li', `file-item${f.filed ? ' file-filed' : ''}`);
      li.append(el('span', 'file-name', `📎 ${f.name}`), el('span', 'muted', ` · ${f.rows.toLocaleString()} rows · ${f.filed ? `filed in ${f.client}` : `for ${f.client}, not filed yet`}`));
      const open = actionButton('Open', 'open-task-file', item.taskId);
      open.dataset.path = f.path;
      li.append(open);
      list.append(li);
    }
    return list;
  }

  /** @param {any} item */
  function approvalCard(item) {
    const a = item.approval;
    const notice = item.kind === 'notice';
    const li = el('li', `tray-item tray-${item.kind}${a.status === 'failed' ? ' tray-failed' : ''}${a.kind === 'research.idea' || a.kind === 'bau.improvement' ? ' tray-idea' : ''}${a.kind === 'bau.alert' ? ' tray-alert' : ''}`);
    li.append(el('div', 'tray-head', `${a.icon || (notice ? '📝' : '💬')} ${item.title}${a.mode === 'test' ? ' (TEST mode)' : ''}`));
    li.append(el('div', 'task-meta', [item.bearName, a.id, timeOf(item.updatedAt)].join(' · ')));
    if (a.text) li.append(el('pre', 'approval-text', a.text));
    if (a.error) li.append(el('p', 'task-note', `Not done: ${a.error}`));
    const actions = el('div', 'task-actions');
    const button = (/** @type {string} */ label, /** @type {string} */ action, /** @type {string} */ variant) => {
      const b = el('button', `btn small ${variant}`, label);
      b.dataset.action = action;
      b.dataset.approval = a.id;
      return b;
    };
    if (notice) actions.append(button(a.okLabel || 'Seen', 'dismiss-approval', 'secondary'));
    else actions.append(button(a.status === 'failed' ? 'Try again' : a.okLabel || 'OK and send', 'approve', 'primary'), button(a.noLabel || 'Discard', 'dismiss-approval', 'secondary'));
    councilLine(li, item.council, actions);
    if (item.bearId) {
      const open = actionButton(`Open ${item.bearName}`, 'open-bear', item.taskId || '');
      open.dataset.bear = item.bearId;
      actions.append(open);
    }
    li.append(actions);
    return li;
  }

  function renderTrayList() {
    els.trayList.replaceChildren(
      ...inTray.map((item) => {
        if (item.kind === 'plan') return planCard(item);
        if (item.kind === 'approval' || item.kind === 'notice') return approvalCard(item);
        const li = el('li', `tray-item tray-${item.kind}${item.question ? ' tray-question' : ''}`);
        li.append(
          el('div', 'tray-head', `${item.question ? '❓' : item.kind === 'needsYou' ? '⚠️' : item.taskKind === 'ask' ? '❓' : '📄'} ${item.title}`),
          el('div', 'task-meta', [item.bearName, item.taskId, item.question ? 'needs you' : TASK_LABEL[item.status] || item.status, timeOf(item.updatedAt)].join(' · ')),
        );
        if (item.question) li.append(el('p', 'question-line', `${item.bearName} asks: ${item.question}`));
        if (item.note) li.append(el('p', 'task-note', item.note));
        if (item.check) li.append(checkLine(item.check));
        if (item.files && item.files.length) li.append(filesBlock(item));
        if (item.drafted) li.append(el('p', 'draft-line', item.drafted === 'done' ? '✉️ The reply is in your Outlook Drafts with the file attached: check it and send it yourself.' : '✉️ Pito is drafting the reply with the file attached (it goes in your Outlook Drafts, never sent).'));
        const actions = el('div', 'task-actions');
        if (item.question) {
          const answer = replyButton(item.bearId, { id: item.taskId, title: item.title, status: 'done' });
          answer.textContent = 'Answer';
          answer.className = 'btn small primary';
          answer.title = `Your answer goes back to ${item.bearName} as a new task, with everything so far`;
          actions.append(answer, actionButton('Open result', 'open-result', item.taskId), actionButton('Not needed', 'mark-read', item.taskId));
        } else if (item.kind === 'result') {
          const unfiled = (item.files || []).some((/** @type {any} */ f) => !f.filed);
          if (unfiled) {
            const file = actionButton(item.drafted ? 'OK: file it' : item.email ? 'OK: file it and draft the reply' : 'OK: file it', 'file-result', item.taskId, 'primary');
            file.title = item.email && !item.drafted ? "Moves the file to the client's AD HOC folder and has Pito draft the reply with it attached (never sent)" : "Moves the file to the client's AD HOC folder";
            actions.append(file);
          }
          actions.append(actionButton('Open result', 'open-result', item.taskId, unfiled ? 'secondary' : 'primary'), replyButton(item.bearId, { id: item.taskId, title: item.title, status: 'done' }), actionButton('Mark read', 'mark-read', item.taskId));
        } else {
          actions.append(actionButton(item.status === 'waiting' ? 'Continue' : 'Retry', 'retry', item.taskId, 'primary'), replyButton(item.bearId, { id: item.taskId, title: item.title, status: item.status }));
        }
        councilLine(li, item.council, actions);
        const open = actionButton(`Open ${item.bearName}`, 'open-bear', item.taskId);
        open.dataset.bear = item.bearId;
        actions.append(open);
        li.append(actions);
        return li;
      }),
    );
    els.trayEmpty.hidden = inTray.length > 0;
  }

  function renderDataDesk() {
    const status = !dataDesk.enabled
      ? 'Off'
      : dataDesk.checking
        ? 'Checking…'
        : `${dataDesk.mode === 'test' ? 'TEST mode · ' : ''}checked ${sinceText(dataDesk.checkedAt)}`;
    els.ddStatus.textContent = status;
    els.ddList.replaceChildren(
      ...dataDesk.tickets.map((/** @type {any} */ t) => {
        const li = el('li', `dd-ticket prio-${String(t.priority || 'none').toLowerCase()}`);
        li.append(
          el('div', 'tray-head', `${t.ticketId} · ${t.title}`),
          el('div', 'task-meta', [t.priority || 'No priority', t.status, `needed ${t.neededBy}`, t.requester, t.bear ? `with ${t.bear}` : 'not shared out yet'].filter(Boolean).join(' · ')),
        );
        return li;
      }),
    );
    els.ddEmpty.textContent = !dataDesk.enabled
      ? 'The Data Desk is off. Turn on teddyOffice.dataDesk.enabled and set teddyOffice.dataDesk.folder.'
      : dataDesk.lastError
        ? `Couldn't read the Data Desk: ${dataDesk.lastError}`
        : 'No open tickets assigned to you.';
    els.ddEmpty.hidden = dataDesk.tickets.length > 0 && !dataDesk.lastError;
  }

  // ---- the Work board -------------------------------------------------------------------------------------

  const DID_ICON = { task: '🧸', ticket: '🎫', note: '📝', flag: '🚩', read: '✓', draft: '✉️', file: '📁', planner: '🗓️', none: '·' };
  const TICKET_STATUS = { waiting: 'waiting for your OK', sending: 'sending', done: 'logged', failed: 'not sent', discarded: 'discarded' };
  const COUNCIL_KIND = { work: 'Work', message: 'Message', idea: 'Idea' };
  const COUNCIL_OUTCOME = { shipped: 'SHIP', revise: 'REVISE', held: 'HOLD', failed: 'unfinished', skipped: 'skipped' };

  /** @param {any} t @param {string} [label] */
  function workTaskRow(t, label) {
    const li = el('li', `work-task task-${t.status}`);
    li.append(el('div', 'work-task-title', `${t.id} · ${t.title}`));
    const meta = [label, TASK_LABEL[t.status] || t.status, t.from, t.tokens ? `${fmt(t.tokens)} tokens` : '', t.steps ? `${t.steps} step${t.steps === 1 ? '' : 's'}` : '', timeOf(t.at)];
    li.append(el('div', 'task-meta', meta.filter(Boolean).join(' · ')));
    if (t.council) li.append(el('div', 'council-label', `⚖️ ${t.council}`));
    if (t.check) li.append(el('div', 'council-label', t.check));
    if (t.result) li.append(el('p', 'work-result', t.result));
    else if (t.note && t.status !== 'done' && t.status !== 'queued') li.append(el('p', 'task-note', t.note));
    const actions = el('div', 'task-actions');
    if (t.canOk) actions.append(actionButton('OK', 'ok-task', t.id, 'primary'));
    if (t.canRetry) actions.append(actionButton(t.status === 'waiting' ? 'Continue' : 'Retry', 'retry', t.id, 'primary'));
    if (t.hasResult) actions.append(actionButton('Open result', 'open-result', t.id));
    if (t.canReply) actions.append(replyButton(t.assignee, t));
    if (actions.childElementCount) li.append(actions);
    return li;
  }

  /** @param {string} label @param {any[]} tasks */
  function workList(label, tasks) {
    const frag = document.createDocumentFragment();
    frag.append(el('div', 'work-label', label));
    const ul = el('ul', 'work-tasks');
    for (const t of tasks) ul.append(workTaskRow(t));
    frag.append(ul);
    return frag;
  }

  /** @param {any} b */
  function workBearCard(b) {
    const card = el('article', `work-bear status-${b.status}`);
    const head = el('div', 'work-bear-head');
    const open = actionButton('Open', 'open-bear', '');
    open.dataset.bear = b.id;
    head.append(avatar({ id: b.id, name: b.name, fur: b.fur }), el('strong', 'work-bear-name', b.name), el('span', `status-pill status-${b.status}`, STATUS_LABEL[b.status] || b.status), el('span', 'muted work-tokens', `${fmt(b.tokensToday)} tokens today`), open);
    card.append(head);
    if (b.now) {
      const ul = el('ul', 'work-tasks work-now');
      ul.append(workTaskRow(b.now, 'Doing now'));
      card.append(ul);
    } else {
      card.append(el('p', 'muted work-free', b.status === 'waiting' || b.status === 'error' ? b.statusText || STATUS_LABEL[b.status] : 'Free right now.'));
    }
    if (b.next.length) card.append(workList(`Up next (${b.next.length})`, b.next));
    if (b.done.length) card.append(workList(`Done today (${b.done.length})`, b.done));
    return card;
  }

  const BAU_GROUPS = [
    { title: 'Late or broken', statuses: ['problem', 'overdue', 'unknown'], open: true },
    { title: 'Due today', statuses: ['due', 'started'], open: true },
    { title: 'Due time passed: needs a mark', statuses: ['unconfirmed'], open: true },
    { title: 'Coming up', statuses: ['upcoming'], open: false },
    { title: 'Done or fine this period', statuses: ['done', 'ok', 'skipped'], open: false },
  ];
  /** Pieces you can mark yourself: done (you did it, or it's handled) or skipped this period. A mark can be undone. */
  const BAU_MARKABLE = ['problem', 'overdue', 'unknown', 'due', 'started', 'unconfirmed'];

  /** @param {string} label @param {string} pieceId @param {'done' | 'skipped' | 'undo'} status */
  function bauMarkButton(label, pieceId, status) {
    const button = el('button', 'btn small secondary', label);
    button.dataset.action = 'bau-mark';
    button.dataset.piece = pieceId;
    button.dataset.status = status;
    return button;
  }

  /** Bearistotle's routine work on the Work board: where every piece stands this period. @param {any} b */
  function bauSection(b) {
    const s = el('section', 'work-section work-bau');
    s.append(el('h3', '', `Routine work (BAU), with ${b.bearName}: ${b.headline}`));
    const checked = b.checking ? 'checking now…' : b.checkedAt ? `checked ${timeOf(b.checkedAt)}` : 'not checked yet';
    s.append(el('p', 'muted', `${b.items.length} pieces in the register · ${checked}${b.lastError ? ` · couldn't check: ${b.lastError}` : ''}`));
    if (b.problems.length) s.append(el('p', 'task-note', `The register has ${b.problems.length} problem(s): ${b.problems.slice(0, 3).join(' ')}`));
    const tools = el('div', 'task-actions');
    for (const [label, cmd] of [['Check now', 'bauCheck'], ['Morning round now', 'bauMorning'], ['Export to Excel', 'bauExport'], ['Open the register', 'bauOpen']]) {
      const button = el('button', 'btn small secondary', label);
      button.dataset.cmd = cmd;
      tools.append(button);
    }
    s.append(tools);
    for (const group of BAU_GROUPS) {
      const items = b.items.filter((/** @type {any} */ i) => group.statuses.includes(i.status));
      if (!items.length) continue;
      const details = /** @type {HTMLDetailsElement} */ (el('details', 'bau-group'));
      details.open = group.open;
      details.append(el('summary', '', `${group.title} (${items.length})`));
      const ul = el('ul', 'work-tasks');
      for (const i of items) {
        const li = el('li', `work-task bau-item bau-${i.status}`);
        li.append(
          el('div', 'work-task-title', `${i.id} · ${i.name}`),
          el('div', 'task-meta', [i.client, i.cadence, `due ${i.due}`, i.statusWord, i.prepared].filter(Boolean).join(' · ')),
        );
        if (i.evidence) li.append(el('p', 'work-result', i.evidence));
        if (BAU_MARKABLE.includes(i.status)) {
          const marks = el('div', 'task-actions');
          marks.append(bauMarkButton('Mark done', i.id, 'done'), bauMarkButton('Skip this time', i.id, 'skipped'));
          li.append(marks);
        } else if (i.marked) {
          const undo = el('div', 'task-actions');
          undo.append(bauMarkButton('Undo mark', i.id, 'undo'));
          li.append(undo);
        }
        ul.append(li);
      }
      details.append(ul);
      s.append(details);
    }
    const imp = b.improvements;
    s.append(el('h4', '', `This week's improvements: ${imp.items.length} of ${imp.perWeek}`));
    if (imp.items.length) {
      const ul = el('ul', 'work-tasks');
      for (const i of imp.items) {
        const li = el('li', 'work-task');
        li.append(el('div', 'work-task-title', `${i.pieceId} · ${i.title}`), el('div', 'task-meta', [i.status, `for ${i.forBear}`, i.id].join(' · ')));
        ul.append(li);
      }
      s.append(ul);
    } else {
      s.append(el('p', 'muted', `${b.bearName} proposes them in his Friday round; each goes to the council, then your in-tray.`));
    }
    if (b.round) {
      const r = b.round;
      s.append(el('h4', '', `${b.bearName}'s latest round: ${r.title} (${TASK_LABEL[r.status] || r.status}, ${timeOf(r.at)})`));
      if (r.result) s.append(el('p', 'work-result bau-round', r.result));
      const actions = el('div', 'task-actions');
      actions.append(actionButton('Open the round', 'open-result', r.taskId));
      s.append(actions);
    }
    return s;
  }

  function renderWork() {
    if (!work) {
      els.workBody.replaceChildren(el('p', 'muted', 'Loading…'));
      return;
    }
    els.workUsage.textContent = work.budget > 0 ? `Today: ${fmt(work.used)} of ${fmt(work.budget)} tokens` : `Today: ${fmt(work.used)} tokens`;

    const team = el('section', 'work-section');
    team.append(el('h3', '', 'The team'));
    const busy = work.bears.filter((/** @type {any} */ b) => b.now || b.next.length || b.done.length || b.tokensToday || b.status === 'waiting' || b.status === 'error');
    const quiet = work.bears.filter((/** @type {any} */ b) => !busy.includes(b));
    const grid = el('div', 'work-team');
    for (const b of busy) grid.append(workBearCard(b));
    team.append(grid);
    if (!busy.length) team.append(el('p', 'muted', 'Nobody has had any work yet today.'));
    if (quiet.length) team.append(el('p', 'muted work-quiet', `No work yet today: ${quiet.map((/** @type {any} */ b) => b.name).join(', ')}.`));

    const sections = [team];
    if (work.bau) sections.push(bauSection(work.bau));
    if (work.council) {
      const c = work.council;
      const council = el('section', 'work-section work-council');
      council.append(el('h3', '', `The council: ${c.open.length} with it now, ${c.today.length} verdict${c.today.length === 1 ? '' : 's'} today`));
      if (!c.open.length && !c.today.length) council.append(el('p', 'muted', 'Nothing for the council yet today. Finished work, messages and ideas go to it before your in-tray.'));
      const ul = el('ul', 'work-tasks');
      for (const o of c.open) {
        const li = el('li', 'work-task task-in_progress');
        li.append(el('div', 'work-task-title', `${o.id} · ${COUNCIL_KIND[o.kind] || o.kind}: ${o.title}`), el('div', 'task-meta', [`Round ${o.round}`, o.stage, `from ${o.bearName}`].join(' · ')));
        ul.append(li);
      }
      for (const d of c.today) {
        const li = el('li', `work-task council-outcome-${d.outcome}`);
        li.append(el('div', 'work-task-title', `${d.id} · ${COUNCIL_KIND[d.kind] || d.kind}: ${d.title}`), el('div', 'task-meta', [COUNCIL_OUTCOME[d.outcome] || d.outcome, timeOf(d.at)].join(' · ')), el('p', 'work-result', d.line));
        const actions = el('div', 'task-actions');
        const b = el('button', 'btn small secondary', "Council's review");
        b.dataset.action = 'open-council';
        b.dataset.case = d.id;
        actions.append(b);
        li.append(actions);
        ul.append(li);
      }
      council.append(ul);
      sections.push(council);
    }
    if (work.post.enabled) {
      const post = el('section', 'work-section');
      const n = work.post.emails.length;
      post.append(el('h3', '', `The post today: ${n} email${n === 1 ? '' : 's'}, ${work.post.rounds} round${work.post.rounds === 1 ? '' : 's'}, ${fmt(work.post.roundTokens)} tokens`));
      if (!n) post.append(el('p', 'muted', 'No email today yet.'));
      const list = el('ol', 'work-post');
      for (const e of work.post.emails) {
        const li = el('li', 'work-email');
        const head = el('div', 'work-email-head');
        head.append(el('span', 'work-time', e.time.slice(-5)), el('span', 'work-from', e.from), el('span', 'work-subject', e.subject), el('span', 'muted', e.id));
        const did = el('div', 'work-did');
        for (const d of e.did) {
          const label = d.status ? TASK_LABEL[d.status] || d.status : '';
          const status = d.tone === 'task' && label ? `, ${label.charAt(0).toLowerCase()}${label.slice(1)}` : '';
          const extra = d.taskId ? ` (${d.taskId}${status})` : d.tone === 'ticket' ? ` (${TICKET_STATUS[d.status] || d.status})` : '';
          did.append(el('span', `did did-${d.tone}${d.status ? ` did-${d.status}` : ''}`, `${DID_ICON[d.tone] || ''} ${d.text}${extra}`));
        }
        li.append(head, did);
        list.append(li);
      }
      post.append(list);
      sections.push(post);
    }

    const act = el('section', 'work-section');
    act.append(el('h3', '', 'Activity log: today, newest first'));
    const ol = el('ol', 'work-activity');
    for (const a of work.activity.slice(0, activityShown)) {
      const li = el('li', `act act-${a.type}`);
      li.append(
        el('span', 'work-time', timeOf(a.ts)),
        avatar({ id: a.bearId, name: a.bearName, fur: a.fur }),
        el('span', 'act-bear', a.bearName),
        el('span', 'act-text', `${a.taskId ? `${a.taskId} · ` : ''}${a.text}`),
        el('span', 'muted act-tokens', a.tokens ? `${fmt(a.tokens)} tokens` : ''),
      );
      ol.append(li);
    }
    act.append(ol);
    if (!work.activity.length) act.append(el('p', 'muted', 'Nothing logged today yet.'));
    if (work.activity.length > activityShown) {
      const more = el('button', 'btn small secondary', `Show more (${work.activity.length - activityShown})`);
      more.dataset.action = 'work-more';
      act.append(more);
    }
    sections.push(act);
    els.workBody.replaceChildren(...sections);
  }

  // ---- side panel -----------------------------------------------------------------------------------------

  /** @param {string} bearId */
  function openDrawer(bearId) {
    if (!bears.some((b) => b.id === bearId)) return;
    const switching = selected !== bearId || els.drawer.hidden;
    selected = bearId;
    persist();
    els.drawer.hidden = false;
    document.body.classList.add('drawer-open');
    if (switching) {
      detailKeys = {};
      for (const list of [els.drawerQueued, els.drawerRecent, els.drawerLog]) list.replaceChildren();
      els.drawerCurrent.replaceChildren(el('p', 'muted', 'Loading…'));
      els.drawerNotes.textContent = '';
      els.taskInput.value = drafts[bearId] || '';
      els.sendHint.textContent = '';
      if (replyTo && replyTo.bearId !== bearId) cancelReply();
    }
    renderDrawerHeader();
    renderLook();
    resize();
    vscode.postMessage({ type: 'select', bearId });
  }

  function closeDrawer() {
    const wasOpen = !els.drawer.hidden;
    selected = null;
    if (replyTo) cancelReply();
    persist();
    els.drawer.hidden = true;
    document.body.classList.remove('drawer-open');
    resize();
    if (wasOpen) vscode.postMessage({ type: 'select', bearId: null });
  }

  function renderDrawerHeader() {
    const bear = bears.find((b) => b.id === selected);
    if (!bear) return;
    const status = STATUS_LABEL[bear.status] ? bear.status : 'idle';
    els.drawerName.textContent = bear.name;
    els.drawerRole.textContent = bear.role;
    els.drawerStatus.textContent = STATUS_LABEL[status];
    els.drawerStatus.className = `status-pill status-${status}`;
    els.drawerStatusText.textContent = bear.statusText || DEFAULT_TEXT[status];
    els.drawerMood.textContent = sim.mood(bear.id);
    els.drawerModel.replaceChildren(document.createTextNode(bear.model), ...(bear.modelNote ? [el('span', 'muted', ` (${bear.modelNote})`)] : []));
    els.drawerShift.textContent = bear.nightShift ? 'Night shift: in the office around the clock' : hoursText();
    const run = bear.run;
    els.drawerTokens.textContent = run ? `${fmt(bear.tokensToday)} (this task: ${fmt(run.tokens)} of ${fmt(run.maxTokens)}, step ${run.steps} of ${run.maxSteps})` : fmt(bear.tokensToday);
    els.drawerStop.hidden = !run || !!office.demo;
    // The task it's waiting on gets its button right under its message.
    const held = bear.heldTask;
    els.drawerContinue.hidden = !held || !!office.demo;
    if (held) {
      els.drawerContinue.textContent = held.status === 'waiting' ? 'Continue' : 'Retry';
      els.drawerContinue.dataset.task = held.id;
      els.drawerContinue.title = `Start ${held.id} “${held.title}” again with a fresh allowance`;
    }
    els.drawerClear.hidden = !bear.held;
    els.drawerClear.classList.toggle('secondary', !!held);
    els.drawerClear.title = held ? `Leave ${held.id} for now; ${bear.name} picks up other work` : `${bear.name} picks up work again`;
    const actx = /** @type {CanvasRenderingContext2D} */ (els.drawerAvatar.getContext('2d'));
    actx.imageSmoothingEnabled = false;
    actx.clearRect(0, 0, els.drawerAvatar.width, els.drawerAvatar.height);
    const sp = art.bearSprite({ fur: bear.fur, accessory: bear.accessory, sash: bear.sash }, 'stand', 'happy', null);
    if (sp && sp.canvas) {
      const scale = Math.min(els.drawerAvatar.width / sp.w, els.drawerAvatar.height / sp.h);
      actx.drawImage(sp.canvas, (els.drawerAvatar.width - sp.w * scale) / 2, (els.drawerAvatar.height - sp.h * scale) / 2, sp.w * scale, sp.h * scale);
    }
  }

  function renderLook() {
    const bear = bears.find((b) => b.id === selected);
    if (!bear) return;
    els.furSwatches.replaceChildren(
      ...FURS.map((fur) => {
        const b = el('button', `swatch${fur.toUpperCase() === String(bear.fur).toUpperCase() ? ' on' : ''}`);
        b.dataset.action = 'fur';
        b.dataset.value = fur;
        b.title = fur;
        b.setAttribute('aria-label', `Fur ${fur}`);
        b.style.setProperty('--swatch', fur);
        return b;
      }),
    );
    els.accessoryPicker.replaceChildren(
      ...art.ACCESSORY_NAMES.map((name) => {
        const b = el('button', `chip${name === bear.accessory ? ' on' : ''}`, ACCESSORY_LABEL[name] || name);
        b.dataset.action = 'accessory';
        b.dataset.value = name;
        return b;
      }),
    );
  }

  /**
   * @param {any} task
   * @param {{ showResult?: boolean, showBody?: boolean, noRetry?: boolean }} options
   */
  function taskItem(task, options) {
    const li = el('li', `task task-${task.status}`);
    const head = el('div', 'task-head');
    head.append(el('span', `task-status ts-${task.status}`, TASK_LABEL[task.status] || task.status), el('span', 'task-title', task.title));
    li.append(head);
    const meta = [task.id, `from ${task.createdBy}`];
    if (task.steps) meta.push(`${task.steps} step${task.steps === 1 ? '' : 's'}`);
    if (task.tokensUsed) meta.push(`${fmt(task.tokensUsed)} tokens`);
    meta.push(timeOf(task.updatedAt));
    li.append(el('div', 'task-meta', meta.filter(Boolean).join(' · ')));
    if (options.showBody && task.body) li.append(el('p', 'task-body', task.body));
    if (task.note) li.append(el('p', 'task-note', task.note));
    if (options.showResult && task.result) li.append(el('p', 'task-result', task.result + (task.resultTruncated ? '…' : '')));
    const actions = el('div', 'task-actions');
    if (task.canRetry && !options.noRetry) actions.append(actionButton(task.status === 'waiting' ? 'Continue' : 'Retry', 'retry', task.id, 'primary'));
    if (task.canReply && selected) actions.append(replyButton(selected, task));
    if (task.canCancel) actions.append(actionButton('Cancel', 'cancel', task.id));
    if (task.result) actions.append(actionButton('Open result', 'open-result', task.id));
    if (actions.childElementCount) li.append(actions);
    return li;
  }

  /**
   * Reply: puts the bear's text box in reply mode for this task.
   * @param {string} bearId @param {{ id: string, title: string, status: string }} task
   */
  function replyButton(bearId, task) {
    const b = actionButton('Reply', 'reply', task.id);
    b.dataset.bear = bearId;
    b.dataset.title = task.title;
    b.dataset.status = task.status;
    b.title = task.status === 'done' ? 'Reply with a follow-up: the bear gets your reply and its result' : 'Add a note to this task; if it stopped, it carries on with it';
    return b;
  }

  /** @param {string} bearId @param {string} taskId @param {string} title @param {string} status */
  function startReply(bearId, taskId, title, status) {
    if (!bears.some((b) => b.id === bearId)) return;
    openDrawer(bearId);
    replyTo = { bearId, taskId, title, status };
    const name = (bears.find((b) => b.id === bearId) || {}).name || 'the bear';
    els.taskLabel.textContent = `Reply to ${name}`;
    els.replyText.textContent =
      status === 'done'
        ? `About ${taskId} “${title}”. ${name} gets your reply and the result, as a new task.`
        : status === 'queued' || status === 'proposed'
          ? `About ${taskId} “${title}”. Your reply is added to the task before ${name} starts it.`
          : `About ${taskId} “${title}”. ${name} carries on with it, with your reply.`;
    els.replyBar.hidden = false;
    els.taskInput.placeholder = 'Your reply, for example "Keep going, but just the totals by retailer." Ctrl+Enter sends.';
    els.sendBtn.textContent = status === 'done' ? 'Send reply' : status === 'queued' || status === 'proposed' ? 'Add to task' : 'Reply and continue';
    els.askBtn.hidden = true;
    els.sendHint.textContent = '';
    els.taskInput.focus();
  }

  function cancelReply() {
    replyTo = null;
    els.taskLabel.textContent = 'Ask or give a job';
    els.replyBar.hidden = true;
    els.taskInput.placeholder = 'A question to ask, or a job to give. The first line becomes the title. Ctrl+Enter gives the job.';
    els.sendBtn.textContent = 'Give a job';
    els.askBtn.hidden = false;
  }

  /**
   * @param {string} key
   * @param {any} data
   * @param {() => void} render
   */
  function section(key, data, render) {
    const json = JSON.stringify(data);
    if (detailKeys[key] === json) return;
    detailKeys[key] = json;
    render();
  }

  /** @param {any} detail */
  function renderDetail(detail) {
    section('current', detail.current, () => {
      const cur = detail.current;
      const waiting = !!cur && cur.status !== 'in_progress';
      els.drawerCurrentTitle.textContent = waiting ? 'Waiting for you' : 'Current task';
      // The header's Continue or Retry already starts a waiting task again, so the card doesn't repeat it.
      els.drawerCurrent.replaceChildren(cur ? taskItem(cur, { showBody: true, noRetry: waiting }) : el('p', 'muted', 'Nothing right now.'));
    });
    section('queued', detail.queued, () => {
      els.drawerQueued.replaceChildren(...detail.queued.map((/** @type {any} */ t) => taskItem(t, { showBody: true })));
      if (!detail.queued.length) els.drawerQueued.append(el('li', 'muted empty-row', 'Nothing queued.'));
    });
    section('recent', detail.recent, () => {
      els.drawerRecent.replaceChildren(...detail.recent.map((/** @type {any} */ t) => taskItem(t, { showResult: true })));
      if (!detail.recent.length) els.drawerRecent.append(el('li', 'muted empty-row', 'No finished tasks yet.'));
    });
    section('log', detail.log, () => {
      const rows = detail.log
        .slice()
        .reverse()
        .map((/** @type {any} */ entry) => {
          const li = el('li', `log-row log-${entry.type}`);
          const time = new Date(entry.ts);
          li.append(
            el('span', 'log-time', Number.isNaN(time.getTime()) ? '' : time.toLocaleTimeString()),
            el('span', 'log-type', entry.type.replace('_', ' ')),
            el('span', 'log-text', entry.text + (entry.tokens ? ` (${fmt(entry.tokens)} tokens)` : '')),
          );
          return li;
        });
      els.drawerLog.replaceChildren(...rows);
      if (!rows.length) els.drawerLog.append(el('li', 'muted empty-row', 'Nothing logged yet.'));
    });
    section('notes', [detail.notes, detail.notesTokens], () => {
      els.drawerNotes.textContent = detail.notes || '(empty)';
      els.drawerNotesSize.textContent = `(about ${fmt(detail.notesTokens)} tokens)`;
    });
  }

  /** Gives the job (or sends the reply), or with mode "ask", asks the bear a question. @param {'job' | 'ask'} [mode] */
  function sendTask(mode = 'job') {
    if (!selected) return;
    const text = els.taskInput.value.trim();
    if (!text) {
      els.sendHint.textContent = replyTo ? 'Type your reply first.' : mode === 'ask' ? 'Type your question first.' : 'Type the job first.';
      els.taskInput.focus();
      return;
    }
    els.sendBtn.disabled = true;
    els.askBtn.disabled = true;
    els.sendHint.textContent = 'Sending…';
    if (replyTo && replyTo.bearId === selected) vscode.postMessage({ type: 'replyTask', taskId: replyTo.taskId, text });
    else vscode.postMessage({ type: 'sendTask', bearId: selected, text, mode });
    setTimeout(() => {
      els.sendBtn.disabled = !office.hasWorkspace;
      els.askBtn.disabled = !office.hasWorkspace;
    }, 800);
  }

  // ---- messages from the extension ---------------------------------------------------------------------------

  /** @param {any[]} list */
  function applyBears(list) {
    if (!Array.isArray(list)) return;
    bears = list;
    sim.setBears(list);
    if (pendingRestore && list.length) {
      sim.restore(pendingRestore);
      pendingRestore = null;
    }
    if (selected && !bears.some((b) => b.id === selected)) closeDrawer();
    else if (selected && !els.drawer.hidden) {
      renderDrawerHeader();
      renderLook();
    }
  }

  /** @param {any[] | null} items */
  function applyLayout(items) {
    if (buildMode && layoutDirty) return;
    const next = Array.isArray(items) && items.length ? items.map((i) => ({ ...i })) : world.defaultLayout();
    // Our own save comes back through the file watcher; nothing to do if it's what we already have.
    if (JSON.stringify(next) === JSON.stringify(layout)) return;
    layout = next;
    sim.setLayout(layout);
    layout = sim.layout;
    staticKey = '';
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg.type !== 'string') return;
    switch (msg.type) {
      case 'snapshot':
        office = { ...office, ...msg.office };
        applyPalette();
        usage = msg.usage || usage;
        board = Array.isArray(msg.board) ? msg.board : [];
        inTray = Array.isArray(msg.inTray) ? msg.inTray : [];
        mail = msg.mail || mail;
        dataDesk = msg.dataDesk || dataDesk;
        sim.setHours(office.hours);
        applyLayout(msg.layout);
        applyBears(msg.bears);
        renderOffice();
        renderUsage();
        renderPills();
        if (selected) openDrawer(selected);
        break;
      case 'bears':
        applyBears(msg.bears);
        break;
      case 'board':
        board = Array.isArray(msg.board) ? msg.board : [];
        renderPills();
        if (!els.boardOverlay.hidden) renderBoardList();
        break;
      case 'usage':
        usage = msg.usage || usage;
        renderUsage();
        break;
      case 'office':
        office = { ...office, ...msg.office };
        applyPalette();
        sim.setHours(office.hours);
        renderOffice();
        if (selected) renderDrawerHeader();
        break;
      case 'layout':
        applyLayout(msg.layout);
        break;
      case 'inTray':
        inTray = Array.isArray(msg.items) ? msg.items : [];
        renderPills();
        if (!els.trayOverlay.hidden) renderTrayList();
        break;
      case 'mail':
        mail = msg.mail || mail;
        break;
      case 'dataDesk':
        dataDesk = msg.dataDesk || dataDesk;
        if (!els.ddOverlay.hidden) renderDataDesk();
        break;
      case 'work':
        work = msg.work || null;
        if (!els.workOverlay.hidden) renderWork();
        break;
      case 'show':
        if (msg.overlay === 'work' || msg.overlay === 'tray' || msg.overlay === 'board') openOverlay(msg.overlay);
        break;
      case 'event':
        if (msg.event) {
          const e = msg.event;
          sim.event(e);
          if (e.kind === 'taskEnded' && e.outcome === 'done' && (!e.createdBy || e.createdBy === 'you')) cinematic(e.bearId);
          if (msg.event.kind === 'taskStarted' && sim.bears.get(msg.event.bearId)) brewUntil = 0;
        }
        break;
      case 'detail':
        if (msg.detail && msg.detail.bearId === selected) renderDetail(msg.detail);
        break;
      case 'sent':
        if (msg.bearId === selected) {
          els.taskInput.value = '';
          els.sendHint.textContent = !msg.replyTo
            ? `Sent as ${msg.taskId}.`
            : msg.followUp
              ? `Sent as ${msg.taskId}, following up ${msg.replyTo}.`
              : msg.continued
                ? `Added to ${msg.taskId}, and it's going again.`
                : `Added to ${msg.taskId}.`;
          if (msg.replyTo) cancelReply();
        }
        delete drafts[msg.bearId];
        persist();
        break;
    }
  });

  // ---- buttons and keys ----------------------------------------------------------------------------------------

  document.addEventListener('click', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    const cmd = /** @type {HTMLElement | null} */ (target.closest('[data-cmd]'));
    if (cmd) {
      vscode.postMessage({ type: 'command', command: cmd.dataset.cmd });
      return;
    }
    const actionEl = /** @type {HTMLElement | null} */ (target.closest('[data-action]'));
    if (!actionEl) return;
    const action = actionEl.dataset.action || '';
    const taskId = actionEl.dataset.task || '';
    switch (action) {
      case 'camera-home':
        camHomeGlide();
        break;
      case 'build':
        setBuildMode(!buildMode);
        break;
      case 'build-done':
        setBuildMode(false);
        break;
      case 'build-reset':
        resetLayout();
        break;
      case 'add-item':
        addItem(actionEl.dataset.type || '');
        break;
      case 'sound':
        if (!audio) {
          try {
            audio = new AudioContext();
          } catch {
            audio = null;
          }
        }
        office.sound = !office.sound;
        renderOffice();
        vscode.postMessage({ type: 'setSound', on: office.sound });
        if (office.sound) sound('chime');
        break;
      case 'board':
        openOverlay('board');
        break;
      case 'intray':
        openOverlay('tray');
        break;
      case 'work':
        openOverlay('work');
        break;
      case 'work-more':
        activityShown += 120;
        renderWork();
        break;
      case 'ok-task':
        actionEl.setAttribute('disabled', 'true');
        vscode.postMessage({ type: 'okTasks', taskIds: [taskId] });
        break;
      case 'bau-mark':
        actionEl.setAttribute('disabled', 'true');
        vscode.postMessage({ type: 'bauMark', pieceId: actionEl.dataset.piece, status: actionEl.dataset.status });
        break;
      case 'close-overlay':
        closeOverlays();
        break;
      case 'mark-all-read':
        vscode.postMessage({ type: 'markAllRead' });
        break;
      case 'mark-read':
        vscode.postMessage({ type: 'markRead', taskId });
        break;
      case 'ok-plan':
        vscode.postMessage({ type: 'okPlan', taskIds: (actionEl.dataset.tasks || '').split(',').filter(Boolean) });
        break;
      case 'drop-proposal':
        vscode.postMessage({ type: 'dropProposal', taskId });
        break;
      case 'approve':
        actionEl.setAttribute('disabled', 'true');
        vscode.postMessage({ type: 'approve', approvalId: actionEl.dataset.approval });
        break;
      case 'dismiss-approval':
        vscode.postMessage({ type: 'dismissApproval', approvalId: actionEl.dataset.approval });
        break;
      case 'datadesk':
        openOverlay('dd');
        break;
      case 'open-bear':
        closeOverlays();
        openDrawer(actionEl.dataset.bear || '');
        break;
      case 'close':
        closeDrawer();
        break;
      case 'send':
        sendTask();
        break;
      case 'ask':
        sendTask('ask');
        break;
      case 'stop':
        vscode.postMessage({ type: 'stopBear', bearId: selected });
        break;
      case 'clear':
        vscode.postMessage({ type: 'clearBear', bearId: selected });
        break;
      case 'retry':
        vscode.postMessage({ type: 'retryTask', taskId });
        break;
      case 'reply':
        closeOverlays();
        startReply(actionEl.dataset.bear || '', taskId, actionEl.dataset.title || taskId, actionEl.dataset.status || '');
        break;
      case 'cancel-reply':
        cancelReply();
        break;
      case 'cancel':
        vscode.postMessage({ type: 'cancelTask', taskId });
        break;
      case 'open-result':
        vscode.postMessage({ type: 'openResult', taskId });
        break;
      case 'open-task-file':
        if (actionEl.dataset.path) vscode.postMessage({ type: 'openTaskFile', taskId, path: actionEl.dataset.path });
        break;
      case 'file-result':
        actionEl.setAttribute('disabled', 'true');
        vscode.postMessage({ type: 'fileResult', taskId });
        break;
      case 'open-council':
        if (actionEl.dataset.case) vscode.postMessage({ type: 'openCouncil', caseId: actionEl.dataset.case });
        break;
      case 'open-persona':
      case 'open-notes':
      case 'open-log':
        vscode.postMessage({ type: 'openFile', bearId: selected, which: action.slice(5) });
        break;
      case 'fur':
        vscode.postMessage({ type: 'customise', bearId: selected, fur: actionEl.dataset.value });
        break;
      case 'accessory':
        vscode.postMessage({ type: 'customise', bearId: selected, accessory: actionEl.dataset.value });
        break;
    }
  });

  document.addEventListener('keydown', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    noteInput();
    if (event.key === 'Escape') {
      if (dragFurniture) {
        dragFurniture.item.x = dragFurniture.start.x;
        dragFurniture.item.y = dragFurniture.start.y;
        dragFurniture = null;
      } else if (anyOverlayOpen()) closeOverlays();
      else if (buildMode) setBuildMode(false);
      else if (selected) closeDrawer();
      else if (cam.tz > 1.0001) camHomeGlide();
      return;
    }
    // + and - zoom in and out, 0 shows the whole office (not while typing).
    const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
    if (!typing && !event.ctrlKey && !event.metaKey && !event.altKey && !anyOverlayOpen()) {
      if (event.key === '+' || event.key === '=') camZoomBy(1.3);
      else if (event.key === '-' || event.key === '_') camZoomBy(1 / 1.3);
      else if (event.key === '0') camHomeGlide();
    }
    if (target === els.taskInput && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      sendTask();
    }
  });

  els.taskInput.addEventListener('input', () => {
    if (selected) {
      drafts[selected] = els.taskInput.value;
      persist();
    }
  });

  // A debug hook for the headless preview checks; harmless in VS Code.
  /** @type {any} */ (window).__teddy = {
    sim,
    get layout() {
      return layout;
    },
    view,
    base,
    hd,
    worldSize: () => [worldCanvas.width, worldCanvas.height],
    camera: {
      get state() {
        return { z: cam.z, tz: cam.tz, fx: cam.fx, fy: cam.fy, follow: cam.follow, room: cam.room, cine: !!cam.cine, pan: !!cam.pan };
      },
    },
  };

  renderOffice();
  renderUsage();
  renderPills();
  requestAnimationFrame(frame);
  vscode.postMessage({ type: 'ready' });
})();
