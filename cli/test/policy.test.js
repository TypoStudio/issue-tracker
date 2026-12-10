import { test } from "node:test";
import assert from "node:assert/strict";

import { parseHost, assertEndpoint, tokenIdOf, isLoopback } from "../lib/policy.js";

test("parseHost: 스킴 없는 host는 https로 읽는다", () => {
  assert.equal(parseHost("issues.example.com"), "https://issues.example.com");
  assert.equal(parseHost("https://issues.example.com/"), "https://issues.example.com");
  assert.equal(parseHost("https://issues.example.com/path"), "https://issues.example.com");
});

test("parseHost: http는 기본으로 거부한다", () => {
  assert.throws(() => parseHost("http://issues.example.com"), /http 연결은 기본으로 거부/);
  assert.throws(() => parseHost("http://127.0.0.1:4000"), /http 연결은 기본으로 거부/);
});

test("parseHost: --allow-insecure는 loopback에만 적용된다", () => {
  const opts = { allowInsecure: true };
  assert.equal(parseHost("http://127.0.0.1:4000", opts), "http://127.0.0.1:4000");
  assert.equal(parseHost("http://localhost:4000", opts), "http://localhost:4000");
  assert.throws(() => parseHost("http://issues.example.com", opts), /loopback host에만/);
  assert.throws(() => parseHost("http://10.0.0.5", opts), /loopback host에만/);
});

test("parseHost: http/https 외 스킴과 빈 값은 거부한다", () => {
  assert.throws(() => parseHost("ftp://issues.example.com"), /지원하지 않는 scheme/);
  assert.throws(() => parseHost("  "), /비어 있습니다/);
});

test("assertEndpoint: same-origin만 통과한다", () => {
  const host = "https://issues.example.com";
  assert.equal(
    assertEndpoint("https://issues.example.com/api/oauth/device/token", host),
    "https://issues.example.com/api/oauth/device/token"
  );
  assert.throws(
    () => assertEndpoint("https://evil.example.net/api/oauth/device/token", host),
    /다른 origin/
  );
  // 포트가 다르면 다른 origin이다.
  assert.throws(() => assertEndpoint("https://issues.example.com:8443/api/x", host), /다른 origin/);
});

test("assertEndpoint: --allow-endpoint 로 지정한 origin만 예외다", () => {
  const host = "https://issues.example.com";
  const allowed = { allowedOrigins: ["https://auth.example.com"] };
  assert.equal(
    assertEndpoint("https://auth.example.com/oauth/token", host, allowed),
    "https://auth.example.com/oauth/token"
  );
  assert.throws(() => assertEndpoint("https://other.example.com/oauth/token", host, allowed), /다른 origin/);
});

test("assertEndpoint: http endpoint는 loopback + allowInsecure 일 때만 통과한다", () => {
  assert.throws(
    () => assertEndpoint("http://issues.example.com/api/x", "https://issues.example.com"),
    /http endpoint/
  );
  assert.equal(
    assertEndpoint("http://127.0.0.1:4000/api/x", "http://127.0.0.1:4000", { allowInsecure: true }),
    "http://127.0.0.1:4000/api/x"
  );
  // allowInsecure 없이는 loopback 이어도 거부.
  assert.throws(
    () => assertEndpoint("http://127.0.0.1:4000/api/x", "http://127.0.0.1:4000"),
    /http endpoint/
  );
});

test("assertEndpoint: 없거나 깨진 endpoint는 거부한다", () => {
  const host = "https://issues.example.com";
  assert.throws(() => assertEndpoint(undefined, host), /endpoint가 없습니다/);
  assert.throws(() => assertEndpoint("", host), /endpoint가 없습니다/);
  assert.throws(() => assertEndpoint("not a url", host), /URL로 해석할 수 없습니다/);
});

test("실제 배포 매니페스트 형태는 그대로 통과한다", () => {
  // web/scripts/build-wellknown.mjs 가 만드는 모양 — 전부 같은 base 에서 파생된다.
  const base = "https://issue.example.com";
  for (const ep of [
    `${base}/api/oauth/device/authorize`,
    `${base}/api/oauth/device/token`,
    `${base}/api/mcp`,
  ]) {
    assert.equal(assertEndpoint(ep, parseHost(base)), ep);
  }
});

test("tokenIdOf: itk_<id>_<secret> 에서 id만 뽑는다", () => {
  assert.equal(tokenIdOf("itk_abc123_ssshhh"), "abc123");
  assert.equal(tokenIdOf("itk_abc123_sss_hhh"), "abc123");
  assert.equal(tokenIdOf("jwt.like.thing"), null);
  assert.equal(tokenIdOf(undefined), null);
});

test("isLoopback", () => {
  assert.ok(isLoopback("127.0.0.1"));
  assert.ok(isLoopback("localhost"));
  assert.ok(isLoopback("[::1]"));
  assert.ok(!isLoopback("10.0.0.5"));
  assert.ok(!isLoopback("issues.example.com"));
});
