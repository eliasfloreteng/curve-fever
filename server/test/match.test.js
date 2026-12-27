import { describe, expect, test } from 'bun:test';
import { Match } from '../match.js';
import { schedule } from '../../js/netcode.js';
import { Player, World, hello, percentile, random, wander } from './helpers.js';

function playMatch(seed, lines) {
  const w = new World({ seed });
  const players = lines.map((line) => new Player(w, { steer: wander, ...line }));
  for (const p of players) p.say(hello('find'));
  w.run(20 * 60_000, () => players.every((p) => p.ends.at(-1)?.over));
  return { w, players };
}

describe('the outcome', () => {
  // Phone against desktop, clocks that disagree, and one line much worse.
  const lines = [
    { delay: 50, jitter: 30, skew: 123_456 },
    { delay: 100, jitter: 60, skew: -98_765 },
  ];
  for (const seed of [1, 2, 3, 4]) {
    test(`is identical for both players over delayed lines (match ${seed})`, () => {
      const { w, players: [a, b] } = playMatch(seed, lines);
      expect(a.ends.length).toBeGreaterThanOrEqual(5);
      expect(a.ends).toEqual(b.ends); // crashes, scores, goal, winner, final positions
      const last = a.ends.at(-1);
      expect(last.over).toBe(true);
      expect(Math.max(...last.sc) - Math.min(...last.sc)).toBeGreaterThanOrEqual(2);
      expect(last.sc[last.w]).toBe(Math.max(...last.sc));
      // The lines on both fields are the same too.
      expect(Bun.hash(a.net.grid.owner)).toBe(Bun.hash(b.net.grid.owner));
      expect(w.lobby.games).toBe(1);
    }, 60_000);
  }

  // One-way delay and jitter in ms -> how far off the other curve may be drawn.
  for (const [delay, jitter, limit] of [[20, 10, 1], [50, 25, 3], [100, 40, 6]]) {
    test(`with ${delay}+${jitter} ms each way, the picture is right`, () => {
      const errors = { me: [], other: [] };
      for (const seed of [11, 12]) {
        for (const p of playMatch(seed, [{ delay, jitter }, { delay, jitter }]).players) {
          errors.me.push(...p.errors.me);
          errors.other.push(...p.errors.other);
        }
      }
      const px = (list) => [0.5, 0.9, 0.99].map((q) => percentile(list, q).toFixed(1)).join(' / ');
      console.log(`${delay}+${jitter} ms: off by px (median / 90 % / 99 %): own ${px(errors.me)}, other ${px(errors.other)}`);
      expect(percentile(errors.me, 0.9)).toBeLessThan(0.1);
      expect(percentile(errors.other, 0.9)).toBeLessThan(limit);
    }, 120_000);
  }

  test('a rematch starts from zero with both agreeing', () => {
    const { w, players } = playMatch(5, [{ delay: 40 }, { delay: 40 }]);
    players[0].say({ t: 'again' });
    w.run(500);
    expect(players[0].client.room.phase).toBe('over');
    players[1].say({ t: 'again' });
    w.run(500);
    expect(players[0].client.room.match.scores).toEqual([0, 0]);
    expect(players[0].client.room.phase).toBe('setup');
  }, 60_000);
});

describe('steering', () => {
  const start = () => {
    const m = new Match({ mode: 'classic', colors: [0, 1], rng: random(3) });
    m.setupRound();
    m.start();
    return m;
  };

  test('takes effect on the tick it was made for', () => {
    const m = start();
    m.input(0, 1, 20, 1);
    for (let i = 0; i < 19; i++) m.step();
    expect(m.players[0].dir).toBe(0);
    m.step();
    expect(m.players[0].dir).toBe(1);
  });

  test('a late key applies now, never in the past, and a tap keeps its length', () => {
    const m = start();
    for (let i = 0; i < 50; i++) m.step();
    const before = m.players[0].x;
    m.input(0, 1, 10, 1);
    m.input(0, 2, 16, 0);
    expect(m.players[0].x).toBe(before);
    let turning = 0;
    for (let i = 0; i < 20; i++) {
      m.step();
      turning += m.players[0].dir;
    }
    expect(turning).toBe(6);
    expect(schedule(5, 10, null)).toBe(11);
  });

  test('old and far-off keys cannot be used to cheat or fill memory', () => {
    const m = start();
    expect(m.input(0, 5, 1e6, 1)).toBe(100);
    expect(m.inputs[0].queue[0].at).toBeLessThanOrEqual(100);
    m.input(0, 5, 1, -1); // repeated number
    m.input(0, 4, 1, -1); // going back
    expect(m.inputs[0].queue.length).toBe(1);
    let at = 0;
    for (let n = 6; n < 200 && at >= 0; n++) at = m.input(0, n, 100, 1);
    expect(at).toBe(-1);
    expect(m.inputs[0].queue.length).toBeLessThanOrEqual(64);
  });

  test('nobody starts facing a wall or next to the other', () => {
    const m = start();
    for (let i = 0; i < 300; i++) {
      m.setupRound();
      const [a, b] = m.players;
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(170);
      for (const p of m.players) {
        expect(p.x + Math.cos(p.angle) * 150).toBeGreaterThan(0);
        expect(p.y + Math.sin(p.angle) * 150).toBeLessThan(760);
      }
    }
  });

  test('holes come as often as in the local game', () => {
    const gaps = [];
    const m = start();
    for (let i = 0; i < 20000; i++) gaps.push(m.nextHole());
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(100);
    expect(gaps.reduce((a, b) => a + b) / gaps.length).toBeCloseTo(200, -1);
  });

  test('a round that never ends is stopped without a point', () => {
    const w = new World({ times: { round: 2000 } });
    const [a, b] = [new Player(w), new Player(w)];
    for (const p of [a, b]) {
      p.steer = () => 1; // round and round
      p.say(hello('find'));
    }
    w.run(9000, () => a.ends.length > 0);
    w.run(100);
    expect(a.ends[0]).toMatchObject({ d: -1, sc: [0, 0], over: false });
    expect(b.ends).toEqual(a.ends);
  });
});
