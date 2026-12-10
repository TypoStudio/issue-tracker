const fs = require("fs");

// Hydrate secrets from a file when the corresponding env var is empty.
// Used by the Docker stack: the `init` container generates a random
// JWT_SECRET into a shared volume on first run, and the api reads it here.
// On Lambda JWT_SECRET_FILE is unset, so this is a no-op and the explicit
// env var (Secrets Manager injection) is used.
function hydrateSecretsFromFiles() {
  if (!process.env.JWT_SECRET && process.env.JWT_SECRET_FILE) {
    try {
      const value = fs.readFileSync(process.env.JWT_SECRET_FILE, "utf8").trim();
      if (value) {
        process.env.JWT_SECRET = value;
      }
    } catch {
      // Leave JWT_SECRET unset — validateEnv will surface a clear startup error.
    }
  }
}

// Centralized environment validation makes startup failures obvious
// instead of failing later during the first API call.
function validateEnv() {
  hydrateSecretsFromFiles();

  const missing = [];

  if (!process.env.JWT_SECRET) {
    missing.push("JWT_SECRET");
  }

  // Only the DynamoDB backend has a region and a table to name. With DB_BACKEND=postgres nothing
  // here talks to AWS, and a container deployment should not have to invent values for these.
  const backend = (process.env.DB_BACKEND || "dynamo").toLowerCase();
  if (backend !== "postgres") {
    if (!process.env.AWS_REGION) {
      missing.push("AWS_REGION");
    }

    if (!process.env.DYNAMODB_TABLE_NAME) {
      missing.push("DYNAMODB_TABLE_NAME");
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}`
    );
  }

  assertProductionSecretStrength();
}

// Signing keys that have appeared in this repository or in its documentation. A copied .env carried
// one of these straight into production, where it means anybody can forge a JWT for any account
// (SEC-13). Checked by value rather than by "is it the example file", because the file is what gets
// copied.
const KNOWN_WEAK_SECRETS = new Set([
  "dev-only-not-a-real-secret-change-me",
  "your-secret-key",
  "secret",
  "changeme",
  "change-me",
  "test",
]);

const MIN_SECRET_BYTES = 32;

function isProduction() {
  return process.env.STAGE === "prod" || process.env.NODE_ENV === "production";
}

// Refuses at boot rather than at the first forged request. A deployment that will not start is a
// visible problem; one signing with a public key is not.
function assertProductionSecretStrength() {
  if (!isProduction()) return;

  const secret = process.env.JWT_SECRET || "";
  if (KNOWN_WEAK_SECRETS.has(secret.trim().toLowerCase())) {
    throw new Error(
      "JWT_SECRET is a known example value. Generate a fresh secret before running in production."
    );
  }
  if (Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
    throw new Error(
      `JWT_SECRET must be at least ${MIN_SECRET_BYTES} bytes in production (got ${Buffer.byteLength(secret, "utf8")}).`
    );
  }
}

module.exports = {
  validateEnv,
  hydrateSecretsFromFiles,
  assertProductionSecretStrength,
};
