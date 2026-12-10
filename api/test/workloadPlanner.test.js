// IST-65 — the examples written in the issue, pinned against the pure planner.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { planWorkload } = require("../src/services/workloadPlanner");

const MON = "2027-01-04"; // a Monday
const TUE = "2027-01-05";
const WED = "2027-01-06";
const FRI = "2027-01-08";
const NEXT_MON = "2027-01-11";
const NEXT_TUE = "2027-01-12";
const H = 60;

const cal = (overrides = {}, holidays = []) => ({ weekdays: [1, 2, 3, 4, 5], overrides, holidays: new Set(holidays) });
const issue = (id, priority, hours, date, extra = {}) => ({
  id, code: id, priority, workMinutes: hours * H, startDate: date, endDate: date, movable: true, assignedAt: extra.assignedAt || "2027-01-01T00:00:00Z", ...extra,
});
const plan = (issues, opts = {}) => planWorkload({ issues, cal: opts.cal || cal(), quotaMinutes: 8 * H, today: opts.today || MON });
const movesOf = (r) => Object.fromEntries(r.moves.map((m) => [m.id, `${m.to.startDate}~${m.to.endDate}`]));

test("1. same priority: the earlier assignment is split, today stays at 8h", () => {
  const r = plan([
    issue("A", "urgent", 4, MON, { assignedAt: "2027-01-01T01:00:00Z" }),
    issue("B", "urgent", 4, MON, { assignedAt: "2027-01-01T02:00:00Z" }),
    issue("C", "urgent", 2, MON, { isTarget: true }),
  ]);
  assert.deepEqual(movesOf(r), { A: `${MON}~${TUE}` });
  assert.deepEqual(r.overloadedDays, []);
});

test("2. exactly 8h is not an overload", () => {
  const r = plan([issue("A", "high", 4, MON), issue("B", "medium", 2, MON), issue("C", "medium", 2, MON, { isTarget: true })]);
  assert.deepEqual(r.moves, []);
});

test("3. a lower-priority new issue moves itself to the next work day", () => {
  const r = plan([issue("A", "urgent", 4, MON), issue("B", "urgent", 4, MON), issue("C", "low", 2, MON, { isTarget: true })]);
  assert.deepEqual(movesOf(r), { C: `${TUE}~${TUE}` });
});

test("4. mixed priorities: the lowest is split, keeping its start date and hours", () => {
  const r = plan([issue("A", "high", 4, MON), issue("B", "low", 4, MON), issue("C", "medium", 2, MON, { isTarget: true })]);
  assert.deepEqual(movesOf(r), { B: `${MON}~${TUE}` });
});

test("5. in-progress issues never move — the new issue does", () => {
  const r = plan([
    issue("A", "urgent", 4, MON, { movable: false }),
    issue("B", "urgent", 4, MON, { movable: false }),
    issue("C", "urgent", 2, MON, { isTarget: true }),
  ]);
  assert.deepEqual(movesOf(r), { C: `${TUE}~${TUE}` });
});

test("6. chain: today's pushed issue overfills tomorrow, which pushes the next one", () => {
  const r = plan([
    issue("M1", "medium", 4, MON, { assignedAt: "2027-01-01T03:00:00Z" }),
    issue("M2", "medium", 4, MON, { assignedAt: "2027-01-01T04:00:00Z" }),
    issue("M3", "medium", 4, TUE, { assignedAt: "2027-01-01T01:00:00Z" }),
    issue("M4", "medium", 4, TUE, { assignedAt: "2027-01-01T02:00:00Z" }),
    issue("U", "urgent", 4, MON, { isTarget: true }),
  ]);
  assert.deepEqual(movesOf(r), { M1: `${TUE}~${TUE}`, M3: `${WED}~${WED}` });
  assert.deepEqual(r.overloadedDays, []);
});

test("7. Friday overflow skips the weekend, and the assignee's day off after it", () => {
  const issues = () => [issue("A", "urgent", 8, FRI), issue("B", "low", 4, FRI, { isTarget: true })];
  assert.deepEqual(movesOf(plan(issues(), { today: FRI })), { B: `${NEXT_MON}~${NEXT_MON}` });
  assert.deepEqual(movesOf(plan(issues(), { today: FRI, cal: cal({ [NEXT_MON]: "off" }) })), { B: `${NEXT_TUE}~${NEXT_TUE}` });
});

test("org holidays are days off; a day marked work overrides them", () => {
  const issues = [issue("A", "urgent", 8, MON), issue("B", "low", 4, MON, { isTarget: true })];
  assert.deepEqual(movesOf(plan(issues, { cal: cal({}, [TUE]) })), { B: `${WED}~${WED}` });
  assert.deepEqual(movesOf(plan(issues, { cal: cal({ [TUE]: "work" }, [TUE]) })), { B: `${TUE}~${TUE}` });
});

test("half-day and quarter-day leave shrink the day to 4h and 6h", () => {
  const two = [issue("A", "high", 4, MON), issue("B", "low", 2, MON, { isTarget: true })];
  assert.deepEqual(movesOf(plan(two, { cal: cal({ [MON]: "half" }) })), { B: `${TUE}~${TUE}` });
  assert.deepEqual(plan(two, { cal: cal({ [MON]: "quarter" }) }).moves, []);
});

test("a multi-day issue fills the room left by single-day ones before anything moves", () => {
  // 8h on Monday plus 4h spread over Mon–Tue fits: the spread issue takes Tuesday.
  const r = plan([issue("A", "low", 8, MON), { ...issue("B", "high", 4, MON), endDate: TUE, isTarget: true }]);
  assert.deepEqual(r.moves, []);
});

test("issues without hours or dates, and ones already over, are ignored", () => {
  const r = plan([
    issue("A", "urgent", 8, MON),
    { ...issue("B", "low", 4, MON), workMinutes: 0 },
    { ...issue("C", "low", 4, null), endDate: null },
    issue("D", "low", 8, "2027-01-01"),
  ]);
  assert.deepEqual(r.moves, []);
});

test("an overload nothing can fix is reported, not looped on", () => {
  const r = plan([
    issue("A", "urgent", 8, MON, { movable: false }),
    issue("B", "urgent", 4, MON, { movable: false, isTarget: true }),
  ]);
  assert.deepEqual(r.moves, []);
  assert.deepEqual(r.overloadedDays, [{ date: MON, capacity: 480, load: 720 }]);
  assert.ok(r.unresolved.length >= 1);
});
