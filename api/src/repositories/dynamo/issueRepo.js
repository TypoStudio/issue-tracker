// issueRepo (DynamoDB implementation) — data access for the ISSUES table's issue bodies, assignee references and aggregates only.
// Orchestration — writing the activity log (activityRepo), dispatching notifications, mentions and triggers,
// permissions, custom-field validation and issue-code allocation — stays in issueManagerService. This file is pure CRUD and queries.
//
// Out of scope (separate repos): issue links (SK=ISSUE#<id>#LINK#), mentions, suggestions, webhooks and triggers.
//
// Table: DYNAMODB_ISSUES_TABLE (falling back to IssueItems)
//   PK=ORG#<orgId>#PROJECT#<projectId>, SK=ISSUE#<id>            — the issue body
//     GSI1PK=ORG#<orgId>#ASSIGNEE#<userId>, GSI1SK=ISSUE#<id>    — assignee reverse index
//     GSI2PK=ORG#<orgId>#PROJECT#<projectId>, GSI2SK=<createdAt>#<id> + orgId(HASH, OrgAggIndex)
//   PK=..., SK=ASSIGN#<issueId>#<userId>                         — secondary-assignee GSI reference record
//   PK=ORG#<orgId>#ISSUECODE, SK=CODE#<code>                     — short-lived issue-code claim (create)
//
// Interface contract: Dynamo-internal keys such as PK/SK are never exposed — they are stripped on return.
// Domain identifiers (id, orgId, projectId, code, parentId and so on) are kept.
const {
  PutCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  DeleteCommand,
  BatchWriteCommand,
  ScanCommand,
  TransactWriteCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");
// Reused by the updateWithActivity transaction to build the activity-log Put item (a reference within the same backend, no cycle).
const activityRepo = require("./activityRepo");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";
const GSI1 = "GSI1";
// A light aggregation GSI at org level: HASH=orgId, sparse over issue bodies only, INCLUDE-projecting just the aggregate fields.
const ORG_AGG_INDEX = "OrgAggIndex";

const now = () => new Date().toISOString();

// ── Key helpers (repo-internal only) ──
const pk = (orgId, projectId) => `ORG#${orgId}#PROJECT#${projectId}`;
const issueSK = (issueId) => `ISSUE#${issueId}`;
const assignSK = (issueId, userId) => `ASSIGN#${issueId}#${userId}`;
const assigneeGsiPK = (orgId, userId) => `ORG#${orgId}#ASSIGNEE#${userId}`;

// Issue-code claim (see create): PK=ORG#<orgId>#ISSUECODE, SK=CODE#<code>.
const codeClaimPK = (orgId) => `ORG#${orgId}#ISSUECODE`;
const codeClaimSK = (code) => `CODE#${code}`;
const CODE_CLAIM_TTL_SEC = 60 * 60;

// Same shape as the Postgres repo's: issueManagerService.createIssue retries with the next number.
function codeTakenError(code) {
  const e = new Error(`Issue code already taken: ${code}`);
  e.statusCode = 409; e.errorCode = "ISSUE_CODE_TAKEN"; e.issueCode = code;
  return e;
}

// Identifies issue bodies only, excluding auxiliary SKs such as ASSIGN# and ISSUE#<id>#LINK#.
const isIssueBodySK = (sk) => /^ISSUE#[^#]+$/.test(sk);

// Removes Dynamo-internal keys from the returned object to keep the domain boundary — just PK/SK, as in releaseRepo and orgRepo.
function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  // IST-91: older rows hold a validation result ([] or [{ key, code }]) here instead of values.
  if (rest.customFields !== undefined && (!rest.customFields || typeof rest.customFields !== "object" || Array.isArray(rest.customFields))) rest.customFields = {};
  return rest;
}

// Keys a client may not touch on update, protecting partial patches. GSI keys are derived and managed by the repo.
const IMMUTABLE = new Set([
  "PK", "SK", "id", "orgId", "projectId", "createdAt",
  "GSI1PK", "GSI1SK", "GSI2PK", "GSI2SK",
]);

