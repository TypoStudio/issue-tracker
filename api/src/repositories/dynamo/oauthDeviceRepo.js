// oauthDeviceRepo (DynamoDB implementation) — data access for Device Authorization Grant codes only.
// Orchestration of code generation, expiry validation and the approval flow stays in oauthDeviceService.
//
// Keys are unchanged (no Dynamo migration): inside the USERS table
//   PK(UserID) = `DEVICE#<deviceCode>`, ttl = expiresAt (epoch seconds)
// The PK prefix keeps this naturally separate from user accounts (UserID=<userId>) and API
// tokens (TOKEN#).
//
// Interface contract: the internal key (UserID) is never exposed (strip).
const { PutCommand, GetCommand, UpdateCommand, ScanCommand, DeleteCommand } = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_TABLE_NAME;

const keyOf = (deviceCode) => `DEVICE#${deviceCode}`;

function strip(item) {
  if (!item) return item;
  const { UserID, ...rest } = item;
  return rest;
}

// record: device domain object (deviceCode/userCode/clientId/requestedScopes/status/createdAt/ttl).
// The UserID key is attached for the Put, and the domain object is returned with it stripped.
async function create(record) {
  const item = { ...record, UserID: keyOf(record.deviceCode) };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function getByDeviceCode(deviceCode) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE, Key: { UserID: keyOf(deviceCode) },
  }));
  return strip(Item) || null;
}

// Find a device code by user_code (the approve/deny flow). Filtered to one status when given.
async function getByUserCode(userCode, { status } = {}) {
  const values = { ":p": "DEVICE#", ":u": userCode };
  let filter = "begins_with(UserID, :p) AND userCode = :u";
  const names = {};
  if (status) {
    filter += " AND #s = :s";
    names["#s"] = "status";
    values[":s"] = status;
  }
  const { Items } = await docClient.send(new ScanCommand({
    TableName: TABLE,
    FilterExpression: filter,
    ...(Object.keys(names).length ? { ExpressionAttributeNames: names } : {}),
    ExpressionAttributeValues: values,
  }));
  const item = (Items || [])[0];
  return item ? strip(item) : null;
}

// Builds the UpdateExpression shared by update() and updateIfStatus(). Keys whose patch value is
// undefined are REMOVEd; everything else is SET. Reserved words such as status are routed through
// ExpressionAttributeNames.
function buildUpdate(patch) {
  const setParts = [], removeParts = [], names = {}, values = {};
  let i = 0;
  for (const [k, v] of Object.entries(patch || {})) {
    const nk = `#k${i}`;
    names[nk] = k;
    if (v === undefined) {
      removeParts.push(nk);
    } else {
      const vk = `:v${i}`;
      values[vk] = v;
      setParts.push(`${nk} = ${vk}`);
    }
    i++;
  }
  const expr = [
    setParts.length ? `SET ${setParts.join(", ")}` : "",
    removeParts.length ? `REMOVE ${removeParts.join(", ")}` : "",
  ].filter(Boolean).join(" ");
  return { expr, names, values };
}

// Unconditional partial update. Returns the updated record.
async function update(deviceCode, patch) {
  const { expr, names, values } = buildUpdate(patch);
  if (!expr) return getByDeviceCode(deviceCode);
  const r = await docClient.send(new UpdateCommand({
    TableName: TABLE, Key: { UserID: keyOf(deviceCode) },
    UpdateExpression: expr,
    ExpressionAttributeNames: names,
    ...(Object.keys(values).length ? { ExpressionAttributeValues: values } : {}),
    ReturnValues: "ALL_NEW",
  }));
  return strip(r.Attributes) || null;
}

// Conditional status transition. The update lands only while the record is still in `expected`,
// so two callers racing on the same code cannot both win: the loser's ConditionExpression fails and
// it gets null. This is what makes "one approval, one grant" and "one exchange, one token" true —
// the previous read-then-write could not express it.
// Returns the updated record, or null when the record was no longer in `expected`.
async function updateIfStatus(deviceCode, expected, patch) {
  const { expr, names, values } = buildUpdate(patch);
  if (!expr) return null;
  names["#expected"] = "status";
  values[":expected"] = expected;
  try {
    const r = await docClient.send(new UpdateCommand({
      TableName: TABLE, Key: { UserID: keyOf(deviceCode) },
      UpdateExpression: expr,
      ConditionExpression: "#expected = :expected",
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ReturnValues: "ALL_NEW",
    }));
    return strip(r.Attributes) || null;
  } catch (e) {
    if (e.name === "ConditionalCheckFailedException") return null;
    throw e;
  }
}

const approvePending = (deviceCode, patch) => updateIfStatus(deviceCode, "pending", patch);
const denyPending = (deviceCode, patch) => updateIfStatus(deviceCode, "pending", patch);
const consumeApproved = (deviceCode, patch) => updateIfStatus(deviceCode, "approved", patch);

async function deleteByDeviceCode(deviceCode) {
  await docClient.send(new DeleteCommand({
    TableName: TABLE, Key: { UserID: keyOf(deviceCode) },
  }));
}

// Expired codes (ttl < nowSec), for cleanup. A backstop, since Dynamo's own TTL deletes lazily.
async function listExpired(nowSec) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const r = await docClient.send(new ScanCommand({
      TableName: TABLE,
      FilterExpression: "begins_with(UserID, :p) AND #t < :now",
      ExpressionAttributeNames: { "#t": "ttl" },
      ExpressionAttributeValues: { ":p": "DEVICE#", ":now": nowSec },
      ExclusiveStartKey,
    }));
    items.push(...(r.Items || []).map(strip));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

module.exports = {
  create, getByDeviceCode, getByUserCode, update,
  approvePending, denyPending, consumeApproved,
  deleteByDeviceCode, listExpired,
};
