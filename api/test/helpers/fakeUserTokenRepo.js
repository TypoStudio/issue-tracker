// In-memory userRepo, enough for the parts of authService the relay tests reach: looking a user up
// and minting, listing and destroying `itk_` API tokens (RLY-4-10).
//
// Only the token half is modelled faithfully — unknown keys on a token record are kept verbatim,
// because that is how both real backends behave (dynamo attributes, postgres `data` jsonb) and it
// is what `relayDeviceId` rides on. A fake that dropped them would make the device binding look
// like it worked while the production lookup found nothing.

// The token half on its own, for the relay suites that already have a `getById` fake of their own
// (rate counters, memberships) and only need somewhere for `approve` to put the credential.
function tokenStore() {
  const tokens = new Map();

  return {
    _tokens: tokens,

    async createToken(record) {
      tokens.set(record.tokenId, { ...record });
      return record;
    },
    async getToken(tokenId) {
      const t = tokens.get(tokenId);
      return t ? { ...t } : null;
    },
    async listTokensByUser(userId) {
      return [...tokens.values()].filter((t) => t.userId === userId).map((t) => ({ ...t }));
    },
    async deleteToken(tokenId) {
      tokens.delete(tokenId);
    },
    async updateTokenScopes(tokenId, scopes) {
      const t = tokens.get(tokenId);
      if (!t) return null;
      t.scopes = scopes;
      return { ...t };
    },
    touchTokenLastUsed() {
      return Promise.resolve();
    },
  };
}

function create(users = []) {
  const byId = new Map(users.map((u) => [u.userId, u]));
  return {
    ...tokenStore(),
    _users: byId,
    async getById(userId) {
      const user = byId.get(userId);
      if (!user) return null;
      return { ...user, memberships: (user.memberships || []).map((m) => ({ ...m })) };
    },
  };
}

module.exports = { create, tokenStore };
