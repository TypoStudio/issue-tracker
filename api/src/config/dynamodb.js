const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient } = require("@aws-sdk/lib-dynamodb");
const { NodeHttpHandler } = require("@smithy/node-http-handler");

// Validate only the values that are always required by this project.
// AWS credentials are optional here because some environments use IAM roles
// or other credential providers instead of explicit .env keys.
function validateDynamoDbConfig() {
  const missing = [];

  if (!process.env.AWS_REGION) {
    missing.push("AWS_REGION");
  }

  if (!process.env.DYNAMODB_TABLE_NAME) {
    missing.push("DYNAMODB_TABLE_NAME");
  }

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}`
    );
  }
}

validateDynamoDbConfig();

// Use explicit credentials only when both values are provided.
// If not, let the AWS SDK resolve credentials from the environment or IAM role.
const clientConfig = {
  region: process.env.AWS_REGION,
  requestHandler: new NodeHttpHandler({
    // Prevent DynamoDB calls from hanging too long during bad network or DNS issues.
    connectionTimeout: 3000,
    requestTimeout: 5000,
  }),
};

if (process.env.DYNAMODB_ENDPOINT) {
  clientConfig.endpoint = process.env.DYNAMODB_ENDPOINT;
}

// Local development: use explicit credentials from .env
// Lambda: SDK automatically uses IAM role credentials (includes session token)
if (
  process.env.AWS_ACCESS_KEY_ID &&
  process.env.AWS_SECRET_ACCESS_KEY &&
  !process.env.AWS_LAMBDA_FUNCTION_NAME
) {
  clientConfig.credentials = {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  };
}

const client = new DynamoDBClient(clientConfig);

const docClient = DynamoDBDocumentClient.from(client, {
  marshallOptions: {
    removeUndefinedValues: true,
  },
});

module.exports = docClient;
