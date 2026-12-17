// emailTemplateService.js — manages, renders and sends the per-language templates for each kind of outbound mail.
//
// Storage is delegated to configRepo (backend abstraction). The org-scoped row wins, then the global one, then the built-in default.
//   dynamo  : PK=ORG#<orgId>#CONFIG (global fallback PK=CONFIG), SK=EMAILTPL#<key>#<lang> for the body and EMAILTPLENABLED#<key> for the on/off flag. Keys unchanged.
//   postgres: the email_templates table, where a NULL org_id is global and a NULL lang marks the on/off row.
// Deciding when to fall back to global or built-in stays in this service; the repo only receives an orgId or null.
// The built-in defaults live in emailTemplateDefaults.TEMPLATES.
//
// Resolution happens per record rather than per field: org row → global row → built-in.
// Substitution is a plain string replacement of {{key}}.

"use strict";

const { getRepos } = require("../repositories");
const { sendMail } = require("./emailService");
const { TEMPLATES, SUPPORTED_LANGS, DEFAULT_LANG, CATEGORIES } = require("./emailTemplateDefaults");
const { contentLang, SUPPORTED: UI_LANGS } = require("../i18n");

const configRepo = () => getRepos().configRepo;

// Whether a template is sent at all, independent of language: org row → global row → true by default.
async function getEnabled(orgId, key) {
  if (orgId) {
    const row = await configRepo().getEmailTemplateEnabled(orgId, key);
    if (row) return row.enabled !== false;
  }
  const g = await configRepo().getEmailTemplateEnabled(null, key);
  if (g) return g.enabled !== false;
  return true;
}

// Sets whether a template is sent, org-scoped and language-independent.
async function setEnabled(orgId, key, enabled) {
  assertKnown(key);
  await configRepo().setEmailTemplateEnabled(orgId, key, enabled !== false);
  return { key, enabled: enabled !== false };
}

// Normalizes a language code: a supported language passes through, something like 'ko-KR' matches on its prefix, and anything else yields null.
// A UI locale with no templates of its own (Japanese) reads the English templates rather than falling through to the org language.
function normalizeLang(l) {
  if (!l) return null;
  const s = String(l).toLowerCase();
  if (SUPPORTED_LANGS.includes(s)) return s;
  const base = s.split(/[-_]/)[0];
  if (SUPPORTED_LANGS.includes(base)) return base;
  return UI_LANGS.includes(base) ? contentLang(base) : null;
}

// The send language follows the org's emailLang setting, falling back to the default language when unset or unsupported.
async function resolveOrgLang(orgId) {
  if (!orgId) return DEFAULT_LANG;
  try {
    const org = await require("./orgService").getOrgById(orgId);
    const l = org && org.emailLang;
    if (l && SUPPORTED_LANGS.includes(l)) return l;
  } catch { /* fall back */ }
  return DEFAULT_LANG;
}

function assertKnown(key, lang) {
  if (!TEMPLATES[key]) {
    const err = new Error("errors.mail.unknown_template"); err.messageVars = { key };
    err.statusCode = 404; err.errorCode = "TEMPLATE_NOT_FOUND";
    throw err;
  }
  if (lang && !SUPPORTED_LANGS.includes(lang)) {
    const err = new Error("errors.mail.unsupported_lang"); err.messageVars = { lang };
    err.statusCode = 400; err.errorCode = "UNSUPPORTED_LANG";
    throw err;
  }
}

// Built-in defaults: without a requested language it uses the default one, and failing that the first supported language.
function builtinFor(key, lang) {
  const def = TEMPLATES[key];
  if (!def) return null;
  const i = def.i18n || {};
  const body = i[lang] || i[DEFAULT_LANG] || i[SUPPORTED_LANGS.find((l) => i[l])];
  if (!body) return null;
  return { subject: body.subject, html: body.html, text: body.text, enabled: true };
}

async function getRow(orgId, key, lang) {
  return configRepo().getEmailTemplate(orgId, key, lang);
}

// Resolves one template through org row → global row → built-in, reporting where it came from in `source`.
async function resolveTemplate(orgId, key, lang) {
  assertKnown(key, lang);
  const useLang = lang || DEFAULT_LANG;
  const builtin = builtinFor(key, useLang);

  if (orgId) {
    const orgRow = await getRow(orgId, key, useLang);
    if (orgRow) return shape(orgRow, "org", key, useLang, builtin);
  }
  const globalRow = await getRow(null, key, useLang);
  if (globalRow) return shape(globalRow, "global", key, useLang, builtin);

  if (!builtin) return null;
  return { key, lang: useLang, ...builtin, source: "builtin" };
}

function shape(row, source, key, lang, builtin) {
  return {
    key, lang, source,
    subject: row.subject ?? builtin?.subject ?? "",
    html: row.html ?? builtin?.html ?? "",
    text: row.text ?? builtin?.text ?? "",
  };
}

// The catalog for the settings screen: metadata for every template, the body resolved in the requested language, and whether it is overridden.
async function listCatalog(orgId, lang) {
  const useLang = lang || DEFAULT_LANG;
  const keys = Object.keys(TEMPLATES);
  const items = await Promise.all(keys.map(async (key) => {
    const def = TEMPLATES[key];
    const orgRow = orgId ? await getRow(orgId, key, useLang) : null;
    const resolved = await resolveTemplate(orgId, key, useLang);
    const enabled = await getEnabled(orgId, key);
    return {
      key,
      category: def.category,
      channel: def.channel,
      recipient: def.recipient,
      vars: def.vars || [],
      lang: useLang,
      subject: resolved?.subject || "",
      html: resolved?.html || "",
      text: resolved?.text || "",
      enabled, // whether the template is sent, per template and independent of language
      source: resolved?.source || "builtin",
      hasOrgOverride: !!orgRow,
    };
  }));
  return { categories: CATEGORIES, langs: SUPPORTED_LANGS, defaultLang: DEFAULT_LANG, items };
}

