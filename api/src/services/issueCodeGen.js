// Issue code numbering for the agent-facing creators.
//
// Mirrors the logic in the controller (issueController.createIssue) — the service layer has none,
// so it is reproduced here. It lives in its own module because more than one intent executor
// creates issues (create_issue_with_setup, create_ticket) and two copies would drift.

const issueSvc = require("./issueManagerService");

/**
 * @param existingIssues  every issue already in the project (issueSvc.getIssuesByProject)
 * @param prefix          project prefix, e.g. 'CS'
 * @param parent          parent issue when creating a sub-issue, else null
 * @param orgCodes        org-wide code set (issueSvc.getOrgIssueCodeSet) — codes taken in other
 *                        projects are skipped, because a moved or renamed project can hold one
 */
function generateIssueCode(existingIssues, { prefix, parent, orgCodes }) {
  if (parent) {
    const subCodes = existingIssues.filter(i => i.parentId === parent.id).map(i => {
      const parts = i.code.split("-");
      return parseInt(parts[parts.length - 1]) || 0;
    });
    const maxSub = subCodes.length ? Math.max(...subCodes) : 0;
    return issueSvc.nextUniqueCode(orgCodes, parent.code, maxSub + 1);
  }
  const topCodes = existingIssues.filter(i => !i.parentId && i.code?.startsWith(prefix + "-")).map(i => {
    const num = parseInt(i.code.replace(prefix + "-", ""));
    return isNaN(num) ? 0 : num;
  });
  const maxNum = topCodes.length ? Math.max(...topCodes) : 0;
  return issueSvc.nextUniqueCode(orgCodes, prefix, maxNum + 1);
}

module.exports = { generateIssueCode };
