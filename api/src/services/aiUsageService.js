// AI token usage accounting.
//
// Records what every model call cost, in tokens, against the organization (primary) and the user
// (attribution). This ships in the self-host release even though billing does not, for two
// reasons: a customer running on their own API key still needs to see what the agent spent, and
// the run token budget — the only brake on a runaway tool loop when there is no credit balance to
// run out — is computed from these numbers.
//
// Credit deduction is deliberately absent. It belongs to the SaaS deployment and is gated behind
// BILLING_ENABLED; see docs/ai-work-ops-dev-plan.md AIW-1-4.

const { getRepos } = require("../repositories");

// Meters are kept for 13 months so a year-over-year comparison always has the prior period.
const RETENTION_SECONDS = 60 * 60 * 24 * 400;

function monthKey(d = new Date()) {
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${yyyy}-${mm}`;
}

const orgKey = (orgId, month) => `AIMETER#ORG#${orgId}#${month}`;
const userKey = (userId, month) => `AIMETER#USER#${userId}#${month}`;

function ttlEpochSec() {
  return Math.floor(Date.now() / 1000) + RETENTION_SECONDS;
}

// Fire-and-forget from the caller's perspective: a metering failure must never fail the user's
// request. It is logged and swallowed, because losing one counter increment is a smaller problem
// than turning a working answer into a 500.
async function recordUsage({ orgId, userId, usage }) {
  if (!usage) return;
  // Nothing to attribute the spend to — also keeps the repository layer out of unit tests that
  // exercise the tool loop without a database.
  if (!orgId && !userId) return;

  const month = monthKey();
  const ttl = ttlEpochSec();

  try {
    const { userRepo } = getRepos();
    const writes = [];
    if (orgId) writes.push(userRepo.incrementAiTokenCounter(orgKey(orgId, month), usage, ttl));
    if (userId) writes.push(userRepo.incrementAiTokenCounter(userKey(userId, month), usage, ttl));
    await Promise.all(writes);
  } catch (err) {
    console.error("AI 사용량 기록 실패(무시):", err?.message || err);
  }
}

// Current month totals. Returns zeros rather than null so the settings screen never branches.
async function getUsage({ orgId, userId, month = monthKey() } = {}) {
  const { userRepo } = getRepos();
  const [org, user] = await Promise.all([
    orgId ? userRepo.getAiTokenCounter(orgKey(orgId, month)) : null,
    userId ? userRepo.getAiTokenCounter(userKey(userId, month)) : null,
  ]);
  return { month, org, user };
}

module.exports = {
  recordUsage,
  getUsage,
  monthKey,
  orgKey,
  userKey,
};
