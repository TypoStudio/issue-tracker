const router = require("express").Router();
const authMiddleware = require("../middleware/authMiddleware");
const { softOrgContext } = require("../middleware/orgContext");
const idempotency = require("../middleware/idempotencyMiddleware");
const agentCtrl = require("../controllers/agentController");
const relayDeviceCtrl = require("../controllers/relayDeviceController");
const relayCtrl = require("../controllers/relayController");
const relayDeviceAuth = require("../middleware/relayDeviceAuth");

// RLY-2-11 / RLY-4-2: the relay device's own routes, ahead of `authMiddleware` on purpose. They
// carry `Authorization: Relay-Device …`, which that middleware would refuse as a malformed Bearer
// header before these routes were ever reached. They are the only routes on this router not
// authenticated as a human — everything below the `router.use` line is.
//
// `requireSelf` is on all four of the queue routes: the signature proves which device is calling,
// and this proves it is the device the URL names. Without it one credential would work for every
// device the same owner enrolled.
router.post(
  "/devices/:deviceId/heartbeat",
  relayDeviceCtrl.requireRelayEnabled,
  relayDeviceAuth,
  relayDeviceCtrl.heartbeat
);
router.get(
  "/devices/:deviceId/commands",
  relayCtrl.requireRelayEnabled,
  relayDeviceAuth,
  relayCtrl.requireSelf,
  relayCtrl.listCommands
);
router.post(
  "/devices/:deviceId/commands/:commandId/ack",
  relayCtrl.requireRelayEnabled,
  relayDeviceAuth,
  relayCtrl.requireSelf,
  relayCtrl.ack
);
router.post(
  "/devices/:deviceId/events",
  relayCtrl.requireRelayEnabled,
  relayDeviceAuth,
  relayCtrl.requireSelf,
  relayCtrl.appendEvents
);
router.post(
  "/devices/:deviceId/key-envelopes",
  relayCtrl.requireRelayEnabled,
  relayDeviceAuth,
  relayCtrl.requireSelf,
  relayCtrl.putKeyEnvelopes
);
// RLY-4-10: the app revoking its own registration — the app's 이 서버 연결 해제, and the only way it
// has to end one now that it holds no human credential for this server. `deviceCredentialOnly`
// keeps this copy of the path to `Relay-Device` callers and hands a browser's DELETE on to the
// owner's route further down (`next("route")`); `requireSelf` is here for the reason it is on the
// four above — a device credential must not be a credential for every device the same owner
// enrolled.
router.delete(
  "/devices/:deviceId",
  relayDeviceCtrl.deviceCredentialOnly,
  relayDeviceCtrl.requireRelayEnabled,
  relayDeviceAuth,
  relayCtrl.requireSelf,
  relayDeviceCtrl.revokeSelf
);

// IST-122 R: the app revoking one browser it approved for this device, so the relay stops queueing
// for it and a re-pairing of this computer does not carry it over. Device-signed and `requireSelf`.
router.post(
  "/devices/:deviceId/browsers/:browserKeyId/revoke",
  relayDeviceCtrl.requireRelayEnabled,
  relayDeviceAuth,
  relayCtrl.requireSelf,
  relayDeviceCtrl.revokeBrowserSelf
);

// IST-62: a new agent token for this device, when the server stopped accepting the one it holds
// (deleted on the token screen, or swept). Device-signed and `requireSelf`, like the routes above —
// the device has no human credential to get one with any other way.
router.post(
  "/devices/:deviceId/agent-token",
  relayDeviceCtrl.requireRelayEnabled,
  relayDeviceAuth,
  relayCtrl.requireSelf,
  relayDeviceCtrl.reissueAgentToken
);

// RLY-4-6: the app's presigned S3 URL for an encrypted attachment. On the device half because the
// app is the party that seals a stored file into a shared conversation and the party that refuses a
// remote upload after decrypting it (`direction: "delete"`). `requireSelf` for the same reason the
// four above have it: a valid device credential must not be a credential for every device the same
// owner enrolled.
router.post(
  "/devices/:deviceId/attachments/presign",
  relayCtrl.requireRelayEnabled,
  relayDeviceAuth,
  relayCtrl.requireSelf,
  relayCtrl.presignAttachmentForDevice
);

