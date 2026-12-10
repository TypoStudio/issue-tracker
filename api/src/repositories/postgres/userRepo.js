// userRepo (PostgreSQL implementation) — the same contract as the Phase 1 dynamo/userRepo.
// dynamo packed users, tokens, invites and counters into one users table keyed solely by UserID;
// PG normalizes them into five tables:
//   users          — the user itself (dynamo UserID=<userId>)
//   api_tokens     — API tokens (dynamo UserID=TOKEN#<id>)
//   user_invites   — signup invites (dynamo UserID=INVITE#<id>)
//   rate_counters  — per-minute request counters (dynamo UserID=RL#<uid>#<minute>)
//   meter_counters — monthly call meters (dynamo UserID=METER#<uid>#<yyyy-MM>)
//
// The returned domain objects keep dynamo's key names, because consumers such as
// authService.buildPublicUser read user.UserID, memberships, passwordHash and tokenVersion directly.
// So the `id` column maps to the domain `UserID`, and everything outside the first-class columns is restored from the data jsonb.
//
// Search uses the pg_trgm GIN indexes added by the extension migration (users.name and lower(email))
// with ILIKE substring matching, in place of dynamo's bucket GSIs.

const knex = require("./pool");
const memoryRateCounter = require("../memoryRateCounter");

// ── First-class user columns ↔ domain mapping ──────────────────────────────
// Domain (camelCase) → users column (snake_case). createdAt/updatedAt are managed by the database.
const USER_COL_MAP = {
  UserID: "id",
  email: "email",
  name: "name",
  passwordHash: "password_hash",
  tokenVersion: "token_version",
  platformRole: "platform_role",
  userRole: "user_role",
  actorType: "actor_type",
  withdrawn: "withdrawn",
  withdrawnAt: "withdrawn_at",
  lastActiveOrgId: "last_active_org_id",
  memberships: "memberships",
};

// Not writable via update/create (the partition key plus the automatic timestamps), mirroring dynamo's IMMUTABLE set.
const IMMUTABLE = new Set(["UserID", "createdAt", "updatedAt"]);

function toIso(val) {
  if (!val) return val == null ? null : val;
  return val instanceof Date ? val.toISOString() : val;
}

// users row → domain object: spread data first, then overwrite with the first-class columns, which win.
function userRowToDomain(row) {
  if (!row) return null;
  const data = row.data || {};
  return {
    ...data,
    UserID: row.id,
    email: row.email,
    name: row.name,
    passwordHash: row.password_hash,
    tokenVersion: row.token_version,
    platformRole: row.platform_role,
    userRole: row.user_role,
    actorType: row.actor_type,
    withdrawn: row.withdrawn,
    withdrawnAt: toIso(row.withdrawn_at),
    lastActiveOrgId: row.last_active_org_id,
    memberships: Array.isArray(row.memberships) ? row.memberships : [],
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

// Domain object → { cols, extra }: cols are the first-class columns (snake_case), extra becomes the data jsonb.
function splitUserDomain(item) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(item || {})) {
    if (k === "createdAt" || k === "updatedAt") continue; // managed by the database
    const col = USER_COL_MAP[k];
    if (col) cols[col] = col === "memberships" ? JSON.stringify(v) : v;
    else extra[k] = v;
  }
  return { cols, extra };
}

// Builds the data jsonb update expression: first drop the removed keys (data - 'k'), then merge (data || '{...}').
function buildDataExpr(extraUpdates, dataRemoveKeys) {
  let sql = "data";
  const bindings = [];
  for (const k of dataRemoveKeys) {
    sql = `(${sql} - ?)`;
    bindings.push(k);
  }
  if (Object.keys(extraUpdates).length) {
    sql = `(${sql} || ?::jsonb)`;
    bindings.push(JSON.stringify(extraUpdates));
  }
  return knex.raw(sql, bindings);
}

// ── Users (users) ──────────────────────────────────────────────────────────

async function getById(userId) {
  const row = await knex("users").where({ id: userId }).first();
  return userRowToDomain(row || null);
}

