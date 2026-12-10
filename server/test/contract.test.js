// The run contract's refusals, against the real start.js spawned the way an app spawns it: cleared
// environment, stdin and stdout piped. Only what is decided before Postgres starts, so it needs no
// network, no built package and no database; a started server's side (ready, stop, EOF, restart,
// crash) is scripts/run-package.mjs against a built package.
"use strict";
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const SERVER = path.join(__dirname, "..");
const START = path.join(SERVER, "start.js");
const SECRET = "ab".repeat(32);
const IS_WINDOWS = process.platform === "win32";

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ist-standalone-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// What the apps pass: a few inherited names and the contract's own (app/…/standalone/server.rs).
function baseEnv(dataDir) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, STANDALONE_CONTROL: "stdin" };
  if (IS_WINDOWS) Object.assign(env, { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, USERPROFILE: process.env.USERPROFILE });
  if (dataDir) env.STANDALONE_DATA_DIR = dataDir;
  env.STANDALONE_JWT_SECRET = SECRET;
  return env;
}

// Runs start.js to its exit: its exit code and its stdout, which must be one JSON event per line.
function run(env, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [START, ...args], { env, stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (b) => { out += b; });
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`start.js did not exit: ${out}`)); }, 30000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      const lines = out.split("\n").filter(Boolean);
      const events = lines.map((l) => {
        try { return JSON.parse(l); } catch { assert.fail(`stdout line is not JSON: ${l}`); }
      });
      resolve({ code, events });
    });
  });
}

const errorOf = (events) => events.find((e) => e.event === "error");

test("configuration it cannot run with is CONFIG, exit 2", async (t) => {
  const data = tempDir(t);
  const cases = [
    ["no data folder", { ...baseEnv(), STANDALONE_DATA_DIR: undefined }],
    ["a relative data folder", { ...baseEnv("relative/data") }],
    ["no secret", { ...baseEnv(data), STANDALONE_JWT_SECRET: undefined }],
    ["a short secret", { ...baseEnv(data), STANDALONE_JWT_SECRET: "short" }],
    ["a bad port", { ...baseEnv(data), STANDALONE_PORT: "70000" }],
  ];
  for (const [name, env] of cases) {
    for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
    const { code, events } = await run(env);
    assert.equal(code, 2, name);
    assert.equal(errorOf(events)?.code, "CONFIG", name);
    assert.ok(!events.some((e) => e.event === "ready"), name);
  }
});

test("a data folder another server holds is LOCKED, exit 3, and left as it was", { skip: IS_WINDOWS && "reads the holder's command line with ps" }, async (t) => {
  const data = tempDir(t);
  // A live process whose command line names start.js, as a running server's does.
  const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", START], { stdio: "ignore" });
  t.after(() => holder.kill("SIGKILL"));
  const lock = path.join(data, "server.lock");
  const held = JSON.stringify({ pid: holder.pid, startedAt: new Date().toISOString() });
  fs.writeFileSync(lock, held);

  const { code, events } = await run(baseEnv(data));
  assert.equal(code, 3);
  assert.equal(errorOf(events)?.code, "LOCKED");
  assert.equal(fs.readFileSync(lock, "utf8"), held, "the holder's lock is not touched");
  assert.ok(!fs.existsSync(path.join(data, "server.json")), "nothing of the holder's state is written");
});

test("a forced port that is taken is PORT_IN_USE, exit 4; a stale lock is taken over and let go", async (t) => {
  const data = tempDir(t);
  const busy = net.createServer();
  await new Promise((r) => busy.listen(0, "127.0.0.1", r));
  t.after(() => busy.close());
  // A lock left by a server that is gone: the pid of a process that has exited.
  const gone = spawnSync(process.execPath, ["-e", "process.pid"]).pid;
  fs.writeFileSync(path.join(data, "server.lock"), JSON.stringify({ pid: gone, startedAt: "2026-01-01T00:00:00.000Z" }));

  const { code, events } = await run({ ...baseEnv(data), STANDALONE_PORT: String(busy.address().port) });
  assert.equal(code, 4);
  assert.equal(errorOf(events)?.code, "PORT_IN_USE");
  assert.ok(!fs.existsSync(path.join(data, "server.lock")), "the lock goes with the process");
  assert.ok(fs.existsSync(path.join(data, "logs", "server.log")), "the server writes its own log");
  if (!IS_WINDOWS) {
    for (const f of ["server.json", "logs/server.log"]) {
      assert.equal(fs.statSync(path.join(data, f)).mode & 0o777, 0o600, f);
    }
    assert.equal(fs.statSync(data).mode & 0o777, 0o700, "data folder");
  }
  const state = JSON.parse(fs.readFileSync(path.join(data, "server.json"), "utf8"));
  assert.equal(state.port, undefined, "a forced port is not kept as the server's own");
  assert.ok(!JSON.stringify(state).includes(SECRET), "the app's secret is never written");
});

test("--check-runtime answers one line without a data folder", async () => {
  const { code, events } = await run({ PATH: process.env.PATH, HOME: process.env.HOME }, ["--check-runtime"]);
  assert.equal(code, 0);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, "runtime");
  if (!IS_WINDOWS) assert.equal(events[0].missing, false);
});

test("the package's version has release notes, which the build requires", () => {
  const { version } = require("../package.json");
  const r = spawnSync(process.execPath, [path.join(SERVER, "scripts", "changelog-notes.mjs"), path.join(SERVER, "CHANGELOG.md"), version], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const notes = JSON.parse(r.stdout);
  assert.equal(notes[0].version, version);
  assert.ok(notes[0].ko && notes[0].en);
});

test("every stage the server reports names itself in Korean and English", () => {
  const { STAGES } = require("../start.js");
  const source = fs.readFileSync(path.join(SERVER, "start.js"), "utf8");
  const reported = new Set();
  for (const [, args] of source.matchAll(/\bprogress\(([^)]*)\)/g)) {
    for (const [, stage] of args.matchAll(/"([a-z-]+)"/g)) reported.add(stage);
  }
  assert.ok(reported.size >= 8, [...reported].join(","));
  for (const stage of reported) {
    assert.ok(STAGES[stage]?.ko && STAGES[stage]?.en, `${stage} has words`);
  }
  assert.deepEqual(Object.keys(STAGES).sort(), [...reported].sort(), "and the table has nothing else");
});