// RLY-4-11 — the app's half of pairing, above `authMiddleware` because it carries no
// `Authorization` header at all. What holding the pairing id buys here is deliberately small, and
// RLY-4-10's mistake was making it large: these two routes **read a ticket and file a proposal**,
// and neither creates a device, mints a token nor spends a quota. The authorisation is one route
// further down, under the human guard (`/devices/pairings/:pairingId/finalize`), because at a first
// pairing the browser session is the only authenticated party in the flow.
//
// The second sign-in RLY-4-10 removed stays removed: the app still holds no credential for this
// server while it pairs. It proves possession of the key it is registering (`SITKRELAY-ENROLL-v2`),
// then proves it again — freshly, `Relay-Pairing` — to collect what a human approved.
router.get(
  "/devices/pairings/:pairingId",
  relayDeviceCtrl.requireRelayEnabled,
  relayDeviceCtrl.requirePairing,
  relayDeviceCtrl.getPairing
);
router.post(
  "/devices/pairings/:pairingId/proposals",
  relayDeviceCtrl.requireRelayEnabled,
  relayDeviceCtrl.requirePairing,
  relayDeviceCtrl.propose
);
// The proposer collecting its own result. Not behind `requirePairing`: a finalised pairing is a
// *consumed* one, which that guard refuses by design, and this is precisely the call that has to
// work afterwards.
// The app reporting that a human approved on that machine (RLY-5-23). Same credential as the
// result poll below, and it writes one timestamp: no device, no token, no quota. The browser reads
// it and finalises instead of asking for a second click on a comparison already made.
router.post(
  "/devices/pairings/:pairingId/confirm",
  relayDeviceCtrl.requireRelayEnabled,
  relayDeviceCtrl.requirePairingCredential,
  relayDeviceCtrl.confirm
);
router.get(
  "/devices/pairings/:pairingId/result",
  relayDeviceCtrl.requireRelayEnabled,
  relayDeviceCtrl.requirePairingCredential,
  relayDeviceCtrl.result
);

// The relay app's pre-flight, above `authMiddleware` for the same reason as the two pairing routes:
// the app has no credential for this server until a pairing completes, and it has to know three
// things before it can start one — whether the relay is on, which protocol versions this server
// speaks, and the origin it binds sessions to (D8). It used to read them from `/manifest`, which is
// authenticated, so the app's very first pairing died with 401 the moment the user approved.
//
// Deliberately not behind `requireRelayEnabled`: `{ enabled: false }` is the answer that lets the
// app say "이 서버는 직접 연결을 제공하지 않습니다" instead of a bare 404. Nothing here is private —
// a feature flag, two integers, and the public web origin, all of which the sign-in page shows.
router.get("/relay/manifest", relayDeviceCtrl.relayManifest);

// AIW-2-3: softOrgContext applies to every agent route, not just the intent dispatcher.
// It used to be on POST /intents alone, which left getContext counting the requester's open
// issues across all organizations and left run lookups unable to check ownership at all.
router.use(authMiddleware, softOrgContext);

// Phase 10-4: agent guide/prompts/context
router.get("/guide", agentCtrl.getGuide);
router.get("/prompts", agentCtrl.getPrompts);
router.get("/context", agentCtrl.getContext);

// design-agent-friendly §5: self-awareness (manifest / quota)
router.get("/manifest", agentCtrl.getManifest);
router.get("/quota", agentCtrl.getQuota);

// AI model usage for the current month (tokens, not call count).
router.get("/usage", agentCtrl.getUsage);

// AIW-4-1: natural-language entry point for the floating agent.
router.post("/ask", idempotency, agentCtrl.ask);

// Client-driven loop (desktop, local CLI runner): the server owns the run, the client owns the
// model. See web/src/utils/agentLocalLoop.ts.
router.post("/run/open", idempotency, agentCtrl.openRun);
router.post("/run/:runId/close", agentCtrl.closeRun);

// design-agent-friendly §2: intent catalog + single dispatcher
router.get("/intents", agentCtrl.getIntents);
// AIW-6-7: periodic checks. Read-only by construction — see the controller.
router.post("/scheduled", idempotency, agentCtrl.runScheduled);

