// Participant index backfill. Computes the "involved" people for existing issues — the reporter,
// comment authors and comment mentions, excluding assignees — and creates the participant pointers
// (Dynamo INVOLVED_REF / Postgres issue_participants).
//
// Background: the profile's "issues I'm involved in" is moving from a full org scan to the
// participant index, but the index is only populated by new activity (comments, mentions,
// creation) — so existing issues need this retroactive backfill.
// Until it completes, the frontend keeps its old activityUserName scan as a fallback.
//
// Properties: idempotent (addInvolvedRefs uses a conditional put / onConflict ignore), and it
// follows DB_BACKEND (dynamo or postgres) automatically.
// Assignees are excluded from participants because the separate ASSIGNEE index covers them
// (collectInvolvedUserIds).
// Legacy global projects (those without an orgId) are out of scope, since the org iteration never
// reaches them — this targets multi-tenant data.
//
// Usage:
//   node scripts/backfill-issue-participants.js --dry-run   # count only, no writes
//   node scripts/backfill-issue-participants.js             # create the pointers

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const isDryRun = process.argv.includes('--dry-run');
const svc = require('../src/services/issueManagerService');
const orgSvc = require('../src/services/orgService');
const { getRepos } = require('../src/repositories');

(async () => {
  const orgs = await orgSvc.listAllOrgs();
  let projectCount = 0, issueCount = 0, withInvolved = 0, pointerCount = 0;

  for (const org of orgs) {
    const orgId = org.orgId || org.id;
    if (!orgId) continue;
    let projects = [];
    try { projects = await svc.getProjects(orgId); } catch (e) { console.error(`getProjects(${orgId}) 실패:`, e?.message || e); continue; }
    for (const p of projects) {
      projectCount++;
      let issues = [];
      try { issues = await svc.getIssuesByProject(p.id); } catch (e) { console.error(`getIssuesByProject(${p.id}) 실패:`, e?.message || e); continue; }
      for (const issue of issues) {
        issueCount++;
        const uids = svc.collectInvolvedUserIds(issue);
        if (!uids.length) continue;
        withInvolved++;
        pointerCount += uids.length;
        if (isDryRun) continue;
        try {
          await getRepos().issueRepo.addInvolvedRefs(orgId, p.id, issue.id, uids);
        } catch (e) {
          console.error(`addInvolvedRefs(${p.id}/${issue.id}) 실패:`, e?.message || e);
        }
      }
    }
    console.log(`  org ${orgId}: projects=${projects.length}`);
  }

  console.log(`\n[${isDryRun ? 'DRY-RUN' : '완료'}] orgs=${orgs.length} projects=${projectCount} issues=${issueCount} 관여이슈=${withInvolved} 포인터=${pointerCount}`);
  process.exit(0);
})().catch(err => { console.error('백필 실패:', err); process.exit(1); });
