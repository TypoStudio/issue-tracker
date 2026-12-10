// API-token scope catalogue.
//
// This used to live inside authService, but the OAuth device-flow client registry
// (config/oauthClients.js) has to validate requested scopes before any service is reachable, and a
// config module reaching into a service to read a constant is the wrong direction. authService
// re-exports these so its existing callers are unaffected.

const ALL_SCOPES = [
  "issues:read", "issues:write", "issues:delete",
  "comments:write",
  "webhooks:admin", "triggers:admin", "agents:admin", "config:admin",
  "widget:admin",
  // Personal triggers. Separate from triggers:admin because the two are not the same power in the
  // same place: triggers:admin configures the organisation's outbound integrations, triggers:me
  // creates a rule that runs a prompt on its owner's own machine. A token scoped for one must not
  // silently carry the other.
  "triggers:me",
  // Held only by the short-lived token the server mints for one agent job (see
  // docs/design-personal-triggers.md §2). It authorises exactly one thing: reporting that job's
  // progress back. It is never granted to a token a person or an OAuth client asks for.
  "agents:jobs:update",
];

// Scopes that go beyond doing the work: destroying it, rewiring integrations, or administering
// agents and configuration. A client that cannot prove who published it may never request these,
// and the consent screen marks them as high risk when a verified client does.
const PRIVILEGED_SCOPES = [
  "issues:delete", "webhooks:admin", "triggers:admin", "agents:admin", "config:admin",
  // A personal trigger can start a shell on its owner's laptop. Anything that can create one is at
  // least as dangerous as rewiring a webhook.
  "triggers:me",
  // Job tokens are minted by the server, never requested. Listing it here keeps an unverified
  // client from asking for it on the consent screen.
  "agents:jobs:update",
  // A widget integration decides which customer sites may open a session in this organisation and
  // which project their reports land in. Rewiring one is the same kind of act as rewiring a webhook.
  "widget:admin",
];

// What a token gets when the caller asks for nothing in particular: the working surface.
const DEFAULT_SCOPES = ["issues:read", "issues:write", "comments:write"];

// The working surface — everything that is not privileged.
const WORKING_SCOPES = ALL_SCOPES.filter((s) => !PRIVILEGED_SCOPES.includes(s));

module.exports = { ALL_SCOPES, PRIVILEGED_SCOPES, DEFAULT_SCOPES, WORKING_SCOPES };
