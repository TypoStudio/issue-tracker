// File storage on a local directory, for a deployment that has a disk but no S3 (Docker, Coolify,
// Railway). Opt-in: set LOCAL_STORAGE_DIR to an absolute path on a persistent volume.
//
// Nothing in the services changes. They keep using @aws-sdk/client-s3; this module points that
// client at /_s3 on this same server and mounts the S3-compatible handler the Standalone package
// already ships (server/local-s3.js: path-style Put/Get/Head/Delete/List, every request SigV4
// verified, upload/editor-images/ public-read like the bucket policy on AWS).
//
// Browsers reach it through the reverse proxy: presigned URLs are signed for <FRONT_URL>/_s3, so
// the proxy has to pass /_s3/* to this server with the Host header unchanged.
//
// Left unset, the api talks to whatever S3_ENDPOINT / AWS says, as before. Lambda never loads this
// file (lambda.js requires ./app directly).
const crypto = require("crypto");
const path = require("path");

const MOUNT_PATH = "/_s3";
const DEFAULT_BUCKET = "uploads";

// The key pair the SDK signs with and the handler verifies. An operator never has to see it, so
// when none is configured it is derived from JWT_SECRET: stable across restarts and replicas, and
// it does not leak the signing key (HMAC, one way).
function derivedSecret(jwtSecret) {
  return crypto.createHmac("sha256", jwtSecret).update("local-storage-s3-secret-v1").digest("hex");
}

// Sets the environment config/s3.js reads at import, so this must run before ./app is required.
// Returns null when local storage is off.
function configure(port, env = process.env) {
  const dir = (env.LOCAL_STORAGE_DIR || "").trim();
  if (!dir) return null;
  if (!path.isAbsolute(dir)) {
    throw new Error(`LOCAL_STORAGE_DIR must be an absolute path (got "${dir}").`);
  }
  if (env.S3_ENDPOINT) {
    throw new Error("LOCAL_STORAGE_DIR and S3_ENDPOINT are both set. Use one: a local directory or an S3 server.");
  }

  // Where a browser reaches this server. S3_PUBLIC_ENDPOINT may name it outright (a deployment
  // whose files are on another host name); otherwise it is the web origin.
  let publicEndpoint = (env.S3_PUBLIC_ENDPOINT || "").trim().replace(/\/+$/, "");
  if (!publicEndpoint) {
    const front = (env.FRONT_URL || "").trim().replace(/\/+$/, "");
    if (!/^https?:\/\//.test(front)) {
      throw new Error("LOCAL_STORAGE_DIR needs FRONT_URL (the public http(s) address of this deployment) to sign file links.");
    }
    publicEndpoint = front + MOUNT_PATH;
  }

  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) {
    if (!env.JWT_SECRET) throw new Error("LOCAL_STORAGE_DIR needs JWT_SECRET to derive its storage key.");
    env.AWS_ACCESS_KEY_ID = "local-storage";
    env.AWS_SECRET_ACCESS_KEY = derivedSecret(env.JWT_SECRET);
  }

  env.S3_ENDPOINT = `http://127.0.0.1:${port}${MOUNT_PATH}`;
  env.S3_PUBLIC_ENDPOINT = publicEndpoint;
  env.S3_FORCE_PATH_STYLE = "true";
  if (!env.UPLOAD_BUCKET) env.UPLOAD_BUCKET = DEFAULT_BUCKET;

  return {
    dir,
    region: env.S3_REGION || env.AWS_REGION || "us-east-1",
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    maxBodyBytes: maxBodyBytes(env),
  };
}

// The largest object a browser may PUT: the biggest of the limits the api hands presigned URLs out
// under (the per-project attachment cap, the encrypted relay attachment), plus room for headers of
// a DeleteObjects body. The handler buffers a body before it can check the signature, so without
// this an unsigned request could make the server hold any amount of memory.
function maxBodyBytes(env = process.env) {
  const uploadMb = Math.max(1, Math.floor(Number(env.MAX_UPLOAD_MB) || 50));
  const relay = Number(env.RELAY_MAX_ATTACHMENT_BYTES) || 27 * 1024 * 1024;
  return Math.max(uploadMb * 1024 * 1024, relay) + 1024 * 1024;
}

function isLoopback(address) {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

// Refuses a body the handler should not buffer. The api's own calls arrive over loopback, already
// bounded by the services that make them (an org-delete backup may be larger than any upload), and
// are let through.
function bodyLimit(limit) {
  return function localStorageBodyLimit(req, res, next) {
    if (req.method !== "PUT" && req.method !== "POST") return next();
    if (isLoopback(req.socket && req.socket.remoteAddress)) return next();
    const length = Number(req.headers["content-length"]);
    if (req.headers["transfer-encoding"] || !Number.isSafeInteger(length) || length < 0) {
      return res.status(411).type("application/xml")
        .send('<?xml version="1.0" encoding="UTF-8"?><Error><Code>MissingContentLength</Code></Error>');
    }
    if (length > limit) {
      return res.status(413).type("application/xml")
        .send('<?xml version="1.0" encoding="UTF-8"?><Error><Code>EntityTooLarge</Code></Error>');
    }
    return next();
  };
}

// server/local-s3.js sits beside api/ in a checkout, in the Standalone package and in the Docker
// image alike. It is the Standalone's file, loaded from there rather than copied, so the two
// cannot drift.
function loadHandlerFactory() {
  const file = path.join(__dirname, "..", "..", "..", "server", "local-s3.js");
  try {
    return require(file).createLocalS3;
  } catch (err) {
    if (err && err.code === "MODULE_NOT_FOUND") {
      throw new Error(`LOCAL_STORAGE_DIR is set but ${file} is missing. Run the api from a full checkout or the Docker image.`);
    }
    throw err;
  }
}

// Puts /_s3 in front of the api app. A wrapper rather than a route inside ./app: the handler needs
// the raw request body, and ./app must stay what Lambda and the Standalone load.
function wrap(app, storage) {
  const express = require("express");
  const createLocalS3 = loadHandlerFactory();
  const root = express();
  root.disable("x-powered-by");
  root.use(MOUNT_PATH, bodyLimit(storage.maxBodyBytes), createLocalS3({
    root: storage.dir,
    accessKeyId: storage.accessKeyId,
    secretAccessKey: storage.secretAccessKey,
    region: storage.region,
    apiRequire: require,
  }));
  root.use(app);
  return root;
}

module.exports = { configure, wrap, bodyLimit, maxBodyBytes, MOUNT_PATH };
