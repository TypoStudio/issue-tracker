// documentRepo (DynamoDB implementation) — document data access only.
// Orchestration (visibility filtering, version snapshot policy, link extraction)
// stays in documentService.
//
// Table: DYNAMODB_DOCUMENTS_TABLE
//   PK=ORG#<orgId>#SPACE#<spaceId>   SK=DOC#<docId>          — document body
//   PK=ORG#<orgId>#SPACE#<spaceId>   SK=VER#<docId>#<isoTs>  — version snapshot
//   PK=ORG#<orgId>#DOCSRC#<docId>   SK=TGT#<targetDocId>    — forward link record
//   PK=ORG#<orgId>#DOCLINK#<docId>  SK=SRC#<srcDocId>       — reverse link record
// Every key is ORG#<orgId># prefixed so the org hard-delete cascade
// (orgRepo.ORG_SCOPED_TABLES prefix scan) covers this table automatically.
//
// Interface contract: Dynamo internal keys (PK/SK) are never exposed.
// Inputs are domain objects, outputs are domain objects with PK/SK stripped.
const {
  PutCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  DeleteCommand,
  BatchWriteCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_DOCUMENTS_TABLE || "IssueDocuments";

const spacePk = (orgId, spaceId) => `ORG#${orgId}#SPACE#${spaceId}`;
const docSk = (docId) => `DOC#${docId}`;
const verSk = (docId, ts) => `VER#${docId}#${ts}`;
const cmtSk = (docId, ts, id) => `CMT#${docId}#${ts}#${id}`;
const rxnSk = (docId, userId) => `RXN#${docId}#${userId}`;
const linkSrcPk = (orgId, docId) => `ORG#${orgId}#DOCSRC#${docId}`;
const linkRevPk = (orgId, docId) => `ORG#${orgId}#DOCLINK#${docId}`;
const now = () => new Date().toISOString();

// Removes Dynamo-internal keys from the returned object (domain boundary).
function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

// Keys clients can never touch on update.
const IMMUTABLE = new Set(["PK", "SK", "id", "orgId", "spaceId", "createdAt", "createdBy"]);

async function queryAll(params) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const res = await docClient.send(new QueryCommand({ ...params, ExclusiveStartKey }));
    items.push(...(res.Items || []));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

async function batchDelete(keys) {
  for (let i = 0; i < keys.length; i += 25) {
    const chunk = keys.slice(i, i + 25);
    await docClient.send(new BatchWriteCommand({
      RequestItems: {
        [TABLE]: chunk.map((Key) => ({ DeleteRequest: { Key } })),
      },
    }));
  }
}

async function listBySpace(orgId, spaceId) {
  const items = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": spacePk(orgId, spaceId), ":sk": "DOC#" },
  });
  return items.map(strip);
}

// One page of a space's documents, for reading a space without holding it all in memory.
async function listPage(orgId, spaceId, { limit, cursor } = {}) {
  const res = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": spacePk(orgId, spaceId), ":sk": "DOC#" },
    ...(limit ? { Limit: limit } : {}),
    ...(cursor ? { ExclusiveStartKey: JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) } : {}),
  }));
  return { items: (res.Items || []).map(strip), nextCursor: res.LastEvaluatedKey ? Buffer.from(JSON.stringify(res.LastEvaluatedKey)).toString("base64url") : null };
}

// The tree only: ids, parents, codes and order, without the bodies.
async function listTree(orgId, spaceId) {
  const items = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": spacePk(orgId, spaceId), ":sk": "DOC#" },
    ProjectionExpression: "id, parentId, code, #o",
    ExpressionAttributeNames: { "#o": "order" },
  });
  return items.map((d) => ({ id: d.id, parentId: d.parentId || null, code: d.code || "", order: d.order ?? 0 }));
}

async function getById(orgId, spaceId, docId) {
  const { Item } = await docClient.send(
    new GetCommand({
      TableName: TABLE,
      Key: { PK: spacePk(orgId, spaceId), SK: docSk(docId) },
    })
  );
  return Item ? strip(Item) : null;
}

// doc: domain object (id included). PK/SK are attached on save.
async function create(orgId, spaceId, doc) {
  const item = {
    ...doc,
    PK: spacePk(orgId, spaceId),
    SK: docSk(doc.id),
    orgId,
    spaceId,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

// Partial update of patch keys only. updatedAt is always set. Returns ALL_NEW.
async function update(orgId, spaceId, docId, patch) {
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
      Key: { PK: spacePk(orgId, spaceId), SK: docSk(docId) },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ExpressionAttributeValues: values,
      ExpressionAttributeNames: names,
      ReturnValues: "ALL_NEW",
    })
  );
  return strip(Attributes);
}