// item: the domain user record, UserID included. With ifNotExists=true a PK collision throws (the guard);
// with false, dynamo's whole-item PutCommand overwrite is reproduced as an onConflict merge.
async function create(item, { ifNotExists = false } = {}) {
  const { cols, extra } = splitUserDomain(item);
  const insertObj = { ...cols, data: JSON.stringify(extra) };
  let query = knex("users").insert(insertObj);
  if (!ifNotExists) query = query.onConflict("id").merge();
  const [row] = await query.returning("*");
  return userRowToDomain(row);
}

// Only the keys in patch are updated: first-class columns via SET, the rest merged into data. remove[] sets a
// column to NULL or applies data - 'key'. updated_at is automatic. With returnValues, RETURNING feeds the returned domain object.
async function update(userId, patch = {}, { remove = [], returnValues = null } = {}) {
  const colUpdates = {};
  const extraUpdates = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (IMMUTABLE.has(k)) continue;
    const col = USER_COL_MAP[k];
    if (col) colUpdates[col] = col === "memberships" ? JSON.stringify(v) : v;
    else extraUpdates[k] = v;
  }

  const dataRemoveKeys = [];
  for (const k of remove || []) {
    if (IMMUTABLE.has(k)) continue;
    const col = USER_COL_MAP[k];
    if (col) colUpdates[col] = null; // first-class column → NULL
    else dataRemoveKeys.push(k); // data key → data - 'key'
  }

  colUpdates.updated_at = knex.fn.now();
  if (dataRemoveKeys.length || Object.keys(extraUpdates).length) {
    colUpdates.data = buildDataExpr(extraUpdates, dataRemoveKeys);
  }

  const query = knex("users").where({ id: userId }).update(colUpdates);
  if (returnValues) {
    const [row] = await query.returning("*");
    return userRowToDomain(row || null);
  }
  await query;
  return undefined;
}

async function remove(userId) {
  await knex("users").where({ id: userId }).delete();
}

// Case-insensitive lookup by email, matching the users_email_lower_unique index.
async function findByEmail(email) {
  const normalized = (email || "").trim().toLowerCase();
  if (!normalized) return null;
  const row = await knex("users").whereRaw("lower(email) = ?", [normalized]).first();
  return userRowToDomain(row || null);
}

// Whether any password account (one with a passwordHash) exists — used to detect the first user.
async function hasPasswordUser() {
  const row = await knex("users").whereNotNull("password_hash").first("id");
  return !!row;
}

// The full user directory. PG keeps tokens and counters in separate tables, so no system-row filter is needed.
async function listUsers() {
  const rows = await knex("users");
  return rows.map(userRowToDomain);
}

// Bumps tokenVersion by 1 for every password account. Returns { bumped }.
async function bumpAllTokenVersions() {
  const bumped = await knex("users")
    .whereNotNull("password_hash")
    .update({ token_version: knex.raw("token_version + 1"), updated_at: knex.fn.now() });
  return { bumped };
}

// Persists the presigned avatar URL cache without touching updated_at — callers fire-and-forget this.
async function persistAvatarUrl(userId, url, expiresAt) {
  await knex("users")
    .where({ id: userId })
    .update({
      data: knex.raw("data || ?::jsonb", [
        JSON.stringify({ photoUrl: url, photoUrlExpiresAt: expiresAt }),
      ]),
    });
}

// ── Search (pg_trgm) ───────────────────────────────────────────────────────

// Escapes LIKE metacharacters, using the default ESCAPE '\'.
function escapeLike(s) {
  return s.replace(/[\\%_]/g, "\\$&");
}

// Substring match on name (users_name_trgm_idx). Returns an array of domain users.
async function searchByName(query, { limit = 100 } = {}) {
  const q = String(query || "").trim();
  if (!q) return [];
  const rows = await knex("users")
    .whereRaw("name ILIKE ?", [`%${escapeLike(q)}%`])
    .limit(limit);
  return rows.map(userRowToDomain);
}

// Substring match on email (users_email_trgm_idx over lower(email)). Returns an array of domain users.
async function searchByEmailLocal(query, { limit = 50 } = {}) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const rows = await knex("users")
    .whereRaw("lower(email) ILIKE ?", [`%${escapeLike(q)}%`])
    .limit(limit);
  return rows.map(userRowToDomain);
}

