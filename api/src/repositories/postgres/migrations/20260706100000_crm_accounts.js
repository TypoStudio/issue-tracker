// CRM Account (company) and Contact tables.
// accounts → orgs FK ON DELETE CASCADE, contacts → accounts FK ON DELETE CASCADE.
// A hard org delete cascades through orgs → accounts → contacts automatically, matching dynamo's
// ORG# prefix scan.
exports.up = async function up(knex) {
  await knex.schema.createTable("accounts", (t) => {
    t.text("id").primary();
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("name").notNullable();
    t.text("memo");
    t.jsonb("data").notNullable().defaultTo("{}"); // non-queried fields such as serviceTypes/createdBy
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
    t.index(["org_id", "name"], "accounts_org_name_idx");
  });

  await knex.schema.createTable("contacts", (t) => {
    t.text("id").primary();
    t.text("account_id").notNullable().references("id").inTable("accounts").onDelete("CASCADE");
    t.text("org_id").notNullable();
    t.text("name").notNullable();
    t.text("phone");
    t.text("email");
    t.jsonb("data").notNullable().defaultTo("{}"); // non-queried fields such as memo
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
    t.index(["account_id"], "contacts_account_idx");
  });
};

exports.down = async function down(knex) {
  // Drop in reverse order, against the FK dependency direction.
  await knex.schema.dropTableIfExists("contacts");
  await knex.schema.dropTableIfExists("accounts");
};
