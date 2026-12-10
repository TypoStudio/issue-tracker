// In-memory deviceRepo, so the relay enrolment rules can be tested without a database.
//
// It mirrors the domain contract rather than either backend's storage — in particular
// consumePairing refuses on the same four conditions dynamo writes as a ConditionExpression and
// postgres writes as a WHERE clause (unconsumed, unexpired, same user, same org). A test that
// passes against this fake is testing the rule, not one implementation of it.
function create() {
  const pairings = new Map(); // pairingId → pairing
  const devices = new Map();  // deviceId → device

  const inOrg = (device, orgId) => (device.orgIds || []).includes(orgId);

  return {
    // exposed to the tests so they can age a pairing without waiting five minutes
    _pairings: pairings,
    _devices: devices,

    async createPairing(pairing) {
      const stored = { ...pairing, consumedAt: null, proposals: [], result: null };
      pairings.set(pairing.pairingId, stored);
      return { ...stored };
    },
    async getPairing(orgId, pairingId) {
      const p = pairings.get(pairingId);
      return p && p.orgId === orgId ? { ...p } : null;
    },
    // RLY-4-10: by id alone, for the two pairing-time routes that answer a caller with no session.
    async findPairing(pairingId) {
      const p = pairings.get(pairingId);
      // A *deep* copy. `{ ...p }` shares `proposals` and the objects inside it, which the real
      // stores never do — dynamo and postgres both decode a fresh structure per read. A service
      // that mutated a proposal in place therefore looked persisted here and was not persisted at
      // all in production, which is exactly how the app's confirmation was lost (RLY-5-36).
      return p ? structuredClone(p) : null;
    },
    async consumePairing(pairingId, { userId, orgId, nowIso = new Date().toISOString() } = {}) {
      const p = pairings.get(pairingId);
      if (!p) return null;
      if (p.orgId !== orgId || p.userId !== userId) return null;
      if (p.consumedAt) return null;
      if (new Date(p.expiresAt).getTime() <= new Date(nowIso).getTime()) return null;
      p.consumedAt = nowIso;
      return { ...p };
    },

    // RLY-4-11. Same four refusals both backends write — live, unconsumed ticket, list capped, the
    // same key replacing its own entry rather than adding a second.
    async putPairingProposal(pairingId, { orgId, proposal, maxProposals = 5, nowIso = new Date().toISOString() } = {}) {
      const p = pairings.get(pairingId);
      if (!p || p.orgId !== orgId) return null;
      if (p.consumedAt) return null;
      if (new Date(p.expiresAt).getTime() <= new Date(nowIso).getTime()) return null;
      const kept = (p.proposals || []).filter(x => x.deviceKeyId !== proposal.deviceKeyId);
      if (kept.length >= maxProposals) return null;
      p.proposals = [...kept, { ...proposal }];
      return { ...proposal };
    },
    async recordPairingResult(pairingId, { orgId, result } = {}) {
      const p = pairings.get(pairingId);
      if (!p || p.orgId !== orgId) return null;
      p.result = { ...result };
      return { ...p };
    },
    // One-time, and only to the proposal the human chose. RLY-4-12 (N2): what is claimed is the
    // right to mint, so the refusal both backends write is "already collected" rather than "no token
    // left there".
    async claimPairingResult(pairingId, { orgId, deviceKeyId, nowIso = new Date().toISOString() } = {}) {
      const p = pairings.get(pairingId);
      if (!p || p.orgId !== orgId) return null;
      const r = p.result;
      if (!r || r.deviceKeyId !== deviceKeyId || r.collectedAt) return null;
      p.result = { ...r, collectedAt: nowIso };
      return { ...p.result };
    },
    async purgeExpiredPairings({ beforeIso = new Date().toISOString(), limit = 5000 } = {}) {
      let purged = 0;
      for (const [id, p] of [...pairings.entries()]) {
        if (purged >= limit) break;
        if (new Date(p.expiresAt).getTime() < new Date(beforeIso).getTime()) {
          pairings.delete(id);
          purged += 1;
        }
      }
      return { pairings: purged, ttlManaged: false };
    },

    async createDevice(device) {
      devices.set(device.deviceId, { ...device });
      return { ...device };
    },
    async getDevice(orgId, deviceId) {
      const d = devices.get(deviceId);
      return d && inOrg(d, orgId) ? { ...d } : null;
    },
    async listDevicesByOwner(orgId, ownerUserId) {
      return [...devices.values()]
        .filter(d => d.ownerUserId === ownerUserId && inOrg(d, orgId))
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
        .map(d => ({ ...d }));
    },
    // RLY-4-11 (D4). Across owners on purpose: the question is "is this computer registered here",
    // and asking it within one owner is what left the first account's token behind.
    async listDevicesByKeyId(orgId, deviceKeyId) {
      if (!deviceKeyId) return [];
      return [...devices.values()]
        .filter(d => d.deviceKeyId === deviceKeyId && inOrg(d, orgId))
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
        .map(d => ({ ...d }));
    },
    async revokeDevice(orgId, deviceId, { revokedAt = new Date().toISOString() } = {}) {
      const d = devices.get(deviceId);
      if (!d || !inOrg(d, orgId)) return null;
      d.revokedAt = revokedAt;
      return { ...d };
    },
    // `expected`: written only while the stored list is still that one, as both real repos do.
    async setDeviceBrowsers(orgId, deviceId, browsers, { expected } = {}) {
      const d = devices.get(deviceId);
      if (!d || !inOrg(d, orgId)) return null;
      if (expected !== undefined && JSON.stringify(d.browsers || []) !== JSON.stringify(expected)) return null;
      d.browsers = browsers.map(b => ({ ...b }));
      return { ...d };
    },
    // `deviceName` is written only when the caller passes one, exactly as both real repos do
    // (RLY-5-72) — a heartbeat from a machine that was never named must not blank the name its
    // enrolment gave it.
    async touchDevice(orgId, deviceId, { lastSeenAt = new Date().toISOString(), deviceName } = {}) {
      const d = devices.get(deviceId);
      if (!d || !inOrg(d, orgId)) return null;
      d.lastSeenAt = lastSeenAt;
      if (deviceName !== undefined) d.deviceName = deviceName;
      return { ...d };
    },
  };
}

module.exports = { create };
