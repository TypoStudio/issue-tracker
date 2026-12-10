// Seed ~20 sample documents (dev/demo data).
//
// Creates a small doc tree in the org space plus per-project docs through
// documentService (so codes/versions/links behave exactly like the app),
// then sprinkles a few comments and reactions.
//
// Usage (inside the api container or with api/.env pointing at your Dynamo):
//   node scripts/seed-doc-samples.js                 # org auto-detected when exactly one exists
//   node scripts/seed-doc-samples.js --org-id=org_x  # explicit org
//   node scripts/seed-doc-samples.js --user-email=me@example.com
//
// Not idempotent — running twice creates the docs again.

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, ScanCommand } = require("@aws-sdk/lib-dynamodb");

const orgIdArg = (process.argv.find((a) => a.startsWith("--org-id=")) || "").split("=")[1] || null;
const emailArg = (process.argv.find((a) => a.startsWith("--user-email=")) || "").split("=")[1] || null;

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || "us-east-1",
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

const ORG_TABLE = process.env.DYNAMODB_ORG_TABLE || "issue-tracker-org";
const USERS_TABLE = process.env.DYNAMODB_TABLE_NAME || "issue-tracker-users";

async function scanAll(TableName) {
  const items = [];
  let lastKey;
  do {
    const params = { TableName };
    if (lastKey) params.ExclusiveStartKey = lastKey;
    const { Items, LastEvaluatedKey } = await doc.send(new ScanCommand(params));
    if (Items) items.push(...Items);
    lastKey = LastEvaluatedKey;
  } while (lastKey);
  return items;
}

function pickOrgId(orgItems) {
  const ids = orgItems
    .filter((it) => typeof it.PK === "string" && it.SK === "METADATA" && it.id && it.PK === `ORG#${it.id}`)
    .map((it) => it.id);
  if (orgIdArg) {
    if (!ids.includes(orgIdArg)) throw new Error(`org not found: ${orgIdArg} (found: ${ids.join(", ") || "none"})`);
    return orgIdArg;
  }
  if (!ids.length) throw new Error("no org found — create an org first");
  if (ids.length > 1) console.log(`orgs found: ${ids.join(", ")} — using ${ids[0]} (override with --org-id=)`);
  return ids[0];
}

function pickUsers(userItems, orgId) {
  const users = userItems.filter(
    (u) =>
      typeof u.UserID === "string" &&
      !u.UserID.startsWith("TOKEN#") &&
      !u.UserID.startsWith("RL#") &&
      !u.UserID.startsWith("METER#") &&
      !u.UserID.startsWith("INVITE#") &&
      u.UserID !== "__healthcheck__" &&
      !u.withdrawn
  );
  if (!users.length) throw new Error("no user found — create an account first");
  // Prefer accounts that are active members of the target org.
  const isMember = (u) => (u.memberships || []).some((m) => m.orgId === orgId && !m.withdrawn);
  const members = users.filter(isMember);
  const pool = members.length ? members : users;
  let author = pool[0];
  if (emailArg) {
    const hit = users.find((u) => (u.email || u.UserID) === emailArg);
    if (!hit) throw new Error(`user not found: ${emailArg}`);
    author = hit;
  }
  return { author, others: pool.filter((u) => u.UserID !== author.UserID) };
}

const viewerOf = (u) => ({
  userId: u.UserID,
  userName: u.name || u.UserID,
  isManager: true,
  teamId: u.teamId || "",
});

// ── sample content ───────────────────────────────────────────────────────────

const p = (s) => `<p>${s}</p>`;
const h2 = (s) => `<h2>${s}</h2>`;
const h3 = (s) => `<h3>${s}</h3>`;
const ul = (...items) => `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>`;
const code = (s) => `<pre><code>${s}</code></pre>`;