// Opaque base64 cursor, following the same convention as activityRepo.
function decodeCursor(cursor) {
  if (!cursor) return undefined;
  try { return JSON.parse(Buffer.from(cursor, "base64").toString("utf8")); } catch { return undefined; }
}
function encodeCursor(lastKey) {
  if (!lastKey) return null;
  return Buffer.from(JSON.stringify(lastKey)).toString("base64");
}

// ── Single item ────────────────────────────────────────────────────────────

async function getById(orgId, projectId, issueId) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: pk(orgId, projectId), SK: issueSK(issueId) },
  }));
  return Item ? strip(Item) : null;
}

// issue: the domain object including id, createdAt and assigneeId, with no PK/SK/GSI. The keys are applied on write.
async function create(orgId, projectId, issue) {
  const id = issue.id;
  const createdAt = issue.createdAt;
  const item = {
    ...issue,
    PK: pk(orgId, projectId),
    SK: issueSK(id),
    GSI1PK: assigneeGsiPK(orgId, issue.assigneeId),
    GSI1SK: issueSK(id),
    GSI2PK: pk(orgId, projectId),
    GSI2SK: `${createdAt}#${id}`,
    orgId,
    projectId,
  };
  if (!issue.code) {
    await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
    return strip(item);
  }
  // The code is claimed in the same transaction as the body, so two requests that picked the same
  // next number cannot both land (Postgres gets this from issues_org_code_unique). The claim only
  // has to outlive the race: once the body exists, code allocation reads it and skips the number.
  // It expires by comparison rather than by TTL deletion, which can lag by days. No orgId
  // attribute, so it stays out of the sparse OrgAggIndex.
  const nowSec = Math.floor(Date.now() / 1000);
  try {
    await docClient.send(new TransactWriteCommand({
      TransactItems: [
        { Put: { TableName: TABLE, Item: item } },
        {
          Put: {
            TableName: TABLE,
            Item: {
              PK: codeClaimPK(orgId), SK: codeClaimSK(issue.code), type: "ISSUECODE",
              issueId: id, expiresAt: nowSec + CODE_CLAIM_TTL_SEC, ttl: nowSec + CODE_CLAIM_TTL_SEC,
            },
            ConditionExpression: "attribute_not_exists(PK) OR expiresAt <= :now",
            ExpressionAttributeValues: { ":now": nowSec },
          },
        },
      ],
    }));
  } catch (err) {
    const reasons = Array.isArray(err && err.CancellationReasons) ? err.CancellationReasons : [];
    // A TransactionConflict is the same race caught one step earlier: another create is writing this
    // code's claim right now.
    if ((reasons[1] && reasons[1].Code === "ConditionalCheckFailed") || reasons.some((r) => r && r.Code === "TransactionConflict")) throw codeTakenError(issue.code);
    throw err;
  }
  return strip(item);
}

// Turns a partial patch into UpdateExpression parameters: automatic updatedAt, protected immutable keys, and GSI1PK derived when assigneeId changes.
// Shared by update() and updateWithActivity().
function buildUpdateParams(orgId, patch) {
  const sets = [];
  const values = { ":updatedAt": now() };
  const names = { "#updatedAt": "updatedAt" };
  for (const [k, v] of Object.entries(patch || {})) {
    if (IMMUTABLE.has(k)) continue;
    if (k === "updatedAt") continue; // the repo always sets it, so a caller-supplied value would collide
    sets.push(`#${k} = :${k}`);
    values[`:${k}`] = v;
    names[`#${k}`] = k;
  }
  sets.push("#updatedAt = :updatedAt");
  // A change to the primary assignee keeps the assignee GSI (GSI1PK) in sync.
  if (patch && patch.assigneeId !== undefined) {
    sets.push("GSI1PK = :__gsi1pk");
    values[":__gsi1pk"] = assigneeGsiPK(orgId, patch.assigneeId);
  }
  return {
    UpdateExpression: `SET ${sets.join(", ")}`,
    ExpressionAttributeValues: values,
    ExpressionAttributeNames: names,
  };
}