// Saves a body override, org-scoped and per language. The on/off flag is separate — see setEnabled.
async function putTemplate(orgId, key, lang, { subject, html, text } = {}) {
  assertKnown(key, lang);
  if (!lang) { const e = new Error("errors.mail.lang_required"); e.statusCode = 400; e.errorCode = "LANG_REQUIRED"; throw e; }
  return configRepo().putEmailTemplate(orgId, key, lang, { subject, html, text });
}

// Deleting the override restores the global row, or the built-in default.
async function deleteTemplate(orgId, key, lang) {
  assertKnown(key, lang);
  await configRepo().deleteEmailTemplate(orgId, key, lang);
}

// Substitutes {{key}}; undefined variables become an empty string.
function render(str, vars) {
  if (!str) return "";
  return String(str).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => {
    const v = vars && vars[k];
    return v === undefined || v === null ? "" : String(v);
  });
}

const SITE_NAME = () => process.env.SITE_NAME || "Issue Tracker";

// Resolve plus substitute. Common variables such as siteName are injected automatically. The on/off flag is not consulted here.
async function renderTemplate(orgId, key, lang, vars = {}) {
  const tpl = await resolveTemplate(orgId, key, lang);
  if (!tpl) return null;
  const merged = { siteName: SITE_NAME(), ...vars };
  return {
    subject: render(tpl.subject, merged),
    html: render(tpl.html, merged),
    text: render(tpl.text, merged),
  };
}

// Template-based sending.
// - Language precedence: an explicit lang → recipientLang (the recipient's own setting) → the org's emailLang → the default.
// - The on/off flag is per template key and language-independent; when off, sending is skipped.
// For best-effort sends the caller must wrap this in .catch so it cannot block the signup or issue flow.
async function sendTemplated({ orgId, key, lang, recipientLang, to, vars }) {
  if (!to) return { skipped: true, reason: "no-recipient" };
  if (!(await getEnabled(orgId, key))) return { skipped: true, reason: "disabled" };
  const useLang = normalizeLang(lang) || normalizeLang(recipientLang) || await resolveOrgLang(orgId);
  const rendered = await renderTemplate(orgId, key, useLang, vars);
  if (!rendered) return { skipped: true, reason: "no-template" };
  const result = await sendMail({
    to, subject: rendered.subject, html: rendered.html, text: rendered.text,
  });
  return { skipped: false, ...result };
}

// Test send — used by the settings screen to check the transport and rendering. It sends regardless of the on/off flag.
// Variables are filled with [varName] placeholders, except orgName which uses the real org name, and the result is returned as-is with nothing recorded.
async function sendTest({ orgId, key, lang, to }) {
  assertKnown(key, lang);
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(to).trim())) {
    const e = new Error("errors.mail.invalid_recipient");
    e.statusCode = 400; e.errorCode = "INVALID_RECIPIENT";
    throw e;
  }
  const useLang = normalizeLang(lang) || await resolveOrgLang(orgId);
  const def = TEMPLATES[key];
  const vars = {};
  for (const v of def.vars || []) vars[v] = `[${v}]`;
  if (orgId) {
    try {
      const org = await require("./orgService").getOrgById(orgId);
      if (org && org.name) vars.orgName = org.name;
    } catch { /* keep the dummy value */ }
  }
  const rendered = await renderTemplate(orgId, key, useLang, vars);
  if (!rendered) {
    const e = new Error("errors.mail.template_not_found");
    e.statusCode = 404; e.errorCode = "TEMPLATE_NOT_FOUND";
    throw e;
  }
  const result = await sendMail({
    to: String(to).trim(), subject: rendered.subject, html: rendered.html, text: rendered.text,
  });
  return { to: String(to).trim(), key, lang: useLang, subject: rendered.subject, ...result };
}

// For initial setup and backfills — writes the built-in defaults as org rows, or global ones.
// A conditional attribute_not_exists write keeps it idempotent and never overwrites an existing edit.
async function seedDefaults(orgId, { overwrite = false } = {}) {
  let written = 0, skipped = 0;
  for (const key of Object.keys(TEMPLATES)) {
    for (const lang of SUPPORTED_LANGS) {
      const builtin = builtinFor(key, lang);
      if (!builtin) { skipped += 1; continue; }
      const result = await configRepo().putEmailTemplate(
        orgId, key, lang,
        { subject: builtin.subject, html: builtin.html, text: builtin.text },
        { overwrite }
      );
      if (result) written += 1; else skipped += 1; // null means it already existed and was left alone
    }
  }
  return { written, skipped };
}

module.exports = {
  resolveTemplate,
  listCatalog,
  putTemplate,
  deleteTemplate,
  getEnabled,
  setEnabled,
  resolveOrgLang,
  renderTemplate,
  sendTemplated,
  sendTest,
  seedDefaults,
  render,
  SUPPORTED_LANGS,
  DEFAULT_LANG,
};
