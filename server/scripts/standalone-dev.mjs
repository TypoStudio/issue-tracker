#!/usr/bin/env node
// Standalone dev runner: run the Standalone server (server/start.js) from a source checkout,
// restart it when api/ or server/ code changes, and keep the web side fresh.
//
// Put this file in <repo>/server/scripts/ and run from anywhere:
//   node server/scripts/standalone-dev.mjs                 # web: vite build --watch → same origin (uploads work)
//   node server/scripts/standalone-dev.mjs --web hmr       # web: Vite dev server with HMR on :5173 (proxy to the server)
//   node server/scripts/standalone-dev.mjs --web none      # serve the existing web/dist as is
//   node server/scripts/standalone-dev.mjs --data ~/somewhere --reset
//
// Data lives in ~/.issue-tracker-standalone-dev (never the app's own Standalone folder).
// The JWT secret is kept beside it so the browser token survives restarts.
// Needs: npm ci in server/, deps in api/ and web/ (yarn install at the repo root).
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(HERE, "..");
const ROOT = path.resolve(SERVER, "..");
const WEB = path.join(ROOT, "web");
const API = path.join(ROOT, "api");

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const WEB_MODE = opt("web", "build"); // build | hmr | none
const DATA = path.resolve(opt("data", path.join(os.homedir(), ".issue-tracker-standalone-dev")).replace(/^~/, os.homedir()));
const SECRET_FILE = `${DATA}.jwt-secret`;

if (!["build", "hmr", "none"].includes(WEB_MODE)) { console.error(`--web must be build | hmr | none`); process.exit(2); }
if (argv.includes("--reset")) {
  fs.rmSync(DATA, { recursive: true, force: true });
  console.log(`[dev] reset: removed ${DATA}`);
}
for (const d of [path.join(SERVER, "node_modules"), path.join(API, "node_modules")]) {
  if (!fs.existsSync(d)) { console.error(`[dev] missing ${d} — install dependencies first (see README)`); process.exit(2); }
}

if (!fs.existsSync(SECRET_FILE)) fs.writeFileSync(SECRET_FILE, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
const SECRET = fs.readFileSync(SECRET_FILE, "utf8").trim();

function signAdminToken(admin, ttlSec = 30 * 24 * 3600) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const iat = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ ...admin, iat, exp: iat + ttlSec })}`;
  return `${body}.${crypto.createHmac("sha256", SECRET).update(body).digest("base64url")}`;
}

const children = [];
function run(name, cmd, args, opts) {
  const c = spawn(cmd, args, { stdio: ["ignore", "pipe", "inherit"], ...opts });
  children.push(c);
  c.on("exit", (code, sig) => console.log(`[dev] ${name} exited (${sig || code})`));
  return c;
}

// 1. Web first (build mode), so web/dist exists before the server serves it.
const viteBin = path.join(WEB, "node_modules", ".bin", process.platform === "win32" ? "vite.cmd" : "vite");
const viteCmd = fs.existsSync(viteBin) ? viteBin : "npx";
const viteArgs = (a) => (viteCmd === "npx" ? ["vite", ...a] : a);
const prefix = (stream, tag) => readline.createInterface({ input: stream }).on("line", (l) => console.log(`[${tag}] ${l}`));

if (WEB_MODE === "build") {
  const w = run("vite build --watch", viteCmd, viteArgs(["build", "--watch", "--emptyOutDir", "false"]), {
    cwd: WEB, env: { ...process.env, VITE_API_URL: "/api" }, shell: process.platform === "win32",
  });
  prefix(w.stdout, "web");
}

// 2. Server under node --watch: any change to start.js or a required api/src file restarts it
//    (SIGTERM → graceful stop of HTTP + Postgres, then a fresh boot on the same port).
const server = run("server", process.execPath, [
  "--watch", "--watch-preserve-output", path.join(SERVER, "start.js"),
], {
  env: {
    ...process.env,
    STANDALONE_DATA_DIR: DATA,
    STANDALONE_JWT_SECRET: SECRET,
    STANDALONE_ADMIN_NAME: process.env.STANDALONE_ADMIN_NAME || "Dev",
    RELAY_AGENT_ENABLED: process.env.RELAY_AGENT_ENABLED || "true",
  },
});

let hmrStarted = false;
readline.createInterface({ input: server.stdout }).on("line", (line) => {
  let ev;
  try { ev = JSON.parse(line); } catch { console.log(`[server] ${line}`); return; }
  if (ev.event === "progress") return console.log(`[server] … ${ev.stage}`);
  if (ev.event === "error") return console.log(`[server] ERROR ${ev.code}: ${ev.message}`);
  if (ev.event === "stopped") return console.log(`[server] stopped (${ev.reason}, ${ev.stopMs}ms)`);
  if (ev.event !== "ready") return console.log(`[server] ${line}`);

  const token = signAdminToken(ev.admin);
  const pageOrigin = WEB_MODE === "hmr" ? "http://localhost:5173" : ev.origin;
  console.log(`\n[dev] ready in ${ev.timingsMs?.listen ?? "?"}ms · log ${ev.logFile}`);
  console.log(`[dev] open      ${pageOrigin}`);
  console.log(`[dev] first time only, in that page's DevTools console, then reload:`);
  console.log(`      localStorage.setItem('jwt-token', '${token}')\n`);

  if (WEB_MODE === "hmr" && !hmrStarted) {
    hmrStarted = true;
    const v = run("vite dev", viteCmd, viteArgs(["--port", "5173", "--strictPort"]), {
      cwd: WEB, shell: process.platform === "win32",
      env: { ...process.env, VITE_API_URL: "/api", VITE_PROXY_TARGET: ev.origin },
    });
    prefix(v.stdout, "web");
  }
});

let quitting = false;
function quit() {
  if (quitting) return;
  quitting = true;
  console.log("\n[dev] stopping…");
  for (const c of children) c.kill("SIGTERM");
  setTimeout(() => process.exit(0), 20000).unref();
  Promise.all(children.map((c) => (c.exitCode !== null ? null : new Promise((r) => c.once("exit", r))))).then(() => process.exit(0));
}
process.on("SIGINT", quit);
process.on("SIGTERM", quit);
