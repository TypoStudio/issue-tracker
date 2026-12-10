// Masking and reason-gate invariants for personal data (CRM contacts).
//
// The point of these is the leak, not the formatting: a masked value must not still contain the
// original, and the reason gate must not accept an empty string — an unmask with no reason on record
// is exactly what the audit trail exists to prevent.

const test = require("node:test");
const assert = require("node:assert");

const { maskName, maskPhone, maskEmail, maskContact, maskContacts } = require("../src/services/privacyMask");
const { requireReason } = require("../src/services/privacyAudit");

test("names keep only the first and last character", () => {
  assert.equal(maskName("홍길동"), "홍*동");
  assert.equal(maskName("남궁민수"), "남**수");
  assert.equal(maskName("김철"), "김*");
  assert.equal(maskName("A"), "*");
  assert.equal(maskName(""), "");
  assert.equal(maskName(undefined), "");
});

test("phone numbers keep only the last four digits, separators intact", () => {
  assert.equal(maskPhone("010-1234-5678"), "***-****-5678");
  assert.equal(maskPhone("01012345678"), "*******5678");
  assert.equal(maskPhone("+82 10 1234 5678"), "+** ** **** 5678");
  // Too short to have anything worth keeping — mask all of it rather than expose the whole number.
  assert.equal(maskPhone("1234"), "****");
  assert.equal(maskPhone(""), "");
});

test("e-mail keeps two local characters and the domain", () => {
  assert.equal(maskEmail("gildong@example.com"), "gi*****@example.com");
  assert.equal(maskEmail("ab@x.com"), "a*@x.com");
  assert.equal(maskEmail("a@x.com"), "a*@x.com");
  assert.equal(maskEmail(""), "");
});

test("a masked contact carries none of the original values", () => {
  const raw = {
    id: "c1", accountId: "a1", name: "홍길동",
    phone: "010-1234-5678", phones: ["010-1234-5678", "02-555-9876"],
    email: "gildong@example.com", memo: "VIP",
  };
  const masked = maskContact(raw);
  assert.equal(masked.masked, true);
  assert.notEqual(masked.name, raw.name);
  assert.notEqual(masked.email, raw.email);
  for (const p of masked.phones) assert.ok(!raw.phones.includes(p), `phone leaked: ${p}`);
  // Identity and non-personal fields must survive, or the list stops being usable.
  assert.equal(masked.id, raw.id);
  assert.equal(masked.accountId, raw.accountId);
  assert.equal(masked.memo, raw.memo);
});

test("maskContacts leaves a non-array untouched", () => {
  assert.equal(maskContacts(undefined), undefined);
  assert.deepEqual(maskContacts([]), []);
});

test("an empty or whitespace reason is rejected with 400", () => {
  for (const bad of [undefined, null, "", "   ", "x"]) {
    assert.throws(
      () => requireReason(bad, "ko"),
      (e) => e.statusCode === 400 && e.errorCode === "PRIVACY_REASON_REQUIRED",
      `accepted a bad reason: ${JSON.stringify(bad)}`,
    );
  }
});

test("a valid reason comes back trimmed and length-capped", () => {
  assert.equal(requireReason("  FON-123 대응  ", "ko"), "FON-123 대응");
  assert.equal(requireReason("가".repeat(900), "ko").length, 500);
});
