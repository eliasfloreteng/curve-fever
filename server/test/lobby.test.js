import { describe, expect, test } from 'bun:test';
import { PROTOCOL } from '../../js/netcode.js';
import { TIMES } from '../lobby.js';
import { World, hello, newKey } from './helpers.js';

function pair(world, a = world.client(), b = world.client()) {
  a.say(hello('find'));
  b.say(hello('find'));
  world.run(20);
  return [a, b];
}

function playing(world) {
  const [a, b] = pair(world);
  a.say({ t: 'ready' });
  b.say({ t: 'ready' });
  world.run(20);
  return [a, b];
}

function friends(world, seen = true) {
  const a = world.client('1.1.1.1');
  const b = world.client('2.2.2.2');
  a.say(hello('host', { mode: 'classic' }));
  const { code } = a.last('hosted');
  b.say(hello('join', { code }));
  if (seen) for (const c of [a, b]) c.say({ t: 'ready' });
  world.run(20);
  return [a, b, code];
}

describe('strangers', () => {
  test('one waits, two are paired and start once both are ready', () => {
    const w = new World();
    const a = w.client();
    a.say(hello('find'));
    w.run(5000);
    expect(a.got).toEqual([]);
    const b = w.client();
    b.say(hello('find'));
    w.run(20);
    expect(a.last('found')).toBeTruthy();
    a.say({ t: 'ready' });
    w.run(1000);
    expect(a.last('match')).toBeUndefined();
    b.say({ t: 'ready' });
    w.run(20);
    const [ma, mb] = [a.last('match'), b.last('match')];
    expect([ma.you, mb.you].sort()).toEqual([0, 1]);
    expect(ma.colors).toEqual(mb.colors);
    expect(ma.colors[0]).not.toBe(ma.colors[1]);
    expect(a.last('round').s).toEqual(b.last('round').s);
    expect(w.lobby.queue.length).toBe(0);
  });

  test('first come, first served, and nobody is paired twice', () => {
    const w = new World();
    const c = Array.from({ length: 5 }, () => w.client());
    for (const x of c) x.say(hello('find'));
    w.run(20);
    expect(c.map((x) => x.got.filter((m) => m.t === 'found').length)).toEqual([1, 1, 1, 1, 0]);
    expect(c[0].room).toBe(c[1].room);
    expect(c[2].room).toBe(c[3].room);
  });

  test('asking twice does not pair someone with themselves', () => {
    const w = new World();
    const a = w.client();
    a.say(hello('find'));
    a.say(hello('find'));
    w.run(100);
    expect(a.got).toEqual([]);
    expect(w.lobby.queue.length).toBe(1);
  });

  test('a browser that never answers is dropped, the other is told', () => {
    const w = new World();
    const [a, b] = pair(w);
    a.say({ t: 'ready' });
    w.run(TIMES.ready + 100);
    expect(a.last('gone')).toBeTruthy();
    expect(b.last('err').e).toBe('idle');
    expect(w.lobby.rooms.size).toBe(0);
    expect(w.lobby.games).toBe(0);
  });

  test('leaving tells the other at once and frees the game', () => {
    const w = new World();
    const [a, b] = playing(w);
    w.run(4000);
    a.say({ t: 'leave' });
    expect(b.last('gone')).toBeTruthy();
    expect(w.lobby.rooms.size).toBe(0);
    expect(w.lobby.games).toBe(0);
    expect(w.lobby.grids.length).toBe(1);
  });

  test('prefers somebody new over the last opponent', () => {
    const w = new World();
    const a = w.client();
    const b = w.client();
    const [ka, kb] = [newKey(), newKey()];
    a.say({ ...hello('find'), key: ka });
    b.say({ ...hello('find'), key: kb });
    w.run(20);
    a.say({ ...hello('find'), key: ka });
    b.say({ ...hello('find'), key: kb });
    w.run(1000);
    expect(w.lobby.queue.length).toBe(2);
    const c = w.client();
    c.say(hello('find'));
    w.run(20);
    expect(a.room).toBe(c.room);
    a.say({ ...hello('find'), key: ka });
    b.say({ ...hello('find'), key: kb });
    c.say({ t: 'leave' });
    w.run(TIMES.sameAgain + 100);
    expect(a.room).toBe(b.room); // but better than nobody
    expect(a.room).toBeTruthy();
  });

  test('sitting there without touching a key ends it', () => {
    const w = new World();
    const [a, b] = playing(w);
    const keepBusy = () => {
      const r = b.last('round');
      if (r && r.r !== b.done && w.now >= r.z) {
        b.done = r.r;
        b.say({ t: 'in', r: r.r, n: 1, k: 1, d: 1 });
      }
      return a.last('err');
    };
    w.run(120_000, keepBusy);
    expect(a.last('err')?.e).toBe('idle');
    expect(b.last('gone')).toBeTruthy();
  });
});

