// ETag / If-Match optimistic locking middleware
//
// - request If-Match header format: "v42" or W/"v42" → req.expectedVersion = 42
// - if the response body has a version field just before json(), set ETag: "v<version>" header
// - conflicts are converted in the service layer: ConditionalCheckFailedException → VERSION_CONFLICT (409)

function parseIfMatch(value) {
  if (!value) return null;
  const m = String(value).trim().match(/^W?\/?"?v?(\d+)"?$/);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) ? n : null;
}

function pickVersion(body) {
  if (!body || typeof body !== "object") return null;
  if (typeof body.version === "number") return body.version;
  const data = body.data;
  if (data && typeof data === "object" && !Array.isArray(data) && typeof data.version === "number") {
    return data.version;
  }
  return null;
}

function etagMiddleware(req, res, next) {
  const ifMatch = req.header("If-Match");
  if (ifMatch) {
    const v = parseIfMatch(ifMatch);
    if (v !== null) req.expectedVersion = v;
  }

  const origJson = res.json.bind(res);
  res.json = function (body) {
    try {
      const v = pickVersion(body);
      if (v !== null && v !== undefined) res.set("ETag", `"v${v}"`);
    } catch { /* ignore */ }
    return origJson(body);
  };

  next();
}

module.exports = etagMiddleware;
