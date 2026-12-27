// What browsers may send. Anything else ends the connection.

export const MAX_MESSAGE = 200; // bytes

const int = (min, max) => (v) => Number.isInteger(v) && v >= min && v <= max;
const text = (re) => (v) => typeof v === 'string' && re.test(v);
const key = text(/^[0-9a-f]{32}$/); // a browser tab's secret, to get its seat back
const version = int(1, 1e6);

export const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';

const TYPES = {
  find: { v: version, key },
  host: { v: version, key, mode: text(/^(arcade|classic)$/) },
  join: { v: version, key, code: text(/^[a-z0-9]{10}$/) },
  ready: {},
  in: { r: int(1, 1e6), n: int(1, 1e6), k: int(0, 1e6), d: int(-1, 1) },
  again: {},
  leave: {},
  ping: { c: (v) => Number.isFinite(v) && Math.abs(v) < 1e15 },
};

// The message as an object, or null if there is anything wrong with it.
export function parse(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) return null;
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg?.t !== 'string' || !Object.hasOwn(TYPES, msg.t)) return null;
  const fields = TYPES[msg.t];
  const names = Object.keys(fields);
  if (Object.keys(msg).length !== names.length + 1) return null;
  return names.every((f) => Object.hasOwn(msg, f) && fields[f](msg[f])) ? msg : null;
}
