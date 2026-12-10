const { S3Client } = require("@aws-sdk/client-s3");

const S3_REGION = process.env.S3_REGION || process.env.AWS_REGION || "us-east-1";

// On Lambda, IAM Role is used automatically; explicit credentials only for local.
const credentials = (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY && !process.env.AWS_LAMBDA_FUNCTION_NAME)
  ? { accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY }
  : undefined;

function buildConfig(endpoint) {
  const config = {
    region: S3_REGION,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  };
  if (endpoint) config.endpoint = endpoint;
  if (credentials) config.credentials = credentials;
  return config;
}

// Client for internal traffic — direct API ↔ S3/MinIO calls (upload, delete, read).
// In the docker stack this is S3_ENDPOINT=http://minio:9000.
const s3Client = new S3Client(buildConfig(process.env.S3_ENDPOINT));

// Client used only for presigned URLs — the browser PUTs/GETs the issued URL directly, so it
// must be signed against an endpoint the browser can reach (S3_PUBLIC_ENDPOINT, e.g.
// http://localhost:9000).
// (SigV4 signs the host, so rewriting the host after issuing the URL is impossible — the client
// endpoint itself has to be the public one at signing time.)
// When unset this falls back to s3Client, which is harmless on AWS: with no endpoint configured,
// signing already targets the default S3 host.
const presignClient = process.env.S3_PUBLIC_ENDPOINT
  ? new S3Client(buildConfig(process.env.S3_PUBLIC_ENDPOINT))
  : s3Client;

module.exports = s3Client;
module.exports.presignClient = presignClient;
