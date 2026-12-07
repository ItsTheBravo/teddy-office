// @ts-check
// Teddy Office life: what each bear is doing, where it's walking, and why. Status from the extension decides
// work (thinking/working at its desk, waving when it needs you, dizzy on error); events are acted out (handing
// work over, celebrating, pinning notes); otherwise needs (energy, chat, fun) pick little activities.
// Everything here is make-believe except the status and events, which come from real tasks. No DOM.
'use strict';

(function (root) {
  const T = /** @type {any} */ ((root.Teddy = root.Teddy || {}));
  const W = () => T.world;

  const SPEED = 34;
  const HURRY = 60;

  const SMALL_TALK = [
    ['Morning! ☀️', 'Morning! Honey on toast again?'],
    ['This coffee is un-bear-ably good.', 'Paws-itively!'],
    ['Any plans for the weekend?', 'Hibernating. Obviously.'],
    ['Did you see the new DAX functions?', 'Ooh, show me later!'],
    ['Who jammed the printer?', 'Not me. Probably Mortimer.'],
    ["How's your day going?", 'Busy as a bee. Wait…'],
    ['Is it Friday yet?', 'Bear with me…'],
    ['I could murder a honey bun.', 'Same. 🍯'],
    ['Have you tried the new sofa?', 'Best nap of my life.'],
    ['Big week?', 'Un-bear-lievable, honestly.'],
    ['Got a minute later?', 'For you? Always.'],
    ['Nice slides yesterday!', 'Bar charts only. No pies.'],
    ['Did someone water the plants?', 'I gave them a pep talk.'],
    ['What are you reading?', 'Something about Fabric. 🧵'],
    ['That stand-up ran long.', 'Sit-down next time?'],
    ['Have you seen my mug?', 'The one with the honey pot?'],
  ];
  const COUNCIL_TALK = [
    ['SHIP or REVISE?', 'HOLD that thought.'],
    ["Where's the evidence?", 'Elementary, my dear bear.'],
    ['Does it sound like us?', 'Fewer buzzwords, please.'],
    ["What's the opportunity cost?", 'A nap, at least.'],
    ['Steelman it for me.', 'Steel-bear, surely?'],
  ];

  const BUSY = new Set(['thinking', 'working']);

  function makeBear(view, rand) {
    let phase = 0;
    for (let i = 0; i < view.id.length; i++) phase = (phase * 31 + view.id.charCodeAt(i)) % 2200;
    return {
      id: view.id,
      view,
      present: false,
      x: W().OUTSIDE.x,
      y: W().OUTSIDE.y,
      face: 'front',
      heading: null,
      phase: phase / 1000,
      seat: null,
      seatKind: null,
      path: null,
      speed: SPEED,
      plan: [],
      step: null,
      stepUntil: 0,
      planKind: 'none',
      needs: { energy: 50 + rand() * 50, social: 25 + rand() * 70, fun: 25 + rand() * 70 },
      bubble: null,
      icon: null,
      iconUntil: 0,
      held: null,
      blinkUntil: 0,
      nextBlink: 1 + rand() * 4,
      walkTime: 0,
      lifted: false,
      wave: false,
      napping: false,
      reading: false,
      celebrateUntil: 0,
      happyUntil: 0,
      chat: null,
      reserved: null,
      arriveAt: null,
      awayUntilOpen: false,
    };
  }

  class Office {
    constructor(opts) {
      this.rand = (opts && opts.rand) || Math.random;
      this.clock = (opts && opts.clock) || (() => new Date());
      this.bears = new Map();
      this.order = [];
      this.layout = W().defaultLayout();
      this.grid = W().buildGrid(this.layout);
      this.spots = W().spotsFor(this.layout);
      this.homes = new Map();
      this.reservations = new Map();
      this.hours = { days: [1, 2, 3, 4, 5], start: 9 * 60, end: 17 * 60 };
      this.time = 0;
      this.particles = [];
      this.onSound = (opts && opts.onSound) || (() => undefined);
      this.onLayoutChanged = (opts && opts.onLayoutChanged) || (() => undefined);
      this.wasOpen = null;
    }

    // ---- inputs ---------------------------------------------------------------------------------

    isOpen() {
      return W().isOpen(this.clock(), this.hours);
    }

    setHours(hours) {
      if (hours && Array.isArray(hours.days)) this.hours = hours;
    }

    /** New furniture layout (or null for the default). Re-seats bears whose home moved. */
    setLayout(items) {
      this.layout = items && items.length ? items.map((i) => ({ ...i })) : W().defaultLayout();
      this.rehome();
    }

    rehome() {
      const configs = this.order.map((id) => this.bears.get(id)).map((b) => ({ id: b.id, home: b.view.home, accessory: b.view.accessory }));
      const result = W().assignHomes(this.layout, configs);
      this.layout = result.layout;
      this.grid = W().buildGrid(this.layout);
      this.spots = W().spotsFor(this.layout);
      this.homes = result.homes;
      if (result.added) this.onLayoutChanged(this.layout);
      const seatGone = (seat) => !this.spots.some((s) => s.seat && s.seat.x === seat.x && s.seat.y === seat.y);
      const leadsToGoneSeat = (step) => !!(step && step.do === 'goto' && step.to && typeof step.to === 'object' && step.to.seat && seatGone(step.to.seat));
      for (const bear of this.bears.values()) {
        if (bear.lifted) continue;
        // Only bears whose chair moved away, or who now stand inside furniture, are moved.
        const seat = bear.seat;
        if (seat && seatGone(seat)) {
          // Its chair was moved: it stands up where it was and carries on from there.
          bear.seat = null;
          bear.seatKind = null;
          Object.assign(bear, W().nearestFree(this.grid, bear.x, bear.y));
          if (bear.planKind !== 'event') this.abort(bear);
        } else if (!bear.seat && bear.present && !W().walkable(this.grid, bear.x, bear.y)) {
          Object.assign(bear, W().nearestFree(this.grid, bear.x, bear.y));
        }
        if (bear.planKind !== 'event' && [bear.step, ...bear.plan].some(leadsToGoneSeat)) {
          this.abort(bear);
        } else if (bear.step && bear.step.do === 'goto' && bear.step.target) {
          // Re-plan the walk on the new floor plan.
          const t = bear.step.target;
          bear.path = W().findPath(this.grid, { x: bear.x, y: bear.y }, { x: t.x, y: t.y }) || [{ x: t.x, y: t.y }];
        }
      }
    }

    /** Bear views from the extension. Adds, removes and updates bears, and reacts to status changes. */
    setBears(views) {
      const ids = views.map((v) => v.id);
      let rosterChanged = ids.join('|') !== this.order.join('|');
      for (const id of [...this.bears.keys()]) {
        if (!ids.includes(id)) {
          this.release(this.bears.get(id));
          this.bears.delete(id);
        }
      }
      for (const view of views) {
        let bear = this.bears.get(view.id);
        if (!bear) {
          bear = makeBear(view, this.rand);
          this.bears.set(view.id, bear);
          bear.firstSeen = true;
          continue;
        }
        const before = bear.view;
        bear.view = view;
        if (before.home !== view.home) rosterChanged = true;
        if (before.status !== view.status) this.statusChanged(bear, before.status);
        else if (before.statusText !== view.statusText && view.statusText && BUSY.has(view.status)) this.say(bear, view.statusText, 4);
      }
      this.order = ids;
      if (rosterChanged) this.rehome();
      for (const bear of this.bears.values()) {
        if (bear.firstSeen) {
          bear.firstSeen = false;
          this.placeAtStart(bear);
        }
      }
    }

    statusChanged(bear, previous) {
      const s = bear.view.status;
      bear.wave = false;
      if (BUSY.has(s) && !BUSY.has(previous)) {
        if (!bear.present) this.arrive(bear, true);
        else if (bear.planKind !== 'event') this.abort(bear);
      } else if (s === 'waiting' || s === 'error') {
        if (!bear.present) this.arrive(bear, true);
        else if (bear.planKind !== 'event') this.abort(bear);
      } else if (BUSY.has(previous) && bear.planKind === 'work') {
        this.abort(bear);
      }
    }

    /** Something to act out: taskStarted, taskEnded, handoff, post, mailCheck, mailBack, standup, planReady, planOk. */
    event(e) {
      const bear = this.bears.get(e.bearId);
      if (!bear || bear.lifted) return;
      if (!bear.present) this.arrive(bear, true);
      if (e.kind === 'taskStarted') {
        this.say(bear, 'On it! ✏️', 2.5);
      } else if (e.kind === 'taskEnded' && e.outcome === 'done' && e.createdBy === e.bearId) {
        // A standing duty (the post round), or the council's verdict: no one to deliver it to.
        this.say(bear, e.note || 'Post sorted! 📮', 2.5);
      } else if (e.kind === 'taskEnded' && e.outcome === 'done') {
        this.celebrate(bear);
        // Work for you goes to the council table first when the council reviews it.
        const toCouncil = e.createdBy === 'council';
        const toBear = !toCouncil && e.createdBy && e.createdBy !== 'you';
        const target = toCouncil ? this.spots.find((s) => s.kind === 'council') || this.spot('inTray') : toBear ? this.homes.get(e.createdBy) : this.spot('inTray');
        const toName = toBear ? (this.bears.get(e.createdBy) || { view: { name: '' } }).view.name : '';
        if (target) {
          this.runPlan(bear, 'event', [
            { do: 'wait', secs: 1.6 },
            { do: 'hold', item: 'paper' },
            { do: 'goto', to: this.beside(target), hurry: true },
            { do: 'face', face: 'back' },
            { do: 'say', text: e.note || (toCouncil ? 'For the council! ⚖️' : toName ? `Here you go, ${toName}!` : 'Done! For your in-tray. 📥'), secs: 2.5 },
            { do: 'wait', secs: 1.4 },
            { do: 'hold', item: null },
          ]);
        }
      } else if (e.kind === 'handoff' && e.otherId) {
        const other = this.bears.get(e.otherId);
        const target = other && other.present ? { x: other.x, y: other.y } : this.homes.get(e.otherId);
        if (target) {
          this.runPlan(bear, 'event', [
            { do: 'hold', item: 'paper' },
            { do: 'goto', to: this.beside(target), hurry: true },
            { do: 'say', text: `For you, ${other ? other.view.name : 'friend'}!`, secs: 2.5 },
            { do: 'wait', secs: 1.6 },
            { do: 'hold', item: null },
          ]);
          if (other) {
            other.icon = 'note';
            other.iconUntil = this.time + 6;
          }
        }
      } else if (e.kind === 'post') {
        const board = this.spot('corkboard');
        if (board) {
          this.runPlan(bear, 'event', [
            { do: 'hold', item: 'paper' },
            { do: 'goto', to: board },
            { do: 'face', face: 'back' },
            { do: 'wait', secs: 1.8 },
            { do: 'hold', item: null },
            { do: 'say', text: 'Pinned it! 📌', secs: 2 },
            { do: 'wait', secs: 1 },
          ]);
        }
      } else if (e.kind === 'mailCheck') {
        const post = this.spot('post');
        if (post) {
          // Waits at the post box until the extension says what came (mailBack).
          this.runPlan(bear, 'event', [
            { do: 'goto', to: post, hurry: true },
            { do: 'face', face: 'back' },
            { do: 'say', text: 'Checking the post… 📮', secs: 2.5 },
            { do: 'wait', secs: 240 },
          ]);
        }
      } else if (e.kind === 'mailBack') {
        const home = this.homes.get(bear.id);
        const count = e.count || 0;
        /** @type {any[]} */
        const steps = e.error
          ? [{ do: 'dizzy', secs: 2 }, { do: 'say', text: "The post box is stuck! I'll try again later.", secs: 3 }]
          : count > 0
            ? [{ do: 'hold', item: 'mail' }, { do: 'say', text: count === 1 ? 'One new email!' : `${count} new emails!`, secs: 2.5 }]
            : [{ do: 'say', text: 'Nothing new.', secs: 2 }];
        if (home) steps.push({ do: 'goto', to: home, sit: !!home.seat, hurry: count > 0 });
        if (count > 0) steps.push({ do: 'wait', secs: 1.5 }, { do: 'hold', item: null });
        this.runPlan(bear, 'event', steps);
      } else if (e.kind === 'standup') {
        this.standup(bear, e.where === 'screen', e.title || '');
      } else if (e.kind === 'planReady') {
        this.standup(bear, false, '');
        const tray = this.spot('inTray');
        if (tray) {
          bear.plan.push(
            { do: 'hold', item: 'paper' },
            { do: 'goto', to: this.beside(tray), hurry: true },
            { do: 'face', face: 'back' },
            { do: 'say', text: "Today's plan is in your in-tray! 📋", secs: 3 },
            { do: 'wait', secs: 1.5 },
            { do: 'hold', item: null },
          );
        }
      } else if (e.kind === 'planOk') {
        for (const b of this.bears.values()) if (b.present) b.happyUntil = this.time + 4;
        this.say(bear, e.count ? 'Thanks! Off we go! 🐾' : 'Thanks!', 3);
      }
    }

    /** The team gathers: at the Data Desk screen for new tickets, or round the meeting table for the morning plan. */
    standup(lead, atScreen, tickets) {
      const spots = this.spots.filter((s) => s.kind === 'standup');
      const screen = this.spot('bigScreen');
      const team = [lead, ...[...this.bears.values()].filter((b) => b !== lead && b.present && !b.lifted && b.planKind !== 'event' && b.view.home !== 'council' && !BUSY.has(b.view.status))].slice(0, spots.length);
      team.forEach((b, i) => {
        /** @type {any[]} */
        const steps = [{ do: 'goto', to: spots[i], hurry: true }, { do: 'face', face: atScreen ? 'back' : spots[i].face }];
        if (b === lead) {
          steps.push({ do: 'wait', secs: 1.5 }, { do: 'say', text: atScreen ? `New on the Data Desk: ${tickets}!` : "Morning, all! Here's today's plan.", secs: 3.5 });
          if (atScreen && screen) steps.push({ do: 'wait', secs: 3 }, { do: 'say', text: "I'll share them out.", secs: 2.5 });
          steps.push({ do: 'wait', secs: 2.5 });
        } else {
          steps.push({ do: 'wait', secs: 3 + this.rand() * 2 }, { do: 'say', text: this.pickOne(atScreen ? ['On it!', 'Leave it with me.', 'Ooh, a new one.', 'I can take that.'] : ['Morning!', 'Sounds good.', 'Coffee first?', 'Busy day!']), secs: 2.2 }, { do: 'wait', secs: 3 + this.rand() * 2 });
        }
        this.runPlan(b, 'event', steps);
      });
    }

    // ---- picking up and dropping -------------------------------------------------------------------

    hitTest(x, y) {
      let best = null;
      for (const bear of this.bears.values()) {
        if (!bear.present) continue;
        const p = this.drawPos(bear);
        if (x >= p.x - 9 && x <= p.x + 9 && y >= p.y - 26 && y <= p.y + 2 && (!best || p.y > best.y)) best = { id: bear.id, y: p.y };
      }
      return best ? best.id : null;
    }

    pick(id) {
      const bear = this.bears.get(id);
      if (!bear || !bear.present) return false;
      this.abort(bear);
      bear.lifted = true;
      bear.seat = null;
      this.onSound('pop');
      return true;
    }

    moveLifted(id, x, y) {
      const bear = this.bears.get(id);
      if (bear && bear.lifted) {
        bear.x = x;
        bear.y = y + 22;
      }
    }

    /** What a drop at (x, y) would mean: { kind: 'bear'|'spot'|'floor', name, target }. */
    dropTarget(id, x, y) {
      const fy = y + 22;
      for (const other of this.bears.values()) {
        if (other.id === id || !other.present) continue;
        const p = this.drawPos(other);
        if (Math.abs(p.x - x) < 11 && fy > p.y - 26 && fy < p.y + 10) return { kind: 'bear', name: other.view.name, target: other };
      }
      let best = null;
      let bestD = 18 * 18;
      for (const spot of this.spots) {
        const sx = spot.seat ? spot.seat.x : spot.x;
        const sy = spot.seat ? spot.seat.y : spot.y;
        const dist = (sx - x) ** 2 + (sy - fy) ** 2;
        if (dist < bestD) {
          bestD = dist;
          best = spot;
        }
      }
      if (best) return { kind: 'spot', name: spotLabel(best, this), target: best };
      return { kind: 'floor', name: '', target: null };
    }

    drop(id, x, y) {
      const bear = this.bears.get(id);
      if (!bear || !bear.lifted) return;
      const target = this.dropTarget(id, x, y);
      bear.lifted = false;
      const p = W().nearestFree(this.grid, x, y + 22);
      bear.x = p.x;
      bear.y = p.y;
      this.onSound('pop');
      if (target.kind === 'bear') {
        const other = target.target;
        if (!BUSY.has(other.view.status) && other.planKind !== 'event' && !other.lifted && !other.chat) {
          this.startChat(bear, other, true);
        } else {
          this.runPlan(bear, 'event', [
            { do: 'goto', to: this.beside(other) },
            { do: 'say', text: `Need a paw, ${other.view.name}?`, secs: 3 },
            { do: 'wait', secs: 6 },
          ]);
          if (BUSY.has(other.view.status)) this.say(other, 'Ooh, thanks! 🐾', 2.5);
        }
        return;
      }
      if (target.kind === 'spot') {
        this.doAt(bear, target.target);
        return;
      }
      this.runPlan(bear, 'idle', [
        { do: 'say', text: this.pickOne(['Wheee!', 'Oh! Hello.', 'Where am I?', 'Nice view from here.']), secs: 2 },
        { do: 'wait', secs: 3 },
      ]);
    }

    /** Dropped at a spot: go and do that now. */
    doAt(bear, spot) {
      const home = this.homes.get(bear.id);
      if (home && spot.name === home.name) {
        this.runPlan(bear, 'idle', [{ do: 'goto', to: home, sit: true }, { do: 'say', text: 'Back to my desk!', secs: 2 }, { do: 'wait', secs: 6 }]);
        return;
      }
      switch (spot.kind) {
        case 'door':
          this.runPlan(bear, 'event', [
            { do: 'say', text: "Home time? Don't mind if I do! 👋", secs: 2.5 },
            { do: 'goto', to: spot },
            { do: 'goto', to: W().OUTSIDE },
            { do: 'leave', untilOpen: true },
          ]);
          return;
        case 'nap':
          this.runPlan(bear, 'idle', [{ do: 'goto', to: spot, sit: true }, { do: 'say', text: 'A little break… 💤', secs: 2 }, { do: 'nap', secs: 25 }, { do: 'needs', energy: 100 }]);
          return;
        case 'coffee':
          this.start(bear, 'coffee');
          return;
        case 'desk':
        case 'council':
        case 'read':
          this.runPlan(bear, 'idle', [{ do: 'goto', to: spot, sit: !!spot.seat }, { do: 'say', text: spot.kind === 'council' ? 'Sitting in on the council.' : 'Just visiting!', secs: 2.5 }, { do: 'wait', secs: 12 }]);
          return;
        case 'inTray':
        case 'boss':
          this.runPlan(bear, 'idle', [{ do: 'goto', to: spot }, { do: 'face', face: 'back' }, { do: 'say', text: 'Hi boss! 👋', secs: 2.5 }, { do: 'wave', secs: 3 }]);
          return;
        case 'post':
          this.runPlan(bear, 'idle', [{ do: 'goto', to: spot }, { do: 'face', face: 'back' }, { do: 'hold', item: 'mail' }, { do: 'say', text: 'Sorting the post… 📮', secs: 2.5 }, { do: 'wait', secs: 4 }, { do: 'hold', item: null }]);
          return;
        case 'standup':
          this.runPlan(bear, 'idle', [{ do: 'goto', to: spot }, { do: 'say', text: 'Stand-up time?', secs: 2.5 }, { do: 'wait', secs: 8 }]);
          return;
        default:
          this.runPlan(bear, 'idle', this.activitySteps(bear, spot.kind, spot) || [{ do: 'goto', to: spot }, { do: 'wait', secs: 5 }]);
      }
    }

    // ---- the simulation -------------------------------------------------------------------------------

    update(dt) {
      dt = Math.min(dt, 0.25);
      this.time += dt;
      const open = this.isOpen();
      if (this.wasOpen !== null && open !== this.wasOpen) {
        for (const bear of this.bears.values()) {
          if (open && !bear.present) bear.arriveAt = this.time + 2 + this.rand() * 60;
          if (open) bear.awayUntilOpen = false;
        }
      }
      this.wasOpen = open;
      for (const bear of this.bears.values()) this.updateBear(bear, dt, open);
      for (const p of this.particles) {
        p.vy += 140 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.life -= dt;
      }
      this.particles = this.particles.filter((p) => p.life > 0);
    }

    updateBear(bear, dt, open) {
      const n = bear.needs;
      n.energy = Math.max(0, n.energy - dt * 0.05);
      n.social = Math.max(0, n.social - dt * 0.09);
      n.fun = Math.max(0, n.fun - dt * 0.11);
      if (this.time > bear.nextBlink) {
        bear.blinkUntil = this.time + 0.14;
        bear.nextBlink = this.time + 2.5 + this.rand() * 4;
      }
      if (bear.bubble && this.time > bear.bubble.until) bear.bubble = null;
      if (bear.icon && this.time > bear.iconUntil) bear.icon = null;
      if (bear.lifted) return;
      if (!bear.present) {
        if (bear.arriveAt !== null && this.time >= bear.arriveAt) this.arrive(bear, false);
        else if (bear.arriveAt === null && this.shouldBeIn(bear, open)) bear.arriveAt = this.time + this.rand() * 20;
        return;
      }
      if (!bear.step) {
        if (!bear.plan.length) this.decide(bear, open);
        bear.step = bear.plan.shift() || null;
        if (bear.step) this.beginStep(bear, bear.step);
      }
      if (bear.step) this.runStep(bear, bear.step, dt);
    }

    shouldBeIn(bear, open) {
      const s = bear.view.status;
      if (BUSY.has(s) || s === 'waiting' || s === 'error') return true;
      if (bear.awayUntilOpen) return false;
      return open || bear.view.nightShift;
    }

    decide(bear, open) {
      const s = bear.view.status;
      const home = this.homes.get(bear.id);
      bear.wave = false;
      if (BUSY.has(s)) {
        if (home) {
          bear.planKind = 'work';
          bear.plan = [{ do: 'goto', to: home, sit: true, hurry: true }, { do: 'work', secs: 20 }];
        } else bear.plan = [{ do: 'wait', secs: 5 }];
        return;
      }
      if (s === 'waiting' || s === 'error') {
        bear.planKind = 'work';
        bear.plan = home
          ? [{ do: 'goto', to: home, sit: false }, { do: s === 'waiting' ? 'wave' : 'dizzy', secs: 15 }]
          : [{ do: s === 'waiting' ? 'wave' : 'dizzy', secs: 15 }];
        return;
      }
      if (!open && !bear.view.nightShift) {
        bear.planKind = 'leaving';
        bear.plan = [
          { do: 'say', text: this.pickOne(['Night, all! 🌙', 'See you tomorrow!', 'Home time! 👋']), secs: 2.5 },
          { do: 'goto', to: this.spot('door') || W().OUTSIDE },
          { do: 'goto', to: W().OUTSIDE },
          { do: 'leave' },
        ];
        return;
      }
      this.idleActivity(bear);
    }

    idleActivity(bear) {
      const n = bear.needs;
      const sleepy = bear.view.status === 'sleeping';
      const home = this.homes.get(bear.id);
      const choices = [];
      if (n.energy < 30 || (sleepy && n.energy < 70)) choices.push(['nap', 3], ['coffee', 1.2]);
      if (n.social < 45) choices.push(['chat', 3]);
      if (n.fun < 50) {
        choices.push(['window', 1], ['corkboard', 0.7], ['water', 0.8], ['snack', 0.5], ['wander', 1]);
        choices.push(['read', bear.view.home === 'research' ? 2.5 : 0.8]);
        if (bear.view.home === 'research') choices.push(['think', 1.5]);
      }
      if (n.energy < 60) choices.push(['coffee', 0.8]);
      // A bear already at its desk is more likely to get up and do something else.
      const atHome = !!(home && bear.seat && home.seat && bear.seat.x === home.seat.x && bear.seat.y === home.seat.y);
      if (home) choices.push(['desk', atHome ? 1 : 2.2]);
      choices.push(['wander', 0.5]);
      for (let attempt = 0; attempt < 4; attempt++) {
        const kind = this.weighted(choices);
        if (this.start(bear, kind)) return;
      }
      bear.planKind = 'idle';
      bear.plan = [{ do: 'wait', secs: 4 + this.rand() * 4 }];
    }

    /** Starts an idle activity; false if it can't happen now (no free spot, nobody to talk to). */
    start(bear, kind) {
      if (kind === 'chat') {
        const partner = this.findPartner(bear);
        return partner ? this.startChat(bear, partner, false) : false;
      }
      if (kind === 'desk') {
        const home = this.homes.get(bear.id);
        if (!home) return false;
        this.runPlan(bear, 'idle', [{ do: 'goto', to: home, sit: !!home.seat }, { do: 'wait', secs: 12 + this.rand() * 18 }]);
        return true;
      }
      if (kind === 'wander') {
        const rooms = W().ROOMS;
        const room = rooms[Math.floor(this.rand() * rooms.length)];
        const point = W().randomPoint(this.grid, room, this.rand);
        if (!point) return false;
        this.runPlan(bear, 'idle', [{ do: 'goto', to: point }, { do: 'wait', secs: 2 + this.rand() * 3 }, { do: 'needs', fun: 8 }]);
        return true;
      }
      const kindOfSpot = { coffee: 'coffee', nap: 'nap', read: 'read', window: 'window', corkboard: 'corkboard', water: 'plant', snack: 'snack', think: 'think' }[kind];
      const spot = this.freeSpot(kindOfSpot, bear);
      if (!spot) return false;
      const steps = this.activitySteps(bear, kind, spot);
      if (!steps) return false;
      this.runPlan(bear, 'idle', steps);
      return true;
    }

    activitySteps(bear, kind, spot) {
      const r = this.rand;
      switch (kind) {
        case 'coffee':
          return [
            { do: 'goto', to: spot },
            { do: 'face', face: 'back' },
            { do: 'sound', name: 'kettle' },
            { do: 'brew', secs: 3 },
            { do: 'hold', item: 'mug' },
            { do: 'say', text: this.pickOne(['☕ Ahh.', 'Coffee time!', 'Just a little top-up.']), secs: 2 },
            { do: 'goto', to: this.homes.get(bear.id) || spot, sit: !!(this.homes.get(bear.id) || {}).seat },
            { do: 'wait', secs: 6 + r() * 6 },
            { do: 'hold', item: null },
            { do: 'needs', energy: 35, fun: 10 },
          ];
        case 'nap':
          return [{ do: 'goto', to: spot, sit: !!spot.seat }, { do: 'nap', secs: 18 + r() * 20 }, { do: 'needs', energy: 100 }];
        case 'read':
          return spot.seat
            ? [{ do: 'goto', to: spot, sit: true }, { do: 'read', secs: 8 + r() * 8 }, { do: 'needs', fun: 35 }]
            : [{ do: 'goto', to: spot }, { do: 'face', face: 'back' }, { do: 'wait', secs: 5 + r() * 5 }, { do: 'hold', item: 'book' }, { do: 'wait', secs: 3 }, { do: 'hold', item: null }, { do: 'needs', fun: 30 }];
        case 'window':
          return [{ do: 'goto', to: spot }, { do: 'face', face: 'back' }, { do: 'wait', secs: 4 + r() * 5 }, { do: 'needs', fun: 22 }];
        case 'corkboard':
          return [{ do: 'goto', to: spot }, { do: 'face', face: 'back' }, { do: 'wait', secs: 3 + r() * 3 }, { do: 'needs', fun: 15 }];
        case 'water':
        case 'plant':
          return [{ do: 'goto', to: spot }, { do: 'hold', item: 'can' }, { do: 'say', text: this.pickOne(['There you go, little plant. 🌱', 'Grow, my friend!', 'Hydrate!']), secs: 2.5 }, { do: 'wait', secs: 3 }, { do: 'hold', item: null }, { do: 'needs', fun: 18 }];
        case 'snack':
          return [{ do: 'goto', to: spot }, { do: 'face', face: 'back' }, { do: 'wait', secs: 2.5 }, { do: 'say', text: this.pickOne(['Honey yoghurt! 🍯', 'Who ate my sandwich?', 'Just one biscuit.']), secs: 2.5 }, { do: 'wait', secs: 2 }, { do: 'needs', energy: 12, fun: 10 }];
        case 'think':
          return [{ do: 'goto', to: spot }, { do: 'face', face: 'back' }, { do: 'wait', secs: 5 + r() * 4 }, { do: 'say', text: '💡 Ooh, an idea!', secs: 2.5 }, { do: 'wait', secs: 2 }, { do: 'needs', fun: 30 }];
        case 'printer':
        case 'screen':
          return [{ do: 'goto', to: spot }, { do: 'face', face: 'back' }, { do: 'wait', secs: 4 }];
        default:
          return null;
      }
    }

    findPartner(bear) {
      const candidates = [...this.bears.values()].filter(
        (o) => o !== bear && o.present && !o.lifted && !o.chat && !o.napping && o.planKind !== 'event' && o.planKind !== 'leaving' && !BUSY.has(o.view.status) && o.view.status !== 'waiting' && o.view.status !== 'error',
      );
      if (!candidates.length) return null;
      candidates.sort((a, b) => (a.x - bear.x) ** 2 + (a.y - bear.y) ** 2 - ((b.x - bear.x) ** 2 + (b.y - bear.y) ** 2));
      return candidates[Math.floor(this.rand() * Math.min(3, candidates.length))];
    }

    startChat(a, b, here) {
      let spotA = null;
      let spotB = null;
      if (!here) {
        const chatSpots = this.spots.filter((s) => s.kind === 'chat' && !this.reservations.has(s.name));
        const pairs = new Map();
        for (const s of chatSpots) {
          const key = s.name.replace(/:[ab]$/, '');
          pairs.set(key, [...(pairs.get(key) || []), s]);
        }
        const options = [...pairs.values()].filter((p) => p.length === 2);
        if (options.length && this.rand() < 0.6) [spotA, spotB] = options[Math.floor(this.rand() * options.length)];
      }
      if (!spotA) {
        spotB = { name: '', x: b.x, y: b.y };
        spotA = this.beside(spotB);
      }
      const lines = (a.view.home === 'council' && b.view.home === 'council' ? COUNCIL_TALK : SMALL_TALK)[Math.floor(this.rand() * (a.view.home === 'council' && b.view.home === 'council' ? COUNCIL_TALK.length : SMALL_TALK.length))];
      const chat = { a: a.id, b: b.id, lines, arrived: new Set(), index: -1, next: 0, deadline: this.time + 30, done: false };
      this.abort(b);
      a.chat = chat;
      b.chat = chat;
      this.runPlan(a, 'idle', [{ do: 'goto', to: spotA }, { do: 'converse', chat }, { do: 'needs', social: 55, fun: 8 }], true);
      this.runPlan(b, 'idle', [{ do: 'goto', to: spotB }, { do: 'converse', chat }, { do: 'needs', social: 55, fun: 8 }], true);
      return true;
    }

    // ---- plans and steps ------------------------------------------------------------------------------

    runPlan(bear, kind, steps, keepChat) {
      this.abort(bear, keepChat);
      bear.planKind = kind;
      bear.plan = steps.slice();
    }

    abort(bear, keepChat) {
      if (bear.chat && !keepChat) {
        const chat = bear.chat;
        chat.done = true;
        for (const id of [chat.a, chat.b]) {
          const other = this.bears.get(id);
          if (other && other !== bear && other.chat === chat) {
            other.chat = null;
            if (other.step && other.step.do === 'converse') other.step = null;
          }
        }
        bear.chat = null;
      }
      bear.plan = [];
      bear.step = null;
      bear.path = null;
      bear.wave = false;
      bear.napping = false;
      bear.reading = false;
      bear.planKind = 'none';
      if (bear.held && bear.held !== 'mug') bear.held = null;
    }

    beginStep(bear, step) {
      switch (step.do) {
        case 'goto': {
          const target = typeof step.to === 'string' ? this.spot(step.to) : step.to;
          if (!target) {
            bear.step = null;
            return;
          }
          step.target = target;
          if (bear.seat) {
            bear.seat = null;
            bear.seatKind = null;
          }
          this.release(bear);
          if (target.name) this.reserve(bear, target.name);
          bear.path = W().findPath(this.grid, { x: bear.x, y: bear.y }, { x: target.x, y: target.y }) || [{ x: target.x, y: target.y }];
          bear.speed = step.hurry ? HURRY : SPEED;
          bear.napping = false;
          bear.reading = false;
          return;
        }
        case 'wait':
        case 'work':
        case 'nap':
        case 'read':
        case 'wave':
        case 'dizzy':
        case 'brew':
          step.until = this.time + step.secs;
          bear.napping = step.do === 'nap';
          bear.reading = step.do === 'read';
          bear.wave = step.do === 'wave';
          return;
        case 'converse':
          step.chat.arrived.add(bear.id);
          return;
        default:
          return;
      }
    }

    runStep(bear, step, dt) {
      switch (step.do) {
        case 'goto':
          if (this.walk(bear, dt)) {
            const target = step.target;
            bear.x = target.x;
            bear.y = target.y;
            if (step.sit && target.seat) {
              bear.seat = target.seat;
              bear.seatKind = target.kind;
              bear.face = 'front';
            }
            if (target.face && !step.sit) bear.face = target.face === 'back' ? 'back' : 'front';
            bear.step = null;
          }
          return;
        case 'wait':
        case 'nap':
        case 'read':
        case 'wave':
        case 'dizzy':
        case 'brew':
          if (step.do === 'wave') bear.face = 'front';
          if (this.time >= step.until) {
            bear.napping = false;
            bear.reading = false;
            bear.wave = false;
            bear.step = null;
          }
          return;
        case 'work':
          if (this.time >= step.until || !BUSY.has(bear.view.status)) bear.step = null;
          return;
        case 'face':
          bear.face = step.face;
          bear.step = null;
          return;
        case 'say':
          this.say(bear, step.text, step.secs);
          bear.step = null;
          return;
        case 'hold':
          bear.held = step.item;
          bear.step = null;
          return;
        case 'needs':
          for (const key of ['energy', 'social', 'fun']) {
            if (step[key]) bear.needs[key] = Math.min(100, bear.needs[key] + step[key]);
          }
          bear.step = null;
          return;
        case 'sound':
          this.onSound(step.name);
          bear.step = null;
          return;
        case 'leave':
          this.release(bear);
          bear.present = false;
          bear.seat = null;
          bear.arriveAt = null;
          bear.awayUntilOpen = !!step.untilOpen;
          bear.planKind = 'none';
          bear.plan = [];
          bear.step = null;
          return;
        case 'converse':
          this.converse(bear, step);
          return;
        default:
          bear.step = null;
      }
    }

    converse(bear, step) {
      const chat = step.chat;
      if (chat.done) {
        bear.chat = null;
        bear.step = null;
        return;
      }
      const a = this.bears.get(chat.a);
      const b = this.bears.get(chat.b);
      if (!a || !b) {
        chat.done = true;
        return;
      }
      if (chat.arrived.size < 2) {
        if (this.time > chat.deadline) chat.done = true;
        return;
      }
      if (bear.id !== chat.a) return;
      a.face = 'front';
      b.face = 'front';
      if (this.time >= chat.next) {
        chat.index++;
        if (chat.index >= chat.lines.length) {
          chat.done = true;
          a.happyUntil = this.time + 1.5;
          b.happyUntil = this.time + 1.5;
          return;
        }
        const speaker = chat.index % 2 === 0 ? a : b;
        this.say(speaker, chat.lines[chat.index], 2.8);
        chat.next = this.time + 3;
      }
    }

    walk(bear, dt) {
      const path = bear.path;
      if (!path || !path.length) return true;
      let budget = bear.speed * dt;
      while (budget > 0 && path.length) {
        const p = path[0];
        const dx = p.x - bear.x;
        const dy = p.y - bear.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 0.01) {
          path.shift();
          continue;
        }
        bear.face = dy < -Math.abs(dx) * 0.5 ? 'back' : 'front';
        // Walking mostly sideways shows the side view, facing the way it goes.
        bear.heading = Math.abs(dx) > Math.abs(dy) * 1.2 ? (dx < 0 ? 'left' : 'right') : null;
        if (dist <= budget) {
          bear.x = p.x;
          bear.y = p.y;
          budget -= dist;
          path.shift();
        } else {
          bear.x += (dx / dist) * budget;
          bear.y += (dy / dist) * budget;
          budget = 0;
        }
      }
      bear.walkTime += dt;
      if (!path.length) bear.heading = null;
      return path.length === 0;
    }

    // ---- helpers ------------------------------------------------------------------------------------

    placeAtStart(bear) {
      if (this.shouldBeIn(bear, this.isOpen())) {
        const home = this.homes.get(bear.id);
        bear.present = true;
        if (home) this.place(bear, home);
        const s = bear.view.status;
        if (BUSY.has(s) || s === 'waiting' || s === 'error') {
          // Already has work (or needs you): straight to it.
          bear.plan = [];
          bear.planKind = 'none';
        } else {
          // A short, staggered pause so the office doesn't all get up at once.
          bear.plan = [{ do: 'wait', secs: 0.5 + this.rand() * 5 }];
          bear.planKind = 'idle';
        }
      } else {
        bear.present = false;
      }
    }

    place(bear, spot) {
      bear.x = spot.x;
      bear.y = spot.y;
      if (spot.seat) {
        bear.seat = spot.seat;
        bear.seatKind = spot.kind;
      }
      bear.face = 'front';
      if (spot.name) this.reserve(bear, spot.name);
    }

    arrive(bear, now) {
      if (bear.present) return;
      bear.present = true;
      bear.awayUntilOpen = false;
      bear.arriveAt = null;
      bear.x = W().OUTSIDE.x;
      bear.y = W().OUTSIDE.y;
      bear.seat = null;
      const home = this.homes.get(bear.id);
      const hour = this.clock().getHours();
      const greeting = now ? 'On my way! 🏃' : hour < 12 ? 'Morning, all! ☀️' : 'Hello, hello!';
      this.runPlan(bear, now ? 'work' : 'idle', [
        { do: 'goto', to: this.spot('door') || W().OUTSIDE, hurry: now },
        { do: 'say', text: greeting, secs: 2.5 },
        ...(home ? [{ do: 'goto', to: home, sit: !!home.seat, hurry: now }] : []),
      ]);
    }

    celebrate(bear) {
      bear.celebrateUntil = this.time + 2.5;
      bear.happyUntil = this.time + 3;
      this.say(bear, 'Done! 🎉', 2.5);
      this.onSound('chime');
      const p = this.drawPos(bear);
      const colours = ['#FFD84D', '#F2A3BA', '#9ED9BD', '#ADD0F3', '#C8B6EC', '#FFFFFF'];
      for (let i = 0; i < 26; i++) {
        const angle = -Math.PI / 2 + (this.rand() - 0.5) * 2.2;
        const speed = 40 + this.rand() * 60;
        this.particles.push({
          x: p.x,
          y: p.y - 24,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life: 1 + this.rand() * 0.8,
          c: colours[i % colours.length],
        });
      }
    }

    say(bear, text, secs) {
      bear.bubble = { text: String(text), until: this.time + (secs || 3) };
    }

    spot(name) {
      return this.spots.find((s) => s.name === name) || null;
    }

    freeSpot(kind, bear) {
      const options = this.spots.filter((s) => s.kind === kind && (!this.reservations.has(s.name) || this.reservations.get(s.name) === bear.id));
      return options.length ? options[Math.floor(this.rand() * options.length)] : null;
    }

    beside(target) {
      const candidates = [
        [14, 6],
        [-14, 6],
        [0, 14],
        [16, 0],
        [-16, 0],
      ];
      for (const [dx, dy] of candidates) {
        const x = target.x + dx;
        const y = target.y + dy;
        if (W().walkable(this.grid, x, y)) return { x, y, name: '' };
      }
      return W().nearestFree(this.grid, target.x, target.y + 12);
    }

    reserve(bear, name) {
      this.release(bear);
      if (!name) return;
      this.reservations.set(name, bear.id);
      bear.reserved = name;
    }

    release(bear) {
      if (bear.reserved && this.reservations.get(bear.reserved) === bear.id) this.reservations.delete(bear.reserved);
      bear.reserved = null;
    }

    pickOne(list) {
      return list[Math.floor(this.rand() * list.length)];
    }

    weighted(choices) {
      const total = choices.reduce((sum, [, w]) => sum + w, 0);
      let r = this.rand() * total;
      for (const [kind, w] of choices) {
        r -= w;
        if (r <= 0) return kind;
      }
      return choices[choices.length - 1][0];
    }

    drawPos(bear) {
      return bear.seat ? { x: bear.seat.x, y: bear.seat.y } : { x: bear.x, y: bear.y };
    }

    // ---- what to draw ---------------------------------------------------------------------------------

    /** One entry per bear in the office, for the renderer. */
    drawables() {
      const out = [];
      for (const id of this.order) {
        const bear = this.bears.get(id);
        if (!bear || !bear.present) continue;
        const p = this.drawPos(bear);
        const s = bear.view.status;
        const walking = !!(bear.path && bear.path.length && bear.step && bear.step.do === 'goto');
        // Four walking frames, about 8 a second (the plain look shows them as its two).
        const frame = (Math.floor(bear.walkTime / 0.12) % 4) + 1;
        const side = walking && bear.heading ? bear.heading : null;
        let pose = 'stand';
        if (bear.lifted) pose = Math.floor(this.time / 0.12) % 2 ? 'lift1' : 'lift2';
        else if (walking) pose = side ? `sideWalk${frame}` : bear.face === 'back' ? `backWalk${frame}` : `walk${frame}`;
        else if (bear.seat) pose = 'sit';
        else if (bear.wave || (s === 'waiting' && !bear.step)) pose = Math.floor(this.time / 0.35) % 2 ? 'wave1' : 'wave2';
        else if (bear.face === 'back') pose = 'back';
        // The plain look (HD off) keeps the original walk exactly: two frames, front or back, as before the side view.
        const plainFrame = Math.floor(bear.walkTime / 0.14) % 2;
        const plainPose = walking && !bear.lifted ? (bear.face === 'back' ? (plainFrame ? 'backWalk1' : 'backWalk2') : plainFrame ? 'walk1' : 'walk2') : pose;
        // Breathing when still: out for a moment every couple of seconds, each bear in its own time.
        const breath = !walking && !bear.lifted && (this.time + bear.phase) % 2.2 > 1.5 ? 1 : 0;
        let eyes = 'open';
        if (s === 'error' && bear.planKind === 'work') eyes = 'dizzy';
        else if (bear.napping) eyes = 'closed';
        else if (bear.lifted || this.time < bear.happyUntil || this.time < bear.celebrateUntil) eyes = 'happy';
        else if (this.time < bear.blinkUntil) eyes = 'blink';
        const working = BUSY.has(s) && bear.seat && bear.planKind === 'work';
        let icon = bear.icon;
        if (!icon) {
          if (bear.napping) icon = 'zzz';
          else if (s === 'thinking' && working) icon = 'think';
          else if (s === 'waiting' && bear.planKind === 'work') icon = 'question';
          else if (s === 'error' && bear.planKind === 'work') icon = 'stars';
        }
        const showsHeld = bear.held && pose !== 'sit' ? bear.held : null;
        out.push({
          id,
          x: p.x,
          y: bear.lifted ? p.y - 4 : p.y,
          sortY: bear.lifted ? 9999 : p.y,
          look: { fur: bear.view.fur, accessory: bear.view.accessory, sash: bear.view.sash },
          pose,
          plainPose,
          facing: side,
          breath,
          eyes,
          held: showsHeld,
          typing: !!(working && bear.seatKind === 'desk' && s === 'working'),
          reading: !!(bear.seat && bear.seatKind === 'read' && (bear.reading || working)),
          seatKind: bear.seat ? bear.seatKind : null,
          icon,
          bubble: bear.bubble ? bear.bubble.text : null,
          alert: (s === 'waiting' || s === 'error') && bear.planKind === 'work' ? bear.view.statusText || (s === 'waiting' ? 'I need you' : 'Something went wrong') : null,
          lifted: bear.lifted,
          shadow: bear.lifted ? { x: bear.x, y: bear.y } : null,
          walking,
        });
      }
      return out;
    }

    /** Desks whose owner is sitting at them, and those with a bear working. */
    deskStates() {
      const occupied = {};
      const screensOn = {};
      for (const bear of this.bears.values()) {
        if (!bear.present || !bear.seat || bear.seatKind !== 'desk') continue;
        const home = this.homes.get(bear.id);
        const spot = this.spots.find((s) => s.seat && s.seat.x === bear.seat.x && s.seat.y === bear.seat.y);
        if (!spot || !spot.name.startsWith('seat:')) continue;
        const deskId = spot.name.slice(5);
        occupied[deskId] = true;
        if (home && home.name === spot.name && BUSY.has(bear.view.status)) screensOn[deskId] = true;
      }
      return { occupied, screensOn };
    }

    /** Needs as words for the bear's panel. */
    mood(id) {
      const bear = this.bears.get(id);
      if (!bear) return '';
      if (!bear.present) return 'Gone home 🏠';
      const n = bear.needs;
      const low = Object.entries(n).sort((a, b) => a[1] - b[1])[0];
      const avg = (n.energy + n.social + n.fun) / 3;
      const face = avg > 70 ? '😊 Happy' : avg > 45 ? '🙂 Fine' : '😐 Flagging';
      const wants = { energy: 'could do with a nap', social: 'fancies a chat', fun: 'needs a break' }[low[0]];
      return low[1] < 40 ? `${face}, ${wants}` : face;
    }

    serialize() {
      const bears = {};
      for (const bear of this.bears.values()) bears[bear.id] = { needs: bear.needs };
      return { bears };
    }

    restore(data) {
      if (!data || !data.bears) return;
      for (const [id, saved] of Object.entries(data.bears)) {
        const bear = this.bears.get(id);
        if (bear && saved && saved.needs) Object.assign(bear.needs, saved.needs);
      }
    }
  }

  function spotLabel(spot, office) {
    if (spot.name.startsWith('seat:')) {
      const owner = [...office.homes.entries()].find(([, s]) => s && s.name === spot.name);
      const bear = owner ? office.bears.get(owner[0]) : null;
      return bear ? `${bear.view.name}'s desk` : 'A desk';
    }
    return (
      {
        coffee: 'Coffee',
        snack: 'Fridge',
        read: 'Read a book',
        corkboard: 'Corkboard',
        window: 'Look out of the window',
        printer: 'Printer',
        post: 'Sort the post',
        screen: 'Data Desk screen',
        door: 'Home for the day',
        nap: 'A nap',
        plant: 'Water the plant',
        think: 'Ideas board',
        council: 'Council table',
        standup: 'Stand-up',
        chat: 'A chat',
        inTray: 'Your in-tray',
        boss: 'Say hello to you',
      }[spot.kind] || 'Over here'
    );
  }

  T.life = { Office, SMALL_TALK, COUNCIL_TALK };
})(typeof window !== 'undefined' ? window : globalThis);
