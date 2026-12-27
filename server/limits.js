// Limits per IP address, with a bounded table.

const DEFAULTS = {
  connections: 10, // open at the same time (schools and phone networks share an IP)
  connects: 40, // new ones per minute
  messages: 200, // per second, all connections together
  addresses: 5000, // remembered at the same time
};

// A bucket that holds `size` tokens and refills in full every `ms`.
export class Bucket {
  constructor(size, ms, now) {
    this.size = size;
    this.ms = ms;
    this.left = size;
    this.at = now;
  }

  take(now) {
    this.left = Math.min(this.size, this.left + ((now - this.at) / this.ms) * this.size);
    this.at = now;
    if (this.left < 1) return false;
    this.left--;
    return true;
  }
}

// An IPv6 customer has a whole /64, so count that as one address.
export function addressOf(ip) {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1];
  if (!ip.includes(':')) return ip.slice(0, 64);
  const [head, tail] = ip.toLowerCase().split('%')[0].split('::');
  const parts = head ? head.split(':') : [];
  if (tail !== undefined) {
    const end = tail ? tail.split(':') : [];
    while (parts.length + end.length < 8) parts.push('0');
    parts.push(...end);
  }
  return parts.slice(0, 4).map((p) => p.replace(/^0+(?=.)/, '')).join(':').slice(0, 64);
}

export class IpLimits {
  constructor(options = {}) {
    this.max = { ...DEFAULTS, ...options };
    this.table = new Map();
  }

  // Whether this address may open one more connection. Pair with close().
  open(ip, now) {
    let e = this.table.get(ip);
    if (!e) {
      if (this.table.size >= this.max.addresses) this.sweep(now);
      if (this.table.size >= this.max.addresses) return false;
      e = {
        open: 0,
        connects: new Bucket(this.max.connects, 60_000, now),
        messages: new Bucket(this.max.messages * 2, 2000, now),
      };
      this.table.set(ip, e);
    }
    if (!e.connects.take(now) || e.open >= this.max.connections) return false;
    e.open++;
    return true;
  }

  close(ip) {
    const e = this.table.get(ip);
    if (e) e.open--;
  }

  message(ip, now) {
    return this.table.get(ip)?.messages.take(now) ?? false;
  }

  // Forget addresses that have been gone for a minute.
  sweep(now) {
    for (const [ip, e] of this.table) {
      if (e.open <= 0 && now - e.connects.at > 60_000) this.table.delete(ip);
    }
  }
}