// Moves docs (bodies + versions + comments + reactions) to another space of the
// same org. Link indexes are org-keyed (DOCSRC/DOCLINK) so they stay valid.
async function moveDocs(orgId, fromSpaceId, toSpaceId, docIds) {
  const fromPk = spacePk(orgId, fromSpaceId);
  const toPk = spacePk(orgId, toSpaceId);
  for (const id of docIds || []) {
    const prefixes = [
      { sk: docSk(id), exact: true },
      { sk: `VER#${id}#` },
      { sk: `CMT#${id}#` },
      { sk: `RXN#${id}#` },
    ];
    for (const p of prefixes) {
      const items = await queryAll({
        TableName: TABLE,
        KeyConditionExpression: p.exact ? "PK = :pk AND SK = :sk" : "PK = :pk AND begins_with(SK, :sk)",
        ExpressionAttributeValues: { ":pk": fromPk, ":sk": p.sk },
      });
      for (const item of items) {
        await docClient.send(new PutCommand({ TableName: TABLE, Item: { ...item, PK: toPk, spaceId: toSpaceId } }));
        await docClient.send(new DeleteCommand({ TableName: TABLE, Key: { PK: fromPk, SK: item.SK } }));
      }
    }
  }
}

// Deletes the document plus its version snapshots, comments, reactions and
// both link directions.
async function remove(orgId, spaceId, docId) {
  await docClient.send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { PK: spacePk(orgId, spaceId), SK: docSk(docId) },
    })
  );
  for (const prefix of [`VER#${docId}#`, `CMT#${docId}#`, `RXN#${docId}#`]) {
    const rows = await queryAll({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": spacePk(orgId, spaceId), ":sk": prefix },
    });
    await batchDelete(rows.map((v) => ({ PK: v.PK, SK: v.SK })));
  }
  await replaceLinks(orgId, spaceId, docId, []);
  // Reverse records pointing AT this doc: other docs' forward records stay
  // (their bodies still contain the link) — only the reverse index rows die
  // with the target so listBacklinks of a live doc never returns ghosts of
  // deleted sources, and sources re-save cleanly.
  const incoming = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk",
    ExpressionAttributeValues: { ":pk": linkRevPk(orgId, docId) },
  });
  await batchDelete(incoming.map((v) => ({ PK: v.PK, SK: v.SK })));
}

// version: { ts, title, bodyHtml, bodyFormat, updatedBy, updatedByName }
async function putVersion(orgId, spaceId, docId, version) {
  const item = {
    ...version,
    PK: spacePk(orgId, spaceId),
    SK: verSk(docId, version.ts),
    docId,
    orgId,
    spaceId,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

// Version metadata list (bodyHtml excluded), newest first.
async function listVersions(orgId, spaceId, docId) {
  const items = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": spacePk(orgId, spaceId), ":sk": `VER#${docId}#` },
    ScanIndexForward: false,
  });
  return items.map(strip).map(({ bodyHtml, ...meta }) => meta);
}

async function getVersion(orgId, spaceId, docId, ts) {
  const { Item } = await docClient.send(
    new GetCommand({
      TableName: TABLE,
      Key: { PK: spacePk(orgId, spaceId), SK: verSk(docId, ts) },
    })
  );
  return Item ? strip(Item) : null;
}

// Rewrites the doc→doc link index (forward + reverse records) to targetIds.
async function replaceLinks(orgId, spaceId, docId, targetIds) {
  const next = new Set(targetIds || []);
  const current = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk",
    ExpressionAttributeValues: { ":pk": linkSrcPk(orgId, docId) },
  });
  const currentIds = new Set(current.map((r) => r.targetDocId));

  const toDelete = [];
  for (const r of current) {
    if (next.has(r.targetDocId)) continue;
    toDelete.push({ PK: r.PK, SK: r.SK });
    toDelete.push({ PK: linkRevPk(orgId, r.targetDocId), SK: `SRC#${docId}` });
  }
  await batchDelete(toDelete);

  for (const targetId of next) {
    if (currentIds.has(targetId)) continue;
    await docClient.send(new PutCommand({
      TableName: TABLE,
      Item: { PK: linkSrcPk(orgId, docId), SK: `TGT#${targetId}`, targetDocId: targetId, srcDocId: docId, srcSpaceId: spaceId, orgId },
    }));
    await docClient.send(new PutCommand({
      TableName: TABLE,
      Item: { PK: linkRevPk(orgId, targetId), SK: `SRC#${docId}`, targetDocId: targetId, srcDocId: docId, srcSpaceId: spaceId, orgId },
    }));
  }
}

// Documents linking TO docId. Resolves each source doc for fresh metadata;
// stale reverse records (source doc gone) are skipped.
async function listBacklinks(orgId, docId) {
  const records = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk",
    ExpressionAttributeValues: { ":pk": linkRevPk(orgId, docId) },
  });
  const out = [];
  for (const r of records) {
    const src = await getById(orgId, r.srcSpaceId, r.srcDocId);
    if (src) out.push({ id: src.id, spaceId: src.spaceId, title: src.title, updatedAt: src.updatedAt });
  }
  return out;
}

