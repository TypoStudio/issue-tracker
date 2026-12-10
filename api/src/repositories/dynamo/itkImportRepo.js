// itkImportRepo (DynamoDB implementation) — one row per `.itk` import, so a token can be used once
// and uploads nobody committed can be found again (IST-89-1).
//
//   PK = ORG#<orgId>#ITKIMPORT   SK = IMPORT#<importId>
//   PK = ORG#<orgId>#ITKIMPORT   SK = EXPORT#<projectId>#<exportId>   short lock against a double import
//
//   PK = ORG#<orgId>#ITKIMPORT   SK = IMPORTCHUNK#<importId>#<seq>        issues one project chunk created
//
// status: prepared → committing → committed | failed, and prepared | committing → sweeping → expired.
// A project import (kind = project) runs in chunks: starting → running → committed, or → aborting → aborted.
// `starting` is written before the first lock or project, so a process dying inside begin leaves
// something the sweep can find.
//
// Every transition is a ConditionExpression, returning false rather than throwing when another
// request got there first. No orgId attribute, so these stay out of the sparse OrgAggIndex; the key
// prefix still puts them in an org hard delete. `ttl` is housekeeping, set well past the token's
// lifetime. Nothing that a file's ownership rests on carries one: a committed row loses it, and a
// project job gets one only once aborted, because a running job's row is what makes it undoable.
const { DeleteCommand, GetCommand, QueryCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";
const pk = (orgId) => `ORG#${orgId}#ITKIMPORT`;
const key = (orgId, importId) => ({ PK: pk(orgId), SK: `IMPORT#${importId}` });
const lockKey = (orgId, projectId, exportId) => ({ PK: pk(orgId), SK: `EXPORT#${projectId}#${exportId}` });
const TTL_DAYS = 30;

const ttlFrom = (nowIso) => Math.floor(new Date(nowIso).getTime() / 1000) + TTL_DAYS * 86400;

// Runs one conditional update; the condition failing is an answer, not an error.
async function conditional(params) {
  try {
    await docClient.send(new UpdateCommand({ TableName: TABLE, ...params }));
    return true;
  } catch (err) {
    if (err && err.name === "ConditionalCheckFailedException") return false;
    throw err;
  }
}

// Absent or still prepared: the two states a new upload list or a first commit may start from.
const FRESH = "attribute_not_exists(PK) OR #s = :prepared";

// Appends, so a retried prepare cannot lose track of keys an earlier one handed out.
function upsertPrepared(orgId, { importId, projectId, userId, inlineKeys, expiresAt, now }) {
  return conditional({
    Key: key(orgId, importId),
    UpdateExpression: "SET #s = :prepared, importId = :id, projectId = :p, userId = :u, inlineKeys = list_append(if_not_exists(inlineKeys, :empty), :k), expiresAt = :e, #t = :t, updatedAt = :n, createdAt = if_not_exists(createdAt, :n)",
    ConditionExpression: FRESH,
    ExpressionAttributeNames: { "#s": "status", "#t": "ttl" },
    ExpressionAttributeValues: { ":prepared": "prepared", ":id": importId, ":p": projectId, ":u": userId, ":k": inlineKeys || [], ":empty": [], ":e": expiresAt, ":t": ttlFrom(now), ":n": now },
  });
}

function claimForCommit(orgId, { importId, projectId, userId, now }) {
  return conditional({
    Key: key(orgId, importId),
    UpdateExpression: "SET #s = :committing, importId = :id, projectId = :p, userId = :u, #t = :t, updatedAt = :n, createdAt = if_not_exists(createdAt, :n), inlineKeys = if_not_exists(inlineKeys, :empty), expiresAt = if_not_exists(expiresAt, :n)",
    ConditionExpression: FRESH,
    ExpressionAttributeNames: { "#s": "status", "#t": "ttl" },
    ExpressionAttributeValues: { ":prepared": "prepared", ":committing": "committing", ":id": importId, ":p": projectId, ":u": userId, ":t": ttlFrom(now), ":n": now, ":empty": [] },
  });
}

function finish(orgId, importId, status, now, issueIds = []) {
  const committed = status === "committed";
  return conditional({
    Key: key(orgId, importId),
    UpdateExpression: `SET #s = :status, updatedAt = :n, issueIds = :ids${committed ? " REMOVE #t" : ""}`,
    ConditionExpression: "#s = :committing",
    ExpressionAttributeNames: { "#s": "status", ...(committed ? { "#t": "ttl" } : {}) },
    ExpressionAttributeValues: { ":status": status, ":committing": "committing", ":n": now, ":ids": issueIds },
  });
}

// A commit that wrote nothing gives its token back.
function release(orgId, importId, now) {
  return conditional({
    Key: key(orgId, importId),
    UpdateExpression: "SET #s = :prepared, updatedAt = :n",
    ConditionExpression: "#s = :committing",
    ExpressionAttributeNames: { "#s": "status" },
    ExpressionAttributeValues: { ":prepared": "prepared", ":committing": "committing", ":n": now },
  });
}

// `from` and its timestamp together make this a compare-and-swap, so only one sweeper takes a row.
function beginSweep(orgId, importId, from, fromUpdatedAt, now) {
  return conditional({
    Key: key(orgId, importId),
    UpdateExpression: "SET #s = :sweeping, updatedAt = :n",
    ConditionExpression: "#s = :from AND updatedAt = :at",
    ExpressionAttributeNames: { "#s": "status" },
    ExpressionAttributeValues: { ":sweeping": "sweeping", ":from": from, ":at": fromUpdatedAt, ":n": now },
  });
}

function endSweep(orgId, importId, status, now, issueIds = []) {
  const committed = status === "committed";
  return conditional({
    Key: key(orgId, importId),
    UpdateExpression: `SET #s = :status, updatedAt = :n, issueIds = :ids${committed ? " REMOVE #t" : ""}`,
    ConditionExpression: "#s = :sweeping",
    ExpressionAttributeNames: { "#s": "status", ...(committed ? { "#t": "ttl" } : {}) },
    ExpressionAttributeValues: { ":status": status, ":sweeping": "sweeping", ":n": now, ":ids": issueIds },
  });
}

const toRow = (Item) => ({
  importId: Item.importId, projectId: Item.projectId, userId: Item.userId, status: Item.status, inlineKeys: Item.inlineKeys || [],
  expiresAt: Item.expiresAt, issueIds: Item.issueIds || [], updatedAt: Item.updatedAt,
  kind: Item.kind || "issue", exportId: Item.exportId || null, nextSeq: Item.nextSeq || 0, totalSeq: Item.totalSeq || 0,
  attempt: Item.attempt || 0, commentCount: Item.commentCount || 0, versionCount: Item.versionCount || 0, leaseUntil: Item.leaseUntil || null, createdProject: Item.createdProject === true, abortState: Item.abortState || null,
});

async function get(orgId, importId) {
  const { Item } = await docClient.send(new GetCommand({ TableName: TABLE, Key: key(orgId, importId) }));
  return Item ? toRow(Item) : null;
}

// ── project imports ─────────────────────────────────────────────────────────────────────────────

function createJob(orgId, { importId, projectId, userId, exportId, totalSeq, createdProject, now, status = "running", kind = "project" }) {
  return conditional({
    Key: key(orgId, importId),
    UpdateExpression: "SET #s = :running, kind = :kind, importId = :id, projectId = :p, userId = :u, exportId = :x, nextSeq = :one, totalSeq = :tot, attempt = :zero, createdProject = :cp, inlineKeys = :empty, createdAt = :n, updatedAt = :n",
    ConditionExpression: "attribute_not_exists(PK)",
    ExpressionAttributeNames: { "#s": "status" },
    ExpressionAttributeValues: { ":running": status, ":kind": kind, ":id": importId, ":p": projectId, ":u": userId, ":x": exportId, ":one": 1, ":tot": totalSeq, ":zero": 0, ":cp": createdProject === true, ":empty": [], ":n": now },
  });
}

// Takes this chunk for one request at a time. Returns the attempt number, or null if not this chunk's turn.
async function beginChunk(orgId, importId, seq, now, leaseUntil) {
  try {
    const { Attributes } = await docClient.send(new UpdateCommand({
      TableName: TABLE,
      Key: key(orgId, importId),
      UpdateExpression: "SET leaseUntil = :until, updatedAt = :n, attempt = attempt + :one",
      ConditionExpression: "#s = :running AND nextSeq = :seq AND (attribute_not_exists(leaseUntil) OR leaseUntil < :n)",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":running": "running", ":seq": seq, ":until": leaseUntil, ":n": now, ":one": 1 },
      ReturnValues: "ALL_NEW",
    }));
    return Attributes.attempt;
  } catch (err) {
    if (err && err.name === "ConditionalCheckFailedException") return null;
    throw err;
  }
}

