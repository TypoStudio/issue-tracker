// The shared knex instance (connection pool). Only required when DB_BACKEND=postgres.
// Intended for long-lived processes (self-hosted server.js) — Lambda uses Dynamo instead.
const knex = require("knex");

function buildConfig() {
  // Precedence: DATABASE_URL (a single string) wins over the individual PG* variables.
  if (process.env.DATABASE_URL) {
    return {
      client: "pg",
      connection: process.env.DATABASE_URL,
      pool: { min: 0, max: Number(process.env.PG_POOL_MAX || 10), idleTimeoutMillis: Number(process.env.PG_POOL_IDLE_MS || 30000) },
    };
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
    pool: { min: 0, max: Number(process.env.PG_POOL_MAX || 10), idleTimeoutMillis: Number(process.env.PG_POOL_IDLE_MS || 30000) },
  };
}

const instance = knex(buildConfig());

module.exports = instance;
