// Phase 4 — DynamoDB → PostgreSQL data migration (ETL).
//
// Moves existing dynamo production data into the normalized postgres schema (Phases 2–3).
// Scan (dynamo, paginated per table) → transform (domain mapping) → upsert (postgres, knex
// onConflict merge).
//
// Properties:
//   - Idempotent (safe to re-run): every write is an onConflict merge or a COALESCE unique upsert.
//   - --dry-run: classifies, counts and runs the FK guards without writing.
//   - FK-safe order: orgs → users → slug_redirects → teams → projects →
//                    api_tokens/user_invites → issues → assignees/links/suggestions/mentions →
//                    releases → (backfill issues.parent_id/release_id) → webhooks → triggers →
//                    trigger_deliveries → config_* → notifications → activity → saved_views →
//                    audit → oauth_device_codes → rate/meter (optional).
//   - Key derivation: legacy non-org keys (PK=PROJECT#<id>) get their org_id from the
//                     projectId→orgId map built while migrating projects. Rows whose org cannot
//                     be derived are skipped with a warning.
//   - The transform mapping matches the splitDomain/rowToDomain contract in
//     src/repositories/postgres/*Repo.js one to one.
//
// Usage:
//   node scripts/migrate-dynamo-to-postgres.js --dry-run        # classify and count only
//   node scripts/migrate-dynamo-to-postgres.js                  # perform the migration
//   node scripts/migrate-dynamo-to-postgres.js --include-ephemeral  # also migrate RL#/METER# counters
//
// Env (source dynamo): DYNAMODB_ENDPOINT, AWS_REGION, DYNAMODB_TABLE_NAME (users, required) plus
//   DYNAMODB_ORG_TABLE / DYNAMODB_VIEWS_TABLE / DYNAMODB_ISSUES_TABLE /
//   DYNAMODB_RELEASES_TABLE / DYNAMODB_CONFIG_TABLE / DYNAMODB_NOTIFICATIONS_TABLE /
//   DYNAMODB_ACTIVITY_TABLE (legacy fallback names are used when unset).
// Env (target postgres): DATABASE_URL, or PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE.

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, ScanCommand } = require("@aws-sdk/lib-dynamodb");
const knexLib = require("knex");

// ── CLI ────────────────────────────────────────────────────────────────────────
const DRY_RUN = process.argv.includes("--dry-run");
const INCLUDE_EPHEMERAL = process.argv.includes("--include-ephemeral");

// ── Source (dynamo) table names ────────────────────────────────────────────────
const USERS_TABLE = process.env.DYNAMODB_TABLE_NAME;
const ORG_TABLE = process.env.DYNAMODB_ORG_TABLE || "IssueOrg";
const VIEWS_TABLE = process.env.DYNAMODB_VIEWS_TABLE || "IssueViews";
const ISSUES_TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";
const RELEASES_TABLE = process.env.DYNAMODB_RELEASES_TABLE || "IssueReleases";
const CONFIG_TABLE = process.env.DYNAMODB_CONFIG_TABLE || "IssueConfig";
const NOTIFICATIONS_TABLE = process.env.DYNAMODB_NOTIFICATIONS_TABLE || "IssueNotifications";
const ACTIVITY_TABLE = process.env.DYNAMODB_ACTIVITY_TABLE || "IssueActivity";

if (!USERS_TABLE) {
  console.error("FATAL: DYNAMODB_TABLE_NAME(users 테이블)은 필수입니다.");
  process.exit(1);
}

// ── Clients ───────────────────────────────────────────────────────────────────
const ddbClient = new DynamoDBClient({
  region: process.env.AWS_REGION || "us-east-1",
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
  ...(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
    ? {
        credentials: {
          accessKeyId: process.env.AWS_ACCESS_KEY_ID,
          secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
        },
      }
    : {}),
});
const doc = DynamoDBDocumentClient.from(ddbClient);

function buildPgConfig() {
  if (process.env.DATABASE_URL) {
    return { client: "pg", connection: process.env.DATABASE_URL };
  }
  return {
    client: "pg",
    connection: {
      host: process.env.PGHOST || "localhost",
      port: Number(process.env.PGPORT || 5432),
      user: process.env.PGUSER || "issuetracker",
      password: process.env.PGPASSWORD || "issuetracker",
      database: process.env.PGDATABASE || "issuetracker",
    },
  };
}
const knex = knexLib(buildPgConfig());

// ── Utilities ────────────────────────────────────────────────────────────────
async function scanAll(table) {
  const items = [];
  let lastKey;
  do {
    const r = await doc.send(
      new ScanCommand({ TableName: table, ExclusiveStartKey: lastKey })
    );
    if (r.Items) items.push(...r.Items);
    lastKey = r.LastEvaluatedKey;
  } while (lastKey);
  return items;
}

const J = (v) => JSON.stringify(v == null ? {} : v);
const omit = (obj, keys) => {
  const out = {};
  const drop = new Set(keys);
  for (const [k, v] of Object.entries(obj || {})) if (!drop.has(k)) out[k] = v;
  return out;
};
const nullIfEmpty = (v) => (v === "" || v === undefined ? null : v);
const tsFromSec = (sec) => (sec == null ? null : new Date(Number(sec) * 1000).toISOString());
const normExpiry = (v) => (v == null || v === "never" ? null : v); // token expiresAt 'never' → null

