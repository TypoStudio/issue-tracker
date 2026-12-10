# @simple-tracker/agent

An onboarding CLI that connects an AI client to an Issue Tracker host in one command.

> 한국어: [README.ko.md](./README.ko.md)

## Use

```bash
npx -y @simple-tracker/agent connect https://issuetracker.example.com
```

Options:

- `--client claude-code | claude-desktop | claude-cowork | cli-generic`
  (default: `claude-code`)
- `--scope "issues:read issues:write comments:write"`
  (the same values are the default)
- `--write-mcp <path>` — merge an `issue-tracker` entry straight into an MCP config file.
- `--print-token` — print the token. Off by default.
- `--allow-insecure` — allow `http://`, and only for a loopback host.
- `--allow-endpoint <origin>` — needed only when the manifest points at another origin. Repeatable.

## What it does

1. Reads `<host>/.well-known/issue-tracker-agent.json`.
2. Requests a device code from `POST /api/oauth/device/authorize`.
3. Opens a browser so the user can sign in, see which app is asking and for what,
   tick the permissions to allow, and approve or deny.
4. Polls `POST /api/oauth/device/token` until it receives the token.
5. Saves the token to an owner-only file
   (`~/.config/issue-tracker-agent/credentials.json`, mode 0600) and prints the
   MCP configuration JSON.

The granted token carries only the permissions the user ticked, which can be
narrower than `--scope` asked for, and expires after 30 days for an unverified
client. Privileged scopes (`issues:delete`, `webhooks:admin`, `triggers:admin`,
`agents:admin`, `config:admin`) are refused at step 2 unless the deployment has
registered the client with a secret and the CLI presents it.

## Transport policy

HTTPS only. `--allow-insecure` relaxes that for loopback hosts and nothing else. The
device, token and MCP endpoints the manifest names must be same-origin with the host
you connected to, unless you name the other origin with `--allow-endpoint <origin>`.
This is what keeps a network attacker from reading or rewriting the Device Flow and
the bearer token it ends in.

## Where the token goes

The token is not printed. It is written to a file only its owner can read.

- Default: `~/.config/issue-tracker-agent/credentials.json` (`%APPDATA%` on Windows),
  mode `0600`, one entry per host.
- `--write-mcp <path>` also merges the `issue-tracker` server entry into that MCP config file.
- `--print-token` puts it on screen, where your shell history and CI logs will keep it.

The install command the manifest supplies is no longer echoed with the token spliced
in: a command you are meant to copy and a credential should not share a trust boundary.

## Revoke a token

Use `/settings/agents` in the product, or:

```bash
curl -X DELETE https://.../api/auth/me/tokens/<tokenId> \
  -H "Authorization: Bearer <token from credentials.json>"
```

The `tokenId` is shown when the connection finishes.
