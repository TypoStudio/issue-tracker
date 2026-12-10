// IST-9 — reverse lookup of CRM contacts by phone number, name or e-mail.
//
// Two things matter here and neither is the formatting. First, a number written four different ways
// is one number: an agent types what the caller said, not what the record holds. Second, the lookup
// is a list, so it must come back masked — a reverse search that answered with real numbers would be
// a bulk export with a search box on it.

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const { normalizePhone, matchesContact } = require("../src/utils/contactMatch");

const SERVICE = path.join(__dirname, "..", "src", "services", "accountService.js");
const CONTROLLER = path.join(__dirname, "..", "src", "controllers", "accountController.js");
const REPOS = path.join(__dirname, "..", "src", "repositories", "index.js");

// The same person, reachable at the same number — written the four ways the form will see.
const NOTATIONS = ["010-1234-5678", "010 1234 5678", "+82 10-1234-5678", "01012345678"];

const HONG = {
  id: "c1", accountId: "a1", orgId: "org1", name: "홍길동",
  phone: "010-1234-5678", phones: ["010-1234-5678"], email: "gildong@example.com",
};
const KIM = {
  id: "c2", accountId: "a2", orgId: "org1", name: "Kim Minsu",
  phone: "02-555-9876", phones: ["02-555-9876"], email: "kim@other.com",
};
const ACCOUNTS = { a1: "가나다상사", a2: "라마바테크" };

// Loads accountService against an in-memory accountRepo whose searchContacts is the real shared
// predicate — the backends only differ in how they fetch the rows, not in what matches.
function load(contacts) {
  const servicePath = require.resolve(SERVICE);
  const controllerPath = require.resolve(CONTROLLER);
  const reposPath = require.resolve(REPOS);
  const savedService = require.cache[servicePath];
  const savedController = require.cache[controllerPath];
  const savedRepos = require.cache[reposPath];
  delete require.cache[servicePath];
  delete require.cache[controllerPath];

  require.cache[reposPath] = {
    id: reposPath,
    filename: reposPath,
    loaded: true,
    exports: {
      getRepos: () => ({
        accountRepo: {
          searchContacts: async (_orgId, q) =>
            contacts
              .filter((c) => matchesContact(c, q))
              .map((c) => ({ contact: c, account: { id: c.accountId, name: ACCOUNTS[c.accountId] || "" } })),
        },
      }),
    },
  };

  const svc = require(servicePath);
  const ctrl = require(controllerPath);
  const restore = () => {
    delete require.cache[servicePath];
    delete require.cache[controllerPath];
    if (savedService) require.cache[servicePath] = savedService;
    if (savedController) require.cache[controllerPath] = savedController;
    if (savedRepos) require.cache[reposPath] = savedRepos;
    else delete require.cache[reposPath];
  };
  return { svc, ctrl, restore };
}

test("the four phone notations all normalize to one number", () => {
  const normalized = new Set(NOTATIONS.map(normalizePhone));
  assert.deepEqual([...normalized], ["01012345678"]);
});

test("any of the four notations finds a contact stored as any other", () => {
  for (const stored of NOTATIONS) {
    const contact = { ...HONG, phone: stored, phones: [stored] };
    for (const typed of NOTATIONS) {
      assert.ok(matchesContact(contact, typed), `typed ${typed} did not find stored ${stored}`);
    }
    // The tail four digits are what an agent usually has from a call log.
    assert.ok(matchesContact(contact, "5678"), `tail digits did not find stored ${stored}`);
  }
});

// The country code is only a country code when the input says so. This same normalizer runs over
// half-typed queries, so folding a leading 82 unconditionally would turn "8234" — the middle of a
// number, read off a call log — into "034" and answer "not registered".
test("a leading 82 is folded only when the input is really international", () => {
  const eightTwo = { ...HONG, phone: "010-8234-5678", phones: ["010-8234-5678"] };
  assert.ok(matchesContact(eightTwo, "8234"), "the middle digits of the number must match");
  assert.ok(matchesContact(eightTwo, "82"), "two digits are a fragment, not a country code");
  assert.equal(matchesContact(eightTwo, "8282"), false, "a fragment that is not in the number");
  for (const intl of ["+82 10-8234-5678", "0082 10 8234 5678", "+821082345678"]) {
    assert.ok(matchesContact(eightTwo, intl), `international notation did not match: ${intl}`);
  }
  assert.equal(normalizePhone("8234"), "8234");
  assert.equal(normalizePhone("82"), "82");
  // A fragment that merely starts with 00 is not an international access prefix.
  assert.equal(normalizePhone("0012"), "0012");
  assert.equal(normalizePhone("0082"), "0082");
  assert.equal(normalizePhone("+82 10-8234-5678"), "01082345678");
  assert.equal(normalizePhone("0082 10 8234 5678"), "01082345678");
  // Long enough to be a full international number even with no + or 00 in front of it.
  assert.equal(normalizePhone("821082345678"), "01082345678");
});

