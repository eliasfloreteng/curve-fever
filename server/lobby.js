// Who plays whom: the queue for strangers, rooms behind friend links, and the
// rounds of every match. Knows nothing about sockets: a client is any object with
// send(object) and close(code, reason), and time comes in from outside.
import { PLAYERS } from '../js/config.js';
import { PROTOCOL, SNAPSHOT_EVERY, TICK_MS } from '../js/netcode.js';
import { Match, newGrid } from './match.js';
import { Bucket } from './limits.js';
import { CODE_CHARS, parse } from './protocol.js';

export const LIMITS = {
  games: 24, // matches at the same time; each holds a 7 MB field
  rooms: 500, // including friend links nobody has opened yet, which are tiny
  roomsPerIp: 5,
  messages: 40, // per second and connection
};

export const TIMES = { // ms
  ready: 12_000, // for a found player to finish the round against the computer
  first: 3500, // countdown to the first round
  next: 1500, // after a crash, and again before the start
  round: 180_000,
  match: 40 * 60_000,
  invite: 15 * 60_000, // a friend link with nobody playing
  again: 60_000, // for a rematch between strangers
  grace: 10_000, // to come back after losing the connection
  sameAgain: 8000, // before the same two strangers are paired again
};

const IDLE_ROUNDS = 3; // rounds without touching a key

const randomCode = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
};

export class Lobby {
  constructor({ limits = {}, times = {}, goal, rng = Math.random } = {}) {
    this.limits = { ...LIMITS, ...limits };
    this.times = { ...TIMES, ...times };
    this.goal = goal;
    this.rng = rng;
    this.now = 0;
    this.queue = []; // strangers looking for someone, first come first served
    this.rooms = new Map(); // by code
    this.grids = []; // fields to use again
    this.games = 0;
  }

  // ----------------------------------------------------------- clients ---

  connect(client, now) {
    this.now = now;
    client.room = null;
    client.bucket = new Bucket(this.limits.messages * 2, 2000, now);
  }

  // clean: closed on purpose, so no need to hold the seat.
  disconnect(client, clean, now) {
    this.now = now;
    this.unqueue(client);
    const { room } = client;
    if (!room) return;
    if (clean) this.leave(client);
    else this.lose(room, client);
  }

  message(client, raw, now) {
    this.now = now;
    if (client.done) return;
    if (!client.bucket.take(now)) {
      this.kick(client, 'too many messages');
      return;
    }
    const msg = parse(raw);
    if (!msg) {
      this.kick(client, 'bad message');
      return;
    }
    if ('v' in msg && msg.v !== PROTOCOL) {
      client.send({ t: 'err', e: 'version' });
      return;
    }
    this[`on_${msg.t}`](client, msg);
  }

  kick(client, reason) {
    this.unqueue(client);
    this.leave(client);
    client.done = true;
    client.close(1008, reason);
  }

  on_ping(client, { c }) {
    client.send({ t: 'pong', c, s: this.now });
  }

  on_find(client, { key }) {
    this.leave(client);
    client.key = key;
    client.since = this.now;
    if (!this.queue.includes(client)) this.queue.push(client);
  }

  on_host(client, { key, mode }) {
    this.leave(client);
    this.unqueue(client);
    const mine = [...this.rooms.values()].filter((r) => r.friend && r.ip === client.ip);
    if (this.rooms.size >= this.limits.rooms || mine.length >= this.limits.roomsPerIp) {
      client.send({ t: 'err', e: 'busy' });
      return;
    }
    const room = this.createRoom({ friend: true, mode, ip: client.ip });
    this.sit(room, 0, client, key);
    client.send({ t: 'hosted', code: room.code });
  }

  // Take a seat in a room, or get one's own seat back.
  on_join(client, { key, code }) {
    if (client.room?.code !== code || client.key !== key) this.leave(client);
    this.unqueue(client);
    const room = this.rooms.get(code);
    const own = room ? room.seats.findIndex((s) => s?.key === key) : -1;
    if (own < 0 && !room?.friend) {
      client.send({ t: 'err', e: 'expired' });
      return;
    }
    if (own >= 0) {
      const old = room.seats[own].client;
      if (old && old !== client) {
        this.lose(room, old);
        old.done = true;
        old.close(4001, 'opened again');
      }
      const seat = room.seats[own];
      seat.client = client;
      seat.ready = false;
      client.room = room;
      client.key = key;
      if (room.match) {
        this.sendMatch(room, own);
        if (room.lastEnd) client.send(room.lastEnd);
      }
    } else {
      // An empty seat, or one whose owner is away while nothing is going on.
      let i = room.seats.findIndex((s) => !s);
      if (i < 0 && !room.match) i = room.seats.findIndex((s) => !s.client);
      if (i < 0) {
        client.send({ t: 'err', e: 'full' });
        return;
      }
      this.sit(room, i, client, key);
    }
    if (room.match) return;
    if (room.seats.every((s) => s?.client)) this.meet(room, this.times.invite);
    else client.send({ t: 'hosted', code: room.code });
  }

