// Agent-friendly response envelope
//
// If the request Accept header is application/vnd.tracker.agent+json,
// synthesize a `hint` field into the standard envelope. Default responses are unchanged.
// Hint computation is performed only on already-loaded body data (no extra DB calls).

const AGENT_MEDIA_TYPE = "application/vnd.tracker.agent+json";

function wantsAgentEnvelope(req) {
  const accept = req.header("Accept") || req.header("accept") || "";
  return accept.split(",").some(p => p.trim().toLowerCase().startsWith(AGENT_MEDIA_TYPE));
}

function agentEnvelopeMiddleware(req, res, next) {
  if (!wantsAgentEnvelope(req)) return next();

  const origJson = res.json.bind(res);
  res.json = function (body) {
    try {
      if (body && typeof body === "object" && body.success !== false) {
        const { buildHint } = require("../services/hintBuilder");
        const hint = buildHint({ data: body.data, route: req.route?.path || req.originalUrl });
        if (hint) {
          body = { ...body, hint };
        } else {
          body = { ...body, hint: { nextActions: [], warnings: [], relatedIssueIds: [] } };
        }
      }
    } catch (e) {
      // hint computation failure must not break the response
      console.error("agentEnvelope hint 실패(무시):", e?.message || e);
    }
    res.set("Content-Type", `${AGENT_MEDIA_TYPE}; charset=utf-8`);
    return origJson(body);
  };

  next();
}

module.exports = agentEnvelopeMiddleware;
module.exports.AGENT_MEDIA_TYPE = AGENT_MEDIA_TYPE;
