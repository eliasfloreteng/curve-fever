// Online play: the parts the browser and the server share or must agree on.
//
// The server runs the only real simulation (server/match.js) and sends out what
// happened. Each browser shows the game a moment ahead of the server, by about
// the time a message takes to get there, so that a key press arrives just as the
// server reaches the moment it was made for. NetGame fills that gap by running
// the normal engine from the last known state. It starts over from the server's
// state every time, so small floating-point differences between browsers never add
// up, and nothing it predicts (crashes included) counts for anything.
import { TPS, POWERUPS } from './config.js';
import { Game } from './engine.js';

export const PROTOCOL = 1; // raise when old and new clients can't play together
export const TICK_MS = 1000 / TPS;
export const SNAPSHOT_EVERY = 4; // ticks between updates from the server
export const MAX_LEAD = 300; // ms a browser may run ahead of the server
const MAX_PREDICT = 80; // ticks; stop guessing when the server goes quiet
export const HOLE_NOTICE = 40; // px of warning the browser gets before a hole

const round1 = (n) => Math.round(n * 10) / 10;
const round3 = (n) => Math.round(n * 1000) / 1000;
const round5 = (n) => Math.round(n * 1e5) / 1e5;

// The tick at which a key press made for tick k takes effect. Late ones apply
// at once (the past is never rewritten), but keep their distance to the one
// before, so a short tap stays a tap.
export function schedule(k, now, prev) {
  const spaced = prev ? prev.at + Math.min(Math.max(k - prev.k, 0), 20) : 0;
  return Math.max(k, now + 1, spaced);
}

// ------------------------------------------------------------- messages ---

// [[w, x, y, x, y, …], …] with w = 0 for a gap.
function packTrail(trail) {
  const runs = [];
  let run = null;
  for (const pt of trail) {
    const w = pt.pen ? pt.w : 0;
    if (!run || run[0] !== w) runs.push(run = [w]);
    run.push(round1(pt.x), round1(pt.y));
  }
  return runs;
}

function unpackTrail(runs) {
  const out = [];
  for (const [w, ...xy] of runs) {
    for (let i = 0; i < xy.length; i += 2) out.push({ x: xy[i], y: xy[i + 1], pen: w > 0, w });
  }
  return out;
}

// Things that rarely change, with absolute ticks so they stay equal until they do.
export function packExtras(game, k) {
  return {
    at: game.players.map((p) => [p.speed, p.radius, p.width, p.holeLength,
      p.fly, p.tunnel, p.square, p.reversed].map(round5)),
    pu: game.powerups.map((u) => [POWERUPS.indexOf(u.def), round1(u.x), round1(u.y), k - u.age]),
    fx: game.effects.map((e) => [POWERUPS.indexOf(e.def),
      e.targets.map((p) => game.players.indexOf(p)), k + e.left]),
    ob: game.openBorders,
    bo: game.boosts,
  };
}

export function packPlayer(p) {
  const out = [round3(p.x), round3(p.y), round5(p.angle), p.dir, p.tick,
    p.hole ? 1 : 0, round3(p.holeLeft), p.alive ? 1 : 0];
  const until = p.holeAt - p.sinceHole;
  out.push(until < HOLE_NOTICE ? Math.max(0, round3(until)) : -1);
  if (p.square > 0) {
    const last = p.lastSquareTurn;
    out.push(p.lastSquareDir, last ? last.dir : 0, last ? last.tick : 0);
  }
  return out;
}

export function packTrails(game) {
  return game.players.map((p) => packTrail(p.trail));
}

// -------------------------------------------------------- browser's view ---

export class NetGame extends Game {
  constructor(options) {
    super({ ...options, rng: () => 1 }); // never rolls a hole or a powerup
    this.goal = options.goal;
    this.k = 0;
    this.known = null;
  }

  // -- from the server --

  beginRound(snapshot) {
    this.grid.clear();
    this.state = 'setup';
    for (const p of this.players) {
      p.reset();
      p.ahead = [];
      p.last = null;
    }
    this.emit('clear');
    this.receive(snapshot);
  }