describe('friends', () => {
  test('the link opens the same game, in the mode of whoever sent it', () => {
    const w = new World();
    const [a, b, code] = friends(w);
    expect(code).toMatch(/^[a-z0-9]{10}$/);
    expect(b.last('match')).toMatchObject({ mode: 'classic', friend: true, code });
    expect(a.last('round').s).toEqual(b.last('round').s);
  });

  test('waits until both are looking at the game', () => {
    const w = new World();
    const [a, b] = friends(w, false);
    b.say({ t: 'ready' });
    w.run(60_000);
    expect(b.last('match')).toBeUndefined();
    a.say({ t: 'ready' });
    w.run(20);
    expect(b.last('match')).toBeTruthy();
  });

  test('a third person cannot join', () => {
    const w = new World();
    const [, , code] = friends(w);
    const c = w.client();
    c.say(hello('join', { code }));
    expect(c.last('err').e).toBe('full');
  });

  test('the sender may close the browser while waiting (phones do)', () => {
    const w = new World();
    const a = w.client();
    const me = hello('host', { mode: 'arcade' });
    a.say(me);
    const { code } = a.last('hosted');
    w.lobby.disconnect(a, false, w.now);
    w.run(60_000);
    const b = w.client();
    b.say(hello('join', { code }));
    expect(b.last('hosted')).toBeTruthy();
    const again = w.client();
    again.say({ t: 'join', v: PROTOCOL, key: me.key, code });
    for (const c of [again, b]) c.say({ t: 'ready' });
    w.run(20);
    expect(again.last('match').you).toBe(0);
    expect(b.last('match').you).toBe(1);
  });

  test('losing the connection costs the round, coming back keeps the score', () => {
    const w = new World();
    const a = w.client();
    const b = w.client();
    const me = hello('host', { mode: 'classic' });
    a.say(me);
    const { code } = a.last('hosted');
    b.say(hello('join', { code }));
    for (const c of [a, b]) c.say({ t: 'ready' });
    w.run(4000);
    expect(a.room.phase).toBe('play');
    w.lobby.disconnect(a, false, w.now);
    expect(b.last('end')).toMatchObject({ d: 0, sc: [0, 1] });
    w.run(5000);
    const rounds = b.got.filter((m) => m.t === 'round').length;
    expect(rounds).toBe(1); // waiting for them
    const again = w.client();
    again.say({ t: 'join', v: PROTOCOL, key: me.key, code });
    w.run(100);
    expect(again.last('match')).toMatchObject({ you: 0, sc: [0, 1] });
    expect(again.last('round').s).toEqual(b.last('round').s);
  });

  test('when one leaves, the link works again for the other', () => {
    const w = new World();
    const [a, b, code] = friends(w);
    b.say({ t: 'leave' });
    expect(a.last('gone')).toBeTruthy();
    expect(a.got.at(-1)).toEqual({ t: 'hosted', code });
    const c = w.client();
    c.say(hello('join', { code }));
    for (const x of [a, c]) x.say({ t: 'ready' });
    w.run(20);
    expect(c.last('match')).toBeTruthy();
  });
});

