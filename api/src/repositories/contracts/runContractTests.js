// Contract test harness (skeleton).
// Takes any set of repos (the dynamo or the postgres implementation) and verifies they
// satisfy the same behavioral contract. Filled in as Phase 1 (dynamo green) → Phase 3
// (postgres green).
//
// Deliberately does not depend on a test runner (this repo has no test framework yet).
// Plain assert-based so it can be run directly with node. Cases are added in Phase 1.
const assert = require("node:assert");
const { REPO_NAMES } = require("./repoNames");

// Minimum method contract each repo must expose (the JSDoc is the source of truth for
// signatures). Phase 1 extends this with real call and round-trip cases.
const REQUIRED_METHODS = {
  issueRepo: [
    "create",
    "getById",
    "update",
    "updateWithActivity",
    "delete",
    "listByProject",
    "listByAssignee",
    "aggregateByOrg",
    "nextIssueCode",
  ],
  orgRepo: ["createOrg", "getOrg", "deleteOrg", "getTeams", "getProjects"],
  userRepo: ["getById", "update", "findByEmail", "searchByName"],
  accountRepo: [
    "createAccount",
    "getAccount",
    "updateAccount",
    "deleteAccount",
    "listAccounts",
    "createContact",
    "listContacts",
    // The reverse lookup (IST-9). Listed because it carries a rule a shape check cannot see: both
    // backends must answer the same [{ contact, account:{id,name} }] for the same query, which is
    // why the matching itself lives in one shared predicate (utils/contactMatch).
    "searchContacts",
    "updateContact",
    "deleteContact",
  ],
  documentRepo: [
    "listPage",
    "listTree",
    "listBySpace",
    "getById",
    "create",
    "update",
    "moveDocs",
    "delete",
    "putVersion",
    "listVersions",
    "getVersion",
    "replaceLinks",
    "listBacklinks",
    "listComments",
    "addComment",
    "updateComment",
    "deleteComment",
    "listReactions",
    "putReaction",
    "deleteReaction",
    "deleteBySpaceBatch",
    "countsBySpace",
  ],
  // The personal-trigger queue. The three atomic operations are listed explicitly because a
  // backend that silently lost the atomicity would still pass a shape check: claimJob and
  // updateJob must return { ok, reason } rather than throwing on a lost race, and
  // createJobWithCooldown must return { created, reason } rather than writing the cooldown anyway.
  // The single-use rule for an `.itk` import. Each transition must return false on a lost race rather
  // than throw, or a replayed commit could reach the failure path that deletes files.
  gitIntegrationRepo: ["listRefs", "putRef", "deleteRef", "getIntegration", "getIntegrationById", "listIntegrations", "putIntegration", "deleteIntegration"],
  widgetRepo: ["listIntegrations", "getIntegration", "getIntegrationByKey", "putIntegration", "deleteIntegration", "incrementIssueCount", "putPagePointers", "listPagePointers", "issueBelongsToIntegration"],
  itkImportRepo: ["upsertPrepared", "claimForCommit", "finish", "release", "beginSweep", "endSweep", "get", "listSweepable", "lockExport", "isLocked", "unlockExport", "createJob", "beginChunk", "endChunk", "reserveBytes", "putPreparedKeys", "putChunk", "getChunk", "deleteChunks", "transitionJob", "findRunning", "listCommittedByExport", "listJobsByProject", "listStaleJobs"],
  agentJobRepo: [
    "listJobs",
    "getJob",
    "createJobWithCooldown",
    "putJob",
    "claimJob",
    "updateJob",
    "deleteJob",
  ],
  // Relay device enrolment (RLY-2-3). consumePairing is listed for the same reason the job
  // queue's three operations are: a backend that consumed a pairing twice would still pass a shape
  // check, so the method has to exist under a name whose contract says "at most one caller wins".
  deviceRepo: [
    "createPairing",
    "getPairing",
    // RLY-4-10: the pairing-time routes are answered with no session, so the record has to be
    // findable by its id alone — dynamo partitions pairings by org and would otherwise need the
    // caller to already know the answer.
    "findPairing",
    "consumePairing",
    // RLY-4-11's four, added by RLY-4-12 (N3) — the list had not followed the ticket, so a backend
    // missing any of them passed this check and died on the call instead. `claimPairingResult` is
    // the one that matters most: it carries the same "at most one caller wins" invariant
    // `consumePairing` does, and it is the call that hands over a credential.
    "putPairingProposal",
    "recordPairingResult",
    "claimPairingResult",
    "purgeExpiredPairings",
    "createDevice",
    "getDevice",
    "listDevicesByOwner",
    // RLY-4-11 (D4): every registration of one computer, across owners. A backend without it would
    // leave another account's device and its unexpiring token live after a re-pairing.
    "listDevicesByKeyId",
    "revokeDevice",
    "touchDevice",
    // IST-122 R: the app revoking one of its approved browsers — without it the next re-pairing of
    // the same computer would carry the browser over to the new registration.
    "setDeviceBrowsers",
  ],
  // The server relay queue (RLY-4-2). Listed method by method for the same reason as the job
  // queue's: three of these carry an invariant a shape check cannot see, and a backend that lost it
  // would still look complete. enqueueCommand must be idempotent on (org, device, commandId),
  // appendEvent unique on (conversation, generation, seq), and ackCommand monotonic — a retried ack
  // must not roll a completed command back to accepted. deleteConversationData and purgeExpired are
  // the two deletion paths the design requires (share off, 30-day retention) and usage is what the
  // per-user quotas are decided on, so none of the three may be quietly missing. RLY-4-6's four
  // `…ConversationAttachment…` methods are listed for the same reason: the presign route decides a
  // quota on `putConversationAttachment`'s idempotency (a retried presign must not count twice), and
  // a backend that lost that would hand out one file's worth of ceiling per retry.
  relayRepo: [
    "getConversation",
    "ensureConversation",
    "enqueueCommand",
    "getCommand",
    "listCommands",
    "countPendingCommands",
    // RLY-5-6 — the same count plus the age of the oldest pending command, which is what
    // `/relay/usage` reports as `oldestPendingAgeMs`. Listed because a backend that answered the
    // count and not the age would make the rollout gate in `docs/relay-rollout.md` unmeasurable
    // on that backend while everything still looked complete.
    "pendingSummary",
    "ackCommand",
    "appendEvent",
    "listEvents",
    "putKeyEnvelope",
    "listKeyEnvelopes",
    "putConversationAttachment",
    "getConversationAttachment",
    "listConversationAttachments",
    "deleteConversationAttachment",
    "deleteConversationData",
    "usage",
    "purgeExpired",
  ],
  // ... the remaining repos are added in Phase 1
};

async function runContractTests(repos, backendLabel) {
  // 1) every repo key exists
  for (const name of REPO_NAMES) {
    assert.ok(repos[name], `[${backendLabel}] missing repo: ${name}`);
  }

  // 2) every declared required method is a function (the Proxy stub returns a function for any key)
  for (const [repoName, methods] of Object.entries(REQUIRED_METHODS)) {
    for (const m of methods) {
      assert.equal(
        typeof repos[repoName][m],
        "function",
        `[${backendLabel}] ${repoName}.${m} must be a function`
      );
    }
  }

  // TODO(Phase 1+): real round-trip cases
  //   - create → getById returns the same record
  //   - update applies the patch
  //   - getById === null after delete
  //   - listByProject filtering and pagination
  //   - transactions, conditional writes and code-numbering concurrency
  return { backend: backendLabel, ok: true };
}

module.exports = { runContractTests, REQUIRED_METHODS };
