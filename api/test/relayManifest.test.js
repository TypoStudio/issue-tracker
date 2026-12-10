// RLY-0-5 — the relay entry point advertised by /api/agent/manifest.
//
// The flag defaults to off and the deployment origin is derived from FRONT_URL, never from the
// request host: the relay app binds sessions to this value (dev plan D8), so it has to be the
// web origin the browser sees.

const test = require("node:test");
const assert = require("node:assert");

process.env.AI_PROVIDER = "mock";

const { buildManifest } = require("../src/services/manifestService");

const REQ = { get: () => undefined, secure: false };

// Run `fn` with the given env values applied, restoring the previous state afterwards.
function withEnv(values, fn) {
  const saved = {};
  for (const key of Object.keys(values)) {
    saved[key] = process.env[key];
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  try {
    return fn();
  } finally {
    for (const key of Object.keys(values)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test("relay is disabled when the flag is unset", () => {
  withEnv({ RELAY_AGENT_ENABLED: undefined }, () => {
    const { relay } = buildManifest(REQ);
    assert.equal(relay.enabled, false);
    assert.deepEqual(relay.protocolVersions, [1, 2]);
  });
});

test("RELAY_AGENT_ENABLED=true enables relay", () => {
  withEnv({ RELAY_AGENT_ENABLED: "true" }, () => {
    assert.equal(buildManifest(REQ).relay.enabled, true);
  });
});

test("deploymentOrigin is the origin of FRONT_URL, path dropped", () => {
  withEnv({ FRONT_URL: "https://issue.example.com/some/path" }, () => {
    assert.equal(buildManifest(REQ).relay.deploymentOrigin, "https://issue.example.com");
  });
});

test("deploymentOrigin is null when FRONT_URL is unset", () => {
  withEnv({ FRONT_URL: undefined }, () => {
    assert.equal(buildManifest(REQ).relay.deploymentOrigin, null);
  });
});

test("deploymentOrigin is null when FRONT_URL is not a URL", () => {
  withEnv({ FRONT_URL: "not a url" }, () => {
    assert.equal(buildManifest(REQ).relay.deploymentOrigin, null);
  });
});

// RLY-5-15 — the app's own, unauthenticated copy of the same block.
//
// The relay app holds no credential for a server it has not paired with yet, so it cannot read the
// authenticated `/api/agent/manifest`. Reading that one is what made a first pairing die with 401
// the moment the user approved on the native window. These tests pin the two properties that make
// the new route usable: no `Authorization` needed, and the same shape as the manifest's block.

const express = require("express");
const request = require("node:http");

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

// `withEnv` above restores as soon as its callback returns, which for an async callback is before
// the request runs. These tests need the value to survive the await.
async function withEnvAsync(values, fn) {
  const saved = {};
  for (const key of Object.keys(values)) {
    saved[key] = process.env[key];
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(values)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function get(port, path) {
  return new Promise((resolve, reject) => {
    request
      .get({ host: "127.0.0.1", port, path }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      })
      .on("error", reject);
  });
}

test("the app reads the relay block without any Authorization header", async () => {
  await withEnvAsync({ RELAY_AGENT_ENABLED: "true", FRONT_URL: "http://localhost:5173" }, async () => {
    const ctrl = require("../src/controllers/relayDeviceController");
    const app = express();
    app.get("/api/agent/relay/manifest", ctrl.relayManifest);
    const server = await listen(app);
    try {
      const res = await get(server.address().port, "/api/agent/relay/manifest");
      assert.equal(res.status, 200);
      const { data } = JSON.parse(res.body);
      // The same three fields, spelled the same way: the app parses this and the manifest's block
      // with one struct.
      assert.deepEqual(data.relay, {
        enabled: true,
        // 1: the v1 desktop app and web; 2: the app on protocol v2, whose server windows refuse a
        // server that lists 1 alone (IST-122 T3).
        protocolVersions: [1, 2],
        deploymentOrigin: "http://localhost:5173",
      });
      assert.deepEqual(data.relay, buildManifest(REQ).relay);
    } finally {
      server.close();
    }
  });
});

test("a server with the flag off answers 'disabled' rather than 404", async () => {
  // The app can then say "이 서버는 직접 연결을 제공하지 않습니다" instead of treating the address as
  // not-this-product, which is what a 404 means to it.
  await withEnvAsync({ RELAY_AGENT_ENABLED: undefined, FRONT_URL: "http://localhost:5173" }, async () => {
    const ctrl = require("../src/controllers/relayDeviceController");
    const app = express();
    app.get("/api/agent/relay/manifest", ctrl.relayManifest);
    const server = await listen(app);
    try {
      const res = await get(server.address().port, "/api/agent/relay/manifest");
      assert.equal(res.status, 200);
      assert.equal(JSON.parse(res.body).data.relay.enabled, false);
    } finally {
      server.close();
    }
  });
});
