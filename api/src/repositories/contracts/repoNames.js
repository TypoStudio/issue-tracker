// The single source of truth for the repository domain boundary.
// Both the dynamo and postgres implementations must provide every key in this list.
// The contract tests walk it and verify that both implementations agree on their methods.
const REPO_NAMES = [
  "userRepo",
  "orgRepo",
  "issueRepo",
  "issueLinkRepo",
  "suggestionRepo",
  "webhookRepo",
  "mentionRepo",
  "triggerRepo",
  "viewRepo",
  "releaseRepo",
  "configRepo",
  "notificationRepo",
  "activityRepo",
  "auditRepo",
  "oauthDeviceRepo",
  "accountRepo",
  "documentRepo",
  "runRepo",
  "agentJobRepo",
  "deviceRepo",
  "relayRepo",
  "pluginRepo",
  "itkImportRepo",
  "gitIntegrationRepo",
  "widgetRepo",
];

// For the Phase 0 skeleton. Makes any method call on a not-yet-implemented repo fail loudly
// instead of silently returning undefined.
function notImplementedRepo(repoName, backend) {
  return new Proxy(
    {},
    {
      get(_t, method) {
        if (method === "then") return undefined; // stops await from mistaking this for a thenable
        return () => {
          throw new Error(
            `[${backend}] ${repoName}.${String(method)}() is not implemented yet`
          );
        };
      },
    }
  );
}

module.exports = { REPO_NAMES, notImplementedRepo };
