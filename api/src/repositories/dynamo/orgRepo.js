// orgRepo (DynamoDB implementation) — data access for the org table (DYNAMODB_ORG_TABLE, falling back to IssueOrg) only.
// Orchestration — slug validation, permissions, active-org visibility and archive filters, memberships
// (the users table, owned by userRepo) and multi-table cascades — stays in orgService. This file is pure CRUD, queries and transactions.
//
// Table key scheme:
//   PK=ORG#<orgId>,    SK=METADATA       — org metadata
//   PK=ORGS,           SK=ORG#<orgId>    — org list collection (denormalized)
//   PK=SLUG#<slug>,    SK=INDEX          — slug reverse index (kind=active|redirect, plus expiresAt when redirecting)
//   PK=TEAM#<id>,      SK=METADATA       — team metadata
//   PK=TEAMS,          SK=TEAM#<id>      — team list collection
//   PK=PROJECT#<id>,   SK=METADATA       — project metadata
//   PK=PROJECTS,       SK=PROJECT#<id>   — project list collection
// create/update/delete write to both the metadata and the collection (dual-write).
//
// Interface contract: Dynamo-internal keys such as PK/SK are never exposed — they are stripped on return.
// Domain identifiers (orgId/teamId/projectId/slug) are kept.
const {
  PutCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  DeleteCommand,
  ScanCommand,
  BatchWriteCommand,
  TransactWriteCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ORG_TABLE || "IssueOrg";

// The tables org-scoped data is spread across. All of them key PK as `ORG#<orgId>...`.
// For a hard delete or backup each table is scanned by begins_with(PK, "ORG#<orgId>#") plus the exact "ORG#<orgId>" metadata key.
const ORG_SCOPED_TABLES = [
  process.env.DYNAMODB_ORG_TABLE || "IssueOrg",
  process.env.DYNAMODB_ISSUES_TABLE || "IssueItems",
  process.env.DYNAMODB_RELEASES_TABLE || "IssueReleases",
  process.env.DYNAMODB_CONFIG_TABLE || "IssueConfig",
  process.env.DYNAMODB_NOTIFICATIONS_TABLE || "IssueNotifications",
  process.env.DYNAMODB_ACTIVITY_TABLE || "IssueActivity",
  process.env.DYNAMODB_VIEWS_TABLE || "IssueViews",
  process.env.DYNAMODB_DOCUMENTS_TABLE || "IssueDocuments",
];
const NOTIFICATIONS_TABLE = process.env.DYNAMODB_NOTIFICATIONS_TABLE || "IssueNotifications";

const now = () => new Date().toISOString();

// Removes Dynamo-internal keys from the returned object, keeping the domain boundary intact.
function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

// Collection entry: copies the metadata fields verbatim and overwrites PK/SK with the collection keys.
function collectionItem(collectionPk, sk, item) {
  return { ...item, PK: collectionPk, SK: sk };
}

// ── Key helpers ──
const orgMetaKey = (orgId) => ({ PK: `ORG#${orgId}`, SK: "METADATA" });
const orgCollKey = (orgId) => ({ PK: "ORGS", SK: `ORG#${orgId}` });
const slugKey = (slug) => ({ PK: `SLUG#${slug}`, SK: "INDEX" });
const teamMetaKey = (id) => ({ PK: `TEAM#${id}`, SK: "METADATA" });
const teamCollKey = (id) => ({ PK: "TEAMS", SK: `TEAM#${id}` });
const projectMetaKey = (id) => ({ PK: `PROJECT#${id}`, SK: "METADATA" });
const projectCollKey = (id) => ({ PK: "PROJECTS", SK: `PROJECT#${id}` });

// Keys a client may not touch on update.
const IMMUTABLE = new Set(["PK", "SK", "id", "updatedAt"]);

// Partial patch SET, following the releaseRepo convention: automatic updatedAt and protected immutable keys. With autoUpdatedAt=false it is not set.
async function applyUpdate(key, patch, { autoUpdatedAt = true, returnValues = "ALL_NEW" } = {}) {
  const sets = [];
  const values = {};
  const names = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (IMMUTABLE.has(k)) continue;
    sets.push(`#${k} = :${k}`);
    values[`:${k}`] = v;
    names[`#${k}`] = k;
  }
  if (autoUpdatedAt) {
    sets.push("#updatedAt = :updatedAt");
    values[":updatedAt"] = now();
    names["#updatedAt"] = "updatedAt";
  }
  if (!sets.length) return null;
  const res = await docClient.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: key,
      UpdateExpression: `SET ${sets.join(", ")}`,
      ExpressionAttributeValues: values,
      ExpressionAttributeNames: names,
      ReturnValues: returnValues,
    })
  );
  return res.Attributes || null;
}