describe('expiry and bounds', () => {
  test('an unused link expires', () => {
    const w = new World();
    const a = w.client();
    a.say(hello('host', { mode: 'arcade' }));
    const { code } = a.last('hosted');
    w.run(TIMES.invite - 1000);
    expect(w.lobby.rooms.size).toBe(1);
    w.run(2000);
    expect(w.lobby.rooms.size).toBe(0);
    expect(a.last('err').e).toBe('expired');
    const b = w.client();
    b.say(hello('join', { code }));
    expect(b.last('err').e).toBe('expired');
  });

  test('a room both players dropped out of goes away', () => {
    for (const make of [playing, friends]) {
      const w = new World();
      const [a, b] = make(w);
      w.run(4000);
      w.lobby.disconnect(a, false, w.now);
      w.lobby.disconnect(b, false, w.now);
      w.run(TIMES.grace + TIMES.invite + 1000);
      expect(w.lobby.rooms.size).toBe(0);
      expect(w.lobby.games).toBe(0);
    }
  });

  test('links per address and games at the same time are limited', () => {
    const w = new World({ limits: { games: 1, roomsPerIp: 2 } });
    for (let i = 0; i < 2; i++) {
      const c = w.client('9.9.9.9');
      c.say(hello('host', { mode: 'arcade' }));
      w.lobby.disconnect(c, false, w.now); // the room stays
    }
    const c = w.client('9.9.9.9');
    c.say(hello('host', { mode: 'arcade' }));
    expect(c.last('err').e).toBe('busy');

    const [a] = playing(w);
    const [d, e] = pair(w);
    expect(d.last('found')).toBeUndefined(); // stays in the queue
    const [f, g] = friends(w);
    expect(f.last('err').e).toBe('wait');
    a.say({ t: 'leave' });
    d.say({ t: 'leave' });
    e.say({ t: 'leave' });
    w.run(20);
    expect(g.last('match')).toBeTruthy(); // as soon as there is space
    expect(w.lobby.games).toBe(1);
  });

  test('counts stay right through a random mess', () => {
    const w = new World({ seed: 7, limits: { games: 3 } });
    let clients = Array.from({ length: 12 }, () => w.client());
    const codes = [];
    for (let i = 0; i < 4000; i++) {
      const c = clients[Math.floor(w.rng() * clients.length)];
      const roll = w.rng();
      if (roll < 0.25) c.say(hello('find'));
      else if (roll < 0.3) {
        c.say(hello('host', { mode: 'arcade' }));
        if (c.last('hosted')) codes.push(c.last('hosted').code);
      } else if (roll < 0.4 && codes.length) c.say(hello('join', { code: codes.at(-1) }));
      else if (roll < 0.75) c.say({ t: 'ready' });
      else if (roll < 0.8) c.say({ t: 'again' });
      else if (roll < 0.85) c.say({ t: 'leave' });
      else if (roll < 0.9) {
        w.lobby.disconnect(c, w.rng() < 0.5, w.now);
        clients = clients.map((x) => (x === c ? w.client() : x));
      }
      w.run(200);
      const rooms = [...w.lobby.rooms.values()];
      expect(w.lobby.games).toBe(rooms.filter((r) => r.reserved).length);
      expect(w.lobby.games).toBeLessThanOrEqual(3);
      expect(w.lobby.grids.length + rooms.filter((r) => r.match).length).toBeLessThanOrEqual(3);
      for (const r of rooms) {
        for (const s of r.seats) if (s?.client) expect(s.client.room).toBe(r);
        if (r.match) expect(r.reserved).toBe(true);
      }
      for (const q of w.lobby.queue) expect(q.room).toBeNull();
    }
    for (const c of clients) w.lobby.disconnect(c, true, w.now);
    w.run(TIMES.invite + 60_000);
    expect(w.lobby.rooms.size).toBe(0);
    expect(w.lobby.games).toBe(0);
    expect(w.lobby.queue.length).toBe(0);
  }, 60_000);
});