// Partial patch SET: automatic updatedAt, protected immutable keys, GSI1PK re-derived when assigneeId changes. Returns ALL_NEW.
async function update(orgId, projectId, issueId, patch) {
  const { Attributes } = await docClient.send(new UpdateCommand({
    TableName: TABLE,
    Key: { PK: pk(orgId, projectId), SK: issueSK(issueId) },
    ...buildUpdateParams(orgId, patch),
    ReturnValues: "ALL_NEW",
  }));
  return strip(Attributes);
}

// Writes the issue patch and the activity event atomically in a single TransactWriteItems.
// Both succeed or both roll back, so "issue changed but history lost" cannot happen. activityOrgId is kept separate
// for the activity table's key, since legacy projects may differ from the issue's orgId. A transactional Update
// cannot return ALL_NEW, so the merged result is re-read with getById to keep the same return contract as update().
async function updateWithActivity(orgId, projectId, issueId, patch, event, activityOrgId = orgId) {
  await docClient.send(new TransactWriteCommand({
    TransactItems: [
      {
        Update: {
          TableName: TABLE,
          Key: { PK: pk(orgId, projectId), SK: issueSK(issueId) },
          ...buildUpdateParams(orgId, patch),
        },
      },
      {
        Put: {
          TableName: activityRepo.TABLE,
          Item: activityRepo.buildRecordItem(activityOrgId, projectId, event),
        },
      },
    ],
  }));
  return getById(orgId, projectId, issueId);
}

// Deletes the issue body only; cleaning up auxiliary records such as ASSIGN# and links is coordinated by the service cascade.
async function remove(orgId, projectId, issueId) {
  await docClient.send(new DeleteCommand({
    TableName: TABLE,
    Key: { PK: pk(orgId, projectId), SK: issueSK(issueId) },
  }));
}

// ── Lists and indexes ──────────────────────────────────────────────────────

// One page of a project's issue bodies. Returns { items, nextCursor } with an opaque cursor round-trip.
async function listByProject(orgId, projectId, { limit, cursor } = {}) {
  const params = {
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": pk(orgId, projectId), ":sk": "ISSUE#" },
  };
  if (limit) params.Limit = limit;
  const ek = decodeCursor(cursor);
  if (ek) params.ExclusiveStartKey = ek;
  const result = await docClient.send(new QueryCommand(params));
  const items = (result.Items || []).filter(it => isIssueBodySK(it.SK)).map(strip);
  return { items, nextCursor: encodeCursor(result.LastEvaluatedKey) };
}

// Every issue body in a project, looping on ExclusiveStartKey. Feeds in-memory work such as search, tags and code lookups.
async function listAllByProject(orgId, projectId) {
  const acc = [];
  let ExclusiveStartKey;
  do {
    const result = await docClient.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": pk(orgId, projectId), ":sk": "ISSUE#" },
      ExclusiveStartKey,
    }));
    for (const it of (result.Items || [])) if (isIssueBodySK(it.SK)) acc.push(strip(it));
    ExclusiveStartKey = result.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return acc;
}

// Exact top-level issue-number lookup used by the command palette. DynamoDB has no suffix key
// operator, so the partition query uses contains as a server-side prefilter and verifies the suffix
// locally. This still reads the project partitions, but transfers far fewer rows than a full list.
async function listByCodeNumber(orgId, projectIds, number) {
  const suffix = `-${number}`;
  const lists = await Promise.all((projectIds || []).map(async (projectId) => {
    const acc = [];
    let ExclusiveStartKey;
    do {
      const result = await docClient.send(new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
        FilterExpression: "contains(#code, :suffix)",
        ExpressionAttributeNames: { "#code": "code" },
        ExpressionAttributeValues: { ":pk": pk(orgId, projectId), ":sk": "ISSUE#", ":suffix": suffix },
        ExclusiveStartKey,
      }));
      for (const it of (result.Items || [])) {
        if (isIssueBodySK(it.SK) && String(it.code || "").endsWith(suffix)) acc.push(strip(it));
      }
      ExclusiveStartKey = result.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return acc;
  }));
  return lists.flat();
}

