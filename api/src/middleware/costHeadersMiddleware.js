// Response headers for cost/limit awareness
//
// X-Cost-Class:        cheap | medium | expensive
// X-Cost-Estimate-Usd: only for routes that make external calls (Bedrock/Transcribe etc.) — none currently, 0
// X-RateLimit-Limit/Remaining are already set by rateLimitMiddleware.

function classify(req) {
  const m = req.method;
  const p = req.path || req.originalUrl || "";
  if (m === "GET" && (p === "/health" || p === "/api/ready")) return "cheap";
  if (p.startsWith("/api/agent/manifest") || p.startsWith("/api/agent/quota") || p.startsWith("/api/agent/guide") || p.startsWith("/api/agent/prompts") || p.startsWith("/api/agent/context")) {
    return "cheap";
  }
  if (p.startsWith("/api/agent/intents") && m === "POST") return "expensive";
  if (m === "GET" && (p.includes("/search") || p.includes("/dashboard") || p.includes("/activity"))) return "medium";
  if (m === "GET") return "cheap";
  if (m === "POST" || m === "PUT" || m === "PATCH" || m === "DELETE") return "medium";
  return "cheap";
}

function costHeadersMiddleware(req, res, next) {
  const cls = classify(req);
  res.setHeader("X-Cost-Class", cls);
  res.setHeader("X-Cost-Estimate-Usd", "0");
  next();
}

module.exports = costHeadersMiddleware;
module.exports.classify = classify;
