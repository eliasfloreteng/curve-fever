// The site and the online server: one Bun process. Games live in memory, nothing is
// stored or logged about players.
//
//   bun server/index.js
//
// PORT             port to listen on (8787)
// ALLOWED_ORIGINS  other sites that may connect, separated by commas (none)
// TRUST_PROXY      1 if a reverse proxy in front sets X-Forwarded-For
// MAX_CLIENTS, MAX_GAMES, MAX_PER_IP
import { Lobby, LIMITS } from './lobby.js';
import { IpLimits, addressOf } from './limits.js';
import { MAX_MESSAGE } from './protocol.js';
import { site } from './site.js';

const env = process.env;
const number = (name, fallback) => {
  const n = Number(env[name] || fallback);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number`);
  return n;
};
const maxClients = number('MAX_CLIENTS', 200);
const origins = new Set((env.ALLOWED_ORIGINS || '').split(',').filter(Boolean));
const trustProxy = env.TRUST_PROXY === '1';

const lobby = new Lobby({ limits: { games: number('MAX_GAMES', LIMITS.games) } });
const ips = new IpLimits({ connections: number('MAX_PER_IP', 10) });
let clients = 0;
const now = () => performance.now();

// The proxy appends the address it saw last; anything before it can be made up.
function ipOf(req, server) {
  const forwarded = trustProxy && req.headers.get('x-forwarded-for')?.split(',').pop().trim();
  return addressOf(forwarded || server.requestIP(req)?.address || 'unknown');
}

// Pages from this server may always connect, others only if they are listed.
function allowed(req) {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  return origins.has(origin) || origin.replace(/^https?:\/\//, '') === req.headers.get('host');
}

const server = Bun.serve({
  port: number('PORT', 8787),
  maxRequestBodySize: 1024,

  fetch(req, srv) {
    if (new URL(req.url).pathname === '/health') {
      return Response.json({ ok: true, players: clients, games: lobby.games, looking: lobby.queue.length });
    }
    if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return site(req);
    if (!allowed(req)) return new Response('Wrong origin\n', { status: 403 });
    if (clients >= maxClients) return new Response('Full\n', { status: 503 });
    const ip = ipOf(req, srv);
    if (!ips.open(ip, now())) return new Response('Too many connections\n', { status: 429 });
    clients++;
    if (srv.upgrade(req, { data: { ip } })) return undefined;
    clients--;
    ips.close(ip);
    return new Response('Bad request\n', { status: 400 });
  },

  websocket: {
    maxPayloadLength: MAX_MESSAGE,
    idleTimeout: 30, // s; browsers send something every few seconds
    backpressureLimit: 256 * 1024, // for a browser that stopped reading
    closeOnBackpressureLimit: true,
    perMessageDeflate: false,

    open(ws) {
      ws.data.client = {
        ip: ws.data.ip,
        send: (msg) => ws.send(JSON.stringify(msg)),
        close: (code, reason) => ws.close(code, reason),
      };
      lobby.connect(ws.data.client, now());
    },
    message(ws, raw) {
      const { client, ip } = ws.data;
      if (client.done) return;
      if (ips.message(ip, now())) lobby.message(client, raw, now());
      else lobby.kick(client, 'too many messages');
    },
    close(ws, code) {
      clients--;
      ips.close(ws.data.ip);
      ws.data.client.done = true;
      lobby.disconnect(ws.data.client, code === 1000, now());
    },
  },
});

setInterval(() => lobby.tick(now()), 10);
setInterval(() => ips.sweep(now()), 60_000);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));

console.log(`Curve Fever on port ${server.port}`);