// AIW-7-1: tool-level permissions, for the connections screen.
router.get("/permissions", agentCtrl.getToolPermissions);
// AIW-2-6: idempotency was already implemented for issue routes but never wired here, so a
// retried "create the issue" intent created it twice.
router.post("/intents", idempotency, agentCtrl.runIntent);

// design-agent-friendly §4: run tracking + revert
router.get("/runs", agentCtrl.listRuns);
router.get("/runs/:runId", agentCtrl.getRun);
router.post("/runs/:runId/approve", idempotency, agentCtrl.approveRun);
router.post("/runs/:runId/reject", agentCtrl.rejectRun);
router.post("/runs/:runId/revert", agentCtrl.revertRun);

// RLY-2-3: relay device enrolment (docs/design-browser-desktop-agent.md §6·§7). The whole surface
// is behind RELAY_AGENT_ENABLED (dev plan D6) and is owner-scoped — a device is only ever visible
// to the human who enrolled it, in the org it was enrolled for.
router.use("/devices", relayDeviceCtrl.requireRelayEnabled, relayDeviceCtrl.requireHumanActor);
router.post("/devices/enroll", idempotency, relayDeviceCtrl.enroll);
// RLY-4-11 — the browser's half of pairing, and the only place a device is created or a token
// minted. Both sit under the `router.use("/devices", …)` line above, so they are behind
// `authMiddleware` + `requireHumanActor`, and the service additionally refuses a ticket that is not
// this caller's. `requirePairing` resolves the ticket itself, as it does on the app's routes.
router.get(
  "/devices/pairings/:pairingId/proposals",
  relayDeviceCtrl.requirePairing,
  relayDeviceCtrl.listProposals
);
router.post(
  "/devices/pairings/:pairingId/finalize",
  idempotency,
  relayDeviceCtrl.requirePairing,
  relayDeviceCtrl.finalize
);
router.get("/devices", relayDeviceCtrl.list);
// The owner's own revocation, from the device list in the browser. The device-signed copy of this
// path is registered above and hands anything that is not a `Relay-Device` credential down to here.
router.delete("/devices/:deviceId", relayDeviceCtrl.revoke);

// RLY-4-2: the browser's half of the server relay. Same flag, same human-only rule, and owner-only
// throughout — another user's conversation or device is answered 404, not 403 (design §7.4: "다른
// 계정·조직의 암호문 목록·메타데이터·키 봉투 조회도 서버에서 거부하고").
//
// The bodies carry ciphertext envelopes and nothing else of substance; the server reads six outer
// fields for routing and stores the rest untouched (the v1 protocol README (removed in IST-122) §6).
router.use("/relay", relayCtrl.requireRelayEnabled, relayCtrl.requireHumanActor);
router.post("/relay/conversations/:conversationId/commands", relayCtrl.enqueueCommand);
// The device's answer to one command. Needed because a control command (`conversationId: "-"`) and
// a command on an unshared conversation have no event stream to carry the reply — the ack is it.
router.get("/relay/conversations/:conversationId/commands/:commandId", relayCtrl.getCommandResult);
router.get("/relay/conversations/:conversationId/events", relayCtrl.listEvents);
router.get("/relay/conversations/:conversationId/key-envelopes", relayCtrl.listKeyEnvelopes);
// RLY-4-6: a presigned S3 URL for an attachment the browser has already sealed (`put`) or wants to
// open locally (`get`). The bytes never pass through this API — only the URL does, and what is at the
// other end of it is ciphertext (design §7.1).
router.post("/relay/conversations/:conversationId/attachments/presign", relayCtrl.presignAttachment);
// Share off. Deletes this conversation's server copy — events, key envelopes, attachment objects and
// the ownership binding itself.
router.delete("/relay/conversations/:conversationId", relayCtrl.deleteConversation);
// What the caller has stored and what the ceilings are, so a client can show the limit before it
// hits it rather than explaining a 413 afterwards.
router.get("/relay/usage", relayCtrl.getUsage);
// The retention job by hand (platform admin). The cron form is the same call — see
// relayService.purgeExpired.
router.post("/relay/purge", relayCtrl.requirePlatformAdmin, relayCtrl.purge);

module.exports = router;
