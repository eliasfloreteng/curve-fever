// The real game: the browser's own engine, run by the server. Only what happens
// here counts. Browsers send key presses, never positions, crashes or scores.
import { CURVE, FIELD_W, FIELD_H, ONLINE_GOAL } from '../js/config.js';
import { Game, Curve, Grid, STRAIGHT } from '../js/engine.js';
import { packExtras, packPlayer, packTrails, schedule } from '../js/netcode.js';

const MAX_QUEUED = 64; // key presses waiting per player
const MAX_EARLY = 100; // ticks ahead a key press may be stamped
const CLEAR_AHEAD = 170; // px without a wall in front of a starting player
const APART = 200; // px between starting players

export const newGrid = () => new Grid(FIELD_W, FIELD_H, Uint16Array);

export class Match extends Game {
  constructor({ mode, colors, grid = newGrid(), goal = ONLINE_GOAL, rng = Math.random }) {
    super({ mode, grid, rng, players: colors.map((_, i) => new Curve({ id: i + 1 })) });
    this.goal = goal;
    this.crashed = -1;
    this.events = [];
    this.on('clear', () => {
      this.cleared = true;
      for (const p of this.players) {
        const last = p.trail[p.trail.length - 1];
        p.trail = last ? [{ ...last, pen: false }] : [];
      }
    });
    this.on('powerup', ({ def }) => this.events.push(def.target));
    this.on('death', (p) => { this.crashed = this.players.indexOf(p); });
  }

  setupRound() {
    this.k = 0;
    this.crashed = -1;
    this.events = [];
    this.sentExtras = null;
    this.inputs = this.players.map(() => ({ queue: [], prev: null, ack: 0, seen: 0 }));
    for (const p of this.players) p.holeAt = this.nextHole();
    super.setupRound();
  }

  // Nobody should start a round facing a wall or on top of the other player:
  // with a delay on the line there would be no time to react.
  place(p) {
    const others = this.players.slice(0, this.players.indexOf(p));
    for (let i = 0; i < 200; i++) {
      super.place(p);
      const x = p.x + Math.cos(p.angle) * CLEAR_AHEAD;
      const y = p.y + Math.sin(p.angle) * CLEAR_AHEAD;
      if (x > 0 && y > 0 && x < this.w && y < this.h
        && others.every((o) => Math.hypot(o.x - p.x, o.y - p.y) > APART)) return;
    }
  }

  // The same odds as rolling for every pixel, but decided in advance so that the
  // browsers can be told just before and draw the hole where it really is.
  nextHole() {
    return CURVE.holeMinGap
      - Math.log(1 - this.rng()) * (CURVE.holeMaxGap - CURVE.holeMinGap);
  }

  holeStarts(p) {
    if (p.sinceHole <= p.holeAt) return false;
    p.holeAt = this.nextHole();
    return true;
  }

  // Returns the tick it will take effect, 0 if it was old, or -1 if the player
  // floods the queue.
  input(i, n, k, d) {
    const q = this.inputs[i];
    if (n <= q.seen) return 0;
    if (q.queue.length >= MAX_QUEUED) return -1;
    const wanted = Math.min(k, this.k + MAX_EARLY);
    q.prev = { k: wanted, at: schedule(wanted, this.k, q.prev) };
    q.seen = n;
    q.queue.push({ n, d, at: q.prev.at });
    return q.prev.at;
  }

  step() {
    if (this.state !== 'play') return;
    this.k++;
    this.inputs.forEach((q, i) => {
      while (q.queue.length && q.queue[0].at <= this.k) {
        const { n, d } = q.queue.shift();
        q.ack = n;
        this.players[i].dir = d;
      }
    });
    this.update();
  }

  // Someone left or lost the connection: that is a crash.
  forfeit(i) {
    const p = this.players[i];
    if (this.state !== 'play' || !p.alive) return;
    p.dir = STRAIGHT;
    this.kill(p, p.x, p.y);
  }

  // Neither player crashes for ages: nobody gets a point.
  stopRound() {
    if (this.state === 'play') this.state = 'roundEnd';
  }

  // Everything that happened since the last call.
  snapshot() {
    const s = {
      k: this.k,
      a: this.inputs.map((q) => q.ack),
      p: this.players.map(packPlayer),
      tr: packTrails(this),
    };
    if (this.cleared) s.cl = 1;
    if (this.events.length) s.e = this.events;
    const extras = packExtras(this, this.k);
    const text = JSON.stringify(extras);
    if (text !== this.sentExtras) {
      s.x = extras;
      this.sentExtras = text;
    }
    this.cleared = false;
    this.events = [];
    for (const p of this.players) p.trail = [];
    return s;
  }

  get scores() {
    return this.players.map((p) => p.score);
  }
}