// ── Agents (actor_type='agent') ────────────────────────────────────────────

async function listAgents() {
  const rows = await knex("users").where({ actor_type: "agent" });
  return rows.map(userRowToDomain);
}

// ── API tokens (api_tokens) ────────────────────────────────────────────────

// Token domain record → api_tokens row. Anything outside the first-class columns (displayPrefix, scopes and so on) goes to the data jsonb.
function tokenToRow(record) {
  const {
    UserID, // the dynamo key — PG rebuilds it from id
    tokenId,
    userId,
    hash,
    name,
    createdAt,
    expiresAt,
    lastUsedAt,
    ...rest
  } = record;
  return {
    id: tokenId,
    user_id: userId,
    token_sha256: hash,
    name: name == null ? null : name,
    expires_at: expiresAt || null,
    last_used_at: lastUsedAt || null,
    created_at: createdAt || knex.fn.now(),
    data: JSON.stringify(rest),
  };
}

// api_tokens row → token domain record, with the same keys dynamo's getToken returns.
function tokenRowToDomain(row) {
  if (!row) return null;
  const data = row.data || {};
  return {
    ...data,
    UserID: `TOKEN#${row.id}`,
    tokenId: row.id,
    userId: row.user_id,
    hash: row.token_sha256,
    name: row.name,
    createdAt: toIso(row.created_at),
    expiresAt: toIso(row.expires_at),
    lastUsedAt: toIso(row.last_used_at),
  };
}

// record: the token domain record. As in dynamo, the input record is returned unchanged.
async function createToken(record) {
  await knex("api_tokens").insert(tokenToRow(record));
  return record;
}

async function getToken(tokenId) {
  const row = await knex("api_tokens").where({ id: tokenId }).first();
  return tokenRowToDomain(row || null);
}

async function listTokensByUser(userId) {
  const rows = await knex("api_tokens").where({ user_id: userId });
  return rows.map(tokenRowToDomain);
}

// Token counts per owner in one grouped query — mirrors dynamo's countTokensByOwner.
async function countTokensByOwner() {
  const rows = await knex("api_tokens").select("user_id").count({ n: "*" }).groupBy("user_id");
  const counts = {};
  for (const r of rows) counts[r.user_id] = Number(r.n) || 0;
  return counts;
}

async function deleteToken(tokenId) {
  await knex("api_tokens").where({ id: tokenId }).delete();
}

// Updates lastUsedAt. Callers fire-and-forget, so the knex query promise is returned.
// Replaces the token's scope list. scopes is not a first-class column, so this is a jsonb merge.
async function updateTokenScopes(tokenId, scopes) {
  const rows = await knex("api_tokens")
    .where({ id: tokenId })
    .update({ data: knex.raw("data || ?::jsonb", [JSON.stringify({ scopes })]) })
    .returning("*");
  return rows.length ? tokenRowToDomain(rows[0]) : null;
}

function touchTokenLastUsed(tokenId) {
  return knex("api_tokens").where({ id: tokenId }).update({ last_used_at: knex.fn.now() });
}

// ── Invite tokens (user_invites) ───────────────────────────────────────────

function inviteToRow(record) {
  const {
    UserID, // the dynamo key
    inviteId,
    hash,
    orgId,
    used,
    usedAt,
    createdAt,
    expiresAt,
    ...rest
  } = record;
  return {
    id: inviteId,
    token_sha256: hash,
    org_id: orgId || null,
    used: used == null ? false : used,
    used_at: usedAt || null,
    expires_at: expiresAt || null,
    created_at: createdAt || knex.fn.now(),
    data: JSON.stringify(rest),
  };
}

function inviteRowToDomain(row) {
  if (!row) return null;
  const data = row.data || {};
  return {
    ...data,
    UserID: `INVITE#${row.id}`,
    inviteId: row.id,
    hash: row.token_sha256,
    orgId: row.org_id,
    used: row.used,
    usedAt: toIso(row.used_at),
    createdAt: toIso(row.created_at),
    expiresAt: toIso(row.expires_at),
  };
}

// record: the invite domain record. As in dynamo, the input record is returned unchanged.
async function putInvite(record) {
  await knex("user_invites").insert(inviteToRow(record));
  return record;
}

