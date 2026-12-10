// The resource levels the app's Standalone page offers (run contract: STANDALONE_RESOURCES).
"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { resolveResources, pgSettings } = require("../start.js");

const GB = 2 ** 30;

test("normal follows the computer's memory", () => {
  assert.equal(resolveResources({}, 4 * GB).connections, 2);
  assert.equal(resolveResources({}, 8 * GB).connections, 3);
  assert.equal(resolveResources({}, 32 * GB).connections, 4);
  assert.equal(resolveResources({}, 32 * GB).cacheMb, 64);
  assert.equal(resolveResources({ STANDALONE_RESOURCES: "unknown" }, 4 * GB).level, "normal");
});

test("saver and max are fixed whatever the memory", () => {
  assert.deepEqual(resolveResources({ STANDALONE_RESOURCES: "saver" }, 64 * GB), { level: "saver", connections: 2, cacheMb: 16, idleMs: 5000, parallel: false });
  assert.equal(resolveResources({ STANDALONE_RESOURCES: "max" }, 4 * GB).connections, 8);
});

test("custom numbers are kept in range, and a pool never drops below two", () => {
  const custom = (c, m) => resolveResources({ STANDALONE_RESOURCES: "custom", STANDALONE_DB_CONNECTIONS: c, STANDALONE_DB_CACHE_MB: m }, 16 * GB);
  assert.deepEqual([custom("6", "100").connections, custom("6", "100").cacheMb], [6, 100]);
  assert.deepEqual([custom("1", "1").connections, custom("1", "1").cacheMb], [2, 16]);
  assert.deepEqual([custom("99", "99999").connections, custom("99", "99999").cacheMb], [10, 512]);
  assert.deepEqual([custom(undefined, "x").connections, custom(undefined, "x").cacheMb], [4, 32]);
});

test("Postgres settings follow the level", () => {
  const saver = pgSettings(resolveResources({ STANDALONE_RESOURCES: "saver" }));
  assert.ok(saver.includes("shared_buffers=16MB"));
  assert.ok(saver.includes("max_parallel_workers=0"));
  const max = pgSettings(resolveResources({ STANDALONE_RESOURCES: "max" }));
  assert.ok(max.includes("shared_buffers=128MB"));
  assert.ok(max.includes("max_parallel_workers=2"));
  const many = pgSettings(resolveResources({ STANDALONE_RESOURCES: "custom", STANDALONE_DB_CONNECTIONS: "10" }));
  assert.ok(many.includes("max_connections=20"));
});
