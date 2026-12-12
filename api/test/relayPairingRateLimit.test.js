// RLY-4-11 (D2) — `/api/agent` is IP rate limited, like every other prefix that answers a caller
// with no session.
//
// This stands up the **real app** (`src/app.js`) rather than a router assembled here, because the
// finding was about a mount line: `/api/public`, `/api/widget` and `/api/oauth/device` each carry
// `ipRateLimitMiddleware` and `/api/agent` did not. A test that re-mounted the router itself would
// pass while app.js stayed unchanged, which is exactly the mistake being corrected.
//
// What the gap cost: before RLY-4-10 the pairing routes were behind `authMiddleware`, so an
// unauthenticated caller was refused with a 401 before any store was touched. Since then a
// well-formed `pair_…` reaches a point read on every call, and `rateLimitMiddleware` — which keys off
// `actor.userId` — has never covered this prefix and could not.

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");

process.env.AI_PROVIDER = "mock";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";
process.env.FRONT_URL = "https://issue.example-a.test";
process.env.RELAY_AGENT_ENABLED = "true";

// The counter the limiter increments, and the pairing store the route would otherwise read. Both
// in memory: what is under test is the middleware being on the mount, not either backend.
const counters = new Map();
const fakeUserRepo = {
  async incrementRateCounter(key) {
    const next = (counters.get(key) || 0) + 1;
    counters.set(key, next);
    return next;
  },
};
const fakeDeviceRepo = require("./helpers/fakeDeviceRepo").create();
const reposModule = require("../src/repositories");
reposModule.getRepos = () => ({ deviceRepo: fakeDeviceRepo, userRepo: fakeUserRepo });

const app = require("../src/app");

let server;
let base;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

test("the unauthenticated pairing route is rate limited per IP", async () => {
  // One request per loop so the counter is deterministic; 120/min is the ceiling `/api/public` and
  // `/api/widget` use, so the 121st is the first refusal.
  const url = `${base}/api/agent/devices/pairings/pair_${crypto.randomBytes(16).toString("base64url")}`;
  let last;
  for (let i = 0; i < 121; i += 1) {
    last = await fetch(url);
    if (i < 120) {
      // Not 429 — a pairing that does not exist is still a 404, which is the route answering.
      assert.notEqual(last.status, 429, `refused early at call ${i + 1}`);
      assert.equal(last.headers.get("x-ratelimit-limit"), "120");
    }
  }
  assert.equal(last.status, 429);
  assert.equal(last.headers.get("retry-after"), "60");
  assert.equal((await last.json()).error.code, "RATE_LIMIT_EXCEEDED");

  // Its own bucket, so relay traffic and the public read API cannot exhaust one another.
  assert.ok([...counters.keys()].every((k) => k.startsWith("RLIP#agent#")), [...counters.keys()][0]);
});