async function getInvite(inviteId) {
  const row = await knex("user_invites").where({ id: inviteId }).first();
  return inviteRowToDomain(row || null);
}

// Consumes a single-use invite, only while used=false. On a race or a missing record it throws an error
// shaped like dynamo's ConditionalCheckFailedException.
async function consumeInvite(inviteId) {
  const rows = await knex("user_invites")
    .where({ id: inviteId, used: false })
    .update({ used: true, used_at: knex.fn.now() })
    .returning("id");
  if (!rows.length) {
    const err = new Error("errors.auth.invite_consume_failed");
    err.name = "ConditionalCheckFailedException";
    err.statusCode = 409;
    err.errorCode = "INVITE_CONSUME_CONFLICT";
    throw err;
  }
}

// ── Counters (rate_counters / meter_counters) ──────────────────────────────

function ttlToTimestamp(ttlEpochSec) {
  return ttlEpochSec ? new Date(Number(ttlEpochSec) * 1000).toISOString() : null;
}

// key: the full counter key (RL#<uid>#<minute>). Increments atomically and returns the new count; expires_at is set only when absent.
async function incrementRateCounter(key, ttlEpochSec) {
  if (memoryRateCounter.handles(key)) return memoryRateCounter.increment(key, ttlEpochSec);
  const rows = await knex("rate_counters")
    .insert({ key, count: 1, expires_at: ttlToTimestamp(ttlEpochSec) })
    .onConflict("key")
    .merge({ count: knex.raw("rate_counters.count + 1") })
    .returning("count");
  return Number(rows[0]?.count || 0);
}

// key: the full counter key (METER#<uid>#<yyyy-MM>). Accumulates for the month and always refreshes last_at.
// user_id and expires_at are set only when absent — excluded from the merge so existing values survive.
async function incrementMeterCounter(key, userId, ttlEpochSec) {
  await knex("meter_counters")
    .insert({
      key,
      user_id: userId,
      count: 1,
      last_at: knex.fn.now(),
      expires_at: ttlToTimestamp(ttlEpochSec),
    })
    .onConflict("key")
    .merge({ count: knex.raw("meter_counters.count + 1"), last_at: knex.fn.now() });
}

// key: the full counter key. The prefix routes the table (METER# → meter, anything else → rate). Returns the count, or 0 when absent.
async function getCounter(key) {
  if (memoryRateCounter.handles(key)) return memoryRateCounter.get(key);
  const table = String(key).startsWith("METER#") ? "meter_counters" : "rate_counters";
  const row = await knex(table).where({ key }).first("count");
  return Number(row?.count || 0);
}

// Every METER# counter for a month (the admin usage report). month=yyyy-MM. Returns the same shape as dynamo.
async function listMeterCounters(month) {
  const rows = await knex("meter_counters")
    .where("key", "like", "METER#%")
    .andWhere("key", "like", `%${month}`)
    .select("user_id", "count", "last_at");
  return rows.map((r) => ({
    userId: r.user_id,
    count: Number(r.count || 0),
    lastAt: r.last_at ? new Date(r.last_at).toISOString() : null,
  }));
}

// ── AI token meters (ai_token_meters) ─────────────────────────────────────────
// Mirrors dynamo's AIMETER#{ORG|USER}#<id>#<yyyy-MM>. Separate from meter_counters (API calls,
// rate limiting) because model cost tracks tokens, not call count.

const AI_TOKEN_COLUMNS = {
  inputTokens: "input_tokens",
  outputTokens: "output_tokens",
  cacheReadTokens: "cache_read_tokens",
  cacheWriteTokens: "cache_write_tokens",
};

// AIMETER#ORG#org_123#2026-08 → { scope: "org", scopeId: "org_123", period: "2026-08" }
// Denormalized on write so reporting can group without parsing keys in SQL.
function parseAiMeterKey(key) {
  const parts = String(key).split("#");
  return {
    scope: (parts[1] || "").toLowerCase() || null,
    scopeId: parts.slice(2, parts.length - 1).join("#") || null,
    period: parts[parts.length - 1] || null,
  };
}

