// runRepo (DynamoDB implementation) — agent run records in the ISSUES table.
//
// Table: DYNAMODB_ISSUES_TABLE  fallback IssueItems
//   PK=ORG#<orgId>#RUN#<runId>  SK=META                  — the run itself
//   PK=ORG#<orgId>#RUN#<runId>  SK=EVT#<isoTs>#<seq>     — tool_call / approval / result / error
//   PK=ORG#<orgId>#RUNS         SK=RUN#<createdAt>#<runId> — collection key, newest-first listing
//
// Why a dedicated key rather than deriving runs from the activity log (AIW-2-4 / decision D2):
// the previous implementation reconstructed a run by Scanning the whole activity table and
// filtering on actorRunId. That is fine for an occasional audit and untenable for a run panel
// that polls while the agent works. It also could not represent a run that had not changed
// anything yet — which is every run before its approval step, i.e. exactly the ones the panel
// exists to show.
//
// Everything lives under ORG#<orgId>#, so organization hard-delete sweeps it up with the rest.
//
// Interface contract: PK/SK are never exposed. Inputs and outputs are domain objects.

"use strict";

const {
  PutCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  BatchWriteCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";

const runPk = (orgId, runId) => `ORG#${orgId}#RUN#${runId}`;
const collectionPk = (orgId) => `ORG#${orgId}#RUNS`;
const eventSk = (ts, seq) => `EVT#${ts}#${String(seq).padStart(4, "0")}`;
const collectionSk = (createdAt, runId) => `RUN#${createdAt}#${runId}`;

function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

function clampLimit(limit, def = 20, max = 100) {
  return Math.min(Math.max(parseInt(limit, 10) || def, 1), max);
}

// ── Runs ───────────────────────────────────────────────────────────────────

// run: full domain object (runId, orgId, status, actorId, …). Writes the record and its
// collection entry together so a listing never misses a run that exists.
async function createRun(run) {
  const item = { ...run, PK: runPk(run.orgId, run.runId), SK: "META" };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  await docClient.send(
    new PutCommand({
      TableName: TABLE,
      Item: {
        PK: collectionPk(run.orgId),
        SK: collectionSk(run.createdAt, run.runId),
        runId: run.runId,
        orgId: run.orgId,
        actorId: run.actorId,
        status: run.status,
        intent: run.intent || null,
        createdAt: run.createdAt,
      },
    })
  );
  return strip(item);
}

async function getRun(orgId, runId) {
  const { Item } = await docClient.send(
    new GetCommand({ TableName: TABLE, Key: { PK: runPk(orgId, runId), SK: "META" } })
  );
  return strip(Item);
}

// patch: partial domain object. Only the run record is rewritten in full; the collection entry
// carries just the fields a listing renders, so it is touched only when one of those changes.
async function updateRun(orgId, runId, patch) {
  const names = {};
  const values = {};
  const sets = [];
  for (const [k, v] of Object.entries(patch)) {
    if (k === "PK" || k === "SK" || k === "runId" || k === "orgId") continue;
    names[`#${k}`] = k;
    values[`:${k}`] = v;
    sets.push(`#${k} = :${k}`);
  }
  if (!sets.length) return getRun(orgId, runId);

  const { Attributes } = await docClient.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: runPk(orgId, runId), SK: "META" },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ReturnValues: "ALL_NEW",
    })
  );

  if (patch.status && Attributes?.createdAt) {
    await docClient
      .send(
        new UpdateCommand({
          TableName: TABLE,
          Key: { PK: collectionPk(orgId), SK: collectionSk(Attributes.createdAt, runId) },
          UpdateExpression: "SET #s = :s",
          ExpressionAttributeNames: { "#s": "status" },
          ExpressionAttributeValues: { ":s": patch.status },
        })
      )
      // A stale status in the listing is cosmetic; failing the run over it is not.
      .catch(() => {});
  }

  return strip(Attributes);
}

// Newest-first list for one organization. Returns { items, nextCursor }.
async function listRuns(orgId, { limit = 20, cursor, actorId } = {}) {
  const params = {
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": collectionPk(orgId), ":sk": "RUN#" },
    Limit: clampLimit(limit),
    ScanIndexForward: false,
  };
  if (actorId) {
    params.FilterExpression = "actorId = :aid";
    params.ExpressionAttributeValues[":aid"] = actorId;
  }
  if (cursor) {
    try {
      params.ExclusiveStartKey = JSON.parse(Buffer.from(cursor, "base64").toString("utf8"));
    } catch { /* a malformed cursor just starts from the top */ }
  }
  const res = await docClient.send(new QueryCommand(params));
  return {
    items: (res.Items || []).map(strip),
    nextCursor: res.LastEvaluatedKey
      ? Buffer.from(JSON.stringify(res.LastEvaluatedKey)).toString("base64")
      : null,
  };
}

// ── Run events ─────────────────────────────────────────────────────────────

// event: { seq, type, createdAt, ... }. seq keeps ordering stable when two events share a
// millisecond, which tool calls issued in parallel routinely do.
async function appendEvent(orgId, runId, event) {
  const item = {
    ...event,
    PK: runPk(orgId, runId),
    SK: eventSk(event.createdAt, event.seq),
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

// Oldest-first: a run's events are read as a narrative, not a feed.
async function listEvents(orgId, runId, { limit = 200 } = {}) {
  const res = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": runPk(orgId, runId), ":sk": "EVT#" },
      Limit: clampLimit(limit, 200, 1000),
      ScanIndexForward: true,
    })
  );
  return (res.Items || []).map(strip);
}

// Delete one run and its events (org purge cascade).
async function deleteRun(orgId, runId) {
  const res = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": runPk(orgId, runId) },
      ProjectionExpression: "PK, SK",
    })
  );
  const keys = res.Items || [];
  for (let i = 0; i < keys.length; i += 25) {
    await docClient.send(
      new BatchWriteCommand({
        RequestItems: {
          [TABLE]: keys
            .slice(i, i + 25)
            .map((k) => ({ DeleteRequest: { Key: { PK: k.PK, SK: k.SK } } })),
        },
      })
    );
  }
  return { deleted: keys.length };
}

module.exports = {
  TABLE,
  createRun,
  getRun,
  updateRun,
  listRuns,
  appendEvent,
  listEvents,
  deleteRun,
};
