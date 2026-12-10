const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validateHolidays, validateHolidayCountry, mergeImported, isValidDate } = require("../src/services/holidayService");

test("isValidDate rejects malformed and impossible dates", () => {
  assert.equal(isValidDate("2027-02-28"), true);
  assert.equal(isValidDate("2027-02-30"), false);
  assert.equal(isValidDate("2027-2-1"), false);
  assert.equal(isValidDate(20270101), false);
});

test("validateHolidays dedupes by date, sorts and defaults source to custom", () => {
  const out = validateHolidays([
    { date: "2027-03-01", name: "삼일절", source: "api" },
    { date: "2027-01-01", name: "신정" },
    { date: "2027-03-01", name: "삼일절(수정)", source: "custom" },
  ]);
  assert.deepEqual(out, [
    { date: "2027-01-01", name: "신정", source: "custom" },
    { date: "2027-03-01", name: "삼일절(수정)", source: "custom" },
  ]);
  assert.equal(validateHolidays([]), null);
  assert.equal(validateHolidays(null), null);
  assert.throws(() => validateHolidays([{ date: "nope" }]), (e) => e.errorCode === "INVALID_HOLIDAYS");
  assert.throws(() => validateHolidays("x"), (e) => e.errorCode === "INVALID_HOLIDAYS");
});

test("validateHolidayCountry uppercases two-letter codes", () => {
  assert.equal(validateHolidayCountry("kr"), "KR");
  assert.equal(validateHolidayCountry(""), null);
  assert.throws(() => validateHolidayCountry("KOR"), (e) => e.errorCode === "INVALID_HOLIDAY_COUNTRY");
});

test("mergeImported replaces that year's imported entries and keeps custom ones", () => {
  const existing = [
    { date: "2026-12-25", name: "Christmas", source: "api" },
    { date: "2027-01-01", name: "old", source: "api" },
    { date: "2027-05-05", name: "회사 지정", source: "custom" },
    { date: "2027-06-01", name: "창립기념일", source: "custom" },
  ];
  const imported = [
    { date: "2027-01-01", name: "신정", source: "api" },
    { date: "2027-05-05", name: "어린이날", source: "api" },
  ];
  const out = mergeImported(existing, 2027, imported);
  assert.deepEqual(out.map((h) => `${h.date}:${h.name}`).sort(), [
    "2026-12-25:Christmas", // other year untouched
    "2027-01-01:신정", // refreshed
    "2027-05-05:회사 지정", // custom wins the clash
    "2027-06-01:창립기념일",
  ]);
});
