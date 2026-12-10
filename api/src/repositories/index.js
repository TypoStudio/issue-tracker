// Repository factory.
// The DB_BACKEND environment variable selects the dynamo or postgres implementation. Singleton.
//
// Important: only the selected backend module is lazy-required.
//   - dynamo/index.js ends up loading config/dynamodb.js, which throws at import time if
//     AWS_REGION/DYNAMODB_TABLE_NAME fail validation.
//   - So in postgres mode the dynamo module must never be required, otherwise booting without
//     AWS configuration is impossible (and vice versa).
const BACKEND = (process.env.DB_BACKEND || "dynamo").toLowerCase();

let cached = null;

function getRepos() {
  if (cached) return cached;

  if (BACKEND === "dynamo") {
    cached = require("./dynamo");
  } else if (BACKEND === "postgres") {
    cached = require("./postgres");
  } else {
    throw new Error(
      `Unknown DB_BACKEND="${BACKEND}". Use "dynamo" or "postgres".`
    );
  }

  return cached;
}

module.exports = { getRepos, BACKEND };
