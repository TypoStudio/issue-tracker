// SSRF guard for outbound requests.
//
// Before the server calls a URL supplied by a user or org — webhooks, triggers, personal notifications —
// this blocks access to internal networks: loopback, link-local, private and reserved ranges. It fails closed:
// a URL that will not parse, a DNS failure or a blocked range all raise.
//
// When a self-host deployment genuinely needs to reach an internal host, list the hostnames
// comma-separated in OUTBOUND_ALLOWED_HOSTS. The default is empty, which blocks everything.
//
// DNS-rebinding and TOCTOU defense: safeFetch uses a custom lookup on the undici Agent to pin the verified IP
// to the connection, so even if the lookup differs between check time and connect time, the connection only ever reaches the verified IP.
// The hostname (SNI and Host) is left intact, so HTTPS certificate validation and ordinary external webhooks are unaffected.

const dns = require("dns").promises;
const dnsCb = require("dns");
const net = require("net");
const { fetch: undiciFetch, Agent } = require("undici");

const ALLOWED_HOSTS = new Set(
  (process.env.OUTBOUND_ALLOWED_HOSTS || "")
    .split(",").map(s => s.trim().toLowerCase()).filter(Boolean)
);

function badUrl(message) {
  const e = new Error(message || "target URL not allowed");
  e.statusCode = 400;
  e.errorCode = "OUTBOUND_URL_BLOCKED";
  return e;
}

// Whether an IPv4 or IPv6 string falls in an internal or reserved range. Anything unparseable is blocked (true).
function isBlockedIp(ip) {
  if (!ip || net.isIP(ip) === 0) return true;
  const v = String(ip).toLowerCase();
  // IPv4-mapped IPv6 (::ffff:a.b.c.d) is re-checked as the underlying IPv4
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isBlockedIp(mapped[1]);
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split(".").map(Number);
    if (a === 10) return true;                          // 10.0.0.0/8
    if (a === 127) return true;                         // 127.0.0.0/8 loopback
    if (a === 0) return true;                           // 0.0.0.0/8
    if (a === 169 && b === 254) return true;            // 169.254.0.0/16 link-local (cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true;   // 172.16.0.0/12
    if (a === 192 && b === 168) return true;            // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true;  // 100.64.0.0/10 CGNAT
    if (a >= 224) return true;                          // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved, 255.255.255.255 broadcast
    if (a === 192 && b === 0 && c === 0) return true;   // 192.0.0.0/24 IETF protocol assignments
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
    return false;
  }
  // IPv6
  if (v === "::1" || v === "::") return true;           // loopback/unspecified
  if (/^fe80:/.test(v)) return true;                    // link-local
  if (/^f[cd][0-9a-f]{2}:/.test(v)) return true;        // fc00::/7 unique-local
  return false;
}

// undici connect.lookup: net.connect's lookup contract, matching the Node dns.lookup signature.
// The resolved IP is handed straight to the connection and pinned, so the connection only ever reaches the IP verified
// here, defeating a DNS rebind after the check. Hostnames in ALLOWED_HOSTS are the exception for self-host internal targets.
function pinnedLookup(hostname, options, callback) {
  const allow = ALLOWED_HOSTS.has(String(hostname).toLowerCase());
  dnsCb.lookup(hostname, { ...(options || {}), all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = Array.isArray(addresses) ? addresses : [];
    if (!list.length) return callback(badUrl("DNS resolution failed"));
    for (const a of list) {
      if (!allow && isBlockedIp(a.address)) return callback(badUrl("target host not allowed"));
    }
    // undici asking with all:true expects an array; otherwise a single (address, family) pair is returned.
    if (options && options.all) return callback(null, list);
    return callback(null, list[0].address, list[0].family);
  });
}

// The SSRF-specific dispatcher with the pinning connector. A single reusable instance.
const ssrfDispatcher = new Agent({ connect: { lookup: pinnedLookup } });

// Validates a URL string and returns the URL object when it is safe, throwing otherwise.
async function assertSafeOutboundUrl(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl)); } catch { throw badUrl("invalid URL"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw badUrl("http(s) only");
  const host = u.hostname.toLowerCase();
  if (ALLOWED_HOSTS.has(host)) return u;                // explicitly allowed
  // A literal IP host is checked immediately; otherwise it is resolved through DNS and every record is checked.
  if (net.isIP(host)) {
    if (isBlockedIp(host)) throw badUrl("target host not allowed");
    return u;
  }
  let addrs;
  try { addrs = await dns.lookup(host, { all: true }); } catch { throw badUrl("DNS resolution failed"); }
  if (!addrs.length || addrs.some(a => isBlockedIp(a.address))) throw badUrl("target host not allowed");
  return u;
}

const MAX_REDIRECTS = 5;

// SSRF-safe fetch, with three layers of defense:
//  1) assertSafeOutboundUrl checks the scheme and the initial URL, rejecting early;
//  2) redirect:"manual" plus re-validation at every hop, so a public host cannot redirect into the internal network via a 3xx Location;
//  3) ssrfDispatcher (pinnedLookup) pins the connection to the verified IP, blocking DNS rebinding.
// Only callers with a string body are supported: each hop resends the body, and a stream body cannot be reused.
async function safeFetch(rawUrl, options = {}) {
  let current = String(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertSafeOutboundUrl(current);
    const res = await undiciFetch(current, { ...options, redirect: "manual", dispatcher: ssrfDispatcher });
    if (res.status < 300 || res.status >= 400) return res; // not a 3xx — this is the final response
    const loc = res.headers.get("location");
    if (!loc) return res;                                   // a 3xx without Location — treat as final
    current = new URL(loc, current).toString();             // the next hop is re-validated at the top of the loop
  }
  throw badUrl("too many redirects");
}

module.exports = { assertSafeOutboundUrl, isBlockedIp, safeFetch };
