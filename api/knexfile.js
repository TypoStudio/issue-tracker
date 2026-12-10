// Knex migration config. For the PostgreSQL backend (self-host) only.
// Usage:  npx knex migrate:latest   /  npx knex migrate:make <name>
// Migration files live in src/repositories/postgres/migrations (schema is Phase 2).
require("dotenv").config();

const connection = process.env.DATABASE_URL || {
  host: process.env.PGHOST || "localhost",
  port: Number(process.env.PGPORT || 5432),
  user: process.env.PGUSER || "issuetracker",
  password: process.env.PGPASSWORD || "issuetracker",
  database: process.env.PGDATABASE || "issuetracker",
};

module.exports = {
  client: "pg",
  connection,
  migrations: {
    directory: "./src/repositories/postgres/migrations",
    tableName: "knex_migrations",
  },
};
