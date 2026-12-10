// Phase 2 — PostgreSQL schema (issues): issues, issue_assignees, issue_links,
// suggestions and mentions. The several entities packed into Dynamo's single ISSUES table are normalized apart (design §2).
//
// A column is first-class only if it is filtered, sorted, joined or made unique (applyIssueFilters, SORTABLE_FIELDS, the GSIs).
//   code, status, type, priority, assignee_id, parent_id, release_id, start_date, end_date, tags.
// Mutable or never-queried fields — description, content, attachments, activities, comments, reactions,
//   progress, deferred, reporter and so on — go to the data jsonb, and user-defined fields to the custom jsonb.

/** @param {import("knex").Knex} knex */
exports.up = async function up(knex) {
  // issues — the body. The release_id FK is added by the ops migration, once releases exists.
  await knex.schema.createTable("issues", (t) => {
    t.text("id").primary();
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("project_id").notNullable().references("id").inTable("projects").onDelete("CASCADE");
    t.text("code"); // <prefix>-<n> / <parentCode>-<n>
    t.text("parent_id").references("id").inTable("issues").onDelete("SET NULL"); // sub-issue → parent
    t.text("title");
    t.text("status");
    t.text("type");
    t.text("priority");
    t.text("assignee_id").references("id").inTable("users").onDelete("SET NULL"); // primary assignee (formerly GSI1)
    t.text("release_id"); // the FK is added in ops, after releases is created
    t.text("start_date"); // the domain compares 'YYYY-MM-DD' strings, so text is kept for consistency
    t.text("end_date");
    t.integer("sub_seq").notNullable().defaultTo(0); // §4.6 per-parent sub-issue allocation counter, incremented atomically
    t.specificType("tags", "text[]").notNullable().defaultTo("{}"); // tag filtering and the tag list (GIN)
    t.jsonb("custom").notNullable().defaultTo("{}"); // custom field values
    t.jsonb("data").notNullable().defaultTo("{}"); // description, attachments, activities, comments, assigneeIds and so on
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
    t.index(["project_id"], "issues_project_idx"); // listByProject
    t.index(["assignee_id"], "issues_assignee_idx"); // formerly GSI1 (assignee)
    t.index(["org_id", "created_at"], "issues_org_created_idx"); // formerly GSI2 / OrgAggIndex (aggregation)
    t.index(["project_id", "parent_id"], "issues_project_parent_idx"); // sub-issues and ordering
  });
  // Codes are unique within an org, since getIssueByCodeV2 is org-scoped. A GIN index on tags backs tag filtering and the tag list.
  await knex.raw("CREATE UNIQUE INDEX issues_org_code_unique ON issues (org_id, code) WHERE code IS NOT NULL");
  await knex.raw("CREATE INDEX issues_tags_gin ON issues USING gin (tags)");

  // issue_assignees — the secondary assignees (assigneeIds[1..]), normalized. Formerly the ASSIGN# references plus GSI1.
  await knex.schema.createTable("issue_assignees", (t) => {
    t.text("issue_id").notNullable().references("id").inTable("issues").onDelete("CASCADE");
    t.text("user_id").notNullable().references("id").inTable("users").onDelete("CASCADE");
    t.text("org_id").notNullable();
    t.text("project_id");
    t.primary(["issue_id", "user_id"]);
    t.index(["org_id", "user_id"], "issue_assignees_org_user_idx"); // supports listByAssignee
  });

  // issue_links — blocks, duplicates and the like. Forward and reverse rows share a link id, so the PK is composite (src_issue_id, id).
  await knex.schema.createTable("issue_links", (t) => {
    t.text("id").notNullable(); // linkId, shared by the forward and reverse rows
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("project_id").notNullable();
    t.text("src_issue_id").notNullable().references("id").inTable("issues").onDelete("CASCADE");
    t.text("relation");
    t.text("target_project_id");
    t.text("target_issue_id").references("id").inTable("issues").onDelete("SET NULL"); // null for an external link
    t.text("target_code");
    t.text("external_ref");
    t.text("created_by");
    t.timestamp("resolved_at", { useTz: true });
    t.jsonb("data").notNullable().defaultTo("{}");
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
    t.primary(["src_issue_id", "id"]);
    t.index(["org_id", "project_id", "src_issue_id"], "issue_links_src_idx"); // listByIssue
    t.index(["org_id", "target_issue_id"], "issue_links_target_idx"); // formerly the GSI1 LINKTARGET# reverse index
  });

  // suggestions — change proposals, dependent on an issue.
  await knex.schema.createTable("suggestions", (t) => {
    t.text("id").primary();
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("project_id").notNullable();
    t.text("issue_id").notNullable().references("id").inTable("issues").onDelete("CASCADE");
    t.text("status"); // the status filter in listByIssue
    t.text("created_by");
    t.jsonb("data").notNullable().defaultTo("{}"); // the proposal body and its field-change patch
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
    t.index(["issue_id"], "suggestions_issue_idx");
    t.index(["issue_id", "status"], "suggestions_issue_status_idx");
  });

  // mentions — Dynamo's forward and reverse records collapse into one row with indexes in both directions (design §3).
  await knex.schema.createTable("mentions", (t) => {
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("src_project_id").notNullable();
    t.text("src_issue_id").notNullable().references("id").inTable("issues").onDelete("CASCADE");
    t.text("src_code");
    t.text("target_code").notNullable();
    t.text("scope").notNullable();
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.primary(["org_id", "src_project_id", "src_issue_id", "target_code", "scope"]);
    t.index(["org_id", "src_project_id", "src_issue_id"], "mentions_source_idx"); // forward, for listFromSource
    t.index(["org_id", "target_code"], "mentions_target_idx"); // reverse, for listReverse
  });
};

/** @param {import("knex").Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("mentions");
  await knex.schema.dropTableIfExists("suggestions");
  await knex.schema.dropTableIfExists("issue_links");
  await knex.schema.dropTableIfExists("issue_assignees");
  await knex.schema.dropTableIfExists("issues");
};
