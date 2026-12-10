// Adds the agent install guide (IST-92) to organizations seeded before it existed.
//
// The agent settings panel links to a docs search for "에이전트 설치", and that section is only in
// the guide docs seeded for new organizations. Per org this appends the section to the seeded
// "AI 에이전트" page, or creates one org document when that page is gone, then records the content
// version (`agentInstallGuide.version`) on the org so that version never runs for it again (a
// deleted document is not brought back). When the section text gets a new version, a copy still
// identical to an older shipped version is replaced; one the user edited is left alone.
// Goes through the services, so DB_BACKEND picks DynamoDB or Postgres.
//
// Usage:
//   node scripts/backfill-agent-install-guide.js --dry-run              # print what would be done
//   node scripts/backfill-agent-install-guide.js --org-id=org_xxxxx     # one organization
//   node scripts/backfill-agent-install-guide.js                        # every active organization

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });

const isDryRun = process.argv.includes("--dry-run");
const orgIdArg = (process.argv.find((a) => a.startsWith("--org-id=")) || "").split("=")[1] || null;

async function main() {
  const orgService = require("../src/services/orgService");
  const { ensureAgentInstallGuide } = require("../src/services/seedGuideDocs");

  console.log(isDryRun ? "[DRY RUN — no writes]\n" : "[LIVE — writing]\n");
  const orgIds = orgIdArg ? [orgIdArg] : (await orgService.listActiveOrgs()).map((o) => o.id);
  console.log(`Organizations: ${orgIds.length}\n`);

  const counts = {};
  let failed = 0;
  for (const orgId of orgIds) {
    try {
      const r = await ensureAgentInstallGuide(orgId, { dryRun: isDryRun });
      counts[r.action] = (counts[r.action] || 0) + 1;
      const where = r.code || r.docId || "";
      console.log(`  ${orgId}  ${r.action}${r.from ? ` (from v${r.from})` : ""}${r.reason ? ` (${r.reason})` : ""}${where ? `  ${where}` : ""}`);
    } catch (err) {
      failed++;
      console.log(`  ${orgId}  FAILED  ${err?.message || err}`);
    }
  }

  const summary = Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(", ") || "nothing";
  console.log(`\n${isDryRun ? "Would do" : "Done"}: ${summary}${failed ? `, failed=${failed}` : ""}`);
  if (failed) process.exitCode = 1;
}

// exit explicitly: the Postgres pool keeps the process alive otherwise.
main()
  .then(() => process.exit(process.exitCode || 0))
  .catch((err) => { console.error(err); process.exit(1); });