// Stats per postgres table: { scanned (source rows routed here), migrated, skipped }.
const stats = {};
function bump(table, field, n = 1) {
  if (!stats[table]) stats[table] = { scanned: 0, migrated: 0, skipped: 0 };
  stats[table][field] += n;
}
const warnings = [];
function warn(msg) {
  warnings.push(msg);
}

// ── Idempotent upsert helper ───────────────────────────────────────────────────
// conflict: a string (single PK) or an array (composite PK). merge() updates every column,
// giving put semantics.
async function upsert(table, row, conflict) {
  if (DRY_RUN) return;
  await knex(table).insert(row).onConflict(conflict).merge();
}

async function main() {
  console.log(`\n=== DynamoDB → PostgreSQL 마이그레이션 ${DRY_RUN ? "(DRY-RUN)" : ""} ===`);
  console.log(`소스: endpoint=${process.env.DYNAMODB_ENDPOINT || "(aws)"} users=${USERS_TABLE}`);
  console.log(`타깃: ${process.env.DATABASE_URL ? "DATABASE_URL" : (process.env.PGHOST || "localhost")}\n`);

  // ── 0) Scan every table ───────────────────────────────────────────────────────
  console.log("[scan] dynamo 테이블 스캔...");
  const [orgItems, userItems, issueItems, releaseItems, configItems, notifItems, activityItems, viewItems] =
    await Promise.all([
      scanAll(ORG_TABLE),
      scanAll(USERS_TABLE),
      scanAll(ISSUES_TABLE),
      scanAll(RELEASES_TABLE),
      scanAll(CONFIG_TABLE),
      scanAll(NOTIFICATIONS_TABLE),
      scanAll(ACTIVITY_TABLE),
      scanAll(VIEWS_TABLE),
    ]);
  console.log(
    `[scan] org=${orgItems.length} users=${userItems.length} issues=${issueItems.length} ` +
      `releases=${releaseItems.length} config=${configItems.length} notif=${notifItems.length} ` +
      `activity=${activityItems.length} views=${viewItems.length}`
  );

  // Existence sets, used by the FK guards.
  const orgIds = new Set();
  const userIds = new Set();
  const projectIds = new Set();
  const projectOrgMap = new Map(); // projectId → orgId (or null)
  const teamOrgMap = new Map(); // teamId → orgId (or null)
  const issueIds = new Set();
  const triggerIds = new Set();

  // ── 1) orgs (org metadata) ──────────────────────────────────────────────────
  const teamMetas = [];
  const projectMetas = [];
  const slugRedirects = [];
  for (const it of orgItems) {
    const { PK = "", SK = "" } = it;
    if (PK.startsWith("ORG#") && SK === "METADATA") {
      bump("orgs", "scanned");
      const id = it.id || PK.slice("ORG#".length);
      const data = omit(it, ["PK", "SK", "id", "slug", "name", "ownerUserId", "planTier", "createdAt", "updatedAt"]);
      orgIds.add(id);
      await upsert(
        "orgs",
        {
          id,
          slug: it.slug,
          name: it.name,
          owner_user_id: it.ownerUserId ?? null,
          plan_tier: it.planTier || "free",
          data: J(data),
          created_at: it.createdAt || null,
          updated_at: it.updatedAt || null,
        },
        "id"
      );
      bump("orgs", "migrated");
    } else if (PK === "ORGS" && SK.startsWith("ORG#")) {
      // Collection key (a denormalized duplicate) — the metadata row is canonical. Ignore.
    } else if (PK.startsWith("SLUG#") && SK === "INDEX") {
      if (it.kind === "redirect") slugRedirects.push(it);
      // kind=active is already expressed by orgs.slug → ignore.
    } else if (PK.startsWith("TEAM#") && SK === "METADATA") {
      teamMetas.push(it);
    } else if (PK === "TEAMS" && SK.startsWith("TEAM#")) {
      // Collection duplicate — ignore.
    } else if (PK.startsWith("PROJECT#") && SK === "METADATA") {
      projectMetas.push(it);
    } else if (PK === "PROJECTS" && SK.startsWith("PROJECT#")) {
      // Collection duplicate — ignore.
    }
  }

  // ── 2) users (+ TOKEN/INVITE/RL/METER/DEVICE/IDEMP) ───────────────────────────
  const tokenRows = [];
  const inviteRows = [];
  const deviceRows = [];
  const counterRows = []; // {table,row}
  for (const it of userItems) {
    const uid = String(it.UserID || "");
    if (uid === "__healthcheck__") continue;
    if (uid.startsWith("IDEMP#")) continue; // 24h ephemeral — skip
    if (uid.startsWith("TOKEN#")) {
      tokenRows.push(it);
      continue;
    }
    if (uid.startsWith("INVITE#")) {
      inviteRows.push(it);
      continue;
    }
    if (uid.startsWith("DEVICE#")) {
      deviceRows.push(it);
      continue;
    }
    if (uid.startsWith("RL#")) {
      counterRows.push({
        table: "rate_counters",
        row: {
          key: uid,
          user_id: uid.split("#")[1] || null,
          count: Number(it.count || 0),
          expires_at: tsFromSec(it.ttl),
        },
      });
      continue;
    }
    if (uid.startsWith("METER#")) {
      counterRows.push({
        table: "meter_counters",
        row: {
          key: uid,
          user_id: it.userId || uid.split("#")[1] || null,
          count: Number(it.count || 0),
          last_at: it.lastAt || null,
          expires_at: tsFromSec(it.ttl),
        },
      });
      continue;
    }
    // Regular, social and agent users.
    bump("users", "scanned");
    const data = omit(it, [
      "UserID", "email", "name", "passwordHash", "tokenVersion", "platformRole",
      "userRole", "actorType", "withdrawn", "withdrawnAt", "lastActiveOrgId",
      "memberships", "createdAt", "updatedAt",
      // Helper attributes for the search GSI — postgres uses pg_trgm, so they need not be kept.
      "gsiNameBucket", "searchName", "searchEmailLocal",
    ]);
    userIds.add(uid);
    await upsert(
      "users",
      {
        id: uid,
        email: it.email ?? null,
        name: it.name ?? null,
        password_hash: it.passwordHash ?? null,
        token_version: it.tokenVersion ?? 0,
        platform_role: it.platformRole ?? null,
        user_role: it.userRole ?? null,
        actor_type: it.actorType ?? null,
        withdrawn: it.withdrawn ?? false,
        withdrawn_at: it.withdrawnAt ?? null,
        last_active_org_id: it.lastActiveOrgId ?? null,
        memberships: J(Array.isArray(it.memberships) ? it.memberships : []),
        data: J(data),
        created_at: it.createdAt || null,
        updated_at: it.updatedAt || null,
      },
      "id"
    );
    bump("users", "migrated");
  }

  // ── 3) org_slug_redirects ─────────────────────────────────────────────────────
  for (const it of slugRedirects) {
    bump("org_slug_redirects", "scanned");
    if (!orgIds.has(it.orgId)) {
      bump("org_slug_redirects", "skipped");
      warn(`slug_redirect ${it.slug}: orgId=${it.orgId} 미존재 → skip`);
      continue;
    }
    await upsert(
      "org_slug_redirects",
      { slug: it.slug, org_id: it.orgId, expires_at: it.expiresAt ?? null, created_at: it.createdAt || null },
      "slug"
    );
    bump("org_slug_redirects", "migrated");
  }

  // ── 4) teams ──────────────────────────────────────────────────────────────────
  for (const it of teamMetas) {
    bump("teams", "scanned");
    const id = it.id || it.PK.slice("TEAM#".length);
    const orgId = it.orgId || null; // "" / 없음 → 전역(NULL)
    teamOrgMap.set(id, orgId || null);
    if (orgId && !orgIds.has(orgId)) {
      bump("teams", "skipped");
      warn(`team ${id}: orgId=${orgId} 미존재 → skip`);
      continue;
    }
    const data = omit(it, ["PK", "SK", "id", "orgId", "name", "createdAt", "updatedAt"]);
    await upsert(
      "teams",
      { id, org_id: orgId || null, name: it.name ?? null, data: J(data), created_at: it.createdAt || null, updated_at: it.updatedAt || null },
      "id"
    );
    bump("teams", "migrated");
  }

  // ── 5) projects (builds the projectId→orgId map) ──────────────────────────────
  for (const it of projectMetas) {
    bump("projects", "scanned");
    const id = it.id || it.PK.slice("PROJECT#".length);
    const orgIdsArr = Array.isArray(it.orgIds) ? it.orgIds : [];
    // org_id = orgIds[0] || the org of the team referenced by teamId || null (legacy/global).
    let orgId = orgIdsArr[0] || (it.teamId ? teamOrgMap.get(it.teamId) : null) || null;
    if (orgId && !orgIds.has(orgId)) orgId = null; // demote a missing org to global (FK-safe)
    projectOrgMap.set(id, orgId);
    projectIds.add(id);
    const data = omit(it, ["PK", "SK", "id", "orgIds", "teamId", "prefix", "createdAt", "updatedAt"]);
    data.orgIds = orgIdsArr; // keep the full array, matching rowToProject
    await upsert(
      "projects",
      {
        id,
        org_id: orgId,
        team_id: it.teamId || null,
        prefix: it.prefix ?? null,
        issue_seq: Number(it.issueSeq || 0),
        data: J(data),
        created_at: it.createdAt || null,
        updated_at: it.updatedAt || null,
      },
      "id"
    );
    bump("projects", "migrated");
  }

  // ── 6) api_tokens / user_invites ─────────────────────────────────────────────
  for (const it of tokenRows) {
    bump("api_tokens", "scanned");
    const tokenId = it.tokenId || String(it.UserID).slice("TOKEN#".length);
    const userId = it.userId;
    if (!userId || !userIds.has(userId)) {
      bump("api_tokens", "skipped");
      warn(`api_token ${tokenId}: userId=${userId} 미존재 → skip`);
      continue;
    }
    const data = omit(it, ["UserID", "tokenId", "userId", "hash", "name", "createdAt", "expiresAt", "lastUsedAt", "ttl"]);
    await upsert(
      "api_tokens",
      {
        id: tokenId,
        user_id: userId,
        token_sha256: it.hash,
        name: it.name ?? null,
        expires_at: normExpiry(it.expiresAt),
        last_used_at: it.lastUsedAt || null,
        data: J(data),
        created_at: it.createdAt || null,
      },
      "id"
    );
    bump("api_tokens", "migrated");
  }
  for (const it of inviteRows) {
    bump("user_invites", "scanned");
    const inviteId = it.inviteId || String(it.UserID).slice("INVITE#".length);
    let orgId = it.orgId || null;
    if (orgId && !orgIds.has(orgId)) orgId = null; // FK nullable
    const data = omit(it, ["UserID", "inviteId", "hash", "orgId", "used", "usedAt", "createdAt", "expiresAt", "ttl"]);
    await upsert(
      "user_invites",
      {
        id: inviteId,
        token_sha256: it.hash,
        org_id: orgId,
        used: it.used ?? false,
        used_at: it.usedAt || null,
        expires_at: it.expiresAt || tsFromSec(it.ttl),
        data: J(data),
        created_at: it.createdAt || null,
      },
      "id"
    );
    bump("user_invites", "migrated");
  }

  // ── ISSUES table routing (issues, assignees, links, suggestions, webhooks, mentions,
  //    triggers, delivery logs) ──────────────────────────────────────────────────
  const issueBodies = [];
  const assignRefs = [];
  const linkRows = [];
  const suggestionRows = [];
  const webhookRows = [];
  const mentionRows = [];
  const triggerRows = [];
  const deliveryRows = [];
  const isIssueBodySK = (sk) => /^ISSUE#[^#]+$/.test(sk);

  // Derive orgId/projectId from the PK (ORG#<org>#PROJECT#<proj>, or legacy PROJECT#<proj>).
  function deriveOrgProject(it) {
    const PK = String(it.PK || "");
    let orgId = it.orgId || null;
    let projectId = it.projectId || null;
    const m = PK.match(/^ORG#(.+?)#PROJECT#(.+)$/);
    if (m) {
      orgId = orgId || m[1];
      projectId = projectId || m[2];
    } else {
      const lm = PK.match(/^PROJECT#(.+)$/);
      if (lm) projectId = projectId || lm[1];
    }
    if (!orgId && projectId) orgId = projectOrgMap.get(projectId) || null;
    return { orgId, projectId };
  }

  for (const it of issueItems) {
    const PK = String(it.PK || "");
    const SK = String(it.SK || "");
    if (PK.includes("#GLOBAL#TRIGGER") && SK.startsWith("TRIGGER#")) {
      triggerRows.push(it);
    } else if (/#TRIGGER#/.test(PK) && SK.startsWith("DELIVERY#")) {
      deliveryRows.push(it);
    } else if (PK.includes("#MSRC#") && SK.startsWith("TGT#")) {
      mentionRows.push(it);
    } else if (PK.includes("#MENTION#") && SK.startsWith("SRC#")) {
      mentionRows.push(it);
    } else if (isIssueBodySK(SK)) {
      issueBodies.push(it);
    } else if (SK.startsWith("ASSIGN#")) {
      assignRefs.push(it);
    } else if (SK.includes("#LINK#")) {
      linkRows.push(it);
    } else if (SK.includes("#SUGGESTION#")) {
      suggestionRows.push(it);
    } else if (SK.startsWith("WEBHOOK#")) {
      webhookRows.push(it);
    }
  }

  // ── 7) issues (parent_id/release_id are backfilled — their FK targets do not exist yet) ──
  const issueBackfill = []; // { id, org_id, parentId, releaseId }
  for (const it of issueBodies) {
    bump("issues", "scanned");
    const { orgId, projectId } = deriveOrgProject(it);
    const id = it.id;
    if (!orgId || !projectId || !id) {
      bump("issues", "skipped");
      warn(`issue ${id || "?"}: orgId/projectId 도출 실패(PK=${it.PK}) → skip`);
      continue;
    }
    issueIds.add(id);
    let assigneeId = nullIfEmpty(it.assigneeId);
    if (assigneeId && !userIds.has(assigneeId)) assigneeId = null; // matches the FK's SET NULL
    const data = omit(it, [
      "PK", "SK", "GSI1PK", "GSI1SK", "GSI2PK", "GSI2SK",
      "id", "orgId", "projectId", "code", "parentId", "title", "status", "type",
      "priority", "assigneeId", "releaseId", "startDate", "endDate", "subSeq",
      "tags", "customFields", "createdAt", "updatedAt",
    ]);
    await upsert(
      "issues",
      {
        id,
        org_id: orgId,
        project_id: projectId,
        code: it.code ?? null,
        parent_id: null, // backfilled later
        title: it.title ?? null,
        status: it.status ?? null,
        type: it.type ?? null,
        priority: it.priority ?? null,
        assignee_id: assigneeId,
        release_id: null, // backfilled later
        start_date: it.startDate ?? null,
        end_date: it.endDate ?? null,
        sub_seq: Number(it.subSeq || 0),
        tags: Array.isArray(it.tags) ? it.tags : [],
        custom: J(it.customFields || {}),
        data: J(data),
        created_at: it.createdAt || null,
        updated_at: it.updatedAt || null,
      },
      "id"
    );
    bump("issues", "migrated");
    issueBackfill.push({ id, org_id: orgId, parentId: nullIfEmpty(it.parentId), releaseId: nullIfEmpty(it.releaseId) });
  }

  // ── 8) issue_assignees / issue_links / suggestions / mentions ─────────────────
  for (const it of assignRefs) {
    bump("issue_assignees", "scanned");
    const { orgId, projectId } = deriveOrgProject(it);
    const issueId = it.issueId;
    const userId = it.assigneeId;
    if (!orgId || !issueIds.has(issueId) || !userIds.has(userId)) {
      bump("issue_assignees", "skipped");
      warn(`issue_assignee ${issueId}/${userId}: FK 대상 미존재 → skip`);
      continue;
    }
    await upsert(
      "issue_assignees",
      { issue_id: issueId, user_id: userId, org_id: orgId, project_id: projectId },
      ["issue_id", "user_id"]
    );
    bump("issue_assignees", "migrated");
  }

  for (const it of linkRows) {
    bump("issue_links", "scanned");
    const { orgId, projectId } = deriveOrgProject(it);
    const srcIssueId = it.issueId;
    if (!orgId || !it.id || !issueIds.has(srcIssueId)) {
      bump("issue_links", "skipped");
      warn(`issue_link ${it.id}: src 이슈/org 미존재 → skip`);
      continue;
    }
    let targetIssueId = nullIfEmpty(it.targetIssueId);
    if (targetIssueId && !issueIds.has(targetIssueId)) targetIssueId = null; // external or missing → SET NULL
    const data = omit(it, [
      "PK", "SK", "GSI1PK", "GSI1SK",
      "id", "orgId", "projectId", "issueId", "relation", "targetProjectId",
      "targetIssueId", "targetCode", "externalRef", "createdBy", "resolvedAt",
      "type", "createdAt", "updatedAt",
    ]);
    const externalRef =
      it.externalRef == null ? null : typeof it.externalRef === "string" ? it.externalRef : J(it.externalRef);
    await upsert(
      "issue_links",
      {
        id: it.id,
        org_id: orgId,
        project_id: projectId,
        src_issue_id: srcIssueId,
        relation: it.relation ?? null,
        target_project_id: it.targetProjectId ?? null,
        target_issue_id: targetIssueId,
        target_code: it.targetCode ?? null,
        external_ref: externalRef,
        created_by: it.createdBy ?? null,
        resolved_at: it.resolvedAt || null,
        data: J(data),
        created_at: it.createdAt || null,
        updated_at: it.updatedAt || null,
      },
      ["src_issue_id", "id"]
    );
    bump("issue_links", "migrated");
  }

  for (const it of suggestionRows) {
    bump("suggestions", "scanned");
    const { orgId, projectId } = deriveOrgProject(it);
    if (!orgId || !it.id || !issueIds.has(it.issueId)) {
      bump("suggestions", "skipped");
      warn(`suggestion ${it.id}: 이슈/org 미존재 → skip`);
      continue;
    }
    const data = omit(it, ["PK", "SK", "id", "orgId", "projectId", "issueId", "status", "createdBy", "createdAt", "updatedAt"]);
    await upsert(
      "suggestions",
      {
        id: it.id,
        org_id: orgId,
        project_id: projectId,
        issue_id: it.issueId,
        status: it.status ?? null,
        created_by: it.createdBy ?? null,
        data: J(data),
        created_at: it.createdAt || null,
        updated_at: it.updatedAt || null,
      },
      "id"
    );
    bump("suggestions", "migrated");
  }

  // mentions: the forward and reverse rows collapse into one (the composite-key onConflict merge
  // deduplicates them). Unique counts are tracked separately.
  const mentionSeen = new Set();
  for (const it of mentionRows) {
    bump("mentions", "scanned");
    const orgId = it.orgId || (String(it.PK).match(/^ORG#(.+?)#(?:MSRC|MENTION)#/) || [])[1] || null;
    const srcProjectId = it.sourceProjectId;
    const srcIssueId = it.sourceIssueId;
    const targetCode = it.targetCode;
    const scope = it.scope;
    if (!orgId || !srcProjectId || !srcIssueId || !targetCode || !scope) {
      bump("mentions", "skipped");
      warn(`mention: 필드 누락(PK=${it.PK}) → skip`);
      continue;
    }
    if (!issueIds.has(srcIssueId)) {
      bump("mentions", "skipped");
      warn(`mention ${srcIssueId}→${targetCode}: src 이슈 미존재 → skip`);
      continue;
    }
    const dedupKey = [orgId, srcProjectId, srcIssueId, targetCode, scope].join(" ");
    const isDup = mentionSeen.has(dedupKey);
    mentionSeen.add(dedupKey);
    await upsert(
      "mentions",
      {
        org_id: orgId,
        src_project_id: srcProjectId,
        src_issue_id: srcIssueId,
        src_code: it.sourceCode ?? null,
        target_code: targetCode,
        scope,
        created_at: it.createdAt || null,
      },
      ["org_id", "src_project_id", "src_issue_id", "target_code", "scope"]
    );
    // migrated counts unique rows; forward/reverse duplicates land in skipped so the dedup is visible.
    if (isDup) bump("mentions", "skipped");
    else bump("mentions", "migrated");
  }

  // ── 9) releases ───────────────────────────────────────────────────────────────
  for (const it of releaseItems) {
    bump("releases", "scanned");
    const { orgId, projectId } = deriveOrgProject(it);
    if (!orgId || !it.id || !projectIds.has(projectId)) {
      bump("releases", "skipped");
      warn(`release ${it.id}: project/org 미존재(PK=${it.PK}) → skip`);
      continue;
    }
    const data = omit(it, ["PK", "SK", "id", "orgId", "projectId", "name", "status", "createdAt", "updatedAt"]);
    await upsert(
      "releases",
      {
        id: it.id,
        org_id: orgId,
        project_id: projectId,
        name: it.name ?? null,
        status: it.status ?? null,
        data: J(data),
        created_at: it.createdAt || null,
        updated_at: it.updatedAt || null,
      },
      "id"
    );
    bump("releases", "migrated");
  }

  // ── 10) Backfill issues.parent_id / release_id (once every target row is loaded) ──
  if (!DRY_RUN) {
    for (const b of issueBackfill) {
      const patch = {};
      if (b.parentId && issueIds.has(b.parentId)) patch.parent_id = b.parentId;
      if (b.releaseId) patch.release_id = b.releaseId; // releases are loaded by now; a missing one would violate the FK
      if (b.releaseId && patch.release_id) {
        const exists = await knex("releases").where({ id: b.releaseId }).first("id");
        if (!exists) {
          delete patch.release_id;
          warn(`issue ${b.id}: releaseId=${b.releaseId} 미존재 → release_id 미설정`);
        }
      }
      if (Object.keys(patch).length) await knex("issues").where({ id: b.id }).update(patch);
    }
  }

  // ── 11) webhooks ────────────────────────────────────────────────────────────
  for (const it of webhookRows) {
    bump("webhooks", "scanned");
    const { orgId, projectId } = deriveOrgProject(it);
    if (!orgId || !it.id || !projectIds.has(projectId)) {
      bump("webhooks", "skipped");
      warn(`webhook ${it.id}: project/org 미존재 → skip`);
      continue;
    }
    const data = omit(it, ["PK", "SK", "id", "orgId", "projectId", "createdAt", "updatedAt"]);
    await upsert(
      "webhooks",
      {
        id: it.id,
        org_id: orgId,
        project_id: projectId,
        data: J(data),
        created_at: it.createdAt || null,
        updated_at: it.updatedAt || null,
      },
      "id"
    );
    bump("webhooks", "migrated");
  }

  // ── 12) triggers ──────────────────────────────────────────────────────────────
  for (const it of triggerRows) {
    bump("triggers", "scanned");
    const orgId = it.orgId || (String(it.PK).match(/^ORG#(.+?)#GLOBAL#TRIGGER$/) || [])[1] || null;
    if (!orgId || !it.id || !orgIds.has(orgId)) {
      bump("triggers", "skipped");
      warn(`trigger ${it.id}: org 미존재 → skip`);
      continue;
    }
    triggerIds.add(it.id);
    const data = omit(it, [
      "PK", "SK", "id", "orgId", "createdBy", "lastDeliveryAt", "lastStatus",
      "lastError", "type", "createdAt", "updatedAt",
    ]);
    await upsert(
      "triggers",
      {
        id: it.id,
        org_id: orgId,
        created_by: it.createdBy ?? null,
        last_delivery_at: it.lastDeliveryAt || null,
        last_status: it.lastStatus ?? null,
        last_error: it.lastError ?? null,
        data: J(data),
        created_at: it.createdAt || null,
        updated_at: it.updatedAt || null,
      },
      "id"
    );
    bump("triggers", "migrated");
  }

  // ── 13) trigger_deliveries ────────────────────────────────────────────────────
  for (const it of deliveryRows) {
    bump("trigger_deliveries", "scanned");
    const m = String(it.PK).match(/^ORG#(.+?)#TRIGGER#(.+)$/);
    const orgId = it.orgId || (m ? m[1] : null);
    const triggerId = it.triggerId || (m ? m[2] : null);
    if (!orgId || !it.id || !triggerId || !triggerIds.has(triggerId)) {
      bump("trigger_deliveries", "skipped");
      warn(`trigger_delivery ${it.id}: trigger 미존재 → skip`);
      continue;
    }
    const data = omit(it, ["PK", "SK", "id", "orgId", "triggerId", "type", "status", "ts", "ttl", "expiresAt", "createdAt"]);
    await upsert(
      "trigger_deliveries",
      {
        id: it.id,
        trigger_id: triggerId,
        org_id: orgId,
        ts: it.ts || null,
        status: it.status ?? null,
        data: J(data),
        expires_at: tsFromSec(it.ttl),
        created_at: it.createdAt || null,
      },
      ["trigger_id", "id"]
    );
    bump("trigger_deliveries", "migrated");
  }

  // ── 14) config_* / email_templates / mail_config ──────────────────────────────
  // Raw upsert so it matches the global-fallback COALESCE unique index, exactly as configRepo does.
  function configOrgId(PK) {
    const m = String(PK).match(/^ORG#(.+?)#CONFIG$/);
    return m ? m[1] : null; // PK=CONFIG → null (global)
  }
  for (const it of configItems) {
    const PK = String(it.PK || "");
    const SK = String(it.SK || "");
    const orgId = configOrgId(PK);
    if (orgId && !orgIds.has(orgId)) {
      // Demote to global (the FK is nullable); null keeps the key consistent.
    }
    const oid = orgId && orgIds.has(orgId) ? orgId : (orgId ? null : null);
    if (SK.startsWith("STATUS#")) {
      bump("config_status_options", "scanned");
      if (!DRY_RUN)
        await knex.raw(
          `INSERT INTO config_status_options (org_id, key, label, color, "order", category, data)
           VALUES (?::text, ?, ?, ?, ?, ?, '{}'::jsonb)
           ON CONFLICT (COALESCE(org_id, '__global__'), key)
           DO UPDATE SET label=EXCLUDED.label, color=EXCLUDED.color, "order"=EXCLUDED."order",
                         category=EXCLUDED.category, data=EXCLUDED.data`,
          [oid, it.key, it.label ?? null, it.color ?? null, it.order ?? null, it.category ?? null]
        );
      bump("config_status_options", "migrated");
    } else if (SK.startsWith("TYPE#")) {
      bump("config_type_options", "scanned");
      if (!DRY_RUN)
        await knex.raw(
          `INSERT INTO config_type_options (org_id, key, label, color, "order", data)
           VALUES (?::text, ?, ?, ?, ?, '{}'::jsonb)
           ON CONFLICT (COALESCE(org_id, '__global__'), key)
           DO UPDATE SET label=EXCLUDED.label, color=EXCLUDED.color, "order"=EXCLUDED."order", data=EXCLUDED.data`,
          [oid, it.key, it.label ?? null, it.color ?? null, it.order ?? null]
        );
      bump("config_type_options", "migrated");
    } else if (SK.startsWith("CUSTOMFIELD#")) {
      bump("custom_field_defs", "scanned");
      const rest = omit(it, ["PK", "SK", "key"]);
      if (!DRY_RUN)
        await knex.raw(
          `INSERT INTO custom_field_defs (org_id, key, data)
           VALUES (?::text, ?, ?::jsonb)
           ON CONFLICT (COALESCE(org_id, '__global__'), key)
           DO UPDATE SET data=EXCLUDED.data`,
          [oid, it.key, J(rest)]
        );
      bump("custom_field_defs", "migrated");
    } else if (SK.startsWith("EMAILTPLENABLED#")) {
      bump("email_templates", "scanned");
      const data = omit(it, ["PK", "SK", "templateKey", "enabled"]);
      if (!DRY_RUN)
        await knex.raw(
          `INSERT INTO email_templates (org_id, template_key, lang, enabled, data)
           VALUES (?::text, ?, NULL, ?, ?::jsonb)
           ON CONFLICT (COALESCE(org_id, '__global__'), template_key, COALESCE(lang, '__settings__'))
           DO UPDATE SET enabled=EXCLUDED.enabled, data=EXCLUDED.data`,
          [oid, it.templateKey, it.enabled !== false, J(data)]
        );
      bump("email_templates", "migrated");
    } else if (SK.startsWith("EMAILTPL#")) {
      bump("email_templates", "scanned");
      const data = omit(it, ["PK", "SK", "templateKey", "lang", "subject", "html", "text"]);
      if (!DRY_RUN)
        await knex.raw(
          `INSERT INTO email_templates (org_id, template_key, lang, subject, html, "text", data)
           VALUES (?::text, ?, ?, ?, ?, ?, ?::jsonb)
           ON CONFLICT (COALESCE(org_id, '__global__'), template_key, COALESCE(lang, '__settings__'))
           DO UPDATE SET subject=EXCLUDED.subject, html=EXCLUDED.html, "text"=EXCLUDED."text", data=EXCLUDED.data`,
          [oid, it.templateKey, it.lang, it.subject ?? "", it.html ?? "", it.text ?? "", J(data)]
        );
      bump("email_templates", "migrated");
    } else if (SK === "MAILTRANSPORT#global") {
      bump("mail_config", "scanned");
      const data = omit(it, [
        "PK", "SK", "transport", "smtpHost", "smtpPort", "smtpSecure", "smtpUser", "smtpPassEnc", "mailFrom",
      ]);
      if (!DRY_RUN)
        await knex.raw(
          `INSERT INTO mail_config (org_id, transport, smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass_enc, mail_from, data)
           VALUES (?::text, ?, ?, ?, ?, ?, ?, ?, ?::jsonb)
           ON CONFLICT (COALESCE(org_id, '__global__'))
           DO UPDATE SET transport=EXCLUDED.transport, smtp_host=EXCLUDED.smtp_host, smtp_port=EXCLUDED.smtp_port,
                         smtp_secure=EXCLUDED.smtp_secure, smtp_user=EXCLUDED.smtp_user,
                         smtp_pass_enc=EXCLUDED.smtp_pass_enc, mail_from=EXCLUDED.mail_from, data=EXCLUDED.data`,
          [oid, it.transport ?? "", it.smtpHost ?? "", it.smtpPort ?? null, it.smtpSecure ?? false,
           it.smtpUser ?? "", it.smtpPassEnc ?? null, it.mailFrom ?? "", J(data)]
        );
      bump("mail_config", "migrated");
    }
  }

  // ── 15) notifications ─────────────────────────────────────────────────────────
  for (const it of notifItems) {
    bump("notifications", "scanned");
    const PK = String(it.PK || "");
    let orgId = null;
    let recipientId = null;
    const v2 = PK.match(/^ORG#(.+?)#NOTIFY#(.+)$/);
    if (v2) {
      orgId = v2[1];
      recipientId = v2[2];
    } else {
      const lg = PK.match(/^NOTIFY#(.+)$/);
      if (lg) recipientId = lg[1]; // legacy global → org_id NULL
    }
    if (orgId && !orgIds.has(orgId)) orgId = null;
    if (!it.id || !recipientId || !userIds.has(recipientId)) {
      bump("notifications", "skipped");
      warn(`notification ${it.id}: recipient=${recipientId} 미존재 → skip`);
      continue;
    }
    const data = omit(it, ["PK", "SK", "id", "orgId", "recipientId", "read", "createdAt"]);
    await upsert(
      "notifications",
      {
        id: it.id,
        org_id: orgId,
        recipient_id: recipientId,
        read: it.read ?? false,
        data: J(data),
        created_at: it.createdAt || null,
      },
      "id"
    );
    bump("notifications", "migrated");
  }

  // ── ACTIVITY table routing: issue activity (PROJECT#) and user audit (USER#) ──────
  for (const it of activityItems) {
    const PK = String(it.PK || "");
    const SK = String(it.SK || "");
    if (PK.startsWith("USER#") && SK.startsWith("AUDIT#")) {
      // ── 18) audit (no FK — traces are preserved) ──
      bump("audit", "scanned");
      if (!it.eventId) {
        bump("audit", "skipped");
        continue;
      }
      const payload = omit(it, ["PK", "SK", "eventId", "userId", "eventType", "orgId", "createdAt"]);
      await upsert(
        "audit",
        {
          id: it.eventId,
          user_id: it.userId ?? null,
          org_id: it.orgId ?? null,
          event_ts: it.createdAt || null,
          type: it.eventType ?? null,
          payload: J(payload),
          created_at: it.createdAt || null,
        },
        "id"
      );
      bump("audit", "migrated");
    } else if (SK.startsWith("EVENT#")) {
      // ── 16) activity ──
      bump("activity", "scanned");
      const { orgId, projectId } = deriveOrgProject(it);
      if (!orgId || !projectIds.has(projectId) || !it.eventId) {
        bump("activity", "skipped");
        warn(`activity ${it.eventId}: project/org 미존재(PK=${it.PK}) → skip`);
        continue;
      }
      const payload = omit(it, ["PK", "SK", "type", "eventId", "orgId", "projectId", "issueId", "createdAt"]);
      await upsert(
        "activity",
        {
          id: it.eventId,
          org_id: orgId,
          project_id: projectId,
          issue_id: it.issueId ?? null,
          event_ts: it.createdAt || null,
          type: it.type ?? null,
          payload: J(payload),
          created_at: it.createdAt || null,
        },
        "id"
      );
      bump("activity", "migrated");
    }
  }

  // ── 17) saved_views ──────────────────────────────────────────────────────────
  for (const it of viewItems) {
    bump("saved_views", "scanned");
    const PK = String(it.PK || "");
    const m = PK.match(/^ORG#(.+?)#USER#(.+)$/);
    const orgId = it.orgId || (m ? m[1] : null);
    const ownerUserId = it.ownerUserId || (m ? m[2] : null);
    if (!orgId || !it.id || !orgIds.has(orgId) || !ownerUserId || !userIds.has(ownerUserId)) {
      bump("saved_views", "skipped");
      warn(`saved_view ${it.id}: org/owner 미존재 → skip`);
      continue;
    }
    const data = omit(it, [
      "PK", "SK", "id", "orgId", "ownerUserId", "ownerTeamId", "scope", "type",
      "name", "pinned", "query", "createdAt", "updatedAt",
    ]);
    await upsert(
      "saved_views",
      {
        id: it.id,
        org_id: orgId,
        owner_user_id: ownerUserId,
        owner_team_id: it.ownerTeamId ?? null,
        scope: it.scope ?? null,
        type: it.type ?? null,
        name: it.name ?? null,
        pinned: it.pinned ?? null,
        query: J(it.query || {}),
        data: J(data),
        created_at: it.createdAt || null,
        updated_at: it.updatedAt || null,
      },
      "id"
    );
    bump("saved_views", "migrated");
  }

  // ── 19) oauth_device_codes ────────────────────────────────────────────────────
  for (const it of deviceRows) {
    bump("oauth_device_codes", "scanned");
    const deviceCode = it.deviceCode || String(it.UserID).slice("DEVICE#".length);
    if (!deviceCode || !it.userCode) {
      bump("oauth_device_codes", "skipped");
      continue;
    }
    const data = omit(it, ["UserID", "deviceCode", "userCode", "clientId", "status", "ttl", "approvedBy", "expires_at"]);
    await upsert(
      "oauth_device_codes",
      {
        device_code: deviceCode,
        user_code: it.userCode,
        status: it.status || "pending",
        user_id: it.approvedBy ?? null,
        client_id: it.clientId ?? null,
        expires_at: tsFromSec(it.ttl),
        data: J(data),
        created_at: it.createdAt || null,
      },
      "device_code"
    );
    bump("oauth_device_codes", "migrated");
  }

  // ── 20) rate_counters / meter_counters (ephemeral — optional) ────────────────
  if (INCLUDE_EPHEMERAL) {
    for (const { table, row } of counterRows) {
      bump(table, "scanned");
      await upsert(table, row, "key");
      bump(table, "migrated");
    }
  } else if (counterRows.length) {
    console.log(`[skip] ephemeral 카운터 ${counterRows.length}건(RL#/METER#) — --include-ephemeral 로 포함 가능`);
  }

  // ── Summary ──────────────────────────────────────────────────────────────────
  console.log(`\n=== 요약 ${DRY_RUN ? "(DRY-RUN — 쓰기 없음)" : ""} ===`);
  const order = [
    "orgs", "users", "org_slug_redirects", "teams", "projects", "api_tokens", "user_invites",
    "issues", "issue_assignees", "issue_links", "suggestions", "mentions", "releases",
    "webhooks", "triggers", "trigger_deliveries", "config_status_options", "config_type_options",
    "custom_field_defs", "email_templates", "mail_config", "notifications", "activity",
    "saved_views", "audit", "oauth_device_codes", "rate_counters", "meter_counters",
  ];
  for (const t of order) {
    const s = stats[t];
    if (!s) continue;
    console.log(`  ${t.padEnd(22)} scanned=${String(s.scanned).padStart(5)}  migrated=${String(s.migrated).padStart(5)}  skipped=${String(s.skipped).padStart(5)}`);
  }
  if (warnings.length) {
    console.log(`\n경고 ${warnings.length}건:`);
    for (const w of warnings.slice(0, 50)) console.log(`  - ${w}`);
    if (warnings.length > 50) console.log(`  ... (+${warnings.length - 50} more)`);
  }
  console.log("");
}

main()
  .then(() => knex.destroy())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("\nFATAL:", err);
    knex.destroy().finally(() => process.exit(1));
  });
