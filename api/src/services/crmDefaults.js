// CRM seed constants — taxonomies plus the CRM status set.
// Seeded on first creation of a CRM project, and only for what does not exist yet, so existing
// customizations survive. Used by issueManagerService.seedCrmDefaults.
// The classification keys (fault/transfer) are not hard-coded: KPIs read the semantic flags on
// each item (isFault/isTransfer) instead (§3.3).

// Taxonomy shape: { key, label:{ko,en}, levels(1|3), items:[{ key, label, [flags], children? }] }
const DEFAULT_CRM_TAXONOMIES = [
  {
    key: "channel",
    label: { ko: "문의 채널", en: "Channel" },
    levels: 1,
    items: [
      { key: "phone", label: { ko: "전화", en: "Phone" } },
      { key: "email", label: { ko: "이메일", en: "Email" } },
      { key: "remote", label: { ko: "원격지원", en: "Remote" } },
      { key: "visit", label: { ko: "방문", en: "Visit" } },
      { key: "channeltalk", label: { ko: "채널톡", en: "Channel Talk" } },
      { key: "s1", label: { ko: "에스원", en: "S-1" } },
      { key: "etc", label: { ko: "기타", en: "Other" } },
    ],
  },
  {
    key: "service_type",
    label: { ko: "서비스 종류", en: "Service Type" },
    levels: 1,
    items: [], // filled in by the organization itself
  },
  {
    key: "reception_type",
    label: { ko: "접수유형", en: "Reception Type" },
    levels: 1,
    items: [
      { key: "inquiry", label: { ko: "문의", en: "Inquiry" } },
      { key: "request", label: { ko: "요청", en: "Request" } },
      { key: "fault", label: { ko: "장애", en: "Fault" }, isFault: true },
    ],
  },
  {
    key: "resolution_method",
    label: { ko: "처리방법", en: "Resolution Method" },
    levels: 1,
    items: [
      { key: "immediate", label: { ko: "즉시해결", en: "Immediate" } },
      { key: "guide", label: { ko: "안내", en: "Guidance" } },
      { key: "remote", label: { ko: "원격지원", en: "Remote" } },
      { key: "config", label: { ko: "설정변경", en: "Config Change" } },
      { key: "transfer", label: { ko: "타부서이관", en: "Transfer" }, isTransfer: true },
      { key: "etc", label: { ko: "기타", en: "Other" } },
    ],
  },
  {
    key: "cause",
    label: { ko: "원인", en: "Cause" },
    levels: 1,
    items: [
      { key: "user", label: { ko: "사용자", en: "User" } },
      { key: "server", label: { ko: "서버", en: "Server" } },
      { key: "network", label: { ko: "네트워크", en: "Network" } },
      { key: "etc", label: { ko: "기타", en: "Other" } },
    ],
  },
  {
    key: "category",
    label: { ko: "분류(대/중/요청유형)", en: "Category" },
    levels: 3,
    items: [
      {
        key: "service_fault",
        label: { ko: "서비스장애", en: "Service Fault" },
        children: [
          { key: "outage", label: { ko: "서비스중단", en: "Outage" }, children: [] },
          { key: "slow", label: { ko: "지연/성능", en: "Latency" }, children: [] },
        ],
      },
      {
        key: "tech_support",
        label: { ko: "기술지원", en: "Technical Support" },
        children: [
          { key: "install", label: { ko: "설치/설정", en: "Install" }, children: [] },
          { key: "howto", label: { ko: "사용법", en: "How-to" }, children: [] },
        ],
      },
      {
        key: "claim",
        label: { ko: "클레임", en: "Claim" },
        children: [{ key: "complaint", label: { ko: "불만", en: "Complaint" }, children: [] }],
      },
      {
        key: "sales_request",
        label: { ko: "영업·요청", en: "Sales / Request" },
        children: [{ key: "quote", label: { ko: "견적/계약", en: "Quote" }, children: [] }],
      },
      {
        key: "general",
        label: { ko: "일반문의", en: "General" },
        children: [{ key: "etc", label: { ko: "기타", en: "Other" }, children: [] }],
      },
      {
        key: "transfer",
        label: { ko: "이관", en: "Transfer" },
        children: [{ key: "other_team", label: { ko: "타부서", en: "Other Team" }, children: [] }],
      },
    ],
  },
];

// CRM status set — the crm_ prefix avoids key collisions. crm_resolved/crm_closed carry
// category:'done' so they count toward completion totals.
// Statuses are org-scoped (shared across projects), so the frontend filters by the crm_ prefix
// according to the project template.
const DEFAULT_CRM_STATUS_OPTIONS = [
  { key: "crm_received", label: { ko: "접수", en: "Received" }, color: "#8490a5", category: "todo" },
  { key: "crm_in_progress", label: { ko: "처리중", en: "In Progress" }, color: "#336dfc", category: "doing" },
  { key: "crm_transferred", label: { ko: "타부서이관", en: "Transferred" }, color: "#f5a623", category: "doing" },
  // pausesSla stops the SLA clock while a ticket waits on someone else. It is a flag, not a key:
  // crmSla reads it off whichever statuses carry it. No settings screen exposes it yet — it is set
  // through the API (PUT /api/manage/config/statuses) until one does.
  { key: "crm_hold", label: { ko: "보류", en: "On Hold" }, color: "#e5a000", category: "doing", pausesSla: true },
  { key: "crm_resolved", label: { ko: "해결완료", en: "Resolved" }, color: "#22a352", category: "done" },
  { key: "crm_closed", label: { ko: "종결", en: "Closed" }, color: "#5b6b7c", category: "done" },
];

module.exports = { DEFAULT_CRM_TAXONOMIES, DEFAULT_CRM_STATUS_OPTIONS };