// Runs a Query to the end. A single QueryCommand stops at DynamoDB's 1MB response cap and only
// signals it through LastEvaluatedKey — with GSI1 projecting whole issue bodies, a busy assignee
// blows past that cap and the caller silently sees a partial list.
async function _queryAll(params) {
  const acc = [];
  let ExclusiveStartKey;
  do {
    const res = await docClient.send(new QueryCommand({ ...params, ExclusiveStartKey }));
    if (res.Items) acc.push(...res.Items);
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return acc;
}

// Issues by assignee (GSI1). The auxiliary ASSIGN# references share the same GSI1PK, preserving current behavior.
async function listByAssignee(orgId, userId) {
  const items = await _queryAll({
    TableName: TABLE,
    IndexName: GSI1,
    KeyConditionExpression: "GSI1PK = :pk",
    ExpressionAttributeValues: { ":pk": assigneeGsiPK(orgId, userId) },
  });
  return items.map(strip);
}

// Aggregate fields for every issue body in the org (OrgAggIndex). A single index query removes the fan-out.
async function aggregateByOrg(orgId) {
  const acc = [];
  let ExclusiveStartKey;
  do {
    const result = await docClient.send(new QueryCommand({
      TableName: TABLE,
      IndexName: ORG_AGG_INDEX,
      KeyConditionExpression: "#o = :o",
      ExpressionAttributeNames: { "#o": "orgId" },
      ExpressionAttributeValues: { ":o": orgId },
      ExclusiveStartKey,
    }));
    for (const it of (result.Items || [])) acc.push(strip(it));
    ExclusiveStartKey = result.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return acc;
}

// ── Secondary-assignee reference records (ASSIGN#) ─────────────────────────

// Syncs the ASSIGN# references by diffing prevIds against nextIds and putting or deleting accordingly.
async function syncAssigneeRefs(orgId, projectId, issueId, prevIds, nextIds) {
  const prev = new Set(prevIds || []);
  const next = new Set(nextIds || []);
  const toAdd = [...next].filter(x => !prev.has(x));
  const toDel = [...prev].filter(x => !next.has(x));
  const partition = pk(orgId, projectId);
  await Promise.all([
    ...toAdd.map(uid => docClient.send(new PutCommand({
      TableName: TABLE,
      Item: {
        PK: partition,
        SK: assignSK(issueId, uid),
        GSI1PK: assigneeGsiPK(orgId, uid),
        GSI1SK: issueSK(issueId),
        type: "ASSIGN_REF",
        orgId,
        projectId,
        issueId,
        assigneeId: uid,
      },
    }))),
    ...toDel.map(uid => docClient.send(new DeleteCommand({
      TableName: TABLE,
      Key: { PK: partition, SK: assignSK(issueId, uid) },
    }))),
  ]);
}

// Clears every ASSIGN#<issueId># reference for one issue. Used by the issue-delete cascade.
async function deleteAssigneeRefs(orgId, projectId, issueId) {
  const partition = pk(orgId, projectId);
  const items = await _queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": partition, ":sk": `ASSIGN#${issueId}#` },
  });
  const keys = items.map(it => ({ PK: it.PK, SK: it.SK }));
  await batchDelete(keys);
}

// ── Participant (INVOLVED) reverse reference records ───────────────────────
// Pointers that let GSI1 answer "issues I was involved in" — comments, mentions and reporting, aside from assignment. Shaped like ASSIGN_REF.
// GSI1PK=ORG#<orgId>#INVOLVED#<userId>. A conditional put records each (user, issue) pair once — additive and idempotent.
const involvedSK = (issueId, userId) => `INVOLVED#${issueId}#${userId}`;
const involvedGsiPK = (orgId, userId) => `ORG#${orgId}#INVOLVED#${userId}`;

