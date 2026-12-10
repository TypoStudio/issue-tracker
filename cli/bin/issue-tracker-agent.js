#!/usr/bin/env node
// Phase 10-5: Onboarding CLI
//
// Usage:
//   npx -y https://<host>/agent/cli.tgz connect https://<host>
//   npx -y https://<host>/agent/cli.tgz connect https://<host> --client claude-code

import { spawn } from "node:child_process";
import { platform } from "node:os";

import { parseHost, assertEndpoint, tokenIdOf } from "../lib/policy.js";
import { saveCredentials, writeMcpConfig, credentialsPath } from "../lib/store.js";

const args = process.argv.slice(2);
const cmd = args[0];

const USAGE =
  "사용법: issue-tracker-agent connect <host> [옵션]\n" +
  "  --client claude-code|claude-desktop|cli-generic\n" +
  "  --scope 'issues:read issues:write'\n" +
  "  --write-mcp <path>        MCP 설정 파일에 바로 병합\n" +
  "  --print-token             토큰을 화면에 출력 (기본: 출력하지 않음)\n" +
  "  --allow-insecure          loopback host에 한해 http 허용\n" +
  "  --allow-endpoint <origin> 매니페스트의 타 origin endpoint 허용 (반복 가능)";

if (cmd !== "connect" || !args[1]) {
  console.error(USAGE);
  process.exit(1);
}

const flag = (k) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : null;
};
const has = (k) => args.includes(k);
const flagAll = (k) =>
  args.reduce((out, a, i) => (a === k && args[i + 1] ? [...out, args[i + 1]] : out), []);

const clientId = flag("--client") || "claude-code";
const scope = flag("--scope") || "issues:read issues:write comments:write";
const allowInsecure = has("--allow-insecure");
const printToken = has("--print-token");
const writeMcpPath = flag("--write-mcp");
const allowedOrigins = flagAll("--allow-endpoint");

// Parsed up here rather than inside the run, so a bad host is a one-line message instead of the
// unhandled rejection an argument error would otherwise become.
let host;
try {
  host = parseHost(args[1], { allowInsecure });
} catch (err) {
  console.error(`\n[X] ${err.message || err}`);
  process.exit(1);
}
const endpointOpts = { allowInsecure, allowedOrigins };

/// Per-request ceiling. The Device Flow's own deadline only bounds the loop, not a single
/// request that never answers, which is how onboarding used to hang past the code's expiry.
const REQUEST_TIMEOUT_MS = 15_000;