// ── Org ───────────────────────────────────────────────────────────────────────

// Creates the metadata, collection entry and slug index as three records in one transaction (atomicity plus the slug UNIQUE guard).
// On a slug collision (the SLUG# record already exists) the TransactionCanceledException is rethrown as-is.
async function createOrg({ orgId, slug, name, ownerUserId, planTier = "free", now: ts = now() }) {
  await docClient.send(
    new TransactWriteCommand({
      TransactItems: [
        {
          Put: {
            TableName: TABLE,
            Item: {
              PK: `ORG#${orgId}`,
              SK: "METADATA",
              id: orgId,
              slug,
              name,
              ownerUserId,
              planTier,
              createdAt: ts,
              updatedAt: ts,
            },
            ConditionExpression: "attribute_not_exists(PK)",
          },
        },
        {
          Put: {
            TableName: TABLE,
            Item: {
              PK: "ORGS",
              SK: `ORG#${orgId}`,
              id: orgId,
              slug,
              name,
              createdAt: ts,
            },
          },
        },
        {
          Put: {
            TableName: TABLE,
            Item: {
              PK: `SLUG#${slug}`,
              SK: "INDEX",
              kind: "active",
              orgId,
              slug,
              createdAt: ts,
            },
            ConditionExpression: "attribute_not_exists(PK)",
          },
        },
      ],
    })
  );
  return strip(await getOrg(orgId));
}

// A single org's metadata. Extras such as a presigned avatarUrl are added by the service.
async function getOrg(orgId) {
  const { Item } = await docClient.send(
    new GetCommand({ TableName: TABLE, Key: orgMetaKey(orgId) })
  );
  return Item ? strip(Item) : null;
}

// The slug reverse-index record (kind, orgId, expiresAt and so on). Deciding whether a redirect has expired is service policy.
async function getOrgBySlug(slug) {
  const { Item } = await docClient.send(
    new GetCommand({ TableName: TABLE, Key: slugKey(slug) })
  );
  return Item ? strip(Item) : null;
}

// A single query over the ORGS collection; listing, tombstone and archived filters belong to the service.
async function listOrgs() {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :p AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":p": "ORGS", ":sk": "ORG#" },
    })
  );
  return (Items || []).map(strip);
}

// Partial update of the org metadata (updatedAt automatic). Returns the updated, stripped metadata.
async function updateOrgMeta(orgId, patch) {
  const attrs = await applyUpdate(orgMetaKey(orgId), patch);
  return attrs ? strip(attrs) : null;
}

// Partial update of the ORGS collection entry; updatedAt is not set, as the collection does not need it.
async function updateOrgCollection(orgId, patch) {
  await applyUpdate(orgCollKey(orgId), patch, { autoUpdatedAt: false, returnValues: "NONE" });
}

// Slug change: turning the old slug into a redirect, creating the new slug index and updating the metadata and collection all happen in one transaction.
// If the new slug was taken first, the TransactionCanceledException is rethrown as-is.
async function changeSlug({ orgId, oldSlug, newSlug, now: ts = now(), expiresAt }) {
  await docClient.send(
    new TransactWriteCommand({
      TransactItems: [
        {
          Update: {
            TableName: TABLE,
            Key: slugKey(oldSlug),
            UpdateExpression: "SET #kind = :r, expiresAt = :e",
            ExpressionAttributeNames: { "#kind": "kind" },
            ExpressionAttributeValues: { ":r": "redirect", ":e": expiresAt },
          },
        },
        {
          Put: {
            TableName: TABLE,
            Item: {
              PK: `SLUG#${newSlug}`,
              SK: "INDEX",
              kind: "active",
              orgId,
              slug: newSlug,
              createdAt: ts,
            },
            ConditionExpression: "attribute_not_exists(PK)",
          },
        },
        {
          Update: {
            TableName: TABLE,
            Key: orgMetaKey(orgId),
            UpdateExpression: "SET slug = :s, updatedAt = :u",
            ExpressionAttributeValues: { ":s": newSlug, ":u": ts },
          },
        },
        {
          Update: {
            TableName: TABLE,
            Key: orgCollKey(orgId),
            UpdateExpression: "SET slug = :s",
            ExpressionAttributeValues: { ":s": newSlug },
          },
        },
      ],
    })
  );
}