  receive(s) {
    this.k = s.k;
    if (s.x) {
      this.known = {
        ...this.known,
        attrs: s.x.at.map(([speed, radius, width, holeLength, fly, tunnel, square, reversed]) => (
          { speed, radius, width, holeLength, fly, tunnel, square, reversed })),
        powerups: s.x.pu.map(([def, x, y, born]) => ({ def: POWERUPS[def], x, y, born })),
        effects: s.x.fx.map(([def, targets, end]) => (
          { def: POWERUPS[def], targets: targets.map((i) => this.players[i]), end })),
        openBorders: s.x.ob,
        boosts: s.x.bo,
      };
    }
    this.known.players = s.p.map(([x, y, angle, dir, tick, hole, holeLeft, alive, holeAt,
      lastSquareDir = 0, turnDir = 0, turnTick = 0]) => ({
      x,
      y,
      angle,
      dir,
      tick,
      hole: hole === 1,
      holeLeft,
      alive: alive === 1,
      sinceHole: 0,
      holeAt: holeAt < 0 ? Infinity : holeAt,
      lastSquareDir,
      lastSquareTurn: turnDir ? { dir: turnDir, tick: turnTick } : null,
    }));
    if (s.cl) {
      this.grid.clear();
      this.emit('clear');
    }
    s.tr.forEach((runs, i) => {
      const p = this.players[i];
      const points = unpackTrail(runs);
      points.forEach((pt, j) => {
        if (pt.pen && p.last) {
          super.stamp({ id: p.id, width: pt.w, tick: s.p[i][4] - (points.length - j) },
            p.last.x, p.last.y, pt.x, pt.y, true);
        }
        p.trail.push(pt);
        p.last = pt;
      });
    });
    this.restore();
  }

  finishRound(snapshot) {
    if (snapshot) this.receive(snapshot);
    this.state = 'roundEnd';
    for (const p of this.players) p.ahead = [];
  }

  // -- prediction --

  restore() {
    const { known, k } = this;
    this.players.forEach((p, i) => Object.assign(p, known.attrs[i], known.players[i]));
    this.powerups = known.powerups.map((u) => ({ ...u, age: k - u.born }));
    this.effects = known.effects.map((e) => ({ ...e, left: e.end - k }));
    this.openBorders = known.openBorders;
    this.boosts = known.boosts;
    this.spawnBoost = 1;
  }

  // Show the game as it will be at tick `target`. inputs: the player's own
  // key presses that the server hasn't confirmed yet, [{ k, d }]. turns: the
  // other player's that the server has announced, with the tick they apply.
  predict(target, me, inputs, turns = []) {
    const steps = Math.min(target - this.k, MAX_PREDICT);
    this.restore();
    const kept = this.players.map((p) => p.trail);
    for (const p of this.players) p.trail = p.last ? [{ ...p.last, pen: false }] : [];
    let prev = null;
    const queue = inputs.map((i) => (prev = { k: i.k, d: i.d, at: schedule(i.k, this.k, prev) }));
    this.state = 'play';
    for (let k = this.k + 1; k <= this.k + steps; k++) {
      for (const turn of turns) if (turn.k === k) this.players[1 - me].dir = turn.d;
      while (queue.length && queue[0].at <= k) this.players[me].dir = queue.shift().d;
      this.update();
    }
    this.players.forEach((p, i) => {
      p.ahead = p.trail;
      p.trail = kept[i];
    });
  }

  holeStarts(p) {
    return p.sinceHole > p.holeAt;
  }

  // A guessed crash only stops the drawing at the line; the server decides.
  kill(p, x, y) {
    p.alive = false;
    p.trail.push({ x, y, pen: true, w: p.width });
    p.x = x;
    p.y = y;
  }

  stamp() {} // guesses leave no marks

  // Lines arrive in small batches, so be generous about what is our own neck.
  selfWindow(p) {
    return super.selfWindow(p) + SNAPSHOT_EVERY;
  }

  apply(def, taker) {
    if (def.type === 'random' || def.type === 'clear') return; // wait for the server
    const targets = { self: [taker], others: this.alive.filter((q) => q !== taker) }[def.target] || [];
    const effect = { def, targets, left: Math.round(def.duration * TPS) };
    this.applyEffect(effect, +1);
    this.effects.push(effect);
  }
}

// ---------------------------------------------------------------- clock ---

// Works out the server's clock and how far ahead of it to play.
export class Clock {
  constructor() {
    this.samples = [];
  }

  add(sent, received, server) {
    this.samples.push({ rtt: received - sent, offset: server - (sent + received) / 2 });
    if (this.samples.length > 20) this.samples.shift();
    const byRtt = [...this.samples].sort((a, b) => a.rtt - b.rtt);
    this.rtt = byRtt[0].rtt;
    this.offset = byRtt[0].offset; // the fastest exchange is the most accurate
    const slow = byRtt[Math.floor((byRtt.length - 1) * 0.9)].rtt;
    this.lead = Math.min(MAX_LEAD, this.rtt / 2 + (slow - this.rtt) + 8);
  }

  get ready() {
    return this.samples.length >= 3;
  }

  // Tick to show at local time now, for a round that starts at server time z.
  // Eases towards a changed estimate rather than jumping.
  tick(now, z, dt) {
    const want = (now + this.offset + this.lead - z) / TICK_MS;
    if (this.shown === undefined || Math.abs(want - this.shown) > 30) {
      this.shown = want;
    } else {
      const step = dt / TICK_MS;
      const off = want - (this.shown + step);
      this.shown += step + Math.max(-0.08 * step, Math.min(0.08 * step, off));
    }
    return this.shown;
  }
}

