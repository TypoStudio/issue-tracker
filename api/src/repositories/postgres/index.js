// The PostgreSQL repository bundle.
// Phase 0: every repo is a NotImplemented stub; Phase 3 fills them in with knex implementations.
// The pool (knex instance) is to be created here once and injected into the repos.
const { REPO_NAMES, notImplementedRepo } = require("../contracts/repoNames");

const repos = {};
for (const name of REPO_NAMES) {
  repos[name] = notImplementedRepo(name, "postgres");
}

// ─── Finished repos override the stubs (added as Phase 3 progresses) ───
// Each repo pulls the shared knex instance itself via require("./pool").
repos.releaseRepo = require("./releaseRepo");
repos.viewRepo = require("./viewRepo");
repos.configRepo = require("./configRepo");
repos.notificationRepo = require("./notificationRepo");
repos.activityRepo = require("./activityRepo");
repos.auditRepo = require("./auditRepo");
repos.webhookRepo = require("./webhookRepo");
repos.suggestionRepo = require("./suggestionRepo");
repos.mentionRepo = require("./mentionRepo");
repos.triggerRepo = require("./triggerRepo");
repos.userRepo = require("./userRepo");
repos.orgRepo = require("./orgRepo");
repos.issueRepo = require("./issueRepo");
repos.issueLinkRepo = require("./issueLinkRepo");
repos.oauthDeviceRepo = require("./oauthDeviceRepo");
repos.accountRepo = require("./accountRepo");
repos.documentRepo = require("./documentRepo");
repos.runRepo = require("./runRepo");
repos.agentJobRepo = require("./agentJobRepo");
repos.deviceRepo = require("./deviceRepo");
repos.relayRepo = require("./relayRepo");
repos.pluginRepo = require("./pluginRepo");
repos.itkImportRepo = require("./itkImportRepo");
repos.gitIntegrationRepo = require("./gitIntegrationRepo");
repos.widgetRepo = require("./widgetRepo");

module.exports = repos;
