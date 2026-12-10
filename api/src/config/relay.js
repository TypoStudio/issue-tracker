// Relay app feature flag and deployment identity (browser-desktop-agent dev plan D6 / D8).
//
// Read on every call rather than at module load so a test can flip the env without a fresh
// require. Both values are trivial to compute.

// The relay protocol versions this server accepts: on the manifest, on a device's proposal and
// heartbeat, and on every queued envelope (`relayService.enqueueCommand`). 1 is the v1 desktop app
// and the v1 web; 2 is the app on protocol v2 (IST-122 T3), whose server windows are refused with
// `protocol_mismatch` by a server that lists only 1. The server reads only the outer envelope fields,
// which are the same in both versions, so it relays either without telling them apart.
const RELAY_PROTOCOL_VERSIONS = [1, 2];

// `RELAY_AGENT_ENABLED=true` opens the relay endpoints and advertises them in the manifest.
function isRelayEnabled() {
  return process.env.RELAY_AGENT_ENABLED === "true";
}

// The canonical web origin (scheme + host + port) derived from FRONT_URL. The relay app uses it
// as `deploymentId` and binds every session to it, so it must be the origin the browser sees —
// not the API host. Null when FRONT_URL is unset or not an http(s) URL; `new URL("host:1234")`
// parses with a bogus scheme and an origin of "null", hence the protocol check.
function relayDeploymentOrigin() {
  const raw = process.env.FRONT_URL;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

// RLY-4-2 — the relay queue's limits, read per call for the same reason as the two above.
//
// Every one of these is a number the design asks for (§7.4 "사용자별 연결 수·명령 대기열·업로드
// 크기·전송량을 제한하고", §7 "보관 기간 30일, 배포별 설정"), and every one is per deployment:
// a self-hosted install with four people and a SaaS deployment do not want the same ceiling.
//
// `maxDevices` is counted over *live* (non-revoked) devices, not rows: revoking is how a user makes
// room, so a revoked device must not keep occupying a slot.
const RELAY_LIMIT_DEFAULTS = {
  maxDevices: 4,
  maxPendingCommandsPerDevice: 200,
  maxEnvelopeBytes: 256 * 1024,
  maxStoredBytesPerUser: 100 * 1024 * 1024,
  maxRequestsPerMinute: 600,
  maxEventBatch: 64,
  retentionDays: 30,
  // The HTTP body ceiling for the relay surface, which is a different number from the per-envelope
  // one: a batch is up to `maxEventBatch` envelopes in one request. Not the product of the two
  // (16 MiB) — that is past what API Gateway (10 MB) or a Lambda payload (6 MB) would carry anyway,
  // so a device that wants to send 64 full-size envelopes has to send them in two requests.
  // Express's own default is 100 kB, which would refuse a single legitimate 256 KiB envelope before
  // any route ran, so this has to be set explicitly wherever the relay body is parsed.
  maxBodyBytes: 8 * 1024 * 1024,
  // The long-poll ceiling the design proposes (§7: 명령 확인 1초 … 유휴 5~15초), capped so a client
  // cannot hold a request open past any sane proxy timeout.
  maxLongPollSeconds: 25,
  // RLY-4-6 — the per-file ceiling on an **encrypted** attachment, in ciphertext bytes.
  //
  // The app's own limit is 25 MiB of plaintext (`runtime/attachments.rs::MAX_FILE_BYTES`) and the
  // server cannot check that: it never sees the plaintext, and design §7.1 puts the size and format
  // checks in the app that decrypts. What it *can* bound is how many bytes it stores, so the number
  // here is the plaintext ceiling plus what sealing adds — a 16-byte AES-GCM tag per 1 MiB chunk,
  // one extra chunk for the sealed manifest (name, mime, size, digest), and that manifest's own
  // plaintext. Anything under it may still be refused by the app after decrypting; anything over it
  // is refused here, before a presigned URL exists.
  maxAttachmentBytes:
    25 * 1024 * 1024
    + 16 * (25 + 1)
    + 4096
    + 16,
};

function intEnv(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function relayLimits() {
  return {
    maxDevices: intEnv("RELAY_MAX_DEVICES", RELAY_LIMIT_DEFAULTS.maxDevices),
    maxPendingCommandsPerDevice: intEnv("RELAY_MAX_PENDING_COMMANDS", RELAY_LIMIT_DEFAULTS.maxPendingCommandsPerDevice),
    maxEnvelopeBytes: intEnv("RELAY_MAX_ENVELOPE_BYTES", RELAY_LIMIT_DEFAULTS.maxEnvelopeBytes),
    maxStoredBytesPerUser: intEnv("RELAY_MAX_STORED_BYTES", RELAY_LIMIT_DEFAULTS.maxStoredBytesPerUser),
    maxRequestsPerMinute: intEnv("RELAY_MAX_REQUESTS_PER_MINUTE", RELAY_LIMIT_DEFAULTS.maxRequestsPerMinute),
    maxEventBatch: intEnv("RELAY_MAX_EVENT_BATCH", RELAY_LIMIT_DEFAULTS.maxEventBatch),
    retentionDays: intEnv("RELAY_RETENTION_DAYS", RELAY_LIMIT_DEFAULTS.retentionDays),
    maxLongPollSeconds: intEnv("RELAY_MAX_LONGPOLL_SECONDS", RELAY_LIMIT_DEFAULTS.maxLongPollSeconds),
    maxBodyBytes: intEnv("RELAY_MAX_BODY_BYTES", RELAY_LIMIT_DEFAULTS.maxBodyBytes),
    maxAttachmentBytes: intEnv("RELAY_MAX_ATTACHMENT_BYTES", RELAY_LIMIT_DEFAULTS.maxAttachmentBytes),
  };
}

// Whether a request may actually be held open waiting for work.
//
// Off by default, and that is not timidity: the notifier behind the long poll is an in-process
// EventEmitter, so on Lambda it would wake only the one container that happens to receive the
// enqueue and the other containers' polls would sleep for nothing but billed milliseconds. With
// this off, `wait` is accepted and ignored — the route answers immediately with whatever is stored,
// which is a correct (if chattier) polling loop.
function isRelayLongPollEnabled() {
  return process.env.RELAY_LONGPOLL === "true";
}

module.exports = {
  RELAY_PROTOCOL_VERSIONS,
  RELAY_LIMIT_DEFAULTS,
  isRelayEnabled,
  relayDeploymentOrigin,
  relayLimits,
  isRelayLongPollEnabled,
};
