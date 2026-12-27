import { afterAll, describe, expect, test } from 'bun:test';
import { PROTOCOL } from '../../js/netcode.js';
import { IpLimits, addressOf } from '../limits.js';
import { parse } from '../protocol.js';
import { World, hello, newKey } from './helpers.js';

const key = newKey();
const good = { t: 'in', r: 1, n: 1, k: 10, d: -1 };

describe('validation', () => {
  test('accepts what the browser sends', () => {
    for (const m of [
      good, { t: 'find', v: PROTOCOL, key }, { t: 'host', v: PROTOCOL, key, mode: 'arcade' },
      { t: 'join', v: PROTOCOL, key, code: 'abcde23456' }, { t: 'ready' }, { t: 'again' },
      { t: 'leave' }, { t: 'ping', c: 1234.5 },
    ]) expect(parse(JSON.stringify(m))).toEqual(m);
  });

  const bad = {
    'not JSON': '{', nothing: '', null: 'null', number: '1', list: '[]', string: '"in"',
    'unknown type': '{"t":"kill"}', 'inherited type': '{"t":"constructor"}', '__proto__ type': '{"t":"__proto__"}',
    'type as list': '{"t":["ready"]}',
    'missing field': '{"t":"in","r":1,"n":1,"k":1}',
    'extra field': JSON.stringify({ ...good, x: 1 }),
    '__proto__ field': '{"t":"in","r":1,"n":1,"k":1,"__proto__":{"d":1}}',
    'steering too hard': JSON.stringify({ ...good, d: 2 }),
    'half a tick': JSON.stringify({ ...good, k: 1.5 }),
    'negative tick': JSON.stringify({ ...good, k: -1 }),
    'huge tick': '{"t":"in","r":1,"n":1,"k":1e300,"d":0}',
    'text as number': JSON.stringify({ ...good, d: '1' }),
    'short key': JSON.stringify({ t: 'find', v: 1, key: 'ab' }),
    'odd code': JSON.stringify({ t: 'join', v: 1, key, code: '../../etc/' }),
    'odd mode': JSON.stringify({ t: 'host', v: 1, key, mode: 'god' }),
    'too long': JSON.stringify({ t: 'ping', c: 1 }) + ' '.repeat(300),
    'claims a crash': JSON.stringify({ t: 'end', d: 1 }),
  };
  for (const [name, raw] of Object.entries(bad)) {
    test(`refuses: ${name}`, () => {
      expect(parse(raw)).toBeNull();
      const w = new World();
      const c = w.client();
      c.say(raw);
      expect(c.closed?.code).toBe(1008);
    });
  }
  test('refuses binary', () => expect(parse(new Uint8Array(4))).toBeNull());

  test('valid messages at the wrong time do nothing', () => {
    const w = new World();
    const c = w.client();
    for (const m of [good, { t: 'ready' }, { t: 'again' }, { t: 'leave' }]) c.say(m);
    expect(c.closed).toBeNull();
    expect(c.got).toEqual([]);
  });

  test('another version is told so', () => {
    const w = new World();
    const c = w.client();
    c.say(hello('find', { v: PROTOCOL + 1 }));
    expect(c.last('err').e).toBe('version');
    expect(w.lobby.queue.length).toBe(0);
  });

  test('a bad message in the middle of a match only hurts the sender', () => {
    const w = new World();
    const [a, b] = [w.client(), w.client()];
    for (const c of [a, b]) c.say(hello('find'));
    w.run(20);
    for (const c of [a, b]) c.say({ t: 'ready' });
    w.run(4000);
    a.say('garbage');
    expect(a.closed.code).toBe(1008);
    expect(b.last('gone')).toBeTruthy();
    expect(b.closed).toBeNull();
    a.say(hello('find')); // still in the pipe
    expect(w.lobby.queue.length).toBe(0);
  });
});

