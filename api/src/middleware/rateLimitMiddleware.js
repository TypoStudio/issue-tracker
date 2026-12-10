// Phase 7-2: Rate Limit
// Incremental counter in Users table at PK=RL#<actorId>#<yyyy-MM-ddTHH:mm>, TTL 5 min.
// Human 600/min, agent 300/min. Webhook dispatch is separate (not applied here — webhook calls external endpoints, unrelated to this traffic).
// Pass-through if req.actor is absent (pre-auth routes or health check etc.).

const { getRepos } = require("../repositories");
const { t, resolveRequestLocale } = require("../i18n");

const HUMAN_LIMIT = 600;
const AGENT_LIMIT = 300;
const WINDOW_TTL_SECONDS = 5 * 60;

function minuteKey(d = new Date()) {
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}`;
}

async function rateLimitMiddleware(req, res, next) {
  const actor = req.actor;
  if (!actor?.userId) return next();

  const key = `RL#${actor.userId}#${minuteKey()}`;
  const limit = actor.type === "agent" ? AGENT_LIMIT : HUMAN_LIMIT;
  const ttl = Math.floor(Date.now() / 1000) + WINDOW_TTL_SECONDS;

  let count = 0;
  try {
    count = await getRepos().userRepo.incrementRateCounter(key, ttl);
  } catch (err) {
    // on counter failure, pass through rather than block (availability first)
    console.error("rateLimit 카운터 실패(통과):", err?.message || err);
    return next();
  }

  res.setHeader("X-RateLimit-Limit", String(limit));
  res.setHeader("X-RateLimit-Remaining", String(Math.max(0, limit - count)));
  if (count > limit) {
    res.setHeader("Retry-After", "60");
    const e = new Error(t("errors.auth.rate_limit_exceeded", resolveRequestLocale(req)));
    e.statusCode = 429; e.errorCode = "RATE_LIMIT_EXCEEDED";
    return next(e);
  }

  // Phase 7-3: cost meter (monthly cumulative). Ignore failures. Auto-expires after 13 months.
  const monthKey = `METER#${actor.userId}#${minuteKey().slice(0, 7)}`;
  const meterTtl = Math.floor(Date.now() / 1000) + 13 * 30 * 24 * 60 * 60;
  getRepos().userRepo
    .incrementMeterCounter(monthKey, actor.userId, meterTtl)
    .catch(err => console.error("meter 실패(무시):", err?.message || err));

  return next();
}

module.exports = rateLimitMiddleware;