function endChunk(orgId, importId, seq, now, advance, comments = 0, versions = 0) {
  return conditional({
    Key: key(orgId, importId),
    UpdateExpression: advance ? "SET nextSeq = :next, attempt = :zero, updatedAt = :n, commentCount = if_not_exists(commentCount, :zero) + :c, versionCount = if_not_exists(versionCount, :zero) + :vc REMOVE leaseUntil" : "SET updatedAt = :n REMOVE leaseUntil",
    ConditionExpression: "#s = :running AND nextSeq = :seq",
    ExpressionAttributeNames: { "#s": "status" },
    ExpressionAttributeValues: { ":running": "running", ":seq": seq, ":n": now, ...(advance ? { ":next": seq + 1, ":zero": 0, ":c": comments, ":vc": versions } : {}) },
  });
}

// Adds to what this job has asked to store, unless that would pass `max`.
function reserveBytes(orgId, importId, bytes, max) {
  return conditional({
    Key: key(orgId, importId),
    UpdateExpression: "SET bytesReserved = if_not_exists(bytesReserved, :zero) + :b",
    ConditionExpression: "#s = :running AND (attribute_not_exists(bytesReserved) OR bytesReserved <= :room) AND :b <= :max",
    ExpressionAttributeNames: { "#s": "status" },
    ExpressionAttributeValues: { ":running": "running", ":zero": 0, ":b": bytes, ":room": max - bytes, ":max": max },
  });
}

