/**
 * seed-crm-samples.js — creates sample CRM tickets, accounts and contacts for development.
 *
 * ⚠️ Everything here is fake (synthetic) data. Never put real customer information in it.
 * Usage: docker exec it-api node scripts/seed-crm-samples.js
 *   Finds a project with template==='crm' automatically and creates 5 accounts and 20 tickets in
 *   its org.
 */
require("dotenv").config({ path: require("path").join(__dirname, "../.env") });
const svc = require("../src/services/issueManagerService");
const { getRepos } = require("../src/repositories");

// Spread across the current month (the 1st through today), so the dashboard's default
// current-month view shows a varied set of values.
const NOW = new Date();
const DOM = Math.max(1, NOW.getDate());
const monthDate = (i, h = 10) =>
  new Date(NOW.getFullYear(), NOW.getMonth(), 1 + (i % DOM), h, 0, 0).toISOString();
const addH = (iso, h) => new Date(new Date(iso).getTime() + h * 3600 * 1000).toISOString();

// Fake accounts and contacts
const ACCOUNTS = [
  { name: "가나상사", contacts: [{ name: "김민준", phone: "010-1000-0001", email: "minjun@example.com" }] },
  { name: "다라테크", contacts: [{ name: "이서연", phone: "010-1000-0002", email: "seoyeon@example.com" }] },
  { name: "마바컴퍼니", contacts: [{ name: "박도윤", phone: "010-1000-0003", email: "doyoon@example.com" }] },
  { name: "사아물류", contacts: [{ name: "최지우", phone: "010-1000-0004", email: "jiwoo@example.com" }] },
  { name: "자차소프트", contacts: [{ name: "정하준", phone: "010-1000-0005", email: "hajun@example.com" }] },
];

// 20 synthetic samples. receivedAt is spread over roughly the last 35 days, and the done-family
// statuses get a resolvedAt.
const T = [
  { ch: "phone", rt: "inquiry", cat: ["general", "etc"], cause: "user", title: "로그인 방법 문의", st: "crm_resolved", rm: "guide", d: 33, h: 1.5 },
  { ch: "email", rt: "request", cat: ["sales_request", "quote"], cause: "user", title: "견적서 재발송 요청", st: "crm_resolved", rm: "immediate", d: 31, h: 0.5 },
  { ch: "remote", rt: "fault", cat: ["service_fault", "outage"], cause: "server", title: "서비스 접속 불가 (500 에러)", st: "crm_closed", rm: "config", d: 30, h: 3, misjudged: false },
  { ch: "channeltalk", rt: "inquiry", cat: ["tech_support", "howto"], cause: "user", title: "엑셀 내보내기 위치 문의", st: "crm_resolved", rm: "guide", d: 28, h: 0.3 },
  { ch: "phone", rt: "fault", cat: ["service_fault", "slow"], cause: "network", title: "화면 로딩이 매우 느림", st: "crm_resolved", rm: "remote", d: 26, h: 5 },
  { ch: "visit", rt: "request", cat: ["tech_support", "install"], cause: "user", title: "현장 설치 지원 요청", st: "crm_closed", rm: "remote", d: 25, h: 8 },
  { ch: "email", rt: "fault", cat: ["service_fault", "outage"], cause: "server", title: "결제 모듈 오류 신고", st: "crm_transferred", rm: "transfer", d: 22, h: null },
  { ch: "s1", rt: "fault", cat: ["service_fault", "outage"], cause: "network", title: "야간 경보 연동 장애", st: "crm_resolved", rm: "config", d: 20, h: 2, misjudged: true },
  { ch: "phone", rt: "inquiry", cat: ["general", "etc"], cause: "user", title: "비밀번호 초기화 문의", st: "crm_resolved", rm: "immediate", d: 18, h: 0.2 },
  { ch: "channeltalk", rt: "request", cat: ["sales_request", "quote"], cause: "user", title: "라이선스 추가 구매 상담", st: "crm_in_progress", rm: null, d: 15, h: null },
  { ch: "email", rt: "inquiry", cat: ["tech_support", "howto"], cause: "user", title: "API 연동 가이드 요청", st: "crm_resolved", rm: "guide", d: 13, h: 1 },
  { ch: "remote", rt: "fault", cat: ["service_fault", "slow"], cause: "server", title: "리포트 생성 지연", st: "crm_resolved", rm: "remote", d: 11, h: 4 },
  { ch: "phone", rt: "fault", cat: ["claim", "complaint"], cause: "user", title: "데이터 유실 클레임", st: "crm_hold", rm: null, d: 9, h: null },
  { ch: "channeltalk", rt: "inquiry", cat: ["general", "etc"], cause: "user", title: "모바일 앱 알림 설정 문의", st: "crm_resolved", rm: "guide", d: 8, h: 0.4 },
  { ch: "email", rt: "request", cat: ["tech_support", "install"], cause: "user", title: "SSO 설정 변경 요청", st: "crm_in_progress", rm: null, d: 6, h: null },
  { ch: "visit", rt: "fault", cat: ["service_fault", "outage"], cause: "network", title: "지점 네트워크 단절", st: "crm_transferred", rm: "transfer", d: 5, h: null },
  { ch: "phone", rt: "inquiry", cat: ["sales_request", "quote"], cause: "user", title: "요금제 변경 문의", st: "crm_received", rm: null, d: 3, h: null },
  { ch: "channeltalk", rt: "fault", cat: ["service_fault", "slow"], cause: "server", title: "대시보드 통계 오류", st: "crm_in_progress", rm: null, d: 2, h: null },
  { ch: "email", rt: "request", cat: ["general", "etc"], cause: "user", title: "계정 권한 조정 요청", st: "crm_received", rm: null, d: 1, h: null },
  { ch: "phone", rt: "fault", cat: ["service_fault", "outage"], cause: "server", title: "긴급: 로그인 전면 불가", st: "crm_received", rm: null, d: 0, h: null, misjudged: false },
];