async function addInvolvedRefs(orgId, projectId, issueId, userIds) {
  const uids = [...new Set((userIds || []).filter(Boolean))];
  if (!uids.length) return;
  const partition = pk(orgId, projectId);
  await Promise.all(uids.map(uid =>
    docClient.send(new PutCommand({
      TableName: TABLE,
      Item: {
        PK: partition,
        SK: involvedSK(issueId, uid),
        GSI1PK: involvedGsiPK(orgId, uid),
        GSI1SK: issueSK(issueId),
        type: "INVOLVED_REF",
        orgId, projectId, issueId, userId: uid,
      },
      ConditionExpression: "attribute_not_exists(PK)", // a no-op when it already exists
    })).catch(err => {
      if (err && err.name === "ConditionalCheckFailedException") return; // duplicate — ignore
      throw err;
    }),
  ));
}

// Issue references by participant (GSI1). Unlike ASSIGN_REF this always returns references, never the issue records themselves.
async function listByInvolved(orgId, userId) {
  const items = await _queryAll({
    TableName: TABLE,
    IndexName: GSI1,
    KeyConditionExpression: "GSI1PK = :pk",
    ExpressionAttributeValues: { ":pk": involvedGsiPK(orgId, userId) },
  });
  return items.map(strip);
}

// Clears every INVOLVED#<issueId># reference for one issue. Used by the delete and move cascades.
async function deleteInvolvedRefs(orgId, projectId, issueId) {
  const partition = pk(orgId, projectId);
  const items = await _queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": partition, ":sk": `INVOLVED#${issueId}#` },
  });
  const keys = items.map(it => ({ PK: it.PK, SK: it.SK }));
  await batchDelete(keys);
}

// BatchWrite delete in groups of 25.
async function batchDelete(keys) {
  for (let i = 0; i < keys.length; i += 25) {
    const chunk = keys.slice(i, i + 25);
    if (!chunk.length) continue;
    await docClient.send(new BatchWriteCommand({
      RequestItems: {
        [TABLE]: chunk.map(k => ({ DeleteRequest: { Key: { PK: k.PK, SK: k.SK } } })),
      },
    }));
  }
}

// ── Per-project counts and deletion (purge cascade) ────────────────────────

// Queries a project's whole issue partition (every SK) to the end, returning raw items with PK/SK — internal use only.
async function _queryAllPartition(orgId, projectId) {
  const acc = [];
  let ExclusiveStartKey;
  do {
    const res = await docClient.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": pk(orgId, projectId) },
      ExclusiveStartKey,
    }));
    if (res.Items) acc.push(...res.Items);
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return acc;
}

// Every mention record key sourced from this project, forward and reverse: forward via MSRC#<proj>#, reverse via MENTION# filtered on sourceProjectId.
async function _mentionKeysBySource(orgId, projectId) {
  const keys = [];
  const fwdPrefix = `ORG#${orgId}#MSRC#${projectId}#`;
  const revPrefix = `ORG#${orgId}#MENTION#`;
  let ek;
  do {
    const res = await docClient.send(new ScanCommand({
      TableName: TABLE,
      FilterExpression: "begins_with(PK, :p)",
      ExpressionAttributeValues: { ":p": fwdPrefix },
      ExclusiveStartKey: ek,
    }));
    for (const it of (res.Items || [])) keys.push({ PK: it.PK, SK: it.SK });
    ek = res.LastEvaluatedKey;
  } while (ek);
  ek = undefined;
  do {
    const res = await docClient.send(new ScanCommand({
      TableName: TABLE,
      FilterExpression: "begins_with(PK, :m) AND sourceProjectId = :pid",
      ExpressionAttributeValues: { ":m": revPrefix, ":pid": projectId },
      ExclusiveStartKey: ek,
    }));
    for (const it of (res.Items || [])) keys.push({ PK: it.PK, SK: it.SK });
    ek = res.LastEvaluatedKey;
  } while (ek);
  return keys;
}