// Org-space tree: parent title → children. `null` parent = root doc.
const ORG_DOCS = [
  {
    title: "온보딩 가이드",
    tags: ["온보딩", "가이드"],
    body:
      p("새로 합류한 분들을 위한 시작 가이드입니다. 아래 순서대로 진행하세요.") +
      h2("첫 주 체크리스트") +
      ul("계정 발급 및 2FA 설정", "개발 환경 셋업 문서 따라하기", "팀 소개 미팅 참석") +
      h2("주요 링크") +
      ul("이슈 트래커: 사이드바 참고", "위키: 지금 보고 있는 곳", "배포 대시보드: 운영팀 문의"),
    children: [
      {
        title: "계정과 보안",
        tags: ["온보딩", "보안"],
        body:
          p("사내 계정 정책과 보안 수칙을 정리했습니다.") +
          h2("계정 발급") +
          ul("이메일 계정은 입사일에 자동 발급됩니다", "개발 도구 계정은 리드에게 요청") +
          h2("보안 수칙") +
          ul("2FA 필수", "공용 PC 로그인 금지", "비밀번호는 6개월마다 갱신"),
      },
      {
        title: "팀 문화와 규칙",
        tags: ["온보딩", "문화"],
        body:
          p("우리 팀이 일하는 방식입니다.") +
          h2("커뮤니케이션") +
          ul("데일리 스탠드업 10:00", "비동기 우선 — 문서로 남기기", "회의는 아젠다 필수") +
          h2("휴가") +
          p("휴가는 캘린더에 등록 후 리드에게 알려주세요."),
      },
      {
        title: "근무 환경 안내",
        tags: ["온보딩"],
        body:
          p("사무실/원격 근무 관련 안내입니다.") +
          h2("원격 근무") +
          p("주 2회까지 자율 원격 근무가 가능합니다.") +
          h2("장비") +
          ul("노트북은 3년 주기 교체", "모니터/키보드는 총무팀에 신청"),
      },
    ],
  },
  {
    title: "개발 환경 셋업",
    tags: ["개발", "셋업"],
    body:
      p("로컬 개발 환경을 준비하는 방법입니다.") +
      h2("요구 사항") +
      ul("Node.js 20+", "Docker Desktop 또는 Colima", "Git") +
      h2("빠른 시작") +
      code("git clone &lt;repo&gt;\ndocker compose up --build"),
    children: [
      {
        title: "로컬 개발 (도커 없이)",
        tags: ["개발", "셋업"],
        body:
          h2("API") +
          code("cd api\nnpm install\nnpm run dev") +
          h2("Web") +
          code("cd web\nyarn install\nyarn dev") +
          p("API 엔드포인트는 <code>api/.env</code> 에서 설정합니다."),
      },
      {
        title: "도커 스택 구성",
        tags: ["개발", "도커"],
        body:
          p("docker compose 로 전체 스택이 뜹니다.") +
          h2("서비스 목록") +
          ul("api — Express 백엔드", "web — Vite 프론트", "dynamodb-local — 로컬 DB", "minio — 파일 저장소", "mailpit — 메일 캡처"),
      },
      {
        title: "배포 절차",
        tags: ["배포", "운영"],
        body:
          h2("배포 순서") +
          ul("main 브랜치에 머지", "CI 통과 확인", "배포 스크립트 실행", "헬스체크 확인") +
          h2("롤백") +
          p("문제가 생기면 직전 태그로 롤백 후 원인을 파악합니다."),
      },
    ],
  },
  {
    title: "회의록",
    tags: ["회의록"],
    body: p("주간 회의록 모음입니다. 하위 문서로 주차별 기록을 남깁니다."),
    children: [
      {
        title: "주간회의 2026-07-24",
        tags: ["회의록"],
        body:
          h2("참석") + p("전원") +
          h2("논의") + ul("위키 기능 1차 오픈 범위", "다음 릴리스 일정", "고객 피드백 공유") +
          h2("액션 아이템") + ul("위키 샘플 문서 작성", "릴리스 노트 초안"),
      },
      {
        title: "주간회의 2026-07-31",
        tags: ["회의록"],
        body:
          h2("참석") + p("전원") +
          h2("논의") + ul("위키 GitHub Docs 스타일 개편", "댓글/반응 기능 추가", "8월 로드맵") +
          h2("액션 아이템") + ul("위키 문서 이관 시작", "8월 목표 확정"),
      },
    ],
  },
  {
    title: "용어집",
    tags: ["참고"],
    body:
      p("사내에서 자주 쓰는 용어를 정리했습니다.") +
      h2("제품") +
      ul("스페이스 — 위키 문서가 속하는 조직/프로젝트 단위", "이슈코드 — <code>PREFIX-번호</code> 형식의 식별자", "릴리스 — 배포 단위") +
      h2("프로세스") +
      ul("스탠드업 — 데일리 공유 미팅", "포스트모템 — 장애 회고 문서"),
  },
  {
    title: "브랜딩 가이드",
    tags: ["디자인", "참고"],
    body:
      h2("로고 사용") +
      ul("최소 여백은 로고 높이의 1/2", "단색 배경에서는 흰색 로고 사용") +
      h2("컬러") +
      ul("Primary — 제품 UI 기준색", "Neutral — 텍스트/배경 계열") +
      p("자세한 토큰은 테마 문서를 참고하세요."),
  },
  {
    title: "장애 대응 플레이북",
    tags: ["운영", "장애"],
    body:
      h2("장애 등급") +
      ul("SEV1 — 전면 장애, 즉시 전파", "SEV2 — 주요 기능 장애", "SEV3 — 부분 기능 저하") +
      h2("대응 순서") +
      ul("상황 전파 및 담당 지정", "임시 조치(롤백 등)", "원인 분석", "포스트모템 작성") +
      h2("포스트모템 템플릿") +
      code("## 요약\n## 타임라인\n## 원인\n## 재발 방지"),
  },
  {
    title: "보안 점검 체크리스트",
    tags: ["보안", "운영"],
    visibility: "private",
    body:
      p("분기별 보안 점검 항목입니다. (작성자 전용 샘플)") +
      h2("점검 항목") +
      ul("의존성 취약점 스캔", "시크릿 로테이션", "접근 권한 리뷰", "백업 복구 테스트"),
  },
];

