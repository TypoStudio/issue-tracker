// IST-72: who may edit or delete an issue.
const test = require("node:test");
const assert = require("node:assert/strict");
const { canEdit, canDelete, isSelfWatchToggle, buildEditor } = require("../src/services/issueVisibility");

const ORG = "org_1";
const project = { id: "p1", teamId: "team_a", confidential: false };
const secret = { id: "p2", teamId: "team_a", confidential: true };
const issue = { id: "i1", projectId: "p1", reporterId: "rep", assigneeId: "main", assigneeIds: ["main", "sub"], watcherIds: ["w1"] };

function req({ userId, userRole = "member", orgRole = "member", teamId = "" }) {
  return {
    activeOrgId: ORG,
    user: { sub: userId },
    currentUser: { userId, teamId, memberships: [{ orgId: ORG, userRole, orgRole }] },
  };
}
const editor = (o) => buildEditor(req(o));

test("org managers edit everything, confidential included", () => {
  assert.equal(canEdit(issue, editor({ userId: "x", userRole: "master" }), project), true);
  assert.equal(canEdit(issue, editor({ userId: "x", orgRole: "owner" }), secret), true);
  assert.equal(canEdit(issue, editor({ userId: "x", orgRole: "admin" }), secret), true);
});

test("normal project: assignees and reporter edit, people off the team are view-only", () => {
  for (const uid of ["rep", "main", "sub"]) assert.equal(canEdit(issue, editor({ userId: uid }), project), true, uid);
  assert.equal(canEdit(issue, editor({ userId: "stranger", teamId: "team_b" }), project), false);
  assert.equal(canEdit(issue, editor({ userId: "stranger" }), project), false);
});

test("IST-95: any member of the project's team edits every issue in it", () => {
  assert.equal(canEdit(issue, editor({ userId: "mate", teamId: "team_a" }), project), true);
  assert.equal(canEdit(issue, editor({ userId: "lead", userRole: "leader", teamId: "team_a" }), project), true);
  assert.equal(canEdit(issue, editor({ userId: "lead", userRole: "leader", teamId: "team_b" }), project), false);
  // No team on the project → relation only, as before.
  assert.equal(canEdit(issue, editor({ userId: "mate" }), { ...project, teamId: "" }), false);
  assert.equal(canEdit(issue, editor({ userId: "lead", userRole: "leader" }), { ...project, teamId: "" }), false);
});

test("IST-95: deleting someone else's issue stays with the team leader", () => {
  assert.equal(canDelete(issue, editor({ userId: "mate", teamId: "team_a" }), project), false);
  assert.equal(canDelete(issue, editor({ userId: "lead", userRole: "leader", teamId: "team_a" }), project), true);
  assert.equal(canDelete(issue, editor({ userId: "rep", teamId: "team_a" }), project), true);
  assert.equal(canDelete(issue, editor({ userId: "main" }), project), true);
  assert.equal(canDelete(issue, editor({ userId: "x", orgRole: "admin" }), secret), true);
});

test("confidential project: relation counts only on the project's team", () => {
  const i = { ...issue, projectId: "p2" };
  assert.equal(canEdit(i, editor({ userId: "main", teamId: "team_a" }), secret), true);
  assert.equal(canEdit(i, editor({ userId: "main", teamId: "team_b" }), secret), false);
  assert.equal(canEdit(i, editor({ userId: "stranger", teamId: "team_b" }), secret), false);
  assert.equal(canEdit(i, editor({ userId: "mate", teamId: "team_a" }), secret), true);
  assert.equal(canDelete(i, editor({ userId: "mate", teamId: "team_a" }), secret), false);
  assert.equal(canDelete(i, editor({ userId: "main", teamId: "team_b" }), secret), false);
  assert.equal(canEdit(i, editor({ userId: "lead", userRole: "leader", teamId: "team_a" }), secret), true);
});

test("confidential project: an off-team reporter edits their own report but does not delete it", () => {
  const i = { ...issue, projectId: "p2" };
  assert.equal(canEdit(i, editor({ userId: "rep", teamId: "team_b" }), secret), true);
  assert.equal(canEdit(i, editor({ userId: "rep" }), secret), true);
  assert.equal(canDelete(i, editor({ userId: "rep", teamId: "team_b" }), secret), false);
  // A confidential project with no team has no team members at all; the reporter still edits.
  assert.equal(canEdit(i, editor({ userId: "rep" }), { ...secret, teamId: "" }), true);
  assert.equal(canEdit(i, editor({ userId: "main" }), { ...secret, teamId: "" }), false);
  // On the team, the reporter keeps both.
  assert.equal(canDelete(i, editor({ userId: "rep", teamId: "team_a" }), secret), true);
  // Someone else's report stays closed to an off-team member.
  assert.equal(canEdit({ ...i, reporterId: "other" }, editor({ userId: "rep", teamId: "team_b" }), secret), false);
});

test("a view-only user may add or remove only themselves as a watcher", () => {
  assert.equal(isSelfWatchToggle(issue, { watcherIds: ["w1", "me"] }, "me"), true);
  assert.equal(isSelfWatchToggle({ ...issue, watcherIds: ["w1", "me"] }, { watcherIds: ["w1"] }, "me"), true);
  assert.equal(isSelfWatchToggle(issue, { watcherIds: ["w1", "me"], projectId: "p1" }, "me"), true);
  assert.equal(isSelfWatchToggle(issue, { watcherIds: [] }, "me"), false); // removes someone else
  assert.equal(isSelfWatchToggle(issue, { watcherIds: ["w1", "me", "x"] }, "me"), false);
  assert.equal(isSelfWatchToggle(issue, { watcherIds: ["w1", "me"], status: "done" }, "me"), false);
  assert.equal(isSelfWatchToggle(issue, { watcherIds: ["w1", "me"], projectId: "p9" }, "me"), false);
});
