require("dotenv").config();
const path = require("path");
const { validateEnv } = require("./config/env");

validateEnv();

const port = process.env.PORT || 3000;

// LOCAL_STORAGE_DIR keeps files on a local volume instead of an S3 server. It has to be settled
// before ./app is loaded: the S3 clients read their endpoint and keys when they are first required.
const localStorage = require("./config/localStorage");
const storage = localStorage.configure(port);
const apiApp = require("./app");
const app = storage ? localStorage.wrap(apiApp, storage) : apiApp;
if (storage) console.log(`File storage: local directory ${storage.dir} (served at ${localStorage.MOUNT_PATH})`);

// Idempotently initialize the selected backend's schema on the first boot — the same flow for
// dynamo and postgres.
//   postgres: knex.migrate.latest() creates or updates the schema
//   dynamo:   creates any missing tables (a port of the ops/scripts/init-local.sh definitions)
// The database is prepared on first run regardless of how the app was started (compose, direct
// execution, k8s).
// Disable with DB_AUTO_INIT=false — recommended when running multiple instances, where this
// should run once during deployment instead.
// (Lambda enters through lambda.js and never reaches this code; serverless.yml provisions its tables.)
async function ensureSchema() {
  if (process.env.DB_AUTO_INIT === "false") return;
  const backend = (process.env.DB_BACKEND || "dynamo").toLowerCase();
  if (backend === "postgres") {
    if (process.env.PG_AUTO_MIGRATE === "false") return;
    const knex = require("./repositories/postgres/pool");
    const [batch, applied] = await knex.migrate.latest({
      directory: path.join(__dirname, "repositories", "postgres", "migrations"),
      tableName: "knex_migrations",
    });
    console.log(
      applied.length
        ? `PostgreSQL 스키마 마이그레이션 적용: batch ${batch} (${applied.length}건)`
        : "PostgreSQL 스키마 최신 상태"
    );
  } else {
    await require("./config/ensureDynamoTables")();
  }
}

ensureSchema()
  .then(() => {
    app.listen(port, () => {
      console.log(`Server listening on port ${port}`);
    });
  })
  .catch((err) => {
    console.error("부팅 실패(DB 스키마 초기화):", err?.message || err);
    process.exit(1);
  });
