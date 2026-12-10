/**
 * import-crm-csv.js — imports a CRM inquiry ledger (CSV) into issues, accounts and contacts.
 *
 * ⚠️ Personal data warning: the source ledger may contain real customer names and contact details.
 *    - Do not put the CSV file into a committed or shared repository.
 *    - This script only reads the CSV you pass on the command line and leaves nothing behind in
 *      the repository.
 *
 * Usage (dry-run by default — no writes):
 *   DB_BACKEND=postgres node scripts/import-crm-csv.js --file=./ledger.csv \
 *     --org-id=<orgId> --project-id=<crmProjectId>
 *   To import for real: add --commit to the command above.
 *
 * Behavior:
 *   - Maps the (Korean) CSV headers to system fields (§1). Accounts and contacts are
 *     find-or-created from the company and contact names.
 *   - Classification, channel and similar columns are matched against the org taxonomy by
 *     label (ko/en) or key, and the key is stored. Unmatched values are reported.
 *   - After createIssue, resolvedAt is set directly with updateIssueRaw — bypassing the status
 *     transition, as an import-only exception. The SLA facts (issue.sla) the create path stamped
 *     from that same non-transition are cleared in the same write: the ledger has no first-response
 *     or hold record, so an imported row must read as "no data", not as a months-long response.
 *   - Idempotent: an importKey built from (projectId, receivedAt, company name, hash of the
 *     inquiry text) lets it skip issues that already exist.
 */

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });
const fs = require("fs");
const crypto = require("crypto");

const svc = require("../src/services/issueManagerService");
const { getRepos } = require("../src/repositories");
const accountRepo = () => getRepos().accountRepo;

const argOf = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || "").split("=")[1] || null;
const COMMIT = process.argv.includes("--commit");
const FILE = argOf("file");
const ORG_ID = argOf("org-id");
const PROJECT_ID = argOf("project-id");

// CSV header → field. Several aliases are accepted, compared after trimming.
const HEADER_ALIASES = {
  receivedAt: ["접수 일시", "접수일시"],
  channel: ["문의 방법", "문의방법", "채널"],
  serviceType: ["서비스 종류", "서비스종류"],
  company: ["회사명", "고객사", "회사"],
  contactName: ["고객담당자명", "담당자명", "담당자"],
  contactPhone: ["연락처", "전화번호", "휴대전화"],
  catMajor: ["대분류"],
  catMid: ["중분류"],
  catRequest: ["요청유형", "요청 유형"],
  receptionType: ["접수유형", "접수 유형"],
  cause: ["문의종류/원인", "문의종류", "원인"],
  content: ["접수내용", "문의내용", "내용"],
  resolvedAt: ["처리완료 일시", "처리완료일시", "완료일시"],
  handler: ["처리자", "담당처리자"],
  resolutionMethod: ["처리방법"],
  status: ["처리결과/처리상태", "처리상태", "처리결과"],
  resolutionNote: ["처리내용"],
};

// ── Minimal CSV parser (RFC4180-ish: handles quotes, commas and newlines) ──
function parseCsv(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  const src = text.replace(/^﻿/, ""); // strip the BOM
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\r") { /* skip */ }
    else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}

const norm = (s) => String(s || "").trim().replace(/\s+/g, " ");

function buildHeaderIndex(headers) {
  const idx = {};
  const trimmed = headers.map((h) => norm(h));
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const pos = trimmed.findIndex((h) => aliases.some((a) => norm(a) === h));
    if (pos >= 0) idx[field] = pos;
  }
  return idx;
}

function labelKo(node) {
  return typeof node.label === "string" ? node.label : (node.label && (node.label.ko || node.label.en)) || node.key;
}

// A taxonomy value (label or key) → key. Matches against the flattened items tree; null when
// nothing matches.
function resolveTaxKey(tax, value) {
  const v = norm(value);
  if (!v || !tax) return null;
  const flat = [];
  const walk = (nodes) => (nodes || []).forEach((n) => { flat.push(n); if (n.children) walk(n.children); });
  walk(tax.items);
  const hit = flat.find((n) => n.key === v || norm(labelKo(n)) === v || (typeof n.label === "object" && norm(n.label.en) === v));
  return hit ? hit.key : null;
}