async function putPreparedKeys(orgId, importId, seq, keys) {
  await docClient.send(new UpdateCommand({
    TableName: TABLE,
    Key: { PK: pk(orgId), SK: `IMPORTCHUNK#${importId}#${seq}` },
    UpdateExpression: "SET preparedKeys = :k",
    ExpressionAttributeValues: { ":k": keys },
  }));
}

async function putChunk(orgId, importId, seq, issueIds, issueRefs = {}) {
  await docClient.send(new UpdateCommand({
    TableName: TABLE,
    Key: { PK: pk(orgId), SK: `IMPORTCHUNK#${importId}#${seq}` },
    UpdateExpression: "SET issueIds = :ids, issueRefs = :r",
    ExpressionAttributeValues: { ":ids": issueIds, ":r": issueRefs },
  }));
}

async function getChunk(orgId, importId, seq) {
  const { Item } = await docClient.send(new GetCommand({ TableName: TABLE, Key: { PK: pk(orgId), SK: `IMPORTCHUNK#${importId}#${seq}` } }));
  return Item ? { issueIds: Item.issueIds || [], issueRefs: Item.issueRefs || {}, preparedKeys: Item.preparedKeys || [] } : null;
}

// `leaseFree` also requires that no chunk is in flight.
// Only for an import that was undone: nothing can reference these once its issues are gone.
async function deleteChunks(orgId, importId) {
  let ExclusiveStartKey;
  do {
    const res = await docClient.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": pk(orgId), ":sk": `IMPORTCHUNK#${importId}#` },
      ProjectionExpression: "PK, SK",
      ExclusiveStartKey,
    }));
    for (const Key of res.Items || []) await docClient.send(new DeleteCommand({ TableName: TABLE, Key }));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
}

function transitionJob(orgId, importId, from, to, now, abortState, { leaseFree = false } = {}) {
  const withState = abortState !== undefined;
  const committed = to === "committed";
  const aborted = to === "aborted";
  return conditional({
    Key: key(orgId, importId),
    UpdateExpression: `SET #s = :to, updatedAt = :n${withState ? ", abortState = :a" : ""}${aborted ? ", #t = :t" : ""}${committed ? " REMOVE #t" : ""}`,
    ConditionExpression: `#s = :from${leaseFree ? " AND (attribute_not_exists(leaseUntil) OR leaseUntil < :n)" : ""}`,
    ExpressionAttributeNames: { "#s": "status", ...(committed || aborted ? { "#t": "ttl" } : {}) },
    ExpressionAttributeValues: { ":to": to, ":from": from, ":n": now, ...(withState ? { ":a": abortState } : {}), ...(aborted ? { ":t": ttlFrom(now) } : {}) },
  });
}

