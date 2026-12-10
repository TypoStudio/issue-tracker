// Phase 2-3: Idempotency-Key
// For POST/PATCH/PUT with an Idempotency-Key header, return cached response on duplicate key.
// Storage: Users table, UserID=IDEMP#<actorId>#<key>. 24h TTL (ops team must enable ttl attribute).

const { getRepos } = require("../repositories");

const TTL_SECONDS = 24 * 60 * 60;

async function idempotencyMiddleware(req, res, next) {
  if (!["POST", "PATCH", "PUT"].includes(req.method)) return next();
  const key = req.header("Idempotency-Key");
  if (!key) return next();
  const actorId = req.actor?.userId;
  if (!actorId) return next();

  const recordKey = `IDEMP#${actorId}#${key}`;

  try {
    const cached = await getRepos().userRepo.getIdempotency(recordKey);
    if (cached && cached.statusCode && cached.body) {
      res.setHeader("Idempotent-Replay", "true");
      return res.status(cached.statusCode).json(cached.body);
    }
  } catch (err) {
    console.error("idempotency lookup 실패(우회):", err?.message || err);
    return next();
  }

  const origJson = res.json.bind(res);
  let captured = null;
  res.json = function (body) {
    captured = body;
    return origJson(body);
  };

  res.on("finish", () => {
    if (!captured) return;
    if (res.statusCode < 200 || res.statusCode >= 300) return;
    const ttl = Math.floor(Date.now() / 1000) + TTL_SECONDS;
    getRepos().userRepo.putIdempotency(recordKey, {
      actorId,
      key,
      method: req.method,
      path: req.originalUrl,
      statusCode: res.statusCode,
      body: captured,
      createdAt: new Date().toISOString(),
    }, ttl).catch(err => console.error("idempotency persist 실패(무시):", err?.message || err));
  });

  next();
}

module.exports = idempotencyMiddleware;
