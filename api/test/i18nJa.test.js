// Japanese ('ja') as a UI locale.
// What this file pins down —
//   - t() reads ja first, then en, then ko, then the key itself;
//   - resolveLocale / resolveRequestLocale return 'ja' for a ja user or Accept-Language;
//   - contentLang(): content that only exists in ko/en (e-mail templates, policies, ops templates,
//     seeded data, org language) reads English for ja, Korean for anything unknown — as before;
//   - the consumers that pick a ko/en-only resource from a user/request locale give a Japanese user
//     the English one: e-mail templates (recipientLang), the policy page, the ops templates.

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const Module = require("node:module");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests-only-32b";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";

// E-mail goes to a recorder instead of a transport. Set before emailTemplateService is loaded,
// because it takes sendMail by destructuring.
const sent = [];
const emailServicePath = require.resolve("../src/services/emailService");
require.cache[emailServicePath] = {
  id: emailServicePath, filename: emailServicePath, loaded: true,
  exports: { sendMail: async (m) => { sent.push(m); return { transport: "test", delivered: true }; }, MAIL_FROM: "test@example.com" },
};

const i18n = require("../src/i18n");
const { t, resolveLocale, resolveRequestLocale, contentLang, CONTENT_LANGS } = i18n;
const emailTemplates = require("../src/services/emailTemplateService");
const { TEMPLATES } = require("../src/services/emailTemplateDefaults");
const orgService = require("../src/services/orgService");
const opsTemplates = require("../src/services/opsTemplates");
const opsSetup = require("../src/services/opsSetupService");
const publicController = require("../src/controllers/publicController");
const { getRepos } = require("../src/repositories");

// A private copy of the i18n module with its dictionaries exposed, so a test can take a key out of
// one language without touching the shared module.
function freshI18n() {
  const file = require.resolve("../src/i18n");
  const m = new Module(file, module);
  m.filename = file;
  m.paths = Module._nodeModulePaths(require("node:path").dirname(file));
  m._compile(`${fs.readFileSync(file, "utf8")}\nmodule.exports.__DICTIONARIES = DICTIONARIES;\n`, file);
  return m.exports;
}

// ── t() ──────────────────────────────────────────────────────────────────────────────────────────

test("t() reads Japanese when the ja dictionary has the key", () => {
  assert.strictEqual(t("errors.issue.not_found", "ja"), "課題が見つかりません");
  assert.strictEqual(t("errors.issue.not_found", "en"), "Issue not found");
});

test("t() falls back ja → en → ko → key", () => {
  const { t: tt, __DICTIONARIES: D } = freshI18n();
  const key = "errors.issue.not_found";
  delete D.ja[key];
  assert.strictEqual(tt(key, "ja"), D.en[key], "missing in ja reads English, not Korean");
  delete D.en[key];
  assert.strictEqual(tt(key, "ja"), D.ko[key], "missing in ja and en reads Korean");
  assert.strictEqual(tt("no.such.key", "ja"), "no.such.key");
  // en and ko keep their own fallback (straight to ko), untouched by the ja chain.
  assert.strictEqual(tt(key, "en"), D.ko[key]);
});

test("t() interpolates vars in Japanese", () => {
  assert.ok(t("errors.itk.ITK_KIND_UNSUPPORTED", "ja", { detail: "zip" }).includes("zip"));
});

test("resolveLocale / resolveRequestLocale accept ja; unknown still falls back to ko", () => {
  assert.strictEqual(resolveLocale("ja"), "ja");
  assert.strictEqual(resolveLocale("fr"), "ko");
  assert.strictEqual(resolveLocale(undefined), "ko");
  assert.strictEqual(resolveRequestLocale({ currentUser: { locale: "ja" }, headers: {} }), "ja");
  assert.strictEqual(resolveRequestLocale({ headers: { "accept-language": "ja-JP,ja;q=0.9" } }), "ja");
  assert.strictEqual(resolveRequestLocale({ currentUser: { locale: "en" }, headers: { "accept-language": "ja" } }), "en");
});

// ── contentLang() ────────────────────────────────────────────────────────────────────────────────

test("contentLang maps ja → en and keeps ko/en; anything else is ko as before", () => {
  assert.deepStrictEqual(CONTENT_LANGS, ["ko", "en"]);
  assert.strictEqual(contentLang("ko"), "ko");
  assert.strictEqual(contentLang("en"), "en");
  assert.strictEqual(contentLang("ja"), "en");
  for (const v of [undefined, null, "", "fr", "zh", "EN"]) assert.strictEqual(contentLang(v), "ko", String(v));
  // Every UI locale lands on a content language.
  for (const l of i18n.SUPPORTED) assert.ok(CONTENT_LANGS.includes(contentLang(l)), l);
});