function toIso(v) {
  const s = norm(v);
  if (!s) return null;
  const d = new Date(s.replace(/\./g, "-").replace(/\//g, "-"));
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function importKeyOf(projectId, receivedAt, company, content) {
  const h = crypto.createHash("sha1").update(`${projectId}|${receivedAt || ""}|${norm(company)}|${norm(content)}`).digest("hex").slice(0, 16);
  return `csv:${h}`;
}

async function main() {
  if (!FILE || !ORG_ID || !PROJECT_ID) {
    console.error("필수 인자 누락: --file= --org-id= --project-id=");
    process.exit(1);
  }
  const mode = COMMIT ? "COMMIT(실제 쓰기)" : "DRY-RUN(쓰기 없음)";
  console.log(`[import-crm-csv] ${mode} file=${FILE} org=${ORG_ID} project=${PROJECT_ID}`);

  const rows = parseCsv(fs.readFileSync(FILE, "utf8"));
  if (rows.length < 2) { console.error("데이터 행이 없습니다."); process.exit(1); }
  const headers = rows[0];
  const idx = buildHeaderIndex(headers);
  const missing = ["company", "content"].filter((k) => idx[k] === undefined);
  if (missing.length) { console.error(`필수 컬럼 매핑 실패: ${missing.join(", ")} — 헤더: ${headers.join(" | ")}`); process.exit(1); }

  const [taxonomies, users, existing] = await Promise.all([
    svc.getTaxonomies(ORG_ID),
    require("../src/services/authService").getAllUsers(ORG_ID).catch(() => []),
    svc.getIssuesByProject(PROJECT_ID),
  ]);
  const tax = (key) => (taxonomies || []).find((t) => t.key === key) || null;
  const seenKeys = new Set((existing || []).map((i) => i.importKey).filter(Boolean));

  const cell = (r, field) => (idx[field] !== undefined ? r[idx[field]] : "");
  const userByName = new Map((users || []).map((u) => [norm(u.name), u.userId || u.id]));
  const unmatched = {}; // report of values that matched no taxonomy entry

  const accountCache = new Map(); // normalized company name → accountId

  async function findOrCreateAccount(name) {
    const key = norm(name).toLowerCase();
    if (accountCache.has(key)) return accountCache.get(key);
    const all = await accountRepo().listAccounts(ORG_ID);
    let acc = all.find((a) => norm(a.name).toLowerCase() === key);
    if (!acc && COMMIT) acc = await accountRepo().createAccount(ORG_ID, { name: norm(name) });
    const id = acc ? acc.id : `(new:${norm(name)})`;
    accountCache.set(key, id);
    return id;
  }
  async function findOrCreateContact(accountId, name, phone) {
    if (!norm(name) || !COMMIT || String(accountId).startsWith("(new:")) return null;
    const list = await accountRepo().listContacts(ORG_ID, accountId);
    const hit = list.find((c) => norm(c.name).toLowerCase() === norm(name).toLowerCase());
    if (hit) return hit.id;
    const c = await accountRepo().createContact(ORG_ID, accountId, { name: norm(name), phone: norm(phone) });
    return c.id;
  }

  let created = 0, skipped = 0, dupes = 0;
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const company = cell(row, "company");
    const content = cell(row, "content");
    const receivedAt = toIso(cell(row, "receivedAt"));
    if (!norm(company) && !norm(content)) { skipped++; continue; }

    const importKey = importKeyOf(PROJECT_ID, receivedAt, company, content);
    if (seenKeys.has(importKey)) { dupes++; continue; }
    seenKeys.add(importKey);

    // Taxonomy mapping, collecting unmatched values for the report
    const mapTax = (taxKey, field) => {
      const rawVal = norm(cell(row, field));
      if (!rawVal) return "";
      const k = resolveTaxKey(tax(taxKey), rawVal);
      if (!k) { (unmatched[taxKey] = unmatched[taxKey] || new Set()).add(rawVal); return rawVal; }
      return k;
    };
    const channel = mapTax("channel", "channel");
    const serviceType = mapTax("service_type", "serviceType");
    const receptionType = mapTax("reception_type", "receptionType");
    const cause = mapTax("cause", "cause");
    const resolutionMethod = mapTax("resolution_method", "resolutionMethod");
    const catMajor = mapTax("category", "catMajor");
    const catMid = norm(cell(row, "catMid"));
    const catRequest = norm(cell(row, "catRequest"));

    const accountId = await findOrCreateAccount(company);
    const contactId = await findOrCreateContact(accountId, cell(row, "contactName"), cell(row, "contactPhone"));
    const handlerName = norm(cell(row, "handler"));
    const assigneeId = userByName.get(handlerName) || "";
    const resolvedAt = toIso(cell(row, "resolvedAt"));

    const crm = {
      ...(receivedAt ? { receivedAt } : {}),
      ...(channel ? { channel } : {}),
      ...(serviceType ? { serviceType } : {}),
      ...(receptionType ? { receptionType } : {}),
      ...(cause ? { cause } : {}),
      ...(resolutionMethod ? { resolutionMethod } : {}),
      ...(norm(cell(row, "resolutionNote")) ? { resolutionNote: norm(cell(row, "resolutionNote")) } : {}),
      ...(catMajor || catMid || catRequest ? { category: { major: catMajor, mid: catMid, request: catRequest } } : {}),
      ...(!assigneeId && handlerName ? { handlerName } : {}),
    };

    const title = norm(content).slice(0, 80) || norm(company) || `문의 ${r}`;

    if (!COMMIT) { created++; continue; }

    const issueData = {
      title, description: norm(content),
      accountId: String(accountId).startsWith("(new:") ? "" : accountId,
      ...(contactId ? { contactId } : {}),
      assigneeId, assigneeIds: assigneeId ? [assigneeId] : [],
      status: resolvedAt ? "crm_resolved" : "crm_received",
      crm, importKey,
    };
    const item = await svc.createIssue(PROJECT_ID, issueData, "csv-import", { userId: null, type: "device" });
    // Same import-only exception as resolvedAt above: createIssue stamps SLA facts from the
    // transition it just saw, which here is the import itself, so a ticket from March would claim
    // a months-long first response. The ledger carries no such record, so it is cleared and the
    // row counts as "no data" in the KPIs, exactly like tickets that predate the feature.
    if (resolvedAt) await svc.updateIssueRaw(PROJECT_ID, item.id, { resolvedAt, sla: null });
    created++;
  }

  console.log(`\n결과: ${COMMIT ? "생성" : "생성 예정"} ${created}건 · 중복 스킵 ${dupes}건 · 빈 행 ${skipped}건`);
  const unmatchedKeys = Object.keys(unmatched);
  if (unmatchedKeys.length) {
    console.log("\n⚠️ taxonomy 미매칭 값(임포트 전 분류체계에 추가 권장):");
    for (const k of unmatchedKeys) console.log(`  [${k}] ${[...unmatched[k]].join(", ")}`);
  }
  if (!COMMIT) console.log("\n(dry-run) 실제 임포트하려면 --commit 을 붙여 다시 실행하세요.");
}

main().then(() => process.exit(0)).catch((e) => { console.error("실패:", e); process.exit(1); });