// Per-project docs (first two projects get these).
const PROJECT_DOCS = [
  {
    title: "아키텍처 개요",
    tags: ["아키텍처"],
    body:
      p("이 프로젝트의 전체 구조를 설명합니다.") +
      h2("구성 요소") +
      ul("프론트엔드 — Vue 3 + Vite", "백엔드 — Node.js + Express", "데이터 — DynamoDB / PostgreSQL") +
      h2("요청 흐름") +
      p("클라이언트 → API 라우터 → 서비스 → 리포지토리 순으로 흐릅니다."),
    children: [
      {
        title: "API 설계 원칙",
        tags: ["아키텍처", "API"],
        body:
          h2("응답 포맷") +
          code('{ "success": true, "data": { } }') +
          h2("원칙") +
          ul("REST 경로는 자원 중심으로", "에러는 error.code 로 구분", "라우트 변경 시 Swagger 갱신"),
      },
      {
        title: "데이터 모델",
        tags: ["아키텍처", "DB"],
        body:
          h2("테이블 구성") +
          p("도메인별 테이블 분리를 원칙으로 합니다.") +
          h3("키 설계") +
          ul("PK 는 파티션 단위", "SK prefix 로 항목 유형 구분"),
      },
    ],
  },
  {
    title: "릴리스 체크리스트",
    tags: ["릴리스"],
    body:
      h2("릴리스 전") +
      ul("변경사항 리뷰 완료", "테스트 통과", "릴리스 노트 작성") +
      h2("릴리스 후") +
      ul("헬스체크", "핵심 시나리오 스모크", "모니터링 확인"),
  },
  {
    title: "트러블슈팅 모음",
    tags: ["트러블슈팅"],
    body:
      h2("자주 겪는 문제") +
      h3("로컬에서 API 연결 실패") +
      p("<code>api/.env</code> 의 엔드포인트 설정을 확인하세요.") +
      h3("빌드 실패") +
      p("node_modules 를 지우고 다시 설치하면 해결되는 경우가 많습니다."),
  },
];

const SAMPLE_COMMENTS = [
  "정리 감사합니다! 온보딩 때 큰 도움이 됐어요.",
  "이 부분은 최신 내용으로 한번 더 업데이트가 필요할 것 같아요.",
  "체크리스트에 모니터링 항목도 추가하면 좋겠습니다.",
  "👍 신규 입사자에게 바로 공유했습니다.",
];

// ── main ─────────────────────────────────────────────────────────────────────

async function main() {
  const svc = require("../src/services/documentService");
  const issueSvc = require("../src/services/issueManagerService");

  const [orgItems, userItems] = await Promise.all([scanAll(ORG_TABLE), scanAll(USERS_TABLE)]);
  const orgId = pickOrgId(orgItems);
  const { author, others } = pickUsers(userItems, orgId);
  const viewer = viewerOf(author);
  console.log(`org: ${orgId}\nauthor: ${viewer.userName} (${viewer.userId})`);

  const created = [];
  async function createTree(spaceId, spec, parentId = null) {
    const docItem = await svc.createDoc(orgId, viewer, {
      spaceId,
      title: spec.title,
      bodyHtml: spec.body,
      bodyFormat: "html",
      parentId: parentId || undefined,
      visibility: spec.visibility || "org",
      tags: spec.tags || [],
    });
    created.push(docItem);
    console.log(`  + [${docItem.code}] ${docItem.title}${parentId ? " (하위)" : ""}`);
    for (const child of spec.children || []) await createTree(spaceId, child, docItem.id);
    return docItem;
  }

  console.log("\norg space:");
  for (const spec of ORG_DOCS) await createTree("org", spec);

  // Dev-style projects fit the sample docs best — skip CRM/guide projects.
  const projects = ((await issueSvc.getProjects(orgId)) || [])
    .filter((p) => p.template !== "crm" && p.prefix !== "GUIDE")
    .slice(0, 2);
  for (const [i, project] of projects.entries()) {
    console.log(`\nproject space: ${project.name} (${project.prefix})`);
    // First project gets the whole set, the second one a lighter set.
    const specs = i === 0 ? PROJECT_DOCS : PROJECT_DOCS.slice(1);
    for (const spec of specs) await createTree(project.id, spec);
  }

  // Comments + reactions on a few docs (author + up to 2 other users).
  const reactors = [author, ...others.slice(0, 2)];
  const targets = created.filter((d) => !d.parentId).slice(0, 4);
  console.log("\ncomments/reactions:");
  for (const [i, target] of targets.entries()) {
    const commenter = viewerOf(reactors[i % reactors.length]);
    await svc.addComment(orgId, target.spaceId, target.id, commenter, SAMPLE_COMMENTS[i % SAMPLE_COMMENTS.length]);
    for (const [j, u] of reactors.entries()) {
      await svc.setReaction(orgId, target.spaceId, target.id, viewerOf(u), (i + j) % 3 === 2 ? "dislike" : "like");
    }
    console.log(`  + [${target.code}] 댓글 1, 반응 ${reactors.length}`);
  }

  console.log(`\ndone — ${created.length} docs created.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