// ── Consumers ────────────────────────────────────────────────────────────────────────────────────

// Templates resolve to the built-ins: no org/global rows, every template on.
function builtinTemplates(t) {
  const repo = getRepos().configRepo;
  t.mock.method(repo, "getEmailTemplateEnabled", async () => null);
  t.mock.method(repo, "getEmailTemplate", async () => null);
}

test("e-mail: a Japanese recipient gets the English template even in a Korean org", async (t) => {
  builtinTemplates(t);
  t.mock.method(orgService, "getOrgById", async () => ({ id: "org_ko", emailLang: "ko" }));
  const vars = { siteName: "Tracker" };
  const subjectOf = async (recipientLang) => {
    sent.length = 0;
    const r = await emailTemplates.sendTemplated({ orgId: "org_ko", key: "member.approved", recipientLang, to: "a@example.com", vars });
    assert.strictEqual(r.skipped, false);
    return sent[0].subject;
  };
  const en = emailTemplates.render(TEMPLATES["member.approved"].i18n.en.subject, vars);
  const ko = emailTemplates.render(TEMPLATES["member.approved"].i18n.ko.subject, vars);
  assert.notStrictEqual(en, ko);
  assert.strictEqual(await subjectOf("ja"), en);
  assert.strictEqual(await subjectOf("ja-JP"), en);
  // Unchanged: ko/en as asked, and no / an unknown recipient language follows the org language.
  assert.strictEqual(await subjectOf("ko"), ko);
  assert.strictEqual(await subjectOf("en"), en);
  assert.strictEqual(await subjectOf(undefined), ko);
  assert.strictEqual(await subjectOf("fr"), ko);
});

test("e-mail: templates still refuse ja as an explicit template language (no ja rows exist)", async () => {
  await assert.rejects(emailTemplates.putTemplate("org_ko", "member.approved", "ja", { subject: "x" }), (e) => e.errorCode === "UNSUPPORTED_LANG");
});

test("policy page: a Japanese request reads the English policy", async (t) => {
  const repo = getRepos().orgRepo;
  // No system org → the built-in default text.
  t.mock.method(repo, "getOrg", async () => null);
  t.mock.method(repo, "getOrgBySlug", async () => null);
  t.mock.method(repo, "listOrgs", async () => []);
  const call = async (req) => {
    let body = null;
    let err = null;
    await publicController.getPolicy(
      { params: { kind: "terms" }, query: {}, headers: {}, ...req },
      { json(b) { body = b; return this; }, status() { return this; } },
      (e) => { err = e; },
    );
    if (err) throw err;
    return body.data;
  };
  assert.strictEqual((await call({ headers: { "accept-language": "ja" } })).title, "Terms of Service");
  assert.strictEqual((await call({ currentUser: { locale: "ja" } })).title, "Terms of Service");
  assert.strictEqual((await call({ headers: { "accept-language": "en" } })).title, "Terms of Service");
  assert.notStrictEqual((await call({ headers: { "accept-language": "ko" } })).title, "Terms of Service");
  assert.strictEqual((await call({ query: { lang: "ko" }, headers: { "accept-language": "ja" } })).title,
    (await call({ headers: {} })).title, "an explicit ?lang wins");
});

test("ops templates: ja reads the English template texts, never undefined", () => {
  const en = opsSetup.listTemplates({ lang: "en" });
  const ja = opsSetup.listTemplates({ lang: "ja" });
  const ko = opsSetup.listTemplates({ lang: "ko" });
  assert.ok(ja.length > 0);
  assert.deepStrictEqual(ja, en);
  assert.notDeepStrictEqual(ko, en);
  for (const x of ja) for (const f of ["name", "summary", "audience"]) assert.strictEqual(typeof x[f], "string", `${x.id}.${f}`);

  assert.strictEqual(opsTemplates.describeCron("0 9 * * *", "ja"), opsTemplates.describeCron("0 9 * * *", "en"));
  const tpl = opsTemplates.listTemplates()[0];
  const role = tpl.roles[0];
  assert.strictEqual(opsTemplates.opsTriggerName(role, "ja"), opsTemplates.opsTriggerName(role, "en"));
  assert.strictEqual(opsTemplates.introOf(role, "ja"), opsTemplates.introOf(role, "en"));
  assert.strictEqual(opsTemplates.renderPrompt(tpl, role, "ja", {}), opsTemplates.renderPrompt(tpl, role, "en", {}));
  // Korean stays Korean.
  assert.notStrictEqual(opsTemplates.opsTriggerName(role, "ko"), opsTemplates.opsTriggerName(role, "en"));
});