// Gives back every slug the org holds (the active one and its redirects) while the records stay, for
// a deleted org. As in postgres the org takes a placeholder no slug can equal ("~" is not a slug
// character) and the old one is kept in releasedSlug. Safe to repeat.
async function releaseSlugs(orgId) {
  const org = await getOrg(orgId);
  if (!org) return;
  await batchDelete(await slugIndexKeys(orgId));
  if (String(org.slug).startsWith("~")) return;
  await applyUpdate(orgMetaKey(orgId), { slug: `~${orgId}`, releasedSlug: org.slug });
  await applyUpdate(orgCollKey(orgId), { slug: `~${orgId}` }, { autoUpdatedAt: false, returnValues: "NONE" });
}

// Removes the org metadata, collection entry and slug indexes (active and redirect) from the org table. The multi-table cascade belongs to the service.
async function deleteOrgRecord(orgId) {
  await batchDelete([orgMetaKey(orgId), orgCollKey(orgId), ...(await slugIndexKeys(orgId))]);
}

// Slug indexes (active and redirect), identified by the orgId attribute.
async function slugIndexKeys(orgId) {
  const keys = [];
  let slugStart;
  do {
    const res = await docClient.send(
      new ScanCommand({
        TableName: TABLE,
        FilterExpression: "begins_with(PK, :s) AND SK = :idx AND orgId = :oid",
        ExpressionAttributeValues: { ":s": "SLUG#", ":idx": "INDEX", ":oid": orgId },
        ExclusiveStartKey: slugStart,
      })
    );
    for (const it of res.Items || []) keys.push({ PK: it.PK, SK: it.SK });
    slugStart = res.LastEvaluatedKey;
  } while (slugStart);
  return keys;
}

// BatchWrite delete in groups of 25 against an arbitrary table, using only the {PK,SK} keys.
async function batchDeleteTable(tableName, keys) {
  for (let i = 0; i < keys.length; i += 25) {
    const chunk = keys.slice(i, i + 25);
    if (!chunk.length) continue;
    await docClient.send(
      new BatchWriteCommand({
        RequestItems: {
          [tableName]: chunk.map((k) => ({ DeleteRequest: { Key: { PK: k.PK, SK: k.SK } } })),
        },
      })
    );
  }
}

// BatchWrite delete in groups of 25 against the org table, using only the {PK,SK} keys.
async function batchDelete(keys) {
  await batchDeleteTable(TABLE, keys);
}

// Scans one table for every item matching begins_with(PK, prefix), paginating to the end.
async function scanByPkPrefix(tableName, prefix) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const res = await docClient.send(
      new ScanCommand({
        TableName: tableName,
        FilterExpression: "begins_with(PK, :p)",
        ExpressionAttributeValues: { ":p": prefix },
        ExclusiveStartKey,
      })
    );
    if (res.Items) items.push(...res.Items);
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

// Collects the org table's slug index entries (active and redirect) by their orgId attribute, as raw items.
async function scanSlugIndexItems(orgId) {
  const items = [];
  let slugStart;
  do {
    const res = await docClient.send(
      new ScanCommand({
        TableName: TABLE,
        FilterExpression: "begins_with(PK, :s) AND SK = :idx AND orgId = :oid",
        ExpressionAttributeValues: { ":s": "SLUG#", ":idx": "INDEX", ":oid": orgId },
        ExclusiveStartKey: slugStart,
      })
    );
    if (res.Items) items.push(...res.Items);
    slugStart = res.LastEvaluatedKey;
  } while (slugStart);
  return items;
}

// ── Org-scoped bulk operations (backup, count, destroy) ────────────────────
// Encapsulates the multi-table cascade per backend: dynamo uses an `ORG#<orgId>#` prefix Scan plus batchDelete,
// postgres relies on FK ON DELETE CASCADE (with explicit DELETEs where needed). Both backends honour the same contract.

