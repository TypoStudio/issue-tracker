// MCP internal HTTP client.
// The /api/mcp route calls createClient({ host, token }) on each request
// and injects the result into tools/prompts/resources handlers.
// host is the self origin; token is the incoming Authorization Bearer token reused as-is.

const { t } = require("../i18n");

function createClient({ host, token } = {}) {
  const HOST = host || process.env.IT_SELF_HOST || "http://localhost:4000";
  const TOKEN = token || "";

  async function request(path, opts = {}) {
    // Absolute paths are accepted for convenience (resources build full URIs), but they must resolve
    // to the same origin as the configured self host. Otherwise a tool argument that reaches this
    // function as a URL becomes a way to aim an authenticated request elsewhere (SEC-08).
    const url = path.startsWith("http") ? path : `${HOST}${path}`;
    if (new URL(url).origin !== new URL(HOST).origin) {
      const err = new Error("MCP client may only call its own API origin");
      err.status = 400;
      throw err;
    }
    const headers = {
      "Content-Type": "application/json",
      ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
      ...(opts.headers || {}),
    };
    // Drop headers explicitly unset (e.g. Content-Type for FormData, where fetch
    // must set its own multipart boundary).
    for (const k of Object.keys(headers)) if (headers[k] === undefined) delete headers[k];
    const res = await fetch(url, { ...opts, headers });
    const text = await res.text();
    let body;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    if (!res.ok) {
      const msg = (body && body.message) || res.statusText || `HTTP ${res.status}`;
      const err = new Error(msg);
      err.status = res.status;
      err.body = body;
      throw err;
    }
    return body && body.data !== undefined ? body.data : body;
  }

  return {
    HOST, TOKEN,
    get: (p, opts) => request(p, { method: "GET", ...opts }),
    post: (p, body, opts) => request(p, { method: "POST", body: JSON.stringify(body || {}), ...opts }),
    // multipart/form-data POST. Pass a FormData instance; fetch sets the
    // Content-Type (with boundary) itself, so we strip the JSON default.
    postForm: (p, form, opts) => request(p, { method: "POST", body: form, ...opts, headers: { "Content-Type": undefined, ...(opts && opts.headers) } }),
    put: (p, body, opts) => request(p, { method: "PUT", body: JSON.stringify(body || {}), ...opts }),
    patch: (p, body, opts) => request(p, { method: "PATCH", body: JSON.stringify(body || {}), ...opts }),
    del: (p, opts) => request(p, { method: "DELETE", ...opts }),
    fetchBinary: async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(t("errors.mcp.attachment_download_failed", undefined, { status: res.status }));
      const buf = Buffer.from(await res.arrayBuffer());
      const contentType = res.headers.get("content-type") || "application/octet-stream";
      return { buf, contentType };
    },
  };
}

module.exports = { createClient };
