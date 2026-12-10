// Transport policy for the onboarding CLI: which URLs it will talk to.
//
// The CLI used to take the host as a bare string and follow whatever endpoints the discovery
// manifest named. Both of those trust a network attacker: plain HTTP lets the Device Flow and the
// final bearer token be read and rewritten in transit, and an unchecked manifest can point the
// token request at a host the user never named. Parsing here, once, keeps the two decisions in a
// place that can be tested without a network.

/// Hosts where plain HTTP is a development setup rather than an exposed connection.
const LOOPBACK = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

export function isLoopback(hostname) {
  return LOOPBACK.has(hostname);
}

/// Parse the host argument into an origin.
///
/// Accepts a bare host (`issues.example.com`) as HTTPS. Plain HTTP needs both `--allow-insecure`
/// and a loopback hostname — the flag alone would still let a typo send credentials over the wire.
export function parseHost(raw, { allowInsecure = false } = {}) {
  const trimmed = String(raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("host가 비어 있습니다.");

  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  let url;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`host를 URL로 해석할 수 없습니다: ${raw}`);
  }

  if (url.protocol === "https:") return url.origin;
  if (url.protocol !== "http:") {
    throw new Error(`지원하지 않는 scheme입니다: ${url.protocol}// (https만 허용)`);
  }
  if (!allowInsecure) {
    throw new Error(
      `http 연결은 기본으로 거부합니다: ${url.origin}\n` +
        `  로컬 개발 서버라면 --allow-insecure 를 붙이세요.`
    );
  }
  if (!isLoopback(url.hostname)) {
    throw new Error(
      `--allow-insecure 는 loopback host에만 적용됩니다: ${url.hostname}\n` +
        `  외부 host는 https로 연결하세요.`
    );
  }
  return url.origin;
}

/// Check one endpoint the manifest named.
///
/// Same-origin with the host by default. The manifest generator derives every endpoint from a
/// single base (see web/scripts/build-wellknown.mjs), so a real deployment never needs the
/// `allowedOrigins` escape hatch — it exists for a split deployment that has told the user so.
export function assertEndpoint(raw, hostOrigin, { allowInsecure = false, allowedOrigins = [] } = {}) {
  const label = raw === undefined || raw === null ? "(없음)" : String(raw);
  if (!raw) throw new Error(`매니페스트에 endpoint가 없습니다: ${label}`);

  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw new Error(`매니페스트의 endpoint를 URL로 해석할 수 없습니다: ${label}`);
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`매니페스트 endpoint의 scheme이 http(s)가 아닙니다: ${url.protocol}//`);
  }
  if (url.protocol === "http:" && !(allowInsecure && isLoopback(url.hostname))) {
    throw new Error(`매니페스트가 http endpoint를 가리킵니다: ${url.origin}`);
  }
  if (url.origin !== hostOrigin && !allowedOrigins.includes(url.origin)) {
    throw new Error(
      `매니페스트 endpoint가 접속한 host와 다른 origin입니다: ${url.origin} (host: ${hostOrigin})\n` +
        `  의도한 구성이라면 --allow-endpoint ${url.origin} 을 붙이세요.`
    );
  }
  return url.toString();
}

/// `itk_<tokenId>_<secret>` — the id half is safe to show, and it is what a revoke call needs.
export function tokenIdOf(accessToken) {
  const m = /^itk_([^_]+)_/.exec(String(accessToken || ""));
  return m ? m[1] : null;
}
