// A lobby with a fake clock, and players on lines with delay and jitter who run
// the same prediction as the browser.
import { Lobby } from '../lobby.js';
import { Curve } from '../../js/engine.js';
import { Clock, NetGame, PROTOCOL } from '../../js/netcode.js';

export function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class World {
  constructor(options = {}) {
    this.now = 1000;
    this.rng = random(options.seed ?? 1);
    this.lobby = new Lobby({ rng: this.rng, ...options });
    this.players = [];
  }

  // A bare client that records what it gets.
  client(ip = '1.1.1.1') {
    const c = { ip, got: [], closed: null };
    c.send = (msg) => c.got.push(msg);
    c.close = (code, reason) => {
      c.closed = { code, reason };
      this.lobby.disconnect(c, false, this.now);
    };
    c.say = (msg) => this.lobby.message(c, typeof msg === 'string' ? msg : JSON.stringify(msg), this.now);
    c.last = (t) => c.got.findLast((m) => m.t === t);
    c.key = undefined;
    this.lobby.connect(c, this.now);
    return c;
  }

  run(ms, until = () => false) {
    for (const end = this.now + ms; this.now < end && !until();) {
      this.now += 10;
      this.lobby.tick(this.now);
      for (const p of this.players) p.tick(this.now);
    }
  }
}

let keys = 0;
export const newKey = () => (++keys).toString(16).padStart(32, '0');
export const hello = (t, more) => ({ t, v: PROTOCOL, key: newKey(), ...more });

// Someone at the other end of a slow line. steer(player) says what to do.
export class Player {
  constructor(world, { delay = 0, jitter = 0, skew = 0, steer = () => 0 } = {}) {
    Object.assign(this, { world, delay, jitter, skew, steer });
    this.client = world.client();
    this.wire = { up: [], down: [] };
    this.clock = new Clock();
    this.ends = [];
    this.errors = { me: [], other: [] };
    this.dir = 0;
    this.client.send = (msg) => this.post('down', structuredClone(msg));
    world.players.push(this);
  }

  // Like TCP: delays vary but nothing overtakes.
  post(way, msg) {
    const wire = this.wire[way];
    const at = this.world.now + this.delay + this.world.rng() * this.jitter;
    wire.push({ msg, at: Math.max(at, wire.at(-1)?.at ?? 0) });
  }

  say(msg) {
    this.post('up', msg);
  }

  tick(now) {
    const local = now + this.skew;
    for (const m of this.take('up', now)) this.client.say(m);
    for (const m of this.take('down', now)) this.receive(m, local);
    if (now % 500 === 0 || this.clock.samples.length < 5) this.say({ t: 'ping', c: local });
    if (this.playing) {
      const k = Math.floor(this.clock.tick(local, this.z, 10));
      if (k < 1) return;
      this.net.predict(k, this.me, this.pending, this.turns);
      this.guesses.set(k, this.net.players.map((p) => [p.x, p.y, p.alive]));
      const dir = this.steer(this, k);
      if (dir !== this.dir) this.press(dir, k);
    }
  }

  press(d, k) {
    this.dir = d;
    this.pending.push({ n: ++this.n, k: k + 1, d });
    this.say({ t: 'in', r: this.r, n: this.n, k: k + 1, d });
  }

  take(way, now) {
    const wire = this.wire[way];
    const n = wire.findIndex((m) => m.at > now);
    return wire.splice(0, n < 0 ? wire.length : n).map((m) => m.msg);
  }

  receive(m, local) {
    if (m.t === 'pong') {
      this.clock.add(m.c, local, m.s);
    } else if (m.t === 'found') {
      this.say({ t: 'ready' });
    } else if (m.t === 'match') {
      this.me = m.you;
      this.colors = m.colors;
      this.net = new NetGame({
        mode: m.mode, goal: m.goal, players: m.colors.map((_, i) => new Curve({ id: i + 1 })),
      });
    } else if (m.t === 'round') {
      Object.assign(this, { r: m.r, z: m.z, n: 0, pending: [], turns: [], dir: 0, playing: true });
      this.guesses = new Map();
      this.net.beginRound(m.s);
    } else if (m.t === 'turn') {
      if (m.r === this.r) this.turns.push(m);
    } else if (m.t === 's' || m.t === 'end') {
      if (m.z) this.z = m.z;
      this.compare(m.s);
      this.net.receive(m.s);
      this.pending = this.pending.filter((i) => i.n > m.s.a[this.me]);
      this.turns = this.turns.filter((i) => i.k > m.s.k);
      if (m.t === 'end') {
        this.net.finishRound(null);
        this.playing = false;
        this.ends.push({ ...m, s: m.s.p });
      }
    }
  }

  // How far off was the picture shown for this tick?
  compare(s) {
    const guess = this.guesses.get(s.k);
    if (!guess) return;
    s.p.forEach(([x, y, , , , , , alive], i) => {
      if (!alive || !guess[i][2]) return;
      const off = Math.hypot(x - guess[i][0], y - guess[i][1]);
      if (off < 300) this.errors[i === this.me ? 'me' : 'other'].push(off); // not across a wall
    });
  }
}

export function percentile(list, q) {
  return [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * q)];
}

// Steers with the computer player's brain, on what this player can see.
export function wander(p, k) {
  if (k % 8) return p.dir;
  const curve = p.net.players[p.me];
  if (!curve.alive) return p.dir;
  const { rng } = p.net;
  curve.bot = true;
  p.net.rng = p.world.rng; // the browser's own never rolls anything
  const dir = p.net.think(curve);
  p.net.rng = rng;
  curve.bot = false;
  return curve.reversed > 0 ? -dir : dir;
}