function openInBrowser(url) {
  const p = platform();
  // `start` is a cmd.exe builtin, not an executable — spawning it directly is ENOENT, and that
  // error arrives on the `error` event rather than as a throw, so the old try/catch never saw it.
  // The empty "" is the window title `start` would otherwise read the URL as.
  const [opener, openerArgs] =
    p === "darwin"
      ? ["open", [url]]
      : p === "win32"
        ? ["cmd.exe", ["/d", "/s", "/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(opener, openerArgs, { stdio: "ignore", detached: true, windowsVerbatimArguments: false });
    child.on("error", () => {
      console.log(`      (자동 열기 실패 — 위 주소를 직접 열어주세요)`);
    });
    child.unref();
  } catch {
    console.log(`      (자동 열기 실패 — 위 주소를 직접 열어주세요)`);
  }
}

async function postJson(url, body) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

async function fetchManifest(hostOrigin) {
  const res = await fetch(`${hostOrigin}/.well-known/issue-tracker-agent.json`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Discovery 실패: ${res.status}`);
  return res.json();
}

async function startDeviceFlow(endpoint, clientId, scope) {
  const res = await postJson(endpoint, { client_id: clientId, scope });
  const body = await res.json();
  if (!res.ok) throw new Error(`/authorize 실패: ${body.error_description || body.error || res.status}`);
  return body;
}

async function pollToken(endpoint, deviceCode, clientId, intervalSec, expiresInSec) {
  const deadline = Date.now() + expiresInSec * 1000;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, intervalSec * 1000));
    // Never wait past the code's own expiry: a request that outlives the deadline can only
    // report a failure the loop already knows about.
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: deviceCode,
        client_id: clientId,
      }),
      signal: AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, remaining)),
    });
    const body = await res.json();
    if (res.ok && body.access_token) return body;
    if (body.error === "authorization_pending") continue;
    if (body.error === "slow_down") { intervalSec += 5; continue; }
    throw new Error(`토큰 폴링 실패: ${body.error_description || body.error}`);
  }
  throw new Error("user_code 만료 — 다시 시도해주세요.");
}

(async () => {
  console.log(`[1/4] Discovery 매니페스트 확인 (${host}/.well-known/issue-tracker-agent.json)`);
  const manifest = await fetchManifest(host);
  console.log(`      service: ${manifest.service?.name}`);
  console.log(`      api    : ${manifest.api?.baseUrl}`);

  // Checked before anything is sent: these three are where credentials travel.
  const deviceEndpoint = assertEndpoint(manifest.oauth?.deviceAuthorizationEndpoint, host, endpointOpts);
  const tokenEndpoint = assertEndpoint(manifest.oauth?.tokenEndpoint, host, endpointOpts);
  const mcpEndpoint = assertEndpoint(manifest.mcp?.endpoint || `${host}/api/mcp`, host, endpointOpts);

  console.log(`\n[2/4] OAuth Device Flow 시작 (client=${clientId})`);
  const dev = await startDeviceFlow(deviceEndpoint, clientId, scope);
  console.log(`      user_code         : ${dev.user_code}`);
  console.log(`      verification_uri  : ${dev.verification_uri}`);
  console.log(`      expires_in        : ${dev.expires_in}s, interval ${dev.interval}s`);

  const verifyComplete = dev.verification_uri_complete || `${dev.verification_uri}?user_code=${encodeURIComponent(dev.user_code)}`;
  console.log(`\n[3/4] 브라우저 자동 오픈을 시도합니다.`);
  console.log(`      열리지 않으면 직접 접속: ${verifyComplete}`);
  console.log(`      사이트에 로그인된 상태에서 user_code를 확인하고 [승인] 버튼을 눌러주세요.\n`);
  openInBrowser(verifyComplete);

  console.log(`[4/4] 승인을 기다리는 중...`);
  const token = await pollToken(tokenEndpoint, dev.device_code, clientId, dev.interval, dev.expires_in);
  const accessToken = token.access_token;
  const grantedScope = token.scope || "(default)";
  const tokenId = tokenIdOf(accessToken);
  console.log(`      ✅ access_token 발급 완료 (scope: ${grantedScope})\n`);

  const saved = await saveCredentials({ host, token: accessToken, scope: token.scope, tokenId });
  console.log(`========== 다음 단계 ==========`);
  console.log(`토큰을 소유자만 읽을 수 있는 파일에 저장했습니다 (0600):`);
  console.log(`  ${saved}\n`);

  if (writeMcpPath) {
    console.log(`MCP 설정에 병합합니다:`);
    console.log(`  대상 : ${writeMcpPath}`);
    console.log(`  서버 : issue-tracker → ${mcpEndpoint}`);
    console.log(`  권한 : ${grantedScope}`);
    const written = await writeMcpConfig(writeMcpPath, {
      name: "issue-tracker",
      endpoint: mcpEndpoint,
      token: accessToken,
    });
    console.log(`  ✅ 병합 완료: ${written}\n`);
  } else {
    console.log(`MCP 클라이언트 설정에 아래를 머지하세요. --write-mcp <path> 로 바로 병합할 수도 있습니다.`);
    console.log(`Authorization 값은 위 파일의 "${host}".token 입니다 — 이 화면에는 출력하지 않습니다.\n`);
    console.log(JSON.stringify({
      mcpServers: {
        "issue-tracker": {
          url: mcpEndpoint,
          headers: { Authorization: "Bearer <token>" },
        },
      },
    }, null, 2));
    console.log(`\nstdio 트랜스포트만 지원하는 옛 클라이언트는 mcp-remote 어댑터 사용:\n`);
    console.log(JSON.stringify({
      mcpServers: {
        "issue-tracker": {
          command: "npx",
          args: ["-y", "mcp-remote", mcpEndpoint, "--header", "Authorization: Bearer <token>"],
        },
      },
    }, null, 2));
    console.log("");
  }

  if (printToken) {
    console.log(`--print-token: 아래 값은 터미널 기록에 남습니다.\n`);
    console.log(`export IT_HOST="${host}"`);
    console.log(`export IT_TOKEN="${accessToken}"\n`);
  }

  console.log(`회수가 필요하면 사이트의 /settings/agents 또는:`);
  console.log(`  tokenId: ${tokenId || "(응답에서 확인)"}`);
  console.log(`  DELETE ${host}/api/auth/me/tokens/<tokenId> (Authorization: Bearer <token>)\n`);
})().catch((err) => {
  console.error(`\n[X] ${err.message || err}`);
  process.exit(1);
});