// ── comments ─────────────────────────────────────────────────────────────────
// comment: { id, ts, authorId, authorName, body }

async function listComments(orgId, spaceId, docId) {
  const items = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": spacePk(orgId, spaceId), ":sk": `CMT#${docId}#` },
  });
  return items.map(strip);
}

async function addComment(orgId, spaceId, docId, comment) {
  const item = {
    ...comment,
    PK: spacePk(orgId, spaceId),
    SK: cmtSk(docId, comment.ts, comment.id),
    docId,
    orgId,
    spaceId,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

// patch: { body, updatedAt, attachments? }. Returns the updated comment (null if missing).
async function updateComment(orgId, spaceId, docId, commentId, patch) {
  const items = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": spacePk(orgId, spaceId), ":sk": `CMT#${docId}#` },
  });
  const target = items.find((c) => c.id === commentId);
  if (!target) return null;
  const sets = ["#body = :b", "#updatedAt = :u"];
  const names = { "#body": "body", "#updatedAt": "updatedAt" };
  const values = { ":b": patch.body, ":u": patch.updatedAt };
  if (patch.attachments !== undefined) {
    sets.push("#attachments = :a");
    names["#attachments"] = "attachments";
    values[":a"] = patch.attachments;
  }
  const { Attributes } = await docClient.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: target.PK, SK: target.SK },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ReturnValues: "ALL_NEW",
    })
  );
  return strip(Attributes);
}

async function deleteComment(orgId, spaceId, docId, commentId) {
  const items = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": spacePk(orgId, spaceId), ":sk": `CMT#${docId}#` },
  });
  const target = items.find((c) => c.id === commentId);
  if (!target) return;
  await docClient.send(
    new DeleteCommand({ TableName: TABLE, Key: { PK: target.PK, SK: target.SK } })
  );
}

// ── reactions (one per user: like | dislike) ─────────────────────────────────

async function listReactions(orgId, spaceId, docId) {
  const items = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": spacePk(orgId, spaceId), ":sk": `RXN#${docId}#` },
  });
  return items.map(strip);
}

async function putReaction(orgId, spaceId, docId, reaction) {
  const item = {
    ...reaction,
    PK: spacePk(orgId, spaceId),
    SK: rxnSk(docId, reaction.userId),
    docId,
    orgId,
    spaceId,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function deleteReaction(orgId, spaceId, docId, userId) {
  await docClient.send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { PK: spacePk(orgId, spaceId), SK: rxnSk(docId, userId) },
    })
  );
}

// Deletes one batch of a space's rows (docs + versions) for purge cascade. { deleted, done }.
async function deleteBySpaceBatch(orgId, spaceId, { limit = 200 } = {}) {
  const res = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk",
    ExpressionAttributeValues: { ":pk": spacePk(orgId, spaceId) },
    Limit: limit,
  }));
  const items = res.Items || [];
  if (!items.length) return { deleted: 0, done: true };
  await batchDelete(items.map((k) => ({ PK: k.PK, SK: k.SK })));
  // Link records of the deleted docs are left to the org-level cascade; a purged
  // project's doc ids no longer resolve in listBacklinks (getById → null) so they
  // never surface as ghosts.
  return { deleted: items.length, done: !res.LastEvaluatedKey };
}

// Space rollup for org usage: document count plus attachment count/bytes over
// doc-level and comment attachments. One query across the space partition;
// VER#/RXN# items carry no attachments.
async function countsBySpace(orgId, spaceId) {
  const items = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk",
    ExpressionAttributeValues: { ":pk": spacePk(orgId, spaceId) },
  });
  let docs = 0, attCount = 0, attBytes = 0;
  for (const it of items) {
    const sk = String(it.SK || "");
    const isDoc = sk.startsWith("DOC#");
    if (isDoc) docs += 1;
    if (!isDoc && !sk.startsWith("CMT#")) continue;
    for (const a of (Array.isArray(it.attachments) ? it.attachments : [])) {
      attCount += 1;
      attBytes += Number(a.fileSize) || 0;
    }
  }
  return { docs, attCount, attBytes };
}

module.exports = {
  listPage,
  listTree,
  listBySpace,
  getById,
  create,
  update,
  moveDocs,
  delete: remove,
  putVersion,
  listVersions,
  getVersion,
  replaceLinks,
  listBacklinks,
  listComments,
  addComment,
  updateComment,
  deleteComment,
  listReactions,
  putReaction,
  deleteReaction,
  deleteBySpaceBatch,
  countsBySpace,
};
