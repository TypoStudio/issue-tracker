// Per-minute rate counters (RL# / RLIP# / RLYRL# keys) held in process memory (IST-104).
//
// One api process (Docker, self-host) sees every request, so counting here gives the same answer
// as the database did — without writing a row per user/IP per minute. Those rows never went away
// on DynamoDB Local (no TTL deletion) or Postgres (no cleanup job), and on DynamoDB they shared the
// users table that member lookups scan: 110k leftover counters made every getAllUsers take seconds.
//
// Lambda runs many instances that must share one count, so it keeps the database path (real
// DynamoDB TTL removes the rows there). METER# monthly totals are not rate counters and always
// stay in the database — the usage report reads them.

const counters = new Map(); // key → { count, expiresAt (epoch ms) }
let lastSweep = 0;

function enabled() {
  return !process.env.AWS_LAMBDA_FUNCTION_NAME;
}

/** True when `key` is a rate counter this module should hold instead of the database. */
function handles(key) {
  return enabled() && !String(key).startsWith("METER#");
}

// Drops expired entries at most once a minute, so the map stays at roughly the live window.
function sweep(now) {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [k, v] of counters) if (v.expiresAt <= now) counters.delete(k);
}

/** Same contract as userRepo.incrementRateCounter: returns the count after this increment. */
function increment(key, ttlEpochSec) {
  const now = Date.now();
  sweep(now);
  const cur = counters.get(key);
  if (cur && cur.expiresAt > now) {
    cur.count += 1;
    return cur.count;
  }
  counters.set(key, { count: 1, expiresAt: Number(ttlEpochSec) * 1000 || now + 5 * 60_000 });
  return 1;
}

function get(key) {
  const cur = counters.get(key);
  return cur && cur.expiresAt > Date.now() ? cur.count : 0;
}

module.exports = { handles, increment, get };
