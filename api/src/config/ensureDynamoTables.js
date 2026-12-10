// Idempotent DynamoDB table creation at boot (creates only what is missing). Called by server.js
// on a self-host start. A node port of the table definitions in ops/scripts/init-local.sh — the
// "first run" initialization for DB_BACKEND=dynamo.
// (Not called from lambda.js: on Lambda, serverless.yml provisions the tables.)
const {
  DynamoDBClient,
  CreateTableCommand,
  DescribeTableCommand,
  waitUntilTableExists,
} = require("@aws-sdk/client-dynamodb");

// Same client configuration as config/dynamodb.js (endpoint, region, credentials).
function buildClient() {
  const cfg = { region: process.env.AWS_REGION };
  if (process.env.DYNAMODB_ENDPOINT) cfg.endpoint = process.env.DYNAMODB_ENDPOINT;
  if (
    process.env.AWS_ACCESS_KEY_ID &&
    process.env.AWS_SECRET_ACCESS_KEY &&
    !process.env.AWS_LAMBDA_FUNCTION_NAME
  ) {
    cfg.credentials = {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    };
  }
  return new DynamoDBClient(cfg);
}

const PAY = "PAY_PER_REQUEST";

// Single key (UserID) plus two search GSIs.
function usersTable(name) {
  return {
    TableName: name,
    BillingMode: PAY,
    AttributeDefinitions: [
      { AttributeName: "UserID", AttributeType: "S" },
      { AttributeName: "gsiNameBucket", AttributeType: "S" },
      { AttributeName: "searchName", AttributeType: "S" },
      { AttributeName: "searchEmailLocal", AttributeType: "S" },
    ],
    KeySchema: [{ AttributeName: "UserID", KeyType: "HASH" }],
    GlobalSecondaryIndexes: [
      {
        IndexName: "UserNameIndex",
        KeySchema: [
          { AttributeName: "gsiNameBucket", KeyType: "HASH" },
          { AttributeName: "searchName", KeyType: "RANGE" },
        ],
        Projection: { ProjectionType: "ALL" },
      },
      {
        IndexName: "UserEmailLocalIndex",
        KeySchema: [{ AttributeName: "searchEmailLocal", KeyType: "HASH" }],
        Projection: { ProjectionType: "ALL" },
      },
    ],
  };
}

// PK/SK.
function pkSkTable(name) {
  return {
    TableName: name,
    BillingMode: PAY,
    AttributeDefinitions: [
      { AttributeName: "PK", AttributeType: "S" },
      { AttributeName: "SK", AttributeType: "S" },
    ],
    KeySchema: [
      { AttributeName: "PK", KeyType: "HASH" },
      { AttributeName: "SK", KeyType: "RANGE" },
    ],
  };
}

// PK/SK plus GSI1 (assignee and reverse-link lookups).
function pkSkGsi1Table(name) {
  const t = pkSkTable(name);
  t.AttributeDefinitions.push(
    { AttributeName: "GSI1PK", AttributeType: "S" },
    { AttributeName: "GSI1SK", AttributeType: "S" }
  );
  t.GlobalSecondaryIndexes = [
    {
      IndexName: "GSI1",
      KeySchema: [
        { AttributeName: "GSI1PK", KeyType: "HASH" },
        { AttributeName: "GSI1SK", KeyType: "RANGE" },
      ],
      Projection: { ProjectionType: "ALL" },
    },
  ];
  return t;
}

// env table name → spec (falling back to issue-tracker-*, same as config/dynamodb.js).
function tableSpecs() {
  const env = process.env;
  return [
    usersTable(env.DYNAMODB_TABLE_NAME || "issue-tracker-users"),
    pkSkGsi1Table(env.DYNAMODB_ISSUES_TABLE || "issue-tracker-issues"),
    pkSkGsi1Table(env.DYNAMODB_MANAGER_TABLE || "issue-tracker-manager"),
    pkSkTable(env.DYNAMODB_ORG_TABLE || "IssueOrg"),
    pkSkTable(env.DYNAMODB_VIEWS_TABLE || "IssueViews"),
    pkSkTable(env.DYNAMODB_RELEASES_TABLE || "IssueReleases"),
    pkSkTable(env.DYNAMODB_CONFIG_TABLE || "IssueConfig"),
    pkSkTable(env.DYNAMODB_NOTIFICATIONS_TABLE || "IssueNotifications"),
    pkSkTable(env.DYNAMODB_ACTIVITY_TABLE || "IssueActivity"),
    pkSkTable(env.DYNAMODB_DOCUMENTS_TABLE || "IssueDocuments"),
  ];
}

async function exists(client, name) {
  try {
    await client.send(new DescribeTableCommand({ TableName: name }));
    return true;
  } catch (e) {
    if (e?.name === "ResourceNotFoundException") return false;
    throw e;
  }
}

// Create only the missing tables and wait until they are active. Idempotent.
async function ensureDynamoTables() {
  const client = buildClient();
  let created = 0;
  for (const spec of tableSpecs()) {
    if (await exists(client, spec.TableName)) continue;
    try {
      await client.send(new CreateTableCommand(spec));
      await waitUntilTableExists({ client, maxWaitTime: 60 }, { TableName: spec.TableName });
      created++;
      console.log(`  + DynamoDB 테이블 생성: ${spec.TableName}`);
    } catch (e) {
      // Already created (e.g. by a concurrent boot) — ignore, this stays idempotent.
      if (e?.name !== "ResourceInUseException") throw e;
    }
  }
  console.log(created ? `DynamoDB 테이블 초기화: ${created}개 생성` : "DynamoDB 테이블 최신 상태");
  client.destroy();
}

module.exports = ensureDynamoTables;
