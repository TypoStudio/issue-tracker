#!/usr/bin/env node
// IST-89: `.itk` export and import on Standalone, every stage (issue · project · docs · CRM · org), in
// both directions, through the browser's own transfer code (web/src/utils/__tests__/itkLive.test.ts).
//
//   node scripts/itk-roundtrip.mjs [--data /tmp/itk-roundtrip]
//       [--source <origin> --source-token <jwt> [--source-org <orgId>]
//        --issue <code> --project <prefix> --crm <prefix> --docs <org|prefix>]
//
// Starts two Standalone servers from this source tree (../start.js, ../../api, ../../web/dist built
// with VITE_API_URL=/api — the same needs as run-package.mjs), each with its own data dir and admin:
//
//   1. A → A   files exported from Standalone come back into the same Standalone (seeded data)
//   2. A → B   files from one Standalone go into another, whose admin has a different account
//   3. S → B   only with --source: files exported from that server (read-only there apart from the
//              export's own audit record) go into Standalone
//
// A is reached with the old app's admin token, B with the Ari Base app's `sub: "local"` token, so both
// token shapes carry the whole transfer. Exits non-zero when a round trip fails.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const START = path.join(HERE, "..", "start.js");
const WEB = path.join(HERE, "..", "..", "web");
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const ROOT = path.resolve(opt("data", "/tmp/itk-roundtrip"));

const servers = [];
function stopAll() {
  for (const s of servers) { try { s.child.kill("SIGTERM"); } catch { /* gone */ } }
}
process.on("exit", stopAll);

function start(name, firstRun) {
  const dataDir = path.join(ROOT, name);
  fs.rmSync(dataDir, { recursive: true, force: true });
  const secret = crypto.randomBytes(32).toString("hex");
  const child = spawn(process.execPath, [START], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, STANDALONE_DATA_DIR: dataDir, STANDALONE_JWT_SECRET: secret, STANDALONE_CONTROL: "stdin", ...firstRun },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const server = { name, child, secret, dataDir };
  servers.push(server);
  server.ready = new Promise((resolve, reject) => {
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      let ev;
      try { ev = JSON.parse(line); } catch { return; }
      if (ev.event === "ready") resolve(ev);
      if (ev.event === "error") reject(new Error(`${name}: ${ev.code} ${ev.message}`));
    });
    child.once("exit", (code) => reject(new Error(`${name} exited (${code}); see ${dataDir}/logs/server.log`)));
  });
  return server;
}

function sign(secret, claims) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64(claims)}`;
  return `${body}.${crypto.createHmac("sha256", secret).update(body).digest("base64url")}`;
}
const now = () => Math.floor(Date.now() / 1000);
// Old app: the admin's own claims (README "로그인 없음"). Ari Base app: `sub: "local"`, 15 minutes.
const adminToken = (s, ready) => sign(s.secret, { ...ready.admin, iat: now(), exp: now() + 3600 });
const localToken = (s) => sign(s.secret, { sub: "local", aud: "web", iat: now(), exp: now() + 900 });

function roundTrip(label, env) {
  console.log(`\n── ${label}`);
  // A run that hangs fails instead of holding the servers up.
  const r = spawnSync(path.join(WEB, "node_modules", ".bin", "vitest"), ["run", "--reporter=verbose", "src/utils/__tests__/itkLive.test.ts"], {
    cwd: WEB, env: { ...process.env, ...env }, stdio: ["ignore", "inherit", "inherit"], timeout: 15 * 60 * 1000,
  });
  return r.status === 0;
}

fs.mkdirSync(ROOT, { recursive: true });
const a = start("a", { STANDALONE_ADMIN_NAME: "Standalone A", STANDALONE_ORG_NAME: "단독 A" });
const b = start("b", { STANDALONE_ADMIN_NAME: "Standalone B", STANDALONE_ADMIN_EMAIL: "owner@b.example", STANDALONE_ORG_NAME: "단독 B" });
const [readyA, readyB] = await Promise.all([a.ready, b.ready]);
console.log(`A ${readyA.origin} (${readyA.admin.sub})   B ${readyB.origin} (${readyB.admin.sub})`);
const saveDir = path.join(ROOT, "files");
fs.rmSync(saveDir, { recursive: true, force: true });
fs.mkdirSync(saveDir, { recursive: true });

const results = [];
// The token lifetimes cover one round trip each, so each is signed just before its run.
results.push(["A → A", roundTrip("Standalone → the same Standalone", {
  ITK_LIVE_TARGET: readyA.origin, ITK_LIVE_TARGET_TOKEN: adminToken(a, readyA), ITK_LIVE_SEED: "1",
})]);
results.push(["A → B", roundTrip("Standalone → another Standalone", {
  ITK_LIVE_SOURCE: readyA.origin, ITK_LIVE_SOURCE_TOKEN: adminToken(a, readyA), ITK_LIVE_SEED: "1",
  ITK_LIVE_TARGET: readyB.origin, ITK_LIVE_TARGET_TOKEN: localToken(b), ITK_LIVE_SAVE_DIR: saveDir,
})]);
if (opt("source")) {
  results.push(["S → B", roundTrip(`${opt("source")} → Standalone`, {
    ITK_LIVE_SOURCE: opt("source"), ITK_LIVE_SOURCE_TOKEN: opt("source-token"), ITK_LIVE_SOURCE_ORG: opt("source-org", ""),
    ITK_LIVE_ISSUE: opt("issue", ""), ITK_LIVE_PROJECT: opt("project", ""), ITK_LIVE_CRM: opt("crm", ""), ITK_LIVE_DOCS: opt("docs", ""),
    ITK_LIVE_STAGES: ["issue", "project", "crm", "docs", "org"].filter((s) => s === "org" ? !argv.includes("--no-org") : opt(s === "issue" ? "issue" : s)).join(","),
    ITK_LIVE_TARGET: readyB.origin, ITK_LIVE_TARGET_TOKEN: localToken(b),
  })]);
}

for (const s of servers) s.child.stdin.end();
await Promise.all(servers.map((s) => new Promise((r) => (s.child.exitCode !== null ? r() : s.child.once("exit", r)))));
console.log("\n" + results.map(([n, ok]) => `${ok ? "PASS" : "FAIL"}  ${n}`).join("\n"));
console.log(`exported files from A: ${saveDir}`);
process.exit(results.every(([, ok]) => ok) ? 0 : 1);