// For backups: collects every ORG_SCOPED_TABLES entry, the org table's collection and slug indexes, and the V1
// teams/projects the prefix misses, into a table-name → items map (raw, PK/SK included, for backup fidelity).
async function snapshotOrgScoped(orgId) {
  const exactPk = `ORG#${orgId}`;
  const dataPrefix = `ORG#${orgId}#`;
  const byTable = {};
  for (const tableName of ORG_SCOPED_TABLES) {
    const seen = new Map();
    for (const it of await scanByPkPrefix(tableName, dataPrefix)) seen.set(`${it.PK} ${it.SK}`, it);
    // begins_with(exactPk) would also match other orgIds sharing the prefix, so only an exact match or a proper sub-prefix is accepted.
    for (const it of await scanByPkPrefix(tableName, exactPk)) {
      if (it.PK === exactPk || it.PK.startsWith(dataPrefix)) seen.set(`${it.PK} ${it.SK}`, it);
    }
    byTable[tableName] = [...seen.values()];
  }
  // Collection entry (ORGS / ORG#<orgId>)
  const { Item } = await docClient.send(new GetCommand({ TableName: TABLE, Key: orgCollKey(orgId) }));
  if (Item) byTable[TABLE].push(Item);
  // Slug indexes (active and redirect)
  for (const it of await scanSlugIndexItems(orgId)) byTable[TABLE].push(it);
  // V1 teams/projects, identified by the orgId attribute since the `ORG#<orgId>#` prefix misses them — metadata plus collection keys.
  const [teams, projects] = await Promise.all([getTeamsByOrgId(orgId), getProjectsByOrgId(orgId)]);
  for (const tm of teams) {
    byTable[TABLE].push({ PK: `TEAM#${tm.id}`, SK: "METADATA", ...tm });
    byTable[TABLE].push({ PK: "TEAMS", SK: `TEAM#${tm.id}` });
  }
  for (const pj of projects) {
    byTable[TABLE].push({ PK: `PROJECT#${pj.id}`, SK: "METADATA", ...pj });
    byTable[TABLE].push({ PK: "PROJECTS", SK: `PROJECT#${pj.id}` });
  }
  return byTable;
}

