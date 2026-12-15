// What the server answers when neither a static file nor the api took a GET (start.js webFallback).
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, before, after } = require("node:test");
const { webFallback } = require("../start.js");
const express = require(path.join(__dirname, "..", "..", "api", "node_modules", "express"));

let dir;
let server;
let origin;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "web-fallback-"));
  fs.mkdirSync(path.join(dir, "assets"));
  fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>app</title>");
  fs.writeFileSync(path.join(dir, "assets", "here-1.js"), "export default 1");
  const app = express();
  app.use(express.static(dir, { index: false }));
  app.get(/^(?!\/(api|_s3)\/).*/, webFallback(dir));
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a page address gets index.html", async () => {
  for (const p of ["/", "/local/agents", "/local/issues/IST-12", "/acme/settings/ops-setup?project=IST"]) {
    const res = await fetch(origin + p);
    assert.equal(res.status, 200, p);
    assert.match(res.headers.get("content-type"), /text\/html/);
    assert.match(await res.text(), /<title>app<\/title>/);
  }
});

test("a build file that exists is served as it is", async () => {
  const res = await fetch(`${origin}/assets/here-1.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /javascript/);
});

test("a build file that is gone is a 404, not index.html", async () => {
  for (const p of ["/assets/AgentSessionsView-old.js", "/assets/index-old.css", "/assets/logo-old.svg", "/sw.js", "/gone.mjs", "/assets/x.js.map"]) {
    const res = await fetch(origin + p);
    assert.equal(res.status, 404, p);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(await res.text(), /<title>/);
  }
});

test("while index.html is missing a page address gets a page that asks again by itself", async () => {
  const file = path.join(dir, "index.html");
  const kept = fs.readFileSync(file);
  fs.rmSync(file);
  try {
    const res = await fetch(`${origin}/local/agents`);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("retry-after"), "2");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.match(await res.text(), /http-equiv="refresh" content="2"/);
  } finally {
    fs.writeFileSync(file, kept);
  }
  assert.equal((await fetch(`${origin}/local/agents`)).status, 200);
});
