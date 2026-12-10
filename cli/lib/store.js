// Where the issued token goes.
//
// It used to go to stdout five times over — an export line, an install command, two MCP JSON
// blobs and a revoke curl. Terminal scrollback, CI logs and support transcripts all keep that,
// and the token is a 30-day credential. So the default is now a file only its owner can read,
// and printing it takes an explicit flag.

import { mkdir, writeFile, readFile, chmod, rename, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";

/// Follows XDG on Linux, the usual per-user config spots elsewhere. Not a system keychain: a
/// keychain write differs per platform and needs a matching read command to be useful, which is
/// more moving parts than an owner-only file buys back for a CLI that runs once.
export function configDir() {
  if (platform() === "win32") {
    return join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "issue-tracker-agent");
  }
  const xdg = process.env.XDG_CONFIG_HOME;
  return join(xdg || join(homedir(), ".config"), "issue-tracker-agent");
}

export function credentialsPath() {
  return join(configDir(), "credentials.json");
}

/// Write via a temp file and rename, so an interrupted write cannot leave a truncated one.
///
/// `mode` decides the permissions: 0o600 for a file this tool owns, and for a file that was
/// already there — an MCP client's own config — whatever it already had. Forcing 0o600 on
/// someone else's config would quietly change a deliberately group-readable file.
async function writeAtomic(path, text, { mode } = {}) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const keep = mode ?? (await stat(path).then((s) => s.mode & 0o777).catch(() => 0o600));
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, text, { mode: keep });
  // `mode` on writeFile only applies when the file is created, so set it explicitly — and
  // before the rename, since permissions travel with the inode.
  await chmod(tmp, keep);
  await rename(tmp, path);
}

/// File the token under its host, replacing whatever that host had before.
export async function saveCredentials({ host, token, scope, tokenId }) {
  const path = credentialsPath();
  let all = {};
  if (existsSync(path)) {
    try {
      all = JSON.parse(await readFile(path, "utf8")) || {};
    } catch {
      // A corrupt file should not block a fresh sign-in; it is a cache of credentials, and the
      // one we just issued is the credential that matters.
      all = {};
    }
  }
  all[host] = { token, scope: scope || null, tokenId: tokenId || null, savedAt: new Date().toISOString() };
  await writeAtomic(path, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
  return path;
}

/// Merge one HTTP MCP server entry into a client's config file, keeping the rest of it intact.
export async function writeMcpConfig(path, { name, endpoint, token }) {
  let doc = {};
  if (existsSync(path)) {
    const text = await readFile(path, "utf8");
    if (text.trim()) {
      try {
        doc = JSON.parse(text);
      } catch {
        throw new Error(`기존 MCP 설정을 JSON으로 읽을 수 없습니다: ${path}`);
      }
    }
  }
  doc.mcpServers = doc.mcpServers || {};
  doc.mcpServers[name] = {
    url: endpoint,
    headers: { Authorization: `Bearer ${token}` },
  };
  await writeAtomic(path, `${JSON.stringify(doc, null, 2)}\n`);
  return path;
}
