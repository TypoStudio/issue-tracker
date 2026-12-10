// Git provider registry. To add a provider: one file under providers/ plus one line registering
// it here.
// Shared interface: verifyWebhook / parseEvent / postComment / setState.

const github = require("./providers/github");
const gitlab = require("./providers/gitlab");
const gitea = require("./providers/gitea");
const gogs = require("./providers/gogs");
const bitbucket = require("./providers/bitbucket");
const gitee = require("./providers/gitee");
const azuredevops = require("./providers/azuredevops");

const PROVIDERS = { github, gitlab, gitea, gogs, bitbucket, gitee, azuredevops };

function listProviders() {
  return Object.keys(PROVIDERS);
}

function getProvider(name) {
  return PROVIDERS[String(name || "").toLowerCase()] || null;
}

module.exports = { PROVIDERS, getProvider, listProviders };
