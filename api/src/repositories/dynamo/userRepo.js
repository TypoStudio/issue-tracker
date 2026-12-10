// userRepo (DynamoDB implementation) — data access for the users table (DYNAMODB_TABLE_NAME) only.
// Authentication orchestration — JWT signing and verification, bcrypt, social OAuth, tokenVersion policy,
// parsing the itk_/inv_ token formats, withdrawn-policy decisions — stays in authService. This file is pure CRUD and queries.
//
// Table key scheme (single PK = UserID):
//   UserID=<userId>              — password, social and agent users
//   UserID=TOKEN#<tokenId>       — API token (stored as sha256)
//   UserID=INVITE#<inviteId>     — signup invite token (stored as sha256, with TTL)
//   UserID=RL#<uid>#<minute>     — per-minute request counter (TTL)
//   UserID=METER#<uid>#<yyyy-MM> — monthly call meter (TTL)
//   UserID=__healthcheck__       — health-check dummy
//   GSI: UserNameIndex(gsiNameBucket/searchName), UserEmailLocalIndex(searchEmailLocal)
//
// Interface contract: this table uses a single `UserID` key rather than PK/SK, and UserID is itself
// the domain identifier. It is therefore not stripped, and records are returned untouched
// (authService.buildPublicUser and others consume user.UserID directly). UpdateExpression and key
// assembly live only inside this file.
const {
  DeleteCommand,
  GetCommand,
  PutCommand,
  UpdateCommand,
  ScanCommand,
  QueryCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");
const memoryRateCounter = require("../memoryRateCounter");

const TABLE = process.env.DYNAMODB_TABLE_NAME;

const now = () => new Date().toISOString();

// Keys a client may not touch on update: UserID is the partition key and updatedAt is automatic.
const IMMUTABLE = new Set(["UserID", "updatedAt"]);

// ── Low-level AWS and network errors → readable API errors. Moved here from authService, behavior unchanged. ──
function createAppError(message, statusCode, errorCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.errorCode = errorCode;
  return error;
}

function mapAwsError(error) {
  const code = error.name || error.code || "AWS_UNKNOWN_ERROR";
  const message = error.message || "";

  if (
    code === "CredentialsProviderError" ||
    code === "UnrecognizedClientException" ||
    code === "InvalidSignatureException"
  ) {
    return createAppError(
      "AWS 자격 증명 또는 서명 설정이 올바르지 않습니다.",
      500,
      "AWS_AUTH_ERROR"
    );
  }

  if (
    code === "TimeoutError" ||
    message.includes("timeout") ||
    message.includes("RequestTimeout")
  ) {
    return createAppError(
      "DynamoDB 요청 시간이 초과되었습니다. 네트워크 또는 리전 설정을 확인하세요.",
      504,
      "AWS_TIMEOUT"
    );
  }

  if (
    code === "ECONNRESET" ||
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN" ||
    message.includes("ECONNRESET")
  ) {
    return createAppError(
      "DynamoDB 네트워크 연결이 끊어졌습니다. 회사 방화벽, 프록시, VPN, 리전 설정을 확인하세요.",
      503,
      "AWS_NETWORK_ERROR"
    );
  }

  if (code === "ResourceNotFoundException") {
    return createAppError(
      "DynamoDB 테이블을 찾을 수 없습니다. DYNAMODB_TABLE_NAME과 AWS_REGION을 확인하세요.",
      500,
      "DYNAMODB_TABLE_NOT_FOUND"
    );
  }

  if (code === "AccessDeniedException") {
    return createAppError(
      "DynamoDB 접근 권한이 없습니다. IAM 권한을 확인하세요.",
      403,
      "AWS_ACCESS_DENIED"
    );
  }

  return error;
}

async function executeDynamo(command) {
  try {
    return await docClient.send(command);
  } catch (error) {
    throw mapAwsError(error);
  }
}

// update() only — a failed attribute_exists guard means "no such user", so it is translated to 404.
// (For create(ifNotExists) a condition failure means the opposite, so it uses executeDynamo unchanged.)
async function executeUpdate(command) {
  try {
    return await docClient.send(command);
  } catch (error) {
    if (error?.name === "ConditionalCheckFailedException") {
      throw createAppError("errors.auth.user_not_found", 404, "USER_NOT_FOUND");
    }
    throw mapAwsError(error);
  }
}

// Filter that keeps system and auxiliary records — anything that is not a user — out of directory queries.
function isRealUserRow(id) {
  const s = String(id);
  return (
    s !== "__healthcheck__" &&
    !s.startsWith("TOKEN#") &&
    !s.startsWith("IDEMP#") &&
    !s.startsWith("RL#") &&
    !s.startsWith("RLIP#") &&
    !s.startsWith("INVITE#") &&
    !s.startsWith("METER#") &&
    // claimOnce() records — one-shot markers, not accounts.
    !s.startsWith("BOOTSTRAP#") &&
    !s.startsWith("OAUTHCODE#")
  );
}

// ── Users (UserID=<userId>) ────────────────────────────────────────────────

async function getById(userId) {
  const { Item } = await executeDynamo(
    new GetCommand({ TableName: TABLE, Key: { UserID: userId } })
  );
  return Item || null;
}

// item: the domain user record, UserID included. With ifNotExists=true an attribute_not_exists guard applies.
async function create(item, { ifNotExists = false } = {}) {
  await executeDynamo(
    new PutCommand({
      TableName: TABLE,
      Item: item,
      ...(ifNotExists ? { ConditionExpression: "attribute_not_exists(UserID)" } : {}),
    })
  );
  return item;
}

// Only the keys in patch are updated (dynamic SET). updatedAt is always automatic; remove[] becomes a REMOVE clause.
// With returnValues set (ALL_NEW and so on) the Attributes are returned. The semantics of the original dynamic UpdateExpression are preserved.
//
// WARNING: the attribute_exists(UserID) guard is mandatory — DynamoDB UpdateItem creates the item when the key is absent (upsert).
// Without it, an update for a nonexistent userId produced a "ghost account" with no approved, email or
// passwordHash. Such an account slipped past the `approved === false` check and could log in through social
// OAuth without approval — an authentication bypass that actually happened. Account creation belongs to create() alone.
async function update(userId, patch = {}, { remove = [], returnValues = null } = {}) {
  const sets = [];
  const values = { ":updatedAt": now() };
  const names = { "#updatedAt": "updatedAt" };
  for (const [k, v] of Object.entries(patch || {})) {
    if (IMMUTABLE.has(k)) continue;
    sets.push(`#${k} = :${k}`);
    values[`:${k}`] = v;
    names[`#${k}`] = k;
  }
  sets.push("#updatedAt = :updatedAt");

  const removeNames = [];
  for (const k of remove || []) {
    if (IMMUTABLE.has(k)) continue;
    names[`#${k}`] = k;
    removeNames.push(`#${k}`);
  }

  let expr = `SET ${sets.join(", ")}`;
  if (removeNames.length) expr += ` REMOVE ${removeNames.join(", ")}`;

  const res = await executeUpdate(
    new UpdateCommand({
      TableName: TABLE,
      Key: { UserID: userId },
      UpdateExpression: expr,
      ConditionExpression: "attribute_exists(UserID)",
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ...(returnValues ? { ReturnValues: returnValues } : {}),
    })
  );
  return returnValues ? res.Attributes : undefined;
}

async function remove(userId) {
  await executeDynamo(
    new DeleteCommand({ TableName: TABLE, Key: { UserID: userId } })
  );
}

// Looks a user up by email. Uniqueness is enforced on the email attribute, independent of UserID, comparing normalized values.
// Signups are rare so the Scan cost is negligible, and TOKEN#/RL#/METER# records have no email attribute and drop out naturally.
async function findByEmail(email) {
  const normalized = (email || "").trim().toLowerCase();
  if (!normalized) return null;
  let exclusiveStartKey;
  do {
    const scan = await executeDynamo(
      new ScanCommand({
        TableName: TABLE,
        FilterExpression: "attribute_exists(email)",
        ProjectionExpression: "UserID, email",
        ExclusiveStartKey: exclusiveStartKey,
      })
    );
    for (const it of scan.Items || []) {
      if ((it.email || "").trim().toLowerCase() === normalized) return it;
    }
    exclusiveStartKey = scan.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return null;
}

// Whether any real password account (one with a passwordHash) exists — used to detect the first user.
async function hasPasswordUser() {
  let exclusiveStartKey;
  do {
    const scan = await executeDynamo(
      new ScanCommand({
        TableName: TABLE,
        FilterExpression: "attribute_exists(passwordHash)",
        ProjectionExpression: "UserID",
        ExclusiveStartKey: exclusiveStartKey,
      })
    );
    if (scan.Items && scan.Items.length > 0) return true;
    exclusiveStartKey = scan.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return false;
}

// A paged Scan of the user directory with a light projection, returning raw records with system records excluded.
// The orgId filter, buildPublicUser and membership overrides are the service's job.
async function listUsers() {
  // A Scan returns at most 1MB per call. Rate-limit/meter counters share this table, so the users
  // past the first page were silently dropped from every org's member list.
  const items = [];
  let lastKey;
  do {
    const result = await executeDynamo(
      new ScanCommand({
        TableName: TABLE,
        ExclusiveStartKey: lastKey,
        // actorType/agentMeta must be projected: without them buildPublicUser falls back to
        // actorType="human" and every agent reads as a person — the user-management filter puts
        // bots in the people list and finds nothing under "agent".
        // workWeekdays/workDayOverrides (IST-65): the workload planner reads each assignee's leave from here.
        ProjectionExpression:
          "UserID, #n, email, phoneNumber, userRole, platformRole, teamId, projectIds, color, photoKey, approved, webhookUrl, createdAt, updatedAt, memberships, lastActiveOrgId, locale, actorType, agentMeta, workWeekdays, workDayOverrides",
        ExpressionAttributeNames: { "#n": "name" },
      })
    );
    items.push(...(result.Items || []));
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);
  return items.filter((u) => isRealUserRow(u.UserID));
}

// Bumps tokenVersion by 1 for every user (migration tool), paging through the table.
async function bumpAllTokenVersions() {
  let lastKey;
  let bumped = 0;
  do {
    const result = await executeDynamo(
      new ScanCommand({
        TableName: TABLE,
        ExclusiveStartKey: lastKey,
        FilterExpression: "attribute_exists(passwordHash)",
      })
    );
    for (const item of result.Items || []) {
      await executeDynamo(
        new UpdateCommand({
          TableName: TABLE,
          Key: { UserID: item.UserID },
          UpdateExpression: "SET tokenVersion = if_not_exists(tokenVersion, :zero) + :one",
          ExpressionAttributeValues: { ":zero": 0, ":one": 1 },
        })
      );
      bumped++;
    }
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);
  return { bumped };
}

// Persists the presigned avatar URL cache without touching updatedAt — callers fire-and-forget this.
async function persistAvatarUrl(userId, url, expiresAt) {
  await executeDynamo(
    new UpdateCommand({
      TableName: TABLE,
      Key: { UserID: userId },
      UpdateExpression: "SET photoUrl = :u, photoUrlExpiresAt = :e",
      ExpressionAttributeValues: { ":u": url, ":e": expiresAt },
    })
  );
}

// ── Search GSIs ────────────────────────────────────────────────────────────

// Exact or prefix match on name (UserNameIndex): a first-character bucket partition plus begins_with. Returns raw Items.
async function searchByName(query, { limit = 100 } = {}) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const bucket = Array.from(q)[0];
  const { Items } = await executeDynamo(
    new QueryCommand({
      TableName: TABLE,
      IndexName: "UserNameIndex",
      KeyConditionExpression: "gsiNameBucket = :b AND begins_with(searchName, :q)",
      ExpressionAttributeValues: { ":b": bucket, ":q": q },
      Limit: limit,
    })
  );
  return Items || [];
}

// Exact match on the email local part (UserEmailLocalIndex). Returns raw Items.
async function searchByEmailLocal(query, { limit = 50 } = {}) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const { Items } = await executeDynamo(
    new QueryCommand({
      TableName: TABLE,
      IndexName: "UserEmailLocalIndex",
      KeyConditionExpression: "searchEmailLocal = :q",
      ExpressionAttributeValues: { ":q": q },
      Limit: limit,
    })
  );
  return Items || [];
}

// ── Agents (actorType=agent) ───────────────────────────────────────────────

async function listAgents() {
  // Paged for the same reason as listUsers: the filter applies after the 1MB page cut.
  const items = [];
  let lastKey;
  do {
    const res = await executeDynamo(
      new ScanCommand({
        TableName: TABLE,
        ExclusiveStartKey: lastKey,
        FilterExpression: "actorType = :a",
        ExpressionAttributeValues: { ":a": "agent" },
      })
    );
    items.push(...(res.Items || []));
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);
  return items;
}

// ── API tokens (UserID=TOKEN#<tokenId>) ────────────────────────────────────

const TOKEN_RECORD_PK = "TOKEN#";
const tokenKey = (tokenId) => `${TOKEN_RECORD_PK}${tokenId}`;

// record: the token domain record (UserID=TOKEN#<id>, hash and so on, assembled by the service). A plain Put.
async function createToken(record) {
  await executeDynamo(new PutCommand({ TableName: TABLE, Item: record }));
  return record;
}

async function getToken(tokenId) {
  const { Item } = await executeDynamo(
    new GetCommand({ TableName: TABLE, Key: { UserID: tokenKey(tokenId) } })
  );
  return Item || null;
}

async function listTokensByUser(userId) {
  // A Scan reads at most 1MB per call and the filter applies after that, so stopping at the first
  // page silently drops every token stored past it — newly created ones included.
  const items = [];
  let lastKey;
  do {
    const res = await executeDynamo(
      new ScanCommand({
        TableName: TABLE,
        ExclusiveStartKey: lastKey,
        FilterExpression: "begins_with(UserID, :p) AND #owner = :u",
        ExpressionAttributeNames: { "#owner": "userId" },
        ExpressionAttributeValues: { ":p": TOKEN_RECORD_PK, ":u": userId },
      })
    );
    items.push(...(res.Items || []));
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);
  return items;
}

// Token counts for many owners at once.
//
// listTokensByUser is a full-table Scan, so calling it once per agent to label a list would scan
// the table N times. This scans once, projecting only the owner id, and tallies.
async function countTokensByOwner() {
  const counts = {};
  let lastKey;
  do {
    const res = await executeDynamo(
      new ScanCommand({
        TableName: TABLE,
        ExclusiveStartKey: lastKey,
        FilterExpression: "begins_with(UserID, :p)",
        ProjectionExpression: "#owner",
        ExpressionAttributeNames: { "#owner": "userId" },
        ExpressionAttributeValues: { ":p": TOKEN_RECORD_PK },
      })
    );
    for (const it of res.Items || []) {
      if (it && it.userId) counts[it.userId] = (counts[it.userId] || 0) + 1;
    }
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);
  return counts;
}

async function deleteToken(tokenId) {
  await executeDynamo(
    new DeleteCommand({ TableName: TABLE, Key: { UserID: tokenKey(tokenId) } })
  );
}

// Updates the token's lastUsedAt. Returns the promise so callers can fire-and-forget and ignore failures.
function touchTokenLastUsed(tokenId) {
  return executeDynamo(
    new UpdateCommand({
      TableName: TABLE,
      Key: { UserID: tokenKey(tokenId) },
      UpdateExpression: "SET lastUsedAt = :t",
      ExpressionAttributeValues: { ":t": now() },
    })
  );
}

// Replaces the token's scope list. Returns the updated record so the caller can echo the new state
// without a second read.
async function updateTokenScopes(tokenId, scopes) {
  const r = await executeDynamo(
    new UpdateCommand({
      TableName: TABLE,
      Key: { UserID: tokenKey(tokenId) },
      UpdateExpression: "SET scopes = :s",
      ExpressionAttributeValues: { ":s": scopes },
      ReturnValues: "ALL_NEW",
    })
  );
  return r.Attributes || null;
}

// ── Invite tokens (UserID=INVITE#<inviteId>) ───────────────────────────────

const INVITE_RECORD_PK = "INVITE#";
const inviteKey = (inviteId) => `${INVITE_RECORD_PK}${inviteId}`;

// record: the invite domain record (UserID=INVITE#<id>, hash, ttl and so on, assembled by the service). A plain Put.
async function putInvite(record) {
  await executeDynamo(new PutCommand({ TableName: TABLE, Item: record }));
  return record;
}

async function getInvite(inviteId) {
  const { Item } = await executeDynamo(
    new GetCommand({ TableName: TABLE, Key: { UserID: inviteKey(inviteId) } })
  );
  return Item || null;
}

// Consumes a single-use invite, only while used=false. On a race the ConditionalCheckFailedException is rethrown as-is.
async function consumeInvite(inviteId) {
  await executeDynamo(
    new UpdateCommand({
      TableName: TABLE,
      Key: { UserID: inviteKey(inviteId) },
      UpdateExpression: "SET used = :t, usedAt = :now",
      ConditionExpression: "attribute_exists(UserID) AND used = :f",
      ExpressionAttributeValues: { ":t": true, ":f": false, ":now": now() },
    })
  );
}

// ── Counters (RL#/METER#) ──────────────────────────────────────────────────
// Exposes the patterns rateLimitMiddleware and quotaService use as domain methods; callers assemble the
// key per userId and minute or month. Atomic increment (ADD) plus a TTL via if_not_exists.

// key: the full UserID, e.g. RL#<uid>#<minute>. ADDs to the count and returns the new value.
async function incrementRateCounter(key, ttlEpochSec) {
  if (memoryRateCounter.handles(key)) return memoryRateCounter.increment(key, ttlEpochSec);
  const { Attributes } = await executeDynamo(
    new UpdateCommand({
      TableName: TABLE,
      Key: { UserID: key },
      UpdateExpression: "ADD #c :one SET #ttl = if_not_exists(#ttl, :ttl)",
      ExpressionAttributeNames: { "#c": "count", "#ttl": "ttl" },
      ExpressionAttributeValues: { ":one": 1, ":ttl": ttlEpochSec },
      ReturnValues: "UPDATED_NEW",
    })
  );
  return Number(Attributes?.count || 0);
}

// key: the full UserID, e.g. METER#<uid>#<yyyy-MM>. ADDs to the monthly total and sets lastAt/userId/ttl.
async function incrementMeterCounter(key, userId, ttlEpochSec) {
  await executeDynamo(
    new UpdateCommand({
      TableName: TABLE,
      Key: { UserID: key },
      UpdateExpression:
        "ADD #c :one SET #t = :t, #u = if_not_exists(#u, :u), #ttl = if_not_exists(#ttl, :ttl)",
      ExpressionAttributeNames: { "#c": "count", "#t": "lastAt", "#u": "userId", "#ttl": "ttl" },
      ExpressionAttributeValues: { ":one": 1, ":t": now(), ":u": userId, ":ttl": ttlEpochSec },
    })
  );
}

// key: the full UserID (RL#/METER#). Reads just the count, returning 0 when absent.
async function getCounter(key) {
  if (memoryRateCounter.handles(key)) return memoryRateCounter.get(key);
  const { Item } = await executeDynamo(
    new GetCommand({ TableName: TABLE, Key: { UserID: key } })
  );
  return Number(Item?.count || 0);
}

// Every METER# counter for a month (the admin usage report). month=yyyy-MM.
async function listMeterCounters(month) {
  // Paged for the same reason as listUsers: the filter applies after the 1MB page cut.
  const items = [];
  let lastKey;
  do {
    const res = await executeDynamo(
      new ScanCommand({
        TableName: TABLE,
        ExclusiveStartKey: lastKey,
        FilterExpression: "begins_with(UserID, :p) AND contains(UserID, :m)",
        ExpressionAttributeValues: { ":p": "METER#", ":m": month },
      })
    );
    items.push(...(res.Items || []));
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);
  return items.map((it) => ({
    userId: it.userId || String(it.UserID).split("#")[1],
    count: Number(it.count || 0),
    lastAt: it.lastAt || null,
  }));
}

// ── AI token meters (UserID=AIMETER#ORG#<orgId>#<yyyy-MM> / AIMETER#USER#<uid>#<yyyy-MM>) ──
// Separate from METER#, which counts API *calls* and drives rate limiting. Call count has no
// relationship to model cost — a summarize and a search are one call each — so anything that
// prices or caps model usage has to read tokens instead.
//
// Org-scoped is the primary counter: a credit balance belongs to an organization, not a user.
// The per-user counter exists so a self-host admin can see who spent the key.

const AI_TOKEN_FIELDS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"];

// key: the full UserID (AIMETER#...). ADDs each token field plus a call count.
async function incrementAiTokenCounter(key, tokens = {}, ttlEpochSec) {
  const names = { "#t": "lastAt", "#ttl": "ttl", "#calls": "calls" };
  const values = { ":one": 1, ":t": now(), ":ttl": ttlEpochSec };
  const adds = ["#calls :one"];

  for (const f of AI_TOKEN_FIELDS) {
    const n = Number(tokens[f] || 0);
    if (!n) continue;
    names[`#${f}`] = f;
    values[`:${f}`] = n;
    adds.push(`#${f} :${f}`);
  }

  await executeDynamo(
    new UpdateCommand({
      TableName: TABLE,
      Key: { UserID: key },
      UpdateExpression: `ADD ${adds.join(", ")} SET #t = :t, #ttl = if_not_exists(#ttl, :ttl)`,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    })
  );
}

// key: the full UserID (AIMETER#...). Returns zeros when absent so callers never branch on null.
async function getAiTokenCounter(key) {
  const { Item } = await executeDynamo(
    new GetCommand({ TableName: TABLE, Key: { UserID: key } })
  );
  const out = { calls: Number(Item?.calls || 0), lastAt: Item?.lastAt || null };
  for (const f of AI_TOKEN_FIELDS) out[f] = Number(Item?.[f] || 0);
  return out;
}

// ── Idempotency-Key(UserID=IDEMP#<actorId>#<key>) ─────────────────────────────
// The cached-response records used by idempotencyMiddleware. Callers assemble the key from actorId and key.
// The original Dynamo item scheme is preserved: record(statusCode/body/method/path/actorId/createdAt) plus
// UserID(=recordKey) + ttl.

// recordKey: the full UserID (IDEMP#<actorId>#<key>). Returns the stored record, or null when absent.
async function getIdempotency(recordKey) {
  const { Item } = await executeDynamo(
    new GetCommand({ TableName: TABLE, Key: { UserID: recordKey } })
  );
  return Item || null;
}

// recordKey: the full UserID. Puts the captured response record together with UserID and ttl.
async function putIdempotency(recordKey, record, ttlEpochSec) {
  await executeDynamo(
    new PutCommand({
      TableName: TABLE,
      Item: { ...record, UserID: recordKey, ttl: ttlEpochSec },
    })
  );
}

// One-shot claim. Returns true for the first caller and false for every later one, decided by the
// database rather than by a read-then-write in the service. Used to make an OAuth authorization code
// single-use: without it the same code could be redeemed repeatedly within its 60-second life.
async function claimOnce(recordKey, ttlEpochSec) {
  try {
    await docClient.send(new PutCommand({
      TableName: TABLE,
      // A permanent claim (no ttl) is written without the attribute at all. Writing 0 would set an
      // expiry of 1970 and DynamoDB would delete the record.
      Item: {
        UserID: recordKey,
        claimedAt: now(),
        ...(Number(ttlEpochSec) > 0 ? { ttl: Number(ttlEpochSec) } : {}),
      },
      ConditionExpression: "attribute_not_exists(UserID)",
    }));
    return true;
  } catch (error) {
    if (error?.name === "ConditionalCheckFailedException") return false;
    throw mapAwsError(error);
  }
}

// Releases a claim taken with claimOnce, so a caller that failed after claiming can hand the slot
// straight back instead of leaving it held until its TTL expires.
async function releaseClaim(recordKey) {
  await executeDynamo(new DeleteCommand({ TableName: TABLE, Key: { UserID: recordKey } }));
}

// ── Health check ───────────────────────────────────────────────────────────

async function healthCheck() {
  await executeDynamo(
    new GetCommand({ TableName: TABLE, Key: { UserID: "__healthcheck__" } })
  );
  return { ok: true, tableName: TABLE, region: process.env.AWS_REGION };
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
  // search GSIs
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
