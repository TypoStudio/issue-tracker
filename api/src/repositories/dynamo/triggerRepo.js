// triggerRepo (DynamoDB implementation) — data access for global (multi-project)
// triggers and their delivery log only. Orchestration such as trigger evaluation
// (filter matching), action execution (HTTP/notification), retries, caching and
// projectId→orgId resolution all stays in triggerService.
//
// Table: reuses DYNAMODB_ISSUES_TABLE (fallback IssueItems)
//   - Trigger record: PK=ORG#<orgId>#GLOBAL#TRIGGER,  SK=TRIGGER#<id>
//   - Delivery log:   PK=ORG#<orgId>#TRIGGER#<id>,     SK=DELIVERY#<isoTs>#<deliveryId>  (TTL 7 days)
//
// Interface contract: Dynamo-internal keys such as PK/SK are never exposed.
// Inputs are domain objects (no PK/SK) and outputs are domain objects with PK/SK stripped.
const {
  PutCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  DeleteCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";
const DELIVERY_LOG_TTL_SEC = 7 * 24 * 3600;

// ── Key helpers ──
const orgPrefix = (orgId) => {
  if (!orgId) throw new Error("triggerRepo: orgId is required");
  return `ORG#${orgId}`;
};
const triggersPK = (orgId) => `${orgPrefix(orgId)}#GLOBAL#TRIGGER`;
const deliveryPK = (orgId, triggerId) => `${orgPrefix(orgId)}#TRIGGER#${triggerId}`;
const triggerSK = (id) => `TRIGGER#${id}`;
const now = () => new Date().toISOString();

// Strip Dynamo-internal keys from the returned object (keeps the domain boundary).
function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

// Keys the client may never change on update.
const IMMUTABLE = new Set(["PK", "SK", "id", "orgId", "type", "createdAt", "createdBy"]);

// ── Trigger CRUD ──

// List every global trigger (raw order). Caching is the service's job.
async function list(orgId) {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": triggersPK(orgId), ":sk": "TRIGGER#" },
    })
  );
  return (Items || []).map(strip);
}

async function get(orgId, id) {
  const { Item } = await docClient.send(
    new GetCommand({
      TableName: TABLE,
      Key: { PK: triggersPK(orgId), SK: triggerSK(id) },
    })
  );
  return Item ? strip(Item) : null;
}

// trigger: domain object (includes id, no PK/SK). PK/SK/type are attached on write.
async function create(orgId, trigger) {
  const item = {
    ...trigger,
    PK: triggersPK(orgId),
    SK: triggerSK(trigger.id),
    type: "TRIGGER",
    orgId,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

// Partial update of the keys in patch only. updatedAt is always set. Returns ALL_NEW.
async function update(orgId, id, patch) {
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

  const { Attributes } = await docClient.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: triggersPK(orgId), SK: triggerSK(id) },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ExpressionAttributeValues: values,
      ExpressionAttributeNames: names,
      ReturnValues: "ALL_NEW",
    })
  );
  return strip(Attributes);
}

// Reflect the fire result on the trigger record (lastDeliveryAt/lastStatus/lastError).
async function touch(orgId, id, { status, error } = {}) {
  await docClient.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: triggersPK(orgId), SK: triggerSK(id) },
      UpdateExpression: "SET lastDeliveryAt = :t, lastStatus = :s, lastError = :e",
      ExpressionAttributeValues: { ":t": now(), ":s": status, ":e": error || null },
    })
  );
}

async function remove(orgId, id) {
  await docClient.send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { PK: triggersPK(orgId), SK: triggerSK(id) },
    })
  );
}

// ── Delivery log ──

// log: domain object (includes id). PK/SK/type/ts/ttl are attached on write (TTL 7 days).
async function recordDelivery(orgId, triggerId, log) {
  const ts = now();
  await docClient.send(
    new PutCommand({
      TableName: TABLE,
      Item: {
        PK: deliveryPK(orgId, triggerId),
        SK: `DELIVERY#${ts}#${log.id}`,
        type: "DELIVERY",
        orgId,
        triggerId,
        ...log,
        ts,
        ttl: Math.floor(Date.now() / 1000) + DELIVERY_LOG_TTL_SEC,
      },
    })
  );
}

// Delivery log for one trigger, newest first. { limit } is clamped. Returns domain
// objects with PK/SK stripped.
async function listDeliveries(orgId, triggerId, { limit = 20 } = {}) {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": deliveryPK(orgId, triggerId), ":sk": "DELIVERY#" },
      ScanIndexForward: false,
      Limit: Math.min(100, Math.max(1, Number(limit) || 20)),
    })
  );
  return (Items || []).map(strip);
}

module.exports = {
  // Trigger CRUD
  list,
  get,
  create,
  update,
  touch,
  delete: remove,
  // Delivery log
  recordDelivery,
  listDeliveries,
};
