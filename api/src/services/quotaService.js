// Per-token usage / quota lookup
//
// Reads RL#<userId>#<minute> (per-minute counter, TTL 5 min) written by rateLimitMiddleware
// and METER#<userId>#<yyyy-MM> (monthly cumulative) and exposes them.

const { getRepos } = require("../repositories");
const { RATE_LIMITS } = require("./manifestService");

function minuteKey(d = new Date()) {
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}`;
}

function monthKey(d = new Date()) {
  return minuteKey(d).slice(0, 7);
}

async function getCounter(userId, key) {
  if (!userId) return 0;
  try {
    return await getRepos().userRepo.getCounter(key);
  } catch (err) {
    console.error("quota lookup 실패(0 반환):", err?.message || err);
    return 0;
  }
}

async function getQuota(actor) {
  const userId = actor?.userId;
  if (!userId) {
    return { tokenId: null, windows: null, error: "no actor" };
  }
  const isAgent = actor.type === "agent";
  const limitPerMinute = isAgent ? RATE_LIMITS.agentPerMinute : RATE_LIMITS.humanPerMinute;

  const minute = minuteKey();
  const month = monthKey();
  const [usedMinute, usedMonth] = await Promise.all([
    getCounter(userId, `RL#${userId}#${minute}`),
    getCounter(userId, `METER#${userId}#${month}`),
  ]);

  const now = new Date();
  const resetMinute = new Date(Math.ceil(now.getTime() / 60000) * 60000).toISOString();
  const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();

  return {
    tokenId: actor.tokenId || null,
    actorType: actor.type || "human",
    windows: {
      minute: { limit: limitPerMinute, used: usedMinute, resetAt: resetMinute },
      month:  { limit: null, used: usedMonth, resetAt: nextMonth },
    },
  };
}

module.exports = { getQuota };
