// startBefore counts an issue with only a due date as starting on it, so the timeline and calendar
// (startBefore = month end, endAfter = month start) keep requests that have no start date.
const { test } = require("node:test");
const assert = require("node:assert");

process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";
const { applyIssueFilters } = require("../src/services/issueManagerService");

const ISSUES = [
  { id: "both", startDate: "2026-11-03", endDate: "2026-11-10" },
  { id: "dueOnly", endDate: "2026-11-20" },
  { id: "dueLater", endDate: "2026-12-05" },
  { id: "none" },
];
const ids = (opts) => applyIssueFilters(ISSUES, opts).map((i) => i.id);

test("startBefore falls back to the due date when there is no start date", () => {
  assert.deepStrictEqual(ids({ startBefore: "2026-11-30" }), ["both", "dueOnly"]);
});

test("the timeline's month window keeps due-only issues inside it", () => {
  assert.deepStrictEqual(ids({ startBefore: "2026-11-30", endAfter: "2026-11-01" }), ["both", "dueOnly"]);
});
