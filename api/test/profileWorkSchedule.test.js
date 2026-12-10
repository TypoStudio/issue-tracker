// IST-65 — the personal work schedule on PATCH /api/auth/me: weekly work days + per-date exceptions.

const test = require("node:test");
const assert = require("node:assert");

process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";

const user = { UserID: "u1", name: "U", email: "u@example.test" };
const fakeUserRepo = {
  async getById(id) { return id === "u1" ? { ...user } : null; },
  async update(id, patch) { Object.assign(user, patch); return { ...user }; },
};
const reposModule = require("../src/repositories");
reposModule.getRepos = () => ({ userRepo: fakeUserRepo });

const authService = require("../src/services/authService");

test("defaults to Mon–Fri with no exceptions", async () => {
  const me = await authService.updateMyProfile("u1", { name: "U" });
  assert.deepEqual(me.workWeekdays, [1, 2, 3, 4, 5]);
  assert.deepEqual(me.workDayOverrides, {});
});

test("saves a Saturday work week and per-date exceptions", async () => {
  const me = await authService.updateMyProfile("u1", {
    workWeekdays: [6, 1, 2, 2, 3, 4, 5],
    workDayOverrides: { "2027-01-04": "off", "2027-01-05": "half", "2027-01-06": "quarter", "2027-01-09": "work" },
  });
  assert.deepEqual(me.workWeekdays, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(me.workDayOverrides, { "2027-01-04": "off", "2027-01-05": "half", "2027-01-06": "quarter", "2027-01-09": "work" });
});

test("rejects bad weekdays and bad exceptions", async () => {
  for (const workWeekdays of [[], [7], ["1"], "1"]) {
    await assert.rejects(() => authService.updateMyProfile("u1", { workWeekdays }), (e) => e.errorCode === "INVALID_WORK_WEEKDAYS");
  }
  for (const workDayOverrides of [{ "2027-02-30": "off" }, { "2027-01-04": "maybe" }, ["2027-01-04"]]) {
    await assert.rejects(() => authService.updateMyProfile("u1", { workDayOverrides }), (e) => e.errorCode === "INVALID_WORK_DAY_OVERRIDES");
  }
});
