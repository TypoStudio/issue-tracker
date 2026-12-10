// IP-based rate limiting — protects pre-auth routes.
// rateLimitMiddleware keys off actor.userId, so it cannot cover routes reached before
// authentication such as login, public and device (#10).
// Reuses the DynamoDB counter (PK=RLIP#<bucket>#<ip>#<minute>, TTL 5 minutes).
//
// The client IP comes from req.ip. app.set("trust proxy", TRUSTED_PROXY_HOPS) in app.js makes
// Express parse X-Forwarded-For so that only the real peer IP appended by a trusted proxy is used.
// (It used to take the first XFF entry verbatim, but a client can forge that value — sending a
//  random IP per request spread the counter out and bypassed the limit entirely.)

const { getRepos } = require("../repositories");
const { t, resolveRequestLocale } = require("../i18n");

const WINDOW_TTL_SECONDS = 5 * 60;

function minuteKey(d = new Date()) {
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}`;
}

function clientIp(req) {
  return req.ip || (req.socket && req.socket.remoteAddress) || "unknown";
}

// More than `max` requests per minute → 429.
// When the counter itself fails: allow by default (availability first). With failClosed=true the
// request is blocked instead — used on brute-force surfaces such as login and password reset.
// Note: the counter lives in the Users table, so if it is down badly enough to fail, login
// (findUserById) is failing against the same table anyway. Keeping auth/reset fail-closed
// therefore costs no real availability and only stops the "trigger an error to skip the limit"
// bypass.
function ipRateLimit({ max = 30, bucket = "default", failClosed = false } = {}) {
  return async (req, res, next) => {
    const ip = clientIp(req);
    const key = `RLIP#${bucket}#${ip}#${minuteKey()}`;
    const ttl = Math.floor(Date.now() / 1000) + WINDOW_TTL_SECONDS;
    let count = 0;
    try {
      count = await getRepos().userRepo.incrementRateCounter(key, ttl);
    } catch (err) {
      console.error(`ipRateLimit counter failed (${failClosed ? "blocking" : "allowing"}):`, err?.message || err);
      if (failClosed) {
        const e = new Error(t("errors.auth.rate_limit_exceeded", resolveRequestLocale(req)));
        e.statusCode = 429; e.errorCode = "RATE_LIMIT_EXCEEDED";
        return next(e);
      }
      return next();
    }
    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, max - count)));
    if (count > max) {
      res.setHeader("Retry-After", "60");
      const e = new Error(t("errors.auth.rate_limit_exceeded", resolveRequestLocale(req)));
      e.statusCode = 429; e.errorCode = "RATE_LIMIT_EXCEEDED";
      return next(e);
    }
    return next();
  };
}

module.exports = ipRateLimit;
