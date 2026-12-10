// Trigger output adapter registry. Adapter is selected by trigger.delivery.format.
// To add a new adapter: one file in this directory + one registration line in this index.

const trackerV1 = require("./trackerV1");
const slack = require("./slack");
const discord = require("./discord");
const googleChat = require("./googleChat");
const chatto = require("./chatto");
const custom = require("./custom");

const ADAPTERS = {
  "tracker-v1": trackerV1,
  slack,
  discord,
  "google-chat": googleChat,
  chatto,
  custom,
};

function listFormats() {
  return Object.keys(ADAPTERS);
}

function getAdapter(format) {
  return ADAPTERS[format] || trackerV1;
}

module.exports = { ADAPTERS, getAdapter, listFormats };