// Per-project count aggregation for org usage and delete previews. One full pass over the issue partition classifies
// bodies, links, suggestions, webhooks and secondary assignees (ASSIGN#), and counts sub-issues, comments, attachments and tags from the bodies. Mentions need their own scan.
async function countsByProject(orgId, projectId) {
  const partition = await _queryAllPartition(orgId, projectId);
  let issues = 0, links = 0, suggestions = 0, webhooks = 0, assignRefs = 0, subIssues = 0, comments = 0, attCount = 0, attBytes = 0;
  const tags = new Set();
  const addAtts = (arr) => {
    for (const a of (Array.isArray(arr) ? arr : [])) { attCount += 1; attBytes += Number(a.fileSize) || 0; }
  };
  for (const it of partition) {
    const sk = it.SK || "";
    if (isIssueBodySK(sk)) {
      issues += 1;
      if (it.parentId) subIssues += 1;
      for (const tg of (Array.isArray(it.tags) ? it.tags : [])) tags.add(tg);
      const cmts = Array.isArray(it.comments) ? it.comments : [];
      comments += cmts.length;
      addAtts(it.attachments);
      for (const c of cmts) addAtts(c.attachments);
    } else if (sk.includes("#LINK#")) links += 1;
    else if (sk.includes("#SUGGESTION#")) suggestions += 1;
    else if (sk.startsWith("WEBHOOK#")) webhooks += 1;
    else if (sk.startsWith("ASSIGN#")) assignRefs += 1;
  }
  const mentions = (await _mentionKeysBySource(orgId, projectId)).length;
  return { issues, links, suggestions, webhooks, assignRefs, mentions, subIssues, comments, attCount, attBytes, tags: [...tags] };
}

// Deletes one batch of the issue partition — bodies plus every ASSIGN#/LINK#/SUGGESTION#/WEBHOOK# SK. Returns { deleted, done }.
// done=false means more remains and the caller should repeat the step. Mentions are handled separately by deleteMentionsByProjectBatch.
async function deleteByProjectBatch(orgId, projectId, { limit = 200 } = {}) {
  const res = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk",
    ExpressionAttributeValues: { ":pk": pk(orgId, projectId) },
    Limit: limit,
  }));
  const items = res.Items || [];
  if (!items.length) return { deleted: 0, done: true };
  await batchDelete(items.map(it => ({ PK: it.PK, SK: it.SK })));
  return { deleted: items.length, done: !res.LastEvaluatedKey };
}

// Deletes one batch of the mentions sourced from this project, forward and reverse. Returns { deleted, done }.
async function deleteMentionsByProjectBatch(orgId, projectId, { limit = 200 } = {}) {
  const keys = await _mentionKeysBySource(orgId, projectId);
  if (!keys.length) return { deleted: 0, done: true };
  const chunk = keys.slice(0, limit);
  await batchDelete(chunk);
  return { deleted: chunk.length, done: keys.length <= limit };
}

// ── Project move ───────────────────────────────────────────────────────────

// Moves an issue body to another project's partition (delete plus put). Only PK and GSI2 are recomputed;
// the GSI1 assignee key is preserved, matching current behavior. Returns the moved, stripped body, or null when absent.
async function move(orgId, oldProjectId, newProjectId, issueId) {
  const issue = await getById(orgId, oldProjectId, issueId);
  if (!issue) return null;
  await remove(orgId, oldProjectId, issueId);
  const createdAt = issue.createdAt || new Date(0).toISOString();
  const newItem = {
    ...issue,
    PK: pk(orgId, newProjectId),
    SK: issueSK(issueId),
    GSI2PK: pk(orgId, newProjectId),
    GSI2SK: `${createdAt}#${issueId}`,
    projectId: newProjectId,
    updatedAt: now(),
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: newItem }));
  return strip(newItem);
}

module.exports = {
  getById,
  create,
  update,
  updateWithActivity,
  delete: remove,
  listByProject,
  listAllByProject,
  listByCodeNumber,
  listByAssignee,
  aggregateByOrg,
  syncAssigneeRefs,
  deleteAssigneeRefs,
  addInvolvedRefs,
  listByInvolved,
  deleteInvolvedRefs,
  countsByProject,
  deleteByProjectBatch,
  deleteMentionsByProjectBatch,
  move,
};