test("a name query does not match unrelated phone numbers", () => {
  assert.ok(matchesContact(KIM, "kim"), "the name itself must still match");
  assert.equal(matchesContact(HONG, "kim"), false, "a name query reached another contact's number");
  // A single digit is not a phone query — otherwise it would substring-match the whole address book.
  assert.equal(matchesContact(HONG, "1"), false);
  assert.ok(matchesContact(HONG, "12"), "two digits are enough to be a number");
});

test("e-mail matches case-insensitively", () => {
  assert.ok(matchesContact(HONG, "GILDONG@Example.com"));
  assert.equal(matchesContact(KIM, "gildong"), false);
});

test("the lookup response carries no unmasked phone, name or e-mail", async () => {
  const { svc, restore } = load([HONG, KIM]);
  try {
    const hits = await svc.searchContacts("org1", "5678");
    assert.equal(hits.length, 1);
    const [hit] = hits;
    assert.equal(hit.account.id, "a1");
    assert.equal(hit.account.name, "가나다상사");
    assert.equal(hit.contact.masked, true);
    assert.notEqual(hit.contact.name, HONG.name);
    assert.notEqual(hit.contact.email, HONG.email);
    assert.notEqual(hit.contact.phone, HONG.phone);
    for (const p of hit.contact.phones) assert.ok(!HONG.phones.includes(p), `phone leaked: ${p}`);
    // The raw number must not survive anywhere in the payload, in any notation.
    const wire = JSON.stringify(hits);
    for (const n of NOTATIONS) assert.ok(!wire.includes(n), `raw number on the wire: ${n}`);
    assert.ok(!wire.includes(HONG.name));
    assert.ok(!wire.includes(HONG.email));
  } finally {
    restore();
  }
});

test("a query shorter than two characters is rejected with 400", async () => {
  const { svc, restore } = load([HONG]);
  try {
    for (const bad of [undefined, null, "", "   ", "홍", "5", " 5 "]) {
      await assert.rejects(
        () => svc.searchContacts("org1", bad),
        (e) => e.statusCode === 400,
        `accepted a too-short query: ${JSON.stringify(bad)}`
      );
    }
  } finally {
    restore();
  }
});

// The cap is only meaningful if the twenty are the same twenty everywhere. The two backends return
// their rows in different orders, so the order has to be decided above them — otherwise the same
// query answers differently on dynamo than on postgres.
test("the lookup caps at twenty hits, ordered the same whatever order the repo returns", async () => {
  const many = Array.from({ length: 35 }, (_, i) => ({
    id: `c${String(i).padStart(2, "0")}`, accountId: "a1", orgId: "org1",
    name: `Contact ${String(i).padStart(2, "0")}`,
    phone: "010-1234-5678", phones: ["010-1234-5678"], email: `p${i}@example.com`,
  }));

  const forward = load(many);
  let first;
  try {
    const hits = await forward.svc.searchContacts("org1", "1234");
    assert.equal(hits.length, 20);
    first = hits.map((h) => h.contact.id);
  } finally {
    forward.restore();
  }

  const reversed = load([...many].reverse());
  try {
    const hits = await reversed.svc.searchContacts("org1", "1234");
    assert.deepEqual(hits.map((h) => h.contact.id), first, "a different repo order kept a different twenty");
  } finally {
    reversed.restore();
  }

  // Sorted by contact name, so the twenty are the first twenty by name and not an arbitrary slice.
  assert.deepEqual(first, many.slice(0, 20).map((c) => c.id));
});

// ?q=a&q=b parses to an array and ?q[x]=1 to an object. Both used to reach a string method on the
// service and answer 500; a malformed query is a bad request, not a server fault.
test("a non-string q is refused with 400 rather than crashing", async () => {
  const { ctrl, restore } = load([HONG]);
  try {
    for (const bad of [["a", "b"], { x: "1" }, undefined]) {
      let passed = null;
      const req = { activeOrgId: "org1", query: { q: bad } };
      const res = { json: () => assert.fail(`answered 200 for ${JSON.stringify(bad)}`) };
      await ctrl.lookupContacts(req, res, (e) => { passed = e; });
      assert.ok(passed, `nothing was raised for ${JSON.stringify(bad)}`);
      assert.equal(passed.statusCode, 400, `wrong status for ${JSON.stringify(bad)}`);
    }
  } finally {
    restore();
  }
});

test("both backends implement the same accountRepo contract", () => {
  const { REQUIRED_METHODS } = require("../src/repositories/contracts/runContractTests");
  const { REPO_NAMES } = require("../src/repositories/contracts/repoNames");
  assert.ok(REPO_NAMES.includes("accountRepo"));
  assert.ok(REQUIRED_METHODS.accountRepo.includes("searchContacts"));

  process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
  process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";
  const dynamo = require("../src/repositories/dynamo/accountRepo");
  const postgres = require("../src/repositories/postgres/accountRepo");
  for (const method of REQUIRED_METHODS.accountRepo) {
    assert.equal(typeof dynamo[method], "function", `dynamo accountRepo.${method}`);
    assert.equal(typeof postgres[method], "function", `postgres accountRepo.${method}`);
  }
  assert.deepEqual(Object.keys(dynamo).sort(), Object.keys(postgres).sort());
});
