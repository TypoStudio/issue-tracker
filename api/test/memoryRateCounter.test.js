// IST-104 — per-minute rate counters stay in memory outside Lambda, so no row is written per request.
const test = require("node:test");
const assert = require("node:assert");

const counter = require("../src/repositories/memoryRateCounter");

test("counts per key and reads back the live count", () => {
  delete process.env.AWS_LAMBDA_FUNCTION_NAME;
  const ttl = Math.floor(Date.now() / 1000) + 300;
  assert.strictEqual(counter.handles("RL#u1#2026-11-12T05:00"), true);
  assert.strictEqual(counter.increment("RL#u1#2026-11-12T05:00", ttl), 1);
  assert.strictEqual(counter.increment("RL#u1#2026-11-12T05:00", ttl), 2);
  assert.strictEqual(counter.increment("RLIP#auth#1.2.3.4#2026-11-12T05:00", ttl), 1);
  assert.strictEqual(counter.get("RL#u1#2026-11-12T05:00"), 2);
  assert.strictEqual(counter.get("RL#missing"), 0);
});

test("an expired counter starts over", () => {
  delete process.env.AWS_LAMBDA_FUNCTION_NAME;
  const past = Math.floor(Date.now() / 1000) - 1;
  counter.increment("LOGINFAIL#u2", past);
  assert.strictEqual(counter.get("LOGINFAIL#u2"), 0);
  assert.strictEqual(counter.increment("LOGINFAIL#u2", past + 600), 1);
});

test("monthly meters and Lambda keep the database path", () => {
  delete process.env.AWS_LAMBDA_FUNCTION_NAME;
  assert.strictEqual(counter.handles("METER#u1#2026-11"), false);
  process.env.AWS_LAMBDA_FUNCTION_NAME = "api";
  try {
    assert.strictEqual(counter.handles("RL#u1#2026-11-12T05:00"), false);
  } finally {
    delete process.env.AWS_LAMBDA_FUNCTION_NAME;
  }
});