  on_ready(client) {
    const seat = this.seatOf(client);
    if (seat) seat.ready = true;
  }

  on_in(client, { r, n, k, d }) {
    const { room } = client;
    if (!room?.match || r !== room.round) return; // meant for an earlier round
    const seat = this.seatOf(client);
    seat.active = true;
    const i = room.seats.indexOf(seat);
    const at = room.match.input(i, n, k, d);
    if (at < 0) this.kick(client, 'too many keys');
    // Key presses arrive a little early. Pass them on so that the other browser
    // can show the turn when it happens instead of correcting it afterwards.
    else if (at > 0) room.seats[1 - i]?.client?.send({ t: 'turn', r, k: at, d });
  }

  on_again(client) {
    const { room } = client;
    if (room?.phase !== 'over') return;
    this.seatOf(client).again = true;
    if (room.seats.every((s) => s.again && s.client)) this.beginMatch(room);
    else this.broadcast(room, { t: 'again', i: room.seats.indexOf(this.seatOf(client)) });
  }

  on_leave(client) {
    this.unqueue(client);
    this.leave(client);
  }

  unqueue(client) {
    const i = this.queue.indexOf(client);
    if (i >= 0) this.queue.splice(i, 1);
  }

  seatOf(client) {
    return client.room?.seats.find((s) => s?.client === client);
  }

  // ------------------------------------------------------------- rooms ---

  createRoom({ friend, mode, ip }) {
    let code;
    do code = randomCode(); while (this.rooms.has(code));
    const room = {
      code, friend, mode, ip, seats: [null, null], match: null, round: 0, lastEnd: null,
      phase: 'waiting', // waiting | found | setup | play | between | over
      until: this.now + this.times.invite,
    };
    this.rooms.set(code, room);
    return room;
  }

  sit(room, i, client, key) {
    client.room = room;
    client.key = key;
    room.seats[i] = { key, client, ready: false, again: false, active: false, idle: 0, lostAt: 0 };
  }

  broadcast(room, msg) {
    for (const s of room.seats) s?.client?.send(msg);
  }

  closeRoom(room) {
    for (const s of room.seats) if (s?.client) s.client.room = null;
    this.freeMatch(room);
    this.rooms.delete(room.code);
  }

  // Give back the field and the place among the running games.
  freeMatch(room) {
    if (room.match) this.grids.push(room.match.grid);
    if (room.reserved) this.games--;
    room.match = null;
    room.lastEnd = null;
    room.reserved = false;
  }

  // The connection dropped. The curve crashes, but the seat stays for a while.
  lose(room, client) {
    const i = room.seats.findIndex((s) => s?.client === client);
    client.room = null;
    const seat = room.seats[i];
    seat.client = null;
    seat.lostAt = this.now;
    if (room.phase === 'found') {
      if (room.friend) this.wait(room);
      else this.gone(room, i);
    } else if (room.phase === 'play') {
      room.match.forfeit(i);
      this.endRound(room);
    } else if (room.phase === 'setup') {
      room.phase = 'between';
      room.until = this.now;
    }
  }

  leave(client) {
    const { room } = client;
    if (!room) return;
    const i = room.seats.findIndex((s) => s?.client === client);
    client.room = null;
    room.seats[i].client = null;
    this.gone(room, i);
  }

  // A player is not coming back.
  gone(room, i) {
    const other = room.seats[1 - i];
    room.seats[i] = null;
    if (other?.client) other.client.send({ t: 'gone' });
    if (!room.friend || !other) {
      this.closeRoom(room);
      return;
    }
    this.freeMatch(room);
    this.wait(room);
  }

  // The friend link stays open until both are here.
  wait(room) {
    room.phase = 'waiting';
    room.until = this.now + this.times.invite;
    this.broadcast(room, { t: 'hosted', code: room.code });
  }

  // Both are here. Each browser answers 'ready' when someone is looking at it.
  meet(room, ms) {
    room.phase = 'found';
    room.until = this.now + ms;
    room.full = false;
    for (const s of room.seats) s.ready = false;
    this.broadcast(room, { t: 'found' });
  }

  // ----------------------------------------------------------- pairing ---

  pairStrangers() {
    for (let i = 0; i < this.queue.length - 1 && this.games < this.limits.games; i++) {
      const a = this.queue[i];
      const j = this.queue.findIndex((b, at) => at > i
        && (a.lastKey !== b.key || b.lastKey !== a.key
          || this.now - Math.max(a.since, b.since) > this.times.sameAgain));
      if (j < 0) continue;
      const b = this.queue[j];
      this.queue.splice(j, 1);
      this.queue.splice(i, 1);
      i--;
      const room = this.createRoom({ friend: false, mode: 'arcade' });
      this.sit(room, 0, a, a.key);
      this.sit(room, 1, b, b.key);
      a.lastKey = b.key;
      b.lastKey = a.key;
      room.reserved = true;
      this.games++;
      this.meet(room, this.times.ready);
    }
  }

