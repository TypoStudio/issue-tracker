// Creates the hidden system org (slug "_") on an existing install, the way a fresh install gets it
// at first signup: the GUIDE project, the public POLICY project with the privacy policy and terms
// of service docs (ko + en), and every platform admin as a member (anyone else holding an active
// system org membership is withdrawn). Idempotent — only what is
// missing is created, and existing projects/docs are never touched. The earliest platform admin is
// the author of the seeded content.
// Also reports (does not modify) orgs whose slug is now reserved for the policy pages
// (privacy, term, terms) — those would be shadowed by /privacy and /term(s) in the web app.
// Goes through the services, so DB_BACKEND picks DynamoDB or Postgres.
//
// Usage:
//   node scripts/backfill-system-org.js --dry-run   # print what would be done
//   node scripts/backfill-system-org.js             # create what is missing

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });

const isDryRun = process.argv.includes("--dry-run");
const POLICY_SLUGS = new Set(["privacy", "term", "terms"]);

async function main() {
  const { getRepos } = require("../src/repositories");
  const { ensureSystemOrg } = require("../src/services/systemOrgService");

  console.log(isDryRun ? "[DRY RUN — no writes]\n" : "[LIVE — writing]\n");

  const admins = (await getRepos().userRepo.listUsers())
    .filter((u) => u && u.platformRole === "platform_admin" && u.withdrawn !== true
      && u.actorType !== "agent" && u.actorType !== "device")
    .sort((a, b) => String(a.createdAt || "\uffff").localeCompare(String(b.createdAt || "\uffff"))); // undated last
  if (!admins.length) {
    console.error("No platform admin found — the seeded content needs an author. Promote a user first.");
    process.exitCode = 1;
    return;
  }
  const actor = admins[0];
  console.log(`Author: ${actor.UserID}${actor.name ? ` (${actor.name})` : ""}`);

  const summary = await ensureSystemOrg({ actorUserId: actor.UserID, dryRun: isDryRun });
  console.log(`System org: ${summary.orgId || "(new)"}`);
  console.log(`${isDryRun ? "Would create" : "Created"}: ${summary.created.join(", ") || "nothing"}`);
  console.log(`${isDryRun ? "Would add" : "Added"} members: ${summary.membersAdded.join(", ") || "none"}`);
  console.log(`${isDryRun ? "Would withdraw" : "Withdrew"} non-admin members: ${summary.membersWithdrawn.join(", ") || "none"}`);

  const clashing = (await getRepos().orgRepo.listOrgs())
    .filter((o) => o && o.deleted !== true && POLICY_SLUGS.has(String(o.slug || "").toLowerCase()));
  if (clashing.length) {
    console.log("\nOrgs whose slug is now reserved (rename them by hand — /privacy and /term(s) win in the web app):");
    for (const o of clashing) console.log(`  ${o.id}  slug=${o.slug}  name=${o.name || ""}`);
  }
}

// exit explicitly: the Postgres pool keeps the process alive otherwise.
main()
  .then(() => process.exit(process.exitCode || 0))
  .catch((err) => { console.error(err); process.exit(1); });