const DONE = new Set(["crm_resolved", "crm_closed"]);

async function main() {
  const projects = await svc.getProjects();
  const crm = (projects || []).find((p) => p.template === "crm");
  if (!crm) { console.error("template==='crm' 프로젝트가 없습니다. 먼저 CRM 프로젝트를 만드세요."); process.exit(1); }
  const orgId = (Array.isArray(crm.orgIds) && crm.orgIds[0]) || null;
  console.log(`CRM 프로젝트: ${crm.name} (${crm.id}) org=${orgId}`);

  const accountRepo = getRepos().accountRepo;
  const accIds = [];
  for (const a of ACCOUNTS) {
    const acc = await accountRepo.createAccount(orgId, { name: a.name });
    const contact = await accountRepo.createContact(orgId, acc.id, a.contacts[0]);
    accIds.push({ id: acc.id, contactId: contact.id });
    console.log(`  회사 생성: ${a.name}`);
  }

  // Issue code numbering: prefix-<current max + 1>, the same rule the controller uses.
  const prefix = crm.prefix || "OPS";
  const existing = await svc.getIssuesByProject(crm.id);
  let maxNum = 0;
  for (const i of existing) {
    if (i.parentId || !i.code || !i.code.startsWith(prefix + "-")) continue;
    const num = parseInt(i.code.replace(prefix + "-", ""), 10);
    if (!isNaN(num) && num > maxNum) maxNum = num;
  }

  let n = 0;
  for (let i = 0; i < T.length; i++) {
    const s = T[i];
    const acc = accIds[i % accIds.length];
    const code = `${prefix}-${++maxNum}`;
    const receivedAt = monthDate(i, 9 + (i % 8));
    const crmObj = {
      receivedAt,
      channel: s.ch,
      receptionType: s.rt,
      cause: s.cause,
      category: { major: s.cat[0], mid: s.cat[1] || "", request: "" },
      ...(s.rm ? { resolutionMethod: s.rm } : {}),
      ...(DONE.has(s.st) ? { resolutionNote: "샘플 처리 내용(합성 데이터)" } : {}),
      ...(s.misjudged ? { misjudgedFault: true } : {}),
    };
    const item = await svc.createIssue(crm.id, {
      code,
      title: s.title,
      description: `[샘플/합성] ${s.title} — 테스트용 더미 티켓입니다.`,
      accountId: acc.id,
      contactId: acc.contactId,
      status: s.st,
      priority: "medium",
      crm: crmObj,
    }, "sample-seed", { userId: null, type: "device" });

    // For the done-family statuses, set resolvedAt directly to receivedAt plus the handling time
    // (the import-exception path). issue.sla is cleared in the same write for the same reason:
    // the sample never went through the status transitions, so the facts createIssue stamped
    // (a first response at seeding time) are fiction. Cleared, the ticket reads as "no data".
    if (DONE.has(s.st) && s.h != null) {
      await svc.updateIssueRaw(crm.id, item.id, { resolvedAt: addH(receivedAt, s.h), sla: null });
    }
    n++;
    console.log(`  티켓 ${n}/${T.length}: ${item.code} ${s.title} [${s.st}]`);
  }
  console.log(`\n완료: 회사 ${accIds.length}개 · 티켓 ${n}개 생성(전부 합성 데이터).`);
}

main().then(() => process.exit(0)).catch((e) => { console.error("실패:", e); process.exit(1); });