  beginMatch(room) {
    const a = Math.floor(this.rng() * PLAYERS.length);
    const b = (a + 1 + Math.floor(this.rng() * (PLAYERS.length - 1))) % PLAYERS.length;
    room.colors = [a, b];
    room.match = new Match({
      mode: room.mode, colors: room.colors, goal: this.goal, rng: this.rng,
      grid: room.match?.grid || this.grids.pop() || newGrid(),
    });
    room.lastEnd = null;
    room.endBy = this.now + this.times.match;
    for (const s of room.seats) Object.assign(s, { again: false, idle: 0 });
    room.seats.forEach((_, i) => this.sendMatch(room, i));
    this.newRound(room, this.times.first);
  }

  sendMatch(room, i) {
    room.seats[i].client?.send({
      t: 'match', you: i, colors: room.colors, mode: room.mode, code: room.code,
      friend: room.friend, goal: room.match.goal, sc: room.match.scores,
    });
  }

  // ------------------------------------------------------------ rounds ---

  newRound(room, wait) {
    room.round++;
    room.phase = 'setup';
    room.startAt = this.now + wait;
    room.lastEnd = null;
    for (const s of room.seats) s.active = false;
    room.match.setupRound();
    this.broadcast(room, { t: 'round', r: room.round, z: room.startAt, s: room.match.snapshot() });
  }

  play(room) {
    const { match } = room;
    // After a hiccup of the server, move the clock instead of fast-forwarding.
    const behind = this.now - (room.startAt + match.k * TICK_MS);
    let z;
    if (behind > 250) {
      room.startAt += behind - TICK_MS;
      z = room.startAt;
    }
    while (this.now >= room.startAt + (match.k + 1) * TICK_MS) {
      match.step();
      if (match.k * TICK_MS >= this.times.round) match.stopRound();
      if (match.state !== 'play') {
        this.endRound(room);
        return;
      }
      if (match.k % SNAPSHOT_EVERY === 0) {
        this.broadcast(room, { t: 's', r: room.round, ...(z && { z }), s: match.snapshot() });
        z = undefined;
      }
    }
  }

  endRound(room) {
    const { match } = room;
    const over = match.state === 'gameEnd';
    const end = {
      t: 'end', r: room.round, d: match.crashed, sc: match.scores, goal: match.goal, over,
      w: over ? match.players.indexOf(match.winner) : -1,
    };
    this.broadcast(room, { ...end, s: match.snapshot() });
    room.lastEnd = end;
    for (const s of room.seats) s.idle = s.active ? 0 : s.idle + 1;
    room.phase = over ? 'over' : 'between';
    if (!over) room.until = this.now + this.times.next;
    else room.until = this.now + (room.friend ? this.times.invite : this.times.again);
  }

  between(room) {
    const away = room.seats.findIndex((s) => !s.client);
    if (away >= 0) {
      if (this.now - room.seats[away].lostAt > this.times.grace) this.gone(room, away);
      return;
    }
    if (this.now < room.until) return;
    const idle = room.friend ? -1 : room.seats.findIndex((s) => s.idle >= IDLE_ROUNDS);
    if (idle >= 0) {
      const { client } = room.seats[idle];
      client.send({ t: 'err', e: 'idle' });
      this.leave(client);
    } else if (this.now > room.endBy) {
      this.expire(room);
    } else {
      this.newRound(room, this.times.next);
    }
  }

  expire(room) {
    this.broadcast(room, { t: 'err', e: 'expired' });
    this.closeRoom(room);
  }

  // -------------------------------------------------------------- time ---

  // Call often: every 10 ms or so.
  tick(now) {
    this.now = now;
    for (const room of this.rooms.values()) {
      if (room.phase === 'setup' && now >= room.startAt) {
        room.phase = 'play';
        room.match.start();
      }
      if (room.phase === 'play') {
        this.play(room);
      } else if (room.phase === 'between') {
        this.between(room);
      } else if (room.phase === 'found') {
        this.checkFound(room);
      } else if (room.phase === 'over') {
        const away = room.seats.findIndex((s) => !s.client);
        if (away >= 0 && now - room.seats[away].lostAt > this.times.grace) this.gone(room, away);
        else if (now > room.until) this.expire(room);
      } else if (room.phase === 'waiting' && now > room.until) {
        this.expire(room);
      }
    }
    this.pairStrangers();
  }

  checkFound(room) {
    if (room.seats.every((s) => s.ready)) {
      if (room.reserved || this.games < this.limits.games) {
        if (!room.reserved) this.games++;
        room.reserved = true;
        this.beginMatch(room);
      } else if (!room.full) {
        room.full = true;
        this.broadcast(room, { t: 'err', e: 'wait' });
      }
    } else if (this.now > room.until && room.friend) {
      this.expire(room);
    } else if (this.now > room.until) {
      // No answer: that browser is asleep. The other one goes on looking.
      for (const s of room.seats) s.client.send(s.ready ? { t: 'gone' } : { t: 'err', e: 'idle' });
      this.closeRoom(room);
    }
  }
}