async function queryJobs(orgId, filter, values) {
  const out = [];
  let ExclusiveStartKey;
  do {
    const res = await docClient.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      FilterExpression: filter,
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":pk": pk(orgId), ":sk": "IMPORT#", ":project": "project", ":docs": "docs", ...values },
      ExclusiveStartKey,
    }));
    for (const i of res.Items || []) out.push(toRow(i));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out;
}

async function findRunning(orgId, exportId, userId) {
  const rows = await queryJobs(orgId, "(kind = :project OR kind = :docs) AND #s = :running AND exportId = :x AND userId = :u", { ":running": "running", ":x": exportId, ":u": userId });
  return rows[0] || null;
}

function listCommittedByExport(orgId, exportId) {
  return queryJobs(orgId, "(kind = :project OR kind = :docs) AND #s = :done AND exportId = :x", { ":done": "committed", ":x": exportId });
}

function listJobsByProject(orgId, projectId) {
  return queryJobs(orgId, "(kind = :project OR kind = :docs) AND projectId = :p AND #s <> :none", { ":p": projectId, ":none": "" });
}

async function listStaleJobs(orgId, runningBefore, abortingBefore, limit) {
  const rows = await queryJobs(orgId, "(kind = :project OR kind = :docs) AND ((#s = :running AND updatedAt < :rb) OR ((#s = :aborting OR #s = :starting) AND updatedAt < :ab))", { ":running": "running", ":aborting": "aborting", ":starting": "starting", ":rb": runningBefore, ":ab": abortingBefore });
  return rows.slice(0, limit);
}

async function listSweepable(orgId, now, staleBefore, limit) {
  const out = [];
  let ExclusiveStartKey;
  do {
    const res = await docClient.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      FilterExpression: "(#s = :prepared AND expiresAt < :now) OR ((#s = :committing OR #s = :sweeping) AND updatedAt < :stale)",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":pk": pk(orgId), ":sk": "IMPORT#", ":prepared": "prepared", ":committing": "committing", ":sweeping": "sweeping", ":now": now, ":stale": staleBefore },
      ExclusiveStartKey,
    }));
    for (const i of res.Items || []) out.push({ importId: i.importId, projectId: i.projectId, inlineKeys: i.inlineKeys || [], status: i.status, updatedAt: i.updatedAt });
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey && out.length < limit);
  return out.slice(0, limit);
}

function lockExport(orgId, { projectId, exportId, importId, now, lockedUntil }) {
  return conditional({
    Key: lockKey(orgId, projectId, exportId),
    UpdateExpression: "SET importId = :id, lockedUntil = :until, #t = :t",
    ConditionExpression: "attribute_not_exists(PK) OR lockedUntil < :now",
    ExpressionAttributeNames: { "#t": "ttl" },
    ExpressionAttributeValues: { ":id": importId, ":until": lockedUntil, ":now": now, ":t": ttlFrom(now) },
  });
}

async function isLocked(orgId, { projectId, exportId, now }) {
  const { Item } = await docClient.send(new GetCommand({ TableName: TABLE, Key: lockKey(orgId, projectId, exportId) }));
  return !!Item && Item.lockedUntil >= now;
}

async function unlockExport(orgId, { projectId, exportId, importId }) {
  try {
    await docClient.send(new DeleteCommand({
      TableName: TABLE,
      Key: lockKey(orgId, projectId, exportId),
      ConditionExpression: "importId = :id",
      ExpressionAttributeValues: { ":id": importId },
    }));
  } catch (err) {
    if (!err || err.name !== "ConditionalCheckFailedException") throw err;
  }
}

module.exports = { upsertPrepared, claimForCommit, finish, release, beginSweep, endSweep, get, listSweepable, lockExport, isLocked, unlockExport, createJob, beginChunk, endChunk, reserveBytes, putPreparedKeys, putChunk, getChunk, deleteChunks, transitionJob, findRunning, listCommittedByExport, listJobsByProject, listStaleJobs };