// Count: the org's notifications (the ORG#<orgId>#NOTIFY# prefix), via Scan with Select=COUNT.
async function countOrgScoped(orgId) {
  let notifications = 0;
  let ExclusiveStartKey;
  do {
    const r = await docClient.send(
      new ScanCommand({
        TableName: NOTIFICATIONS_TABLE,
        FilterExpression: "begins_with(PK, :p)",
        ExpressionAttributeValues: { ":p": `ORG#${orgId}#NOTIFY#` },
        Select: "COUNT",
        ExclusiveStartKey,
      })
    );
    notifications += r.Count || 0;
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return { notifications };
}

// Destroy: batchDeletes the `ORG#<orgId>#` and `ORG#<orgId>` items across ORG_SCOPED_TABLES plus the V1 team/project keys.
// The org metadata, collection entry and slug indexes are deleteOrgRecord's job, called separately by the service. Returns a per-table map of delete counts.
async function purgeOrgScoped(orgId) {
  const exactPk = `ORG#${orgId}`;
  const dataPrefix = `ORG#${orgId}#`;
  const deleted = {};
  for (const tableName of ORG_SCOPED_TABLES) {
    const seen = new Map();
    for (const it of await scanByPkPrefix(tableName, dataPrefix)) {
      seen.set(`${it.PK} ${it.SK}`, { PK: it.PK, SK: it.SK });
    }
    for (const it of await scanByPkPrefix(tableName, exactPk)) {
      if (it.PK === exactPk || it.PK.startsWith(dataPrefix)) {
        seen.set(`${it.PK} ${it.SK}`, { PK: it.PK, SK: it.SK });
      }
    }
    const keys = [...seen.values()];
    await batchDeleteTable(tableName, keys);
    deleted[tableName] = keys.length;
  }
  // V1 team/project metadata plus collection keys.
  const [teams, projects] = await Promise.all([getTeamsByOrgId(orgId), getProjectsByOrgId(orgId)]);
  const orgKeys = [];
  for (const tm of teams) {
    orgKeys.push({ PK: `TEAM#${tm.id}`, SK: "METADATA" }, { PK: "TEAMS", SK: `TEAM#${tm.id}` });
  }
  for (const pj of projects) {
    orgKeys.push({ PK: `PROJECT#${pj.id}`, SK: "METADATA" }, { PK: "PROJECTS", SK: `PROJECT#${pj.id}` });
  }
  await batchDeleteTable(TABLE, orgKeys);
  deleted[TABLE] = (deleted[TABLE] || 0) + orgKeys.length;
  return deleted;
}

// ── Teams ───────────────────────────────────────────────────────────────────────

// team: the domain object, id included. Dual-writes metadata and collection, and returns the stripped object.
async function createTeam(team) {
  const item = { ...team, PK: `TEAM#${team.id}`, SK: "METADATA" };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  await docClient.send(
    new PutCommand({ TableName: TABLE, Item: collectionItem("TEAMS", `TEAM#${team.id}`, item) })
  );
  return strip(item);
}

async function getTeam(id) {
  if (!id) return null;
  const { Item } = await docClient.send(
    new GetCommand({ TableName: TABLE, Key: teamMetaKey(id) })
  );
  return Item ? strip(Item) : null;
}

// A single query over the collection. With orgId, that org's teams plus global ones (those without an orgId); without it, everything.
async function getTeams(orgId) {
  const all = await queryCollection("TEAMS", "TEAM#");
  // With an orgId context, only that org's teams. Legacy global teams without an orgId are not exposed to every
  // org — a backfill must assign them an orgId before they appear in one.
  return all.filter((t) => !orgId || t.orgId === orgId);
}

// Teams belonging directly to this org, excluding global ones. Used by the org-delete cascade.
async function getTeamsByOrgId(orgId) {
  const all = await queryCollection("TEAMS", "TEAM#");
  return all.filter((t) => t.orgId === orgId);
}

async function updateTeam(id, patch) {
  const attrs = await applyUpdate(teamMetaKey(id), patch);
  if (attrs) {
    await docClient.send(
      new PutCommand({ TableName: TABLE, Item: collectionItem("TEAMS", `TEAM#${id}`, attrs) })
    );
  }
  return attrs ? strip(attrs) : null;
}

async function deleteTeam(id) {
  await docClient.send(new DeleteCommand({ TableName: TABLE, Key: teamMetaKey(id) }));
  await docClient.send(new DeleteCommand({ TableName: TABLE, Key: teamCollKey(id) }));
}

// ── Projects ───────────────────────────────────────────────────────────────────

// project: the domain object including id and orgIds, whose derivation belongs to the service's resolveProjectOrgIds. Dual-writes metadata and collection.
async function createProject(project) {
  const item = { ...project, PK: `PROJECT#${project.id}`, SK: "METADATA" };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  await docClient.send(
    new PutCommand({ TableName: TABLE, Item: collectionItem("PROJECTS", `PROJECT#${project.id}`, item) })
  );
  return strip(item);
}

async function getProject(id) {
  if (!id) return null;
  const { Item } = await docClient.send(
    new GetCommand({ TableName: TABLE, Key: projectMetaKey(id) })
  );
  return Item ? strip(Item) : null;
}

// A single query over the collection. With orgId, an org-visibility filter applies (member plus legacy/global). Archive and permission filters belong to the service.
async function getProjects(orgId) {
  const all = await queryCollection("PROJECTS", "PROJECT#");
  if (!orgId) return all;
  return all.filter((p) => !Array.isArray(p.orgIds) || p.orgIds.length === 0 || p.orgIds.includes(orgId));
}

// Projects carrying this orgId in orgIds directly, excluding legacy ones. Used by the org-delete cascade.
async function getProjectsByOrgId(orgId) {
  const all = await queryCollection("PROJECTS", "PROJECT#");
  return all.filter((p) => Array.isArray(p.orgIds) && p.orgIds.includes(orgId));
}

async function updateProject(id, patch) {
  const attrs = await applyUpdate(projectMetaKey(id), patch);
  if (attrs) {
    await docClient.send(
      new PutCommand({ TableName: TABLE, Item: collectionItem("PROJECTS", `PROJECT#${id}`, attrs) })
    );
  }
  return attrs ? strip(attrs) : null;
}

async function deleteProject(id) {
  await docClient.send(new DeleteCommand({ TableName: TABLE, Key: projectMetaKey(id) }));
  await docClient.send(new DeleteCommand({ TableName: TABLE, Key: projectCollKey(id) }));
}

// ── Shared collection queries ──
async function queryCollection(pk, skPrefix) {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": pk, ":sk": skPrefix },
    })
  );
  return (Items || []).map(strip);
}

module.exports = {
  // Org
  createOrg,
  getOrg,
  getOrgBySlug,
  listOrgs,
  updateOrgMeta,
  updateOrgCollection,
  changeSlug,
  releaseSlugs,
  deleteOrgRecord,
  // org-scoped bulk operations (cascade / backup / count)
  snapshotOrgScoped,
  countOrgScoped,
  purgeOrgScoped,
  // Teams
  createTeam,
  getTeam,
  getTeams,
  getTeamsByOrgId,
  updateTeam,
  deleteTeam,
  // Projects
  createProject,
  getProject,
  getProjects,
  getProjectsByOrgId,
  updateProject,
  deleteProject,
};