// key: the full counter key (AIMETER#...). Accumulates each token field plus the call count.
async function incrementAiTokenCounter(key, tokens = {}, ttlEpochSec) {
  const { scope, scopeId, period } = parseAiMeterKey(key);
  const insert = {
    key,
    scope,
    scope_id: scopeId,
    period,
    calls: 1,
    last_at: knex.fn.now(),
    expires_at: ttlToTimestamp(ttlEpochSec),
  };
  const merge = { calls: knex.raw("ai_token_meters.calls + 1"), last_at: knex.fn.now() };

  for (const [field, column] of Object.entries(AI_TOKEN_COLUMNS)) {
    const n = Number(tokens[field] || 0);
    insert[column] = n;
    if (n) merge[column] = knex.raw(`ai_token_meters.${column} + ?`, [n]);
  }

  await knex("ai_token_meters").insert(insert).onConflict("key").merge(merge);
}

// key: the full counter key. Returns zeros when absent so callers never branch on null.
async function getAiTokenCounter(key) {
  const row = await knex("ai_token_meters").where({ key }).first();
  const out = {
    calls: Number(row?.calls || 0),
    lastAt: row?.last_at ? new Date(row.last_at).toISOString() : null,
  };
  for (const [field, column] of Object.entries(AI_TOKEN_COLUMNS)) {
    out[field] = Number(row?.[column] || 0);
  }
  return out;
}

// ── Idempotency-Key(idempotency_keys) ─────────────────────────────────────────
// The idempotencyMiddleware response cache: recordKey (IDEMP#<actorId>#<key>) is the PK, record becomes the
// response jsonb and ttlEpochSec becomes expires_at. Same shape as dynamo's getIdempotency, where response is the object holding statusCode and body.

// recordKey: the full key. Returns the stored response object, or null when absent.
async function getIdempotency(recordKey) {
  const row = await knex("idempotency_keys").where({ key: recordKey }).first("response");
  return row ? row.response : null;
}

// recordKey: the full key. The captured response becomes the response jsonb and ttlEpochSec becomes expires_at, upserted.
async function putIdempotency(recordKey, record, ttlEpochSec) {
  const response = JSON.stringify(record);
  const expires_at = ttlToTimestamp(ttlEpochSec);
  await knex("idempotency_keys")
    .insert({ key: recordKey, response, expires_at })
    .onConflict("key")
    .merge({ response, expires_at });
}

// One-shot claim — see the dynamo implementation. ON CONFLICT DO NOTHING makes the first insert the
// only one that returns a row, so concurrent redemptions of the same key cannot both succeed.
async function claimOnce(recordKey, ttlEpochSec) {
  const rows = await knex("idempotency_keys")
    .insert({ key: recordKey, response: JSON.stringify({ claimed: true }), expires_at: Number(ttlEpochSec) > 0 ? ttlToTimestamp(ttlEpochSec) : null })
    .onConflict("key")
    .ignore()
    .returning("key");
  return rows.length > 0;
}

// Releases a claim taken with claimOnce — see the dynamo implementation.
async function releaseClaim(recordKey) {
  await knex("idempotency_keys").where({ key: recordKey }).delete();
}

// ── Health check ───────────────────────────────────────────────────────────

async function healthCheck() {
  await knex.raw("select 1");
  return { ok: true, tableName: "users", region: process.env.AWS_REGION };
}

module.exports = {
  // users
  getById,
  create,
  update,
  delete: remove,
  findByEmail,
  hasPasswordUser,
  listUsers,
  bumpAllTokenVersions,
  persistAvatarUrl,
  // search
  searchByName,
  searchByEmailLocal,
  // agents
  listAgents,
  // API tokens
  createToken,
  getToken,
  listTokensByUser,
  countTokensByOwner,
  deleteToken,
  updateTokenScopes,
  touchTokenLastUsed,
  // invite tokens
  putInvite,
  getInvite,
  consumeInvite,
  // counters
  incrementRateCounter,
  incrementMeterCounter,
  getCounter,
  listMeterCounters,
  incrementAiTokenCounter,
  getAiTokenCounter,
  // Idempotency
  getIdempotency,
  putIdempotency,
  claimOnce,
  releaseClaim,
  // health check
  healthCheck,
};