describe('floods', () => {
  test('too many messages on one connection', () => {
    const w = new World();
    const c = w.client();
    for (let i = 0; i < 80; i++) c.say({ t: 'ping', c: 1 });
    expect(c.closed).toBeNull();
    c.say({ t: 'ping', c: 1 });
    expect(c.closed.code).toBe(1008);
  });

  test('frantic but human steering is fine', () => {
    const w = new World();
    const c = w.client();
    for (let i = 0; i < 600; i++) {
      c.say({ ...good, n: i + 1 });
      w.run(40);
    }
    expect(c.closed).toBeNull();
  });

  test('connections per address', () => {
    const ips = new IpLimits({ connections: 2, connects: 5 });
    expect([1, 2, 3].map(() => ips.open('a', 0))).toEqual([true, true, false]);
    expect(ips.open('b', 0)).toBe(true);
    ips.close('a');
    expect(ips.open('a', 0)).toBe(true);
    ips.close('a');
    expect(ips.open('a', 0)).toBe(true); // the fifth try this minute
    ips.close('a');
    expect(ips.open('a', 0)).toBe(false);
    expect(ips.open('a', 60_000)).toBe(true);
  });

  test('messages per address, over all its connections', () => {
    const ips = new IpLimits({ messages: 10 });
    ips.open('a', 0);
    ips.open('a', 0);
    const ok = Array.from({ length: 30 }, () => ips.message('a', 0)).filter(Boolean).length;
    expect(ok).toBe(20);
    expect(ips.message('a', 1000)).toBe(true);
  });

  test('the table of addresses is bounded and cleans up', () => {
    const ips = new IpLimits({ addresses: 100 });
    for (let i = 0; i < 100; i++) ips.open(`ip${i}`, 0);
    expect(ips.open('one more', 0)).toBe(false);
    for (let i = 0; i < 100; i++) ips.close(`ip${i}`);
    expect(ips.open('one more', 61_000)).toBe(true);
    expect(ips.table.size).toBe(1);
  });

  test('IPv6 counts per /64, IPv4 as it is', () => {
    expect(addressOf('::ffff:1.2.3.4')).toBe('1.2.3.4');
    expect(addressOf('2001:db8:1:2:aaaa::1')).toBe(addressOf('2001:0db8:0001:0002::5'));
    expect(addressOf('2001:db8:1:3::1')).not.toBe(addressOf('2001:db8:1:2::1'));
    expect(addressOf('::1')).toBe('0:0:0:0');
  });
});

describe('the real server', () => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = Bun.spawn(['bun', `${import.meta.dir}/../index.js`], {
    env: { ...process.env, PORT: port, ALLOWED_ORIGINS: 'https://game.test', MAX_PER_IP: '3' },
    stdout: 'pipe',
  });
  afterAll(() => server.kill());
  const up = server.stdout.getReader().read();

  const connect = (origin = 'https://game.test') => new Promise((resolve) => {
    const ws = new WebSocket(`ws://localhost:${port}`, { headers: { origin } });
    ws.onopen = () => resolve(ws);
    ws.onclose = () => resolve(null);
    ws.onerror = () => {};
  });
  const closed = (ws) => new Promise((resolve) => { ws.onclose = (e) => resolve(e.code); });

  test('checks the origin, the size and the number of connections', async () => {
    await up;
    expect(await connect('https://evil.test')).toBeNull();
    const [a, b, c] = [await connect(), await connect(), await connect()];
    expect(c).not.toBeNull();
    expect(await connect()).toBeNull();
    const health = await (await fetch(`http://localhost:${port}/health`)).json();
    expect(health).toMatchObject({ ok: true, players: 3, games: 0 });
    b.send('nonsense');
    expect(await closed(b)).toBe(1008);
    c.send('x'.repeat(5000));
    expect(await closed(c)).not.toBe(1000);
    const d = await connect();
    const pong = new Promise((resolve) => { d.onmessage = (e) => resolve(JSON.parse(e.data)); });
    d.send(JSON.stringify({ t: 'ping', c: 5 }));
    expect(await pong).toMatchObject({ t: 'pong', c: 5 });
    a.close(1000);
    d.close(1000);
  });
});
