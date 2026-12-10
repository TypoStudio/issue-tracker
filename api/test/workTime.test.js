// Work time parsing (IST-64). One day is 8 working hours; storage is integer minutes.

const test = require("node:test");
const assert = require("node:assert");

const { parseWorkTime, formatWorkTime, normalizeWorkMinutes, MAX_WORK_MINUTES } = require("../src/utils/workTime");

test("parses single units and combinations, 1d = 8h", () => {
  assert.equal(parseWorkTime("1h"), 60);
  assert.equal(parseWorkTime("10m"), 10);
  assert.equal(parseWorkTime("0.5h"), 30);
  assert.equal(parseWorkTime("0.5d"), 240);
  assert.equal(parseWorkTime("1d"), 480);
  assert.equal(parseWorkTime("1d 4h"), 720);
  assert.equal(parseWorkTime(" 1D4H30M "), 750);
  assert.equal(parseWorkTime("2 h"), 120);
});

test("rejects anything that is not entirely unit tokens", () => {
  for (const bad of ["", "abc", "1", "1x", "1d foo", "-1h", "1.h", "h"]) {
    assert.equal(parseWorkTime(bad), null, bad);
  }
});

test("formats minutes the way they are entered", () => {
  assert.equal(formatWorkTime(480), "1d");
  assert.equal(formatWorkTime(720), "1d 4h");
  assert.equal(formatWorkTime(750), "1d 4h 30m");
  assert.equal(formatWorkTime(30), "30m");
  assert.equal(formatWorkTime(0), "0m");
  assert.equal(formatWorkTime(parseWorkTime("1d 4h")), "1d 4h");
});

test("normalizeWorkMinutes accepts minutes or text and clears on empty", () => {
  const cases = [
    [{ workMinutes: "1d 4h" }, 720],
    [{ workMinutes: 90 }, 90],
    [{ workMinutes: "90" }, 90],
    [{ workMinutes: "" }, null],
    [{ workMinutes: null }, null],
  ];
  for (const [data, expected] of cases) {
    normalizeWorkMinutes(data);
    assert.equal(data.workMinutes, expected);
  }
  const untouched = { title: "x" };
  normalizeWorkMinutes(untouched);
  assert.ok(!("workMinutes" in untouched));
});

test("normalizeWorkMinutes rejects unreadable or out-of-range values with 400", () => {
  for (const bad of ["soon", -5, MAX_WORK_MINUTES + 1, { m: 1 }, Number.NaN]) {
    assert.throws(() => normalizeWorkMinutes({ workMinutes: bad }), (e) => e.statusCode === 400 && e.errorCode === "INVALID_WORK_TIME");
  }
});
