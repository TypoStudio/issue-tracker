const swaggerUi = require("swagger-ui-express");
const jwt = require("jsonwebtoken");

// ─── Common Schemas ───
const commonSchemas = {
  SuccessResponse: {
    type: "object",
    properties: {
      success: { type: "boolean", example: true },
      message: { type: "string", example: "ok" },
      data: {},
    },
  },
  ErrorResponse: {
    type: "object",
    properties: {
      success: { type: "boolean", example: false },
      message: { type: "string", example: "유효하지 않거나 만료된 토큰입니다." },
      error: {
        type: "object",
        properties: {
          code: { type: "string", example: "INVALID_TOKEN" },
        },
      },
    },
  },

  // Auth schemas
  SignupBody: {
    type: "object",
    required: ["userId", "password"],
    properties: {
      userId: { type: "string", example: "tester01" },
      password: { type: "string", example: "Password123!" },
      name: { type: "string", example: "Tester" },
      email: { type: "string", example: "tester@example.com" },
      phoneNumber: { type: "string", example: "010-1234-5678" },
      orgName: { type: "string", description: "첫 사용자(초기 설정)일 때 조직 생성용" },
      orgSlug: { type: "string", description: "첫 사용자(초기 설정)일 때 조직 식별자" },
      inviteToken: { type: "string", description: "비-첫사용자 가입 시 필요한 1회용 초대 토큰 (open 모드면 생략 가능)" },
    },
  },
  LoginBody: {
    type: "object",
    required: ["userId", "password"],
    properties: {
      userId: { type: "string", example: "tester01" },
      password: { type: "string", example: "Password123!" },
    },
  },
  GoogleLoginBody: {
    type: "object",
    required: ["idToken"],
    properties: {
      idToken: { type: "string", example: "eyJhbGciOi..." },
      mode: { type: "string", enum: ["login", "signup"], description: "기본 login. signup 일 때만 신규 계정 생성" },
      inviteToken: { type: "string", description: "signup 모드 + 초대 가입 시 토큰" },
    },
  },
  GoogleCodeLoginBody: {
    type: "object",
    required: ["code", "codeVerifier", "redirectUri"],
    properties: {
      code: { type: "string", description: "시스템 브라우저 리디렉션으로 받은 인가 코드" },
      codeVerifier: { type: "string", description: "PKCE verifier (RFC 7636)" },
      redirectUri: { type: "string", example: "https://issue.example.com/oauth", description: "인가 요청에 쓴 주소와 정확히 동일해야 한다" },
      mode: { type: "string", enum: ["login", "signup"], description: "기본 login. signup 일 때만 신규 계정 생성" },
      inviteToken: { type: "string", description: "signup 모드 + 초대 가입 시 토큰" },
    },
  },
  SlackLoginBody: {
    type: "object",
    required: ["code", "redirectUri"],
    properties: {
      code: { type: "string", example: "abcd.efgh.ijkl" },
      redirectUri: { type: "string", example: "https://your-domain.example.com/oauth/slack" },
      mode: { type: "string", enum: ["login", "signup"], description: "기본 login. signup 일 때만 신규 계정 생성" },
      inviteToken: { type: "string", description: "signup 모드 + 초대 가입 시 토큰" },
    },
  },
  UpdateProfileBody: {
    type: "object",
    properties: {
      name: { type: "string", example: "New Name" },
      email: { type: "string", example: "new@example.com" },
      phoneNumber: { type: "string", example: "010-9876-5432" },
      themeId: { type: "string", nullable: true, description: "활성 테마 ID (영숫자/-/_ 64자 이하)" },
      themeMode: { type: "string", enum: ["light", "dark"], nullable: true, description: "색 모드" },
      iconId: { type: "string", nullable: true, description: "활성 아이콘 팩 ID (영숫자/-/_ 64자 이하)" },
      issueViewMode: { type: "string", enum: ["auto", "modal", "page"], nullable: true, description: "이슈 상세 보기 모드 (auto 기본 | modal | page)" },
      emailNotify: { type: "boolean", nullable: true, description: "이슈 이벤트 메일 수신 opt-in. 기본 false." },
      notifyEvents: { type: "array", items: { type: "string", enum: ["assigned", "commented", "mentioned", "updated", "member"] }, nullable: true, description: "개인 웹훅/Slack/메일로 받을 이벤트 타입. member(회원 관련)는 마스터 전용. 미설정(null) 시 전체 수신." },
      workWeekdays: { type: "array", items: { type: "integer", minimum: 0, maximum: 6 }, nullable: true, description: "근무 요일(0=일 … 6=토). 기본 [1,2,3,4,5]. null 이면 기본값으로 되돌린다." },
      workDayOverrides: { type: "object", additionalProperties: { type: "string", enum: ["off", "half", "quarter", "work"] }, description: "날짜별 예외(YYYY-MM-DD → off 전일 휴무 | half 반일 휴무 | quarter 반반일(2h) 휴무 | work 근무). 통째로 교체, 최대 500개." },
    },
  },
  ChangePasswordBody: {
    type: "object",
    required: ["currentPassword", "newPassword"],
    properties: {
      currentPassword: { type: "string", example: "Password123!" },
      newPassword: { type: "string", example: "NewPassword456!" },
    },
  },
  DeleteAccountBody: {
    type: "object",
    required: ["currentPassword"],
    properties: {
      currentPassword: { type: "string", example: "NewPassword456!" },
    },
  },
  RequestResetBody: {
    type: "object",
    required: ["userId"],
    properties: {
      userId: { type: "string", example: "tester01" },
      email: { type: "string", example: "tester@example.com" },
    },
  },
  ResetPasswordBody: {
    type: "object",
    required: ["userId", "token", "newPassword"],
    properties: {
      userId: { type: "string", example: "tester01" },
      token: { type: "string", description: "이메일/링크로 전달된 일회성 재설정 토큰", example: "T3jTFDxsdag5VXhUifDsj..." },
      newPassword: { type: "string", example: "ResetPassword789!" },
    },
  },

  // API Token schemas
  ApiTokenInfo: {
    type: "object",
    properties: {
      id: { type: "string", example: "3f8a2b9c4d1e" },
      name: { type: "string", example: "CI Token" },
      prefix: { type: "string", example: "itk_3f8a2b9c" },
      createdAt: { type: "string", format: "date-time" },
      expiresAt: { type: "string", format: "date-time", nullable: true },
      lastUsedAt: { type: "string", format: "date-time", nullable: true },
    },
  },
  CreateApiTokenBody: {
    type: "object",
    required: ["name"],
    properties: {
      name: { type: "string", example: "CI Token" },
      expiresAt: {
        oneOf: [
          { type: "string", format: "date-time", example: "2027-01-01T00:00:00.000Z" },
          { type: "string", enum: ["never"], example: "never" },
          { type: "null" },
        ],
        description: "ISO8601 만료 일시. 'never' 또는 null이면 만료 안 함.",
      },
    },
  },
  CreateApiTokenResponse: {
    type: "object",
    properties: {
      token: { type: "string", example: "itk_3f8a2b9c4d1e_a1b2c3d4..." },
      info: { $ref: "#/components/schemas/ApiTokenInfo" },
    },
  },

  // Users schemas (admin)
  PublicUser: {
    type: "object",
    properties: {
      userId: { type: "string" },
      name: { type: "string", nullable: true },
      email: { type: "string", nullable: true },
      phoneNumber: { type: "string", nullable: true },
      approved: { type: "boolean" },
      userRole: { type: "string", enum: ["master", "leader", "user"] },
      teamId: { type: "string" },
      projectIds: { type: "array", items: { type: "string" } },
      color: { type: "string" },
      themeId: { type: "string", nullable: true, description: "활성 테마 ID" },
      themeMode: { type: "string", enum: ["light", "dark"], nullable: true, description: "색 모드" },
      iconId: { type: "string", nullable: true, description: "활성 아이콘 팩 ID" },
      issueViewMode: { type: "string", enum: ["auto", "modal", "page"], description: "이슈 상세 보기 모드 (auto 기본 | modal | page)" },
      emailNotify: { type: "boolean", description: "이슈 이벤트 메일 수신 opt-in. 기본 false." },
      notifyEvents: { type: "array", items: { type: "string", enum: ["assigned", "commented", "mentioned", "updated", "member"] }, nullable: true, description: "개인 웹훅/Slack/메일로 받을 이벤트 타입. member(회원 관련)는 마스터 전용. 미설정(null) 시 전체 수신." },
      workWeekdays: { type: "array", items: { type: "integer" }, description: "근무 요일(0=일 … 6=토). 기본 [1,2,3,4,5]." },
      workDayOverrides: { type: "object", additionalProperties: { type: "string", enum: ["off", "half", "quarter", "work"] }, description: "날짜별 예외(YYYY-MM-DD → off | half | quarter | work)." },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },

  // Org schemas (multi-tenant V2)
  Org: {
    type: "object",
    properties: {
      id: { type: "string", example: "org_1a2b3c4d5e6f" },
      slug: { type: "string", example: "acme" },
      name: { type: "string", example: "Acme Inc." },
      ownerUserId: { type: "string" },
      planTier: { type: "string", example: "free" },
      avatarColor: { type: "string", nullable: true, description: "아바타 배경색(이미지 없을 때). 미지정 시 id 해시 색.", example: "hsl(200 75% 50%)" },
      avatarKey: { type: "string", nullable: true, description: "아바타 이미지 S3 key (내부용)." },
      avatarUrl: { type: "string", nullable: true, description: "아바타 이미지 presigned GET URL (서버 파생, 7일)." },
      themeId: { type: "string", nullable: true, description: "화이트라벨 테마 ID(영숫자/-/_ 64자 이하). 미설정 시 null." },
      themeMode: { type: "string", enum: ["light", "dark"], nullable: true, description: "화이트라벨 색 모드. 미설정 시 null." },
      iconId: { type: "string", nullable: true, description: "화이트라벨 아이콘 팩 ID(영숫자/-/_ 64자 이하). 미설정 시 null." },
      archived: { type: "boolean", description: "보관(소프트 삭제) 여부. true 면 하드 삭제 가능." },
      archivedAt: { type: "string", format: "date-time", nullable: true },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  UpdateOrgBody: {
    type: "object",
    description: "전달된 필드만 갱신. avatarColor/avatarKey/themeId/themeMode/iconId 는 null(또는 빈 값) 로 해제.",
    properties: {
      name: { type: "string", example: "Acme Inc.", description: "1~80자" },
      avatarColor: { type: "string", nullable: true, example: "hsl(200 75% 50%)" },
      avatarKey: { type: "string", nullable: true, description: "업로드 URL 발급으로 받은 key" },
      themeId: { type: "string", nullable: true, description: "화이트라벨 테마 ID(영숫자/-/_ 64자 이하)", example: "default" },
      themeMode: { type: "string", enum: ["light", "dark"], nullable: true, description: "화이트라벨 색 모드", example: "light" },
      iconId: { type: "string", nullable: true, description: "화이트라벨 아이콘 팩 ID(영숫자/-/_ 64자 이하)", example: "lucide" },
      holidays: {
        type: "array",
        nullable: true,
        description: "조직 공휴일 목록. 통째로 교체되며 날짜별 1건으로 합쳐 정렬한다(최대 400개). source=api 는 가져온 항목, custom 은 직접 추가한 항목. 권한은 admin 등급.",
        items: { type: "object", properties: { date: { type: "string", example: "2027-01-01" }, name: { type: "string", example: "새해" }, source: { type: "string", enum: ["api", "custom"] } } },
      },
      holidayCountry: { type: "string", nullable: true, description: "공휴일을 가져올 국가 코드(ISO 3166-1 alpha-2)", example: "KR" },
      dailyQuotaHours: { type: "number", nullable: true, description: "하루 할당량(시간, 1~24, 0.5 단위). null 이면 기본 8h. 권한은 admin 등급.", example: 8 },
      desktopApp: {
        type: "object",
        nullable: true,
        description: "Simple Issue Tracker(데스크톱 앱) 다운로드 안내(옛 `relayApp` 은 IST-86-2 에서 이 필드로 합쳐 폐기). 전부 비우면 null 로 저장되고 사이드바 메뉴가 숨겨진다.",
        properties: {
          version: { type: "string", nullable: true, description: "표시용 버전(40자 이하)", example: "0.2.38" },
          macUrl: { type: "string", nullable: true, description: "macOS 설치 파일 주소(http/https)" },
          winUrl: { type: "string", nullable: true, description: "Windows 설치 파일 주소(http/https)" },
          releaseNotesUrl: { type: "string", nullable: true, description: "업데이트 이력 페이지 주소(http/https)" },
        },
      },
      downloadItems: {
        type: "array",
        nullable: true,
        maxItems: 20,
        description:
          "다운로드 화면의 추가 항목(모바일 앱·스토어 링크·사내 도구 등). 데스크톱 카드 아래에 배열 순서대로 보인다. " +
          "배열 통째로 교체되며 빈 배열/null 이면 해제된다. `id` 가 비어 있으면 서버가 채운다. 잘못된 타입·URL·초과 개수는 400 " +
          "`INVALID_DOWNLOAD_ITEM`/`TOO_MANY_DOWNLOAD_ITEMS`. 권한은 `desktopApp` 과 같은 admin 등급.",
        items: {
          type: "object",
          required: ["type", "title", "url"],
          properties: {
            id: { type: "string", description: "항목 ID(영숫자/-/_ 64자 이하). 비우면 서버가 부여" },
            type: { type: "string", enum: ["macos", "windows", "ios", "android", "linux", "web", "other"] },
            title: { type: "string", description: "카드 제목(1~80자)", example: "Simple Issue Tracker iOS" },
            version: { type: "string", nullable: true, description: "표시용 버전(40자 이하)" },
            url: { type: "string", description: "설치 파일 또는 스토어 주소(http/https, 2048자 이하)" },
          },
        },
      },
      envVars: {
        type: "object",
        nullable: true,
        description:
          "조직 환경변수. 클라이언트(웹·데스크탑·모바일)가 부팅 시 읽는 자유 키/값 맵으로, 서버 주소·기능 플래그를 설치마다 넣지 않고 여기 한 번만 둔다. " +
          "키는 영문/숫자/밑줄이며 숫자로 시작할 수 없다(64자 이하), 값은 2048자 이하, 최대 50개. 값이 빈 항목은 제거되고 전부 비우면 null 로 저장된다. " +
          "맵 통째로 교체 — 일부만 보내면 나머지 키는 지워진다. 변경은 platform_admin 만 할 수 있다. **조직 멤버 전체가 읽을 수 있으므로 비밀값은 넣지 않는다.**",
        additionalProperties: { type: "string" },
        example: { SUMMARY_BASE_URL: "https://helpdesk.example.com", FEATURE_VOICE_MEMO: "on" },
      },
      navMenu: {
        type: "object",
        nullable: true,
        description:
          "사이드바 탐색 메뉴 배치. `order` 는 내장 메뉴 키(dashboard·issues·timeline·release·team·docs·agents·crm-dashboard)와 커스텀 링크 id, 폴더 id 를 표시 순서대로 담고, " +
          "목록에 없는 메뉴는 클라이언트가 뒤에 붙인다. `links` 는 조직이 추가한 링크(최대 20개)이며 url 은 http(s) 또는 앱 내부 절대경로(`/downloads`). " +
          "`folders` 는 하위메뉴 묶음(최대 10개)으로 `children` 에 담긴 메뉴는 `order` 대신 폴더 안에 표시되며 폴더 중첩은 불가. 객체 통째로 교체된다.",
        properties: {
          order: { type: "array", items: { type: "string" }, example: ["issues", "dashboard", "link_help"] },
          folders: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string", description: "영숫자/-/_ 64자 이하", example: "folder_ops" },
                label: { type: "string", description: "40자 이하", example: "운영" },
                icon: { type: "string", description: "아이콘 키(기본 folder)", example: "folder" },
                children: { type: "array", items: { type: "string" }, description: "폴더에 담긴 메뉴 키/링크 id", example: ["release", "link_help"] },
              },
            },
          },
          links: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string", description: "영숫자/-/_ 64자 이하", example: "link_help" },
                label: { type: "string", description: "40자 이하", example: "헬프데스크" },
                url: { type: "string", example: "https://help.example.com" },
                icon: { type: "string", description: "아이콘 키(기본 link)", example: "globe" },
                newTab: { type: "boolean", default: true },
              },
            },
          },
        },
      },
    },
  },
  UpdateMemberRoleBody: {
    type: "object",
    required: ["orgRole"],
    properties: {
      orgRole: { type: "string", enum: ["owner", "admin", "member", "guest"], example: "member" },
    },
  },
  OrgAvatarUploadUrlBody: {
    type: "object",
    properties: {
      fileName: { type: "string", example: "logo.png" },
      contentType: { type: "string", example: "image/png" },
    },
  },
  OrgAvatarUploadUrlResult: {
    type: "object",
    properties: {
      uploadUrl: { type: "string", description: "presigned PUT URL (5분 만료). PUT 은 응답의 contentType 을 Content-Type 헤더로 그대로 보내야 한다(서명에 포함, 다르면 403)" },
      avatarKey: { type: "string", description: "업로드 후 PATCH 로 확정할 key" },
      contentType: { type: "string", description: "PUT 의 Content-Type 헤더로 그대로 보낼 값" },
    },
  },
  CreateOrgBody: {
    type: "object",
    required: ["slug"],
    properties: {
      slug: { type: "string", example: "acme", description: "영숫자·하이픈 1~30자, 끝은 영숫자" },
      name: { type: "string", example: "Acme Inc." },
      ownerUserId: { type: "string", description: "미지정 시 멤버 없는 조직으로 만든다. 단독버전에서는 호출한 platform_admin 이 owner·master 가 된다" },
    },
  },
  ChangeOrgSlugBody: {
    type: "object",
    required: ["slug"],
    properties: { slug: { type: "string", example: "acme-corp" } },
  },
  ArchiveOrgBody: {
    type: "object",
    properties: {
      archived: { type: "boolean", default: true, description: "true=보관, false=보관 해제. 미지정 시 true." },
    },
  },
  DeleteOrgResult: {
    type: "object",
    properties: {
      orgId: { type: "string" },
      deleted: { type: "object", additionalProperties: { type: "integer" }, description: "테이블별 삭제 항목 수" },
      membershipsRemoved: { type: "integer" },
      backupKey: { type: "string", example: "org-deletes/org_1a2b3c4d5e6f-2026-05-27T00:00:00.000Z.json" },
    },
  },

  // Domain schemas
  Team: {
    type: "object",
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      color: { type: "string", example: "#336dfc" },
      orgId: { type: "string", description: "소속 조직(단일). 생성 시 활성 조직(X-Org-Id) 자동 부여. 빈 값이면 전역(레거시) 팀" },
      order: { type: "integer" },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  Project: {
    type: "object",
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      prefix: { type: "string", example: "FON" },
      color: { type: "string", example: "#336dfc" },
      teamId: { type: "string" },
      webhookUrl: { type: "string" },
      template: { type: "string", enum: ["default", "crm"], description: "프로젝트 템플릿. 'crm' 이면 고객지원 티켓 모드(CRM 컬럼·상태셋·접수폼)" },
      maxFileSizeMb: { type: "integer", description: "프로젝트 첨부 한도(MB). 기본 3, 상한 MAX_UPLOAD_MB" },
      confidential: { type: "boolean", description: "비밀 프로젝트. true 면 이슈 조회에 row-level 가시성 적용: 작성자(reporterId)는 본인 이슈, leader 는 팀 이슈, master·owner·admin 은 전체. 모든 조회·검색·내보내기·통계·태그에 서버 강제" },
      orgIds: { type: "array", items: { type: "string" }, description: "소속 조직(단일 원소). 팀의 orgId 를 상속하거나 팀이 없으면 활성 조직으로 서버가 자동 도출(읽기 전용). 빈 배열이면 레거시 전역(모든 조직에서 보임)" },
      archived: { type: "boolean" },
      archivedAt: { type: "string", format: "date-time", nullable: true },
      order: { type: "integer" },
      createdBy: { type: "string", nullable: true },
      createdByName: { type: "string", nullable: true },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  IssueCrm: {
    type: "object",
    description: "CRM 티켓 확장 필드(issue.crm). 백엔드 화이트리스트와 키 일치. 값(channel/serviceType/receptionType/resolutionMethod 등)은 분류체계(taxonomy) 항목 key.",
    properties: {
      receivedAt: { type: "string", format: "date-time", description: "접수 일시(집계 기준; 미지정 시 createdAt 폴백)" },
      channel: { type: "string", description: "문의 채널 (taxonomy channel 항목 key)" },
      serviceType: { type: "string", description: "서비스 유형 (taxonomy service_type 항목 key)" },
      category: { type: "object", description: "분류(대/중/요청)", properties: { major: { type: "string" }, mid: { type: "string" }, request: { type: "string" } } },
      receptionType: { type: "string", description: "접수 유형 (taxonomy reception_type 항목 key)" },
      cause: { type: "string" },
      resolutionMethod: { type: "string", description: "해결 방법 (taxonomy resolution_method 항목 key)" },
      resolutionNote: { type: "string" },
      handlerName: { type: "string" },
      misjudgedFault: { type: "boolean", description: "오판된 장애 여부" },
      contactPhone: { type: "string", description: "이 티켓 접수에 사용된 담당자 연락처(Contact.phones 중 하나)" },
    },
  },
  Account: {
    type: "object",
    properties: {
      id: { type: "string" },
      orgId: { type: "string" },
      name: { type: "string" },
      memo: { type: "string" },
      serviceTypes: { type: "array", items: { type: "string" } },
      createdBy: { type: "string", nullable: true },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
      contacts: { type: "array", items: { $ref: "#/components/schemas/Contact" }, description: "상세 조회(GET /accounts/{id})에만 포함. 기본은 마스킹된 값" },
      contactsMasked: { type: "boolean", description: "contacts 가 마스킹 상태인지. reveal=1 로 조회하면 false" },
    },
  },
  Contact: {
    type: "object",
    properties: {
      id: { type: "string" },
      accountId: { type: "string" },
      orgId: { type: "string" },
      name: { type: "string" },
      phone: { type: "string", description: "대표 연락처(= phones[0]). 하위 호환 유지" },
      phones: { type: "array", items: { type: "string" }, description: "연락처 목록(복수 번호). 생성·수정 시 phones 를 주면 phone 은 자동으로 phones[0]" },
      email: { type: "string" },
      memo: { type: "string" },
      masked: { type: "boolean", description: "true 면 name·phone·phones·email 이 마스킹된 값. 목록 응답의 기본값" },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  Document: {
    type: "object",
    properties: {
      id: { type: "string" },
      orgId: { type: "string" },
      spaceId: { type: "string", description: "'org'(조직 공용) 또는 projectId" },
      title: { type: "string" },
      summary: { type: "string", description: "요약(최대 300자). 목록/검색 응답에서는 미지정 시 본문 발췌로 채워짐" },
      bodyHtml: { type: "string", description: "목록/검색 응답에는 미포함(메타만)" },
      bodyFormat: { type: "string", enum: ["html", "markdown"] },
      parentId: { type: "string", nullable: true, description: "페이지 트리 상위 문서" },
      order: { type: "number", description: "형제 간 정렬" },
      visibility: { type: "string", enum: ["org", "team", "private"] },
      teamIds: { type: "array", items: { type: "string" }, description: "visibility=team 일 때 대상 팀들" },
      code: { type: "string", description: "문서코드 (예: DEV-1, 조직 문서는 ORG-1)" },
      tags: { type: "array", items: { type: "string" } },
      likeCount: { type: "integer", description: "좋아요 수 (반응 변경 시 갱신되는 비정규화 카운터)" },
      dislikeCount: { type: "integer", description: "싫어요 수" },
      links: { type: "array", items: { type: "string" }, description: "본문에서 추출된 링크 대상 문서 id" },
      createdBy: { type: "string", nullable: true },
      createdByName: { type: "string", nullable: true },
      createdAt: { type: "string", format: "date-time" },
      updatedBy: { type: "string", nullable: true },
      updatedByName: { type: "string", nullable: true },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  DocumentVersion: {
    type: "object",
    properties: {
      docId: { type: "string" },
      spaceId: { type: "string" },
      ts: { type: "string", format: "date-time", description: "스냅샷 시각(버전 키)" },
      title: { type: "string" },
      bodyHtml: { type: "string", description: "버전 목록 응답에는 미포함(메타만)" },
      bodyFormat: { type: "string" },
      updatedBy: { type: "string", nullable: true },
      updatedByName: { type: "string", nullable: true },
    },
  },
  Issue: {
    type: "object",
    properties: {
      id: { type: "string" },
      code: { type: "string", example: "FON-123" },
      title: { type: "string" },
      description: { type: "string" },
      resolutionNote: { type: "string", description: "처리 결과. 본문과 별개로 상세 화면에 고정 렌더되는 진행/완료 상세(마크업 허용)" },
      resolution: { type: "string", nullable: true, description: "해결상태 key(조직 설정의 해결상태 옵션). status 와 별개 축 — 완료 상태로 전이할 때 필수이며 완료에서 되돌리면 자동 해제" },
      startDate: { type: "string" },
      endDate: { type: "string" },
      assigneeId: { type: "string" },
      assigneeIds: { type: "array", items: { type: "string" }, description: "보조 담당자 userId 목록" },
      watcherIds: { type: "array", items: { type: "string" }, description: "구독자(참조자) userId 목록. 이슈 변경·댓글 알림을 받는다" },
      reporterId: { type: "string" },
      type: { type: "string", enum: ["bug", "feature", "task", "improvement", "research"] },
      priority: { type: "string", enum: ["urgent", "critical", "high", "medium", "low"] },
      status: { type: "string", example: "in_progress" },
      progress: { type: "integer" },
      estimatePoints: { type: "integer" },
      workMinutes: { type: "integer", nullable: true, description: "작업시간(분). 하루=8h=480. 화면 표기는 `1d 4h`" },
      tags: { type: "array", items: { type: "string" } },
      projectId: { type: "string" },
      releaseId: { type: "string" },
      parentId: { type: "string" },
      activities: { type: "array", items: { type: "object" } },
      comments: { type: "array", items: { type: "object" } },
      attachments: { type: "array", items: { $ref: "#/components/schemas/Attachment" } },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  PagedIssues: {
    type: "object",
    properties: {
      items: { type: "array", items: { $ref: "#/components/schemas/Issue" } },
      page: { type: "integer", example: 1 },
      pageSize: { type: "integer", example: 20 },
      total: { type: "integer", example: 123 },
      totalPages: { type: "integer", example: 7 },
    },
  },
  Release: {
    type: "object",
    properties: {
      id: { type: "string" },
      code: { type: "string" },
      title: { type: "string" },
      projectId: { type: "string" },
      scheduledDate: { type: "string" },
      status: { type: "string", enum: ["planned", "released"] },
      history: { type: "array", items: { type: "object" }, description: "변경 이력(created/updated/completed 등)" },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  StatusOption: {
    type: "object",
    properties: {
      key: { type: "string", example: "in_progress" },
      label: { type: "string", example: "진행 중" },
      color: { type: "string", example: "#336dfc" },
      order: { type: "integer" },
      category: { type: "string", enum: ["todo", "doing", "done", "other"], description: "완료 카테고리" },
      pausesSla: { type: "boolean", description: "CRM: 이 상태에 머무는 동안 SLA 시계를 멈춘다(보류). 기본 시드는 crm_hold 에 true" },
    },
  },
  TypeOption: {
    type: "object",
    properties: {
      key: { type: "string", example: "bug" },
      label: { type: "string", example: "버그" },
      color: { type: "string", example: "#e5484d" },
      order: { type: "integer" },
    },
  },
  ResolutionOption: {
    type: "object",
    description: "해결상태(resolution) 옵션. 이슈가 '어떻게 끝났는가'를 나타내며 워크플로 단계인 status 와 별개 축.",
    properties: {
      key: { type: "string", example: "fixed" },
      label: { type: "string", example: "수정완료" },
      color: { type: "string", example: "#22a352" },
      order: { type: "integer" },
    },
  },
  Membership: {
    type: "object",
    description: "사용자의 조직 멤버십(users 테이블 user 레코드의 memberships[] 원소).",
    properties: {
      orgId: { type: "string" },
      slug: { type: "string" },
      orgRole: { type: "string", enum: ["owner", "admin", "member", "guest"] },
      userRole: { type: "string", enum: ["master", "leader", "user"], nullable: true, description: "조직별 등급" },
      displayName: { type: "string", nullable: true, description: "조직별 표시 이름" },
      color: { type: "string", nullable: true, description: "조직별 색상" },
      photoKey: { type: "string", nullable: true, description: "조직별 프로필 사진 S3 키" },
      joinedAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  AuditLog: {
    type: "object",
    description: "감사/활동 로그 항목.",
    properties: {
      id: { type: "string" },
      userId: { type: "string", description: "행위자(actor)" },
      eventType: { type: "string", example: "user.login" },
      orgId: { type: "string", nullable: true, description: "조직 스코프 이벤트면 해당 orgId" },
      meta: { type: "object", description: "이벤트별 상세" },
      ip: { type: "string" },
      userAgent: { type: "string" },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  Trigger: {
    type: "object",
    description: "전역(멀티 프로젝트) 트리거. 시크릿 서명 + 전송 이력.",
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      projectIds: { type: "array", items: { type: "string" }, description: "대상 프로젝트(빈 배열이면 전역)" },
      events: { type: "array", items: { type: "string" } },
      filter: { type: "object", nullable: true, description: "필터 DSL(생략 가능)" },
      ownerUserId: { type: "string", nullable: true, description: "개인 트리거의 소유자. null 이면 조직 트리거. 조직 목록·조회에는 개인 트리거가 나오지 않는다" },
      subjectKind: { type: "string", enum: ["issue", "release"], description: "이슈 계열인지 배포 계열인지. 생성 시 events 로 결정되고 이후 바뀌지 않는다" },
      definitionVersion: { type: "string", description: "정의(이벤트·프로젝트·필터·활성·에이전트 설정)의 내용 해시. 릴레이 앱의 사전 승인 단위이며 이름만 바꾸면 달라지지 않는다" },
      delivery: { $ref: "#/components/schemas/TriggerDelivery_Config" },
      enabled: { type: "boolean" },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  TriggerDelivery_Config: {
    type: "object",
    description: "발송 설정. kind=webhook 이면 url/format/headers, kind=email 이면 email, kind=agent 면 agent 를 사용한다.",
    properties: {
      kind: { type: "string", enum: ["webhook", "email", "agent"], default: "webhook" },
      url: { type: "string", description: "webhook 전용. http(s) URL 필수" },
      method: { type: "string", enum: ["POST", "PUT"], default: "POST" },
      format: { type: "string", enum: ["tracker-v1", "slack", "discord", "google-chat", "chatto", "custom"], description: "webhook 전용 출력 포맷" },
      headers: { type: "object", description: "webhook 전용 추가 헤더" },
      template: { type: "string", nullable: true, description: "format=custom 의 본문 템플릿" },
      roomId: { type: "string", nullable: true, description: "format=chatto 의 대상 room_id" },
      email: {
        type: "object",
        nullable: true,
        description: "kind=email 전용. 본문/제목은 {{issue.code}} 형태의 치환 변수를 지원하며, 비우면 기본 템플릿이 쓰인다.",
        properties: {
          to: { type: "array", items: { type: "string" }, description: "받는사람(최소 1명)" },
          cc: { type: "array", items: { type: "string" }, description: "참조" },
          from: { type: "string", description: "발송 메일주소(비우면 메일 설정의 기본 발신자)" },
          subject: { type: "string" },
          bodyFormat: { type: "string", enum: ["html", "text"], default: "html" },
          body: { type: "string" },
        },
      },
      agent: {
        type: "object",
        nullable: true,
        description: "kind=agent 전용(개인 트리거). 어디로도 전송하지 않고 소유자의 작업 큐에 넣으면, 데스크톱이 가져가 로컬 에이전트를 띄운다.",
        properties: {
          target: { type: "string", enum: ["local"], default: "local" },
          prompt: { type: "string", description: "치환 전 8000자. {{issue.code}} {{issue.title}} {{issue.status}} {{issue.description}} {{release.code}} {{release.title}} {{release.issues}} {{project.prefix}} {{project.sourcePath}} 를 지원한다. 남이 쓴 값(본문·제목·이슈 목록)은 인용 블록으로 감싸 전달한다. {{project.sourcePath}} 만은 데스크톱이 채운다 — 서버는 로컬 경로를 모른다." },
          runnerId: { type: "string" },
          model: { type: "string", nullable: true },
          permissionMode: { type: "string", enum: ["plan", "acceptEdits", "dontAsk", "bypassPermissions"], description: "bypassPermissions 는 소유자 본인이 직접 일으킨 이벤트에서만 작업이 생성된다(에이전트가 일으킨 변경으로는 생성되지 않는다)" },
          cooldownHours: { type: "number", default: 6, description: "같은 (트리거, 대상) 재발사 간격" },
          staleAfterHours: { type: "number", default: 24, description: "이 시간을 넘겨 대기한 작업은 자동 시작되지 않는다" },
          continueSession: { type: "boolean", default: true, description: "같은 이슈의 세션(사람이 연 세션 포함)이 그 컴퓨터에 있으면 새 세션 대신 가장 최근 세션의 다음 턴으로 보낸다. 러너가 다르거나 세션 권한이 작업의 permissionCeiling 을 넘으면 새 세션을 만든다" },
        },
      },
    },
  },
  AgentJob: {
    type: "object",
    description: "개인 트리거가 만든 실행 대기 작업. 프롬프트는 claim 한 컴퓨터에만 전달되므로 목록에는 없다.",
    properties: {
      id: { type: "string" },
      triggerId: { type: "string" },
      triggerName: { type: "string" },
      eventType: { type: "string" },
      projectId: { type: "string" },
      subjectCode: { type: "string", nullable: true, description: "현재 접근 권한이 없으면 null" },
      subjectTitle: { type: "string", nullable: true },
      contextHidden: { type: "boolean", description: "대상에 접근할 수 없어 제목·코드를 가렸음" },
      runnerId: { type: "string", nullable: true },
      model: { type: "string", nullable: true },
      permissionMode: { type: "string" },
      definitionVersion: { type: "string", nullable: true, description: "트리거 정의의 현재 내용 해시. 릴레이 앱이 사전 승인한 값과 다르면 claim 이 409" },
      projectIds: { type: "array", items: { type: "string" }, description: "트리거가 걸린 프로젝트" },
      runnerHint: { type: "string", nullable: true, description: "runnerId 와 같은 값. 사전 승인 요약의 이름" },
      permissionCeiling: { type: "string", nullable: true, description: "permissionMode 와 같은 값. 사전 승인 요약의 이름" },
      continueSession: { type: "boolean", description: "트리거의 continueSession. 켜져 있으면 sessionId 는 이어 받은 기존 세션일 수 있다" },
      chainDepth: { type: "integer", description: "0 = 사람이 일으킨 변경. 상한 3" },
      status: { type: "string", enum: ["queued", "claimed", "running", "waiting_permission", "done", "failed", "cancelling", "cancelled", "skipped"] },
      stale: { type: "boolean", description: "서버가 계산한 파생값" },
      expired: { type: "boolean" },
      truncated: { type: "boolean", description: "프롬프트 치환 결과가 상한을 넘어 이슈 본문을 잘랐음" },
      issuesHidden: { type: "integer", description: "배포 작업에서 접근 권한이 없어 프롬프트에 싣지 않은 이슈 수" },
      claimedBy: { type: "string", nullable: true },
      leaseUntil: { type: "string", format: "date-time", nullable: true },
      sessionId: { type: "string", nullable: true },
      conversationId: { type: "string", nullable: true, description: "브라우저가 세션을 부르는 id(릴레이 대화 id). 에이전트 관리에서 트리거 세션을 구분하는 데 쓴다" },
      error: { type: "string", nullable: true },
      createdAt: { type: "string", format: "date-time" },
      expiresAt: { type: "string", format: "date-time", description: "생성 후 7일. 지난 작업은 실행되지 않는다" },
    },
  },
  TriggerDelivery: {
    type: "object",
    properties: {
      id: { type: "string" },
      triggerId: { type: "string" },
      eventType: { type: "string" },
      subjectCode: { type: "string", nullable: true, description: "대상 이슈/릴리스 코드" },
      subjectTitle: { type: "string", nullable: true, description: "대상 제목" },
      status: { type: "string", description: "성공/실패 상태" },
      sentAt: { type: "string", format: "date-time" },
      response: { type: "object", description: "수신 측 응답 요약" },
    },
  },
  Notification: {
    type: "object",
    properties: {
      id: { type: "string" },
      type: { type: "string", enum: ["assigned", "commented", "mentioned", "updated"] },
      message: { type: "string" },
      issueId: { type: "string" },
      projectId: { type: "string" },
      issueCode: { type: "string" },
      senderId: { type: "string" },
      senderName: { type: "string" },
      read: { type: "boolean" },
      createdAt: { type: "string", format: "date-time" },
    },
  },

  // Body schemas for domain operations
  CreateTeamBody: { type: "object", required: ["name"], properties: { name: { type: "string" }, color: { type: "string", example: "#336dfc" } } },
  UpdateTeamBody: { type: "object", properties: { name: { type: "string" }, color: { type: "string" }, order: { type: "integer" } } },
  ReorderBody: {
    type: "object",
    required: ["orders"],
    properties: {
      orders: {
        type: "array",
        items: {
          type: "object",
          properties: { id: { type: "string" }, order: { type: "integer" } },
        },
      },
    },
  },
  ReorderStatusBody: {
    type: "object",
    required: ["orders"],
    properties: {
      orders: {
        type: "array",
        items: {
          type: "object",
          properties: { key: { type: "string" }, order: { type: "integer" } },
        },
      },
    },
  },
  CreateProjectBody: {
    type: "object",
    required: ["name", "prefix"],
    properties: {
      name: { type: "string" },
      prefix: { type: "string", example: "FON" },
      color: { type: "string", example: "#336dfc" },
      teamId: { type: "string", description: "지정 시 프로젝트 orgIds 는 팀의 조직을, 미지정이면 활성 조직(X-Org-Id)을 서버가 자동 부여" },
      webhookUrl: { type: "string" },
      confidential: { type: "boolean", description: "비밀 프로젝트 여부(기본 false). 켜면 작성자·리더(팀)·관리자만 이슈 열람" },
    },
  },
  UpdateProjectBody: {
    type: "object",
    properties: {
      name: { type: "string" },
      prefix: { type: "string" },
      color: { type: "string" },
      teamId: { type: "string", description: "변경 시 프로젝트 orgIds 는 새 팀의 조직(팀 없으면 활성 조직)으로 서버가 자동 재도출" },
      webhookUrl: { type: "string" },
      confidential: { type: "boolean", description: "비밀 프로젝트 여부. 켜면 작성자·리더(팀)·관리자만 이슈 열람" },
      order: { type: "integer" },
    },
  },
  CreateIssueBody: {
    type: "object",
    required: ["projectId", "title"],
    description: "아래 목록의 필드만 저장된다. 그 외(comments·activities·attachments·importedFrom·pluginData·code·createdBy·createdAt 등 서버 소유 필드)는 보내도 무시된다.",
    properties: {
      editorImageKeys: { type: "array", items: { type: "string" }, description: "에디터 이미지 업로드 응답의 s3Key. `upload/editor-images/` 아래 키만 받는다. 새 키는 editorImageClaims 에 업로드 응답의 claim 이 함께 있어야 기록되고(없으면 기록하지 않고 객체도 건드리지 않음), 실제 이미지가 아니면 객체를 삭제하고 400 IMAGE_CONTENT_MISMATCH" },
      editorImageClaims: { type: "object", additionalProperties: { type: "string" }, description: "{ s3Key: claim } — 에디터 이미지 업로드 응답의 claim (1시간 유효). 저장되지 않는다" },
      workloadConfirm: { type: "string", enum: ["apply", "keep"], description: "하루 할당량 초과 확인(IST-65). API 토큰 요청이 담당자의 하루를 넘기면 저장하지 않고 409 WORKLOAD_CONFIRM_REQUIRED + data.workload(미루기 계획)를 돌려준다. 같은 요청에 \"apply\"(계획대로 다른 이슈를 미루고, 필요하면 이 이슈 날짜도 옮겨 저장) 또는 \"keep\"(초과한 채 저장)을 붙여 다시 보낸다. 브라우저 세션은 화면 확인창으로 대신한다." },
      projectId: { type: "string" },
      title: { type: "string" },
      description: { type: "string" },
      resolutionNote: { type: "string", description: "처리 결과(진행/완료 상세). 본문과 분리 저장되어 상세 화면에 고정 렌더된다" },
      resolution: { type: "string", description: "해결상태 key. 완료(done 계열) 상태로 생성하면 필수 — 미지정 시 400 RESOLUTION_REQUIRED" },
      assigneeId: { type: "string" },
      assigneeIds: { type: "array", items: { type: "string" }, description: "보조 담당자 userId 목록" },
      watcherIds: { type: "array", items: { type: "string" }, description: "구독자(참조자) userId 목록. 이슈 변경·댓글 알림을 받는다" },
      reporterId: { type: "string" },
      type: { type: "string" },
      priority: { type: "string" },
      status: { type: "string" },
      startDate: { type: "string" },
      endDate: { type: "string" },
      estimatePoints: { type: "integer" },
      workMinutes: { oneOf: [{ type: "integer" }, { type: "string" }], nullable: true, description: "작업시간. 분(정수) 또는 `1h`·`10m`·`0.5h`·`0.5d`·`1d 4h` 형식(단위 d·h·m, 하루=8h). 해석 불가·범위(0~365d) 밖이면 400 INVALID_WORK_TIME. 생성 시 생략하면 1d(480), 수정 시 빈 문자열·null 은 해제" },
      tags: { type: "array", items: { type: "string" } },
      parentId: { type: "string" },
      releaseId: { type: "string" },
      accountId: { type: "string", description: "CRM: 회사(Account) id. template=crm 프로젝트에서는 **필수** — 미지정·미등록 id 는 400" },
      contactId: { type: "string", description: "CRM: 담당자(Contact) id" },
      crm: { allOf: [{ $ref: "#/components/schemas/IssueCrm" }], description: "CRM 티켓 확장 필드(template=crm 프로젝트에서 사용)" },
    },
  },
  UpdateIssueBody: {
    type: "object",
    description: "아래 목록의 필드만 저장된다. 그 외(comments·activities·attachments·importedFrom·pluginData·createdBy·createdAt 등 서버 소유 필드)는 보내도 무시된다.",
    properties: {
      code: { type: "string", description: "이슈 코드 변경. `PREFIX-12` 또는 `PREFIX-12-3` 형식만 가능(형식이 다르면 400 ISSUE_CODE_INVALID), 조직 내 중복이면 409" },
      editorImageKeys: { type: "array", items: { type: "string" }, description: "에디터 이미지 키. 기존 목록에 새 키를 더하는 용도로, 생성 때와 같은 검사(editorImageClaims 포함)를 거친다" },
      editorImageClaims: { type: "object", additionalProperties: { type: "string" }, description: "{ s3Key: claim } — 생성 때와 동일" },
      workloadConfirm: { type: "string", enum: ["apply", "keep"], description: "하루 할당량 초과 확인(IST-65). API 토큰 요청이 담당자의 하루를 넘기면 저장하지 않고 409 WORKLOAD_CONFIRM_REQUIRED + data.workload(미루기 계획)를 돌려준다. 같은 요청에 \"apply\"(계획대로 다른 이슈를 미루고, 필요하면 이 이슈 날짜도 옮겨 저장) 또는 \"keep\"(초과한 채 저장)을 붙여 다시 보낸다. 브라우저 세션은 화면 확인창으로 대신한다." },
      title: { type: "string" },
      description: { type: "string" },
      resolutionNote: { type: "string", description: "처리 결과(진행/완료 상세). 빈 문자열이면 해제" },
      resolution: { type: "string", nullable: true, description: "해결상태 key. 완료(done 계열)로 전이할 때 필수(미지정 시 400 RESOLUTION_REQUIRED), 완료에서 벗어나면 자동 해제. 빈 문자열·null 은 해제" },
      assigneeId: { type: "string" },
      assigneeIds: { type: "array", items: { type: "string" }, description: "보조 담당자 userId 목록" },
      watcherIds: { type: "array", items: { type: "string" }, description: "구독자(참조자) userId 목록. 이슈 변경·댓글 알림을 받는다" },
      reporterId: { type: "string" },
      type: { type: "string" },
      priority: { type: "string" },
      status: { type: "string" },
      startDate: { type: "string" },
      endDate: { type: "string" },
      estimatePoints: { type: "integer" },
      workMinutes: { oneOf: [{ type: "integer" }, { type: "string" }], nullable: true, description: "작업시간. 분(정수) 또는 `1h`·`10m`·`0.5h`·`0.5d`·`1d 4h` 형식(단위 d·h·m, 하루=8h). 해석 불가·범위(0~365d) 밖이면 400 INVALID_WORK_TIME. 생성 시 생략하면 1d(480), 수정 시 빈 문자열·null 은 해제" },
      progress: { type: "integer" },
      tags: { type: "array", items: { type: "string" } },
      releaseId: { type: "string" },
      projectId: { type: "string" },
      parentId: { type: "string", description: "상위 이슈 id. 빈 문자열이면 최상위로 승격. 자기 자신 지정·하위 이슈 보유 상태에서의 하위화·또 다른 부모를 가진 이슈로의 이동은 400 거부됨. 코드(code)는 변경하지 않음." },
      accountId: { type: "string", description: "CRM: 회사(Account) id. template=crm 프로젝트에서 이 필드를 보내면 값이 비었거나 미등록 id 일 때 400" },
      contactId: { type: "string", description: "CRM: 담당자(Contact) id" },
      resolvedAt: { type: "string", format: "date-time", nullable: true, description: "CRM: 완료(해결) 일시. 미지정이면 status 가 done 계열로 전이될 때 자동 기록/해제되고, 명시 지정하면 그 값이 우선(빈 문자열·null 은 해제)" },
      crm: { allOf: [{ $ref: "#/components/schemas/IssueCrm" }], description: "CRM 티켓 확장 필드(template=crm 프로젝트에서 사용)" },
    },
  },
  CommentBody: {
    type: "object",
    description: "content 또는 attachments 중 최소 하나 필요. 첨부는 댓글 POST 전에 `comments/upload-urls` 로 미리 업로드한 메타데이터 배열을 그대로 넣는다.",
    properties: {
      id: { type: "string", description: "프론트가 미리 생성한 uuid (첨부 업로드 시 사용한 commentId 와 동일)" },
      content: { type: "string", description: "댓글 본문. 마크다운(GFM) 원문 또는 HTML. HTML 엔티티로 이스케이프해 보내지 말 것 — 문서 전체가 이스케이프된 경우 서버가 한 단계 복원하지만, 태그를 인용한 본문과 구분이 어려우므로 원문 그대로 보낸다" },
      attachments: { type: "array", items: { $ref: "#/components/schemas/Attachment" } },
      parentCommentId: { type: "string", description: "스레드 답글일 때 부모 댓글 ID" },
      agentVisible: { type: "boolean", description: "false 면 외부 트리거/검색 결과 노출 차단" },
    },
  },
  CreateReleaseBody: {
    type: "object",
    required: ["projectId", "code", "title", "scheduledDate"],
    properties: {
      projectId: { type: "string" },
      code: { type: "string" },
      title: { type: "string" },
      scheduledDate: { type: "string" },
    },
  },
  UpdateReleaseBody: {
    type: "object",
    properties: {
      code: { type: "string" },
      title: { type: "string" },
      scheduledDate: { type: "string" },
      status: { type: "string", enum: ["planned", "released"] },
    },
  },
  StatusUpsertBody: {
    type: "object",
    required: ["key", "label"],
    properties: {
      key: { type: "string", example: "in_progress" },
      label: { type: "string", example: "진행 중" },
      color: { type: "string", example: "#336dfc" },
      order: { type: "integer" },
      pausesSla: { type: "boolean", description: "CRM: SLA 보류 상태 여부. 생략하면 저장된 값이 유지된다(보내면 그 값으로 바뀐다)" },
    },
  },
  EditorImageBody: {
    type: "object",
    required: ["fileName", "contentType"],
    properties: {
      fileName: { type: "string" },
      contentType: { type: "string", example: "image/png" },
    },
  },
  AttachmentUploadBody: {
    type: "object",
    required: ["files"],
    properties: {
      files: {
        type: "array",
        items: {
          type: "object",
          required: ["fileName", "fileSize", "contentType"],
          properties: {
            fileName: { type: "string" },
            fileSize: { type: "integer" },
            contentType: { type: "string" },
          },
        },
      },
    },
  },
  CommentAttachmentUploadBody: {
    type: "object",
    required: ["commentId", "files"],
    properties: {
      commentId: { type: "string", description: "프론트가 미리 생성한 댓글 ID (uuid). 첨부 업로드 후 동일 ID로 댓글 작성." },
      files: {
        type: "array",
        items: {
          type: "object",
          required: ["fileName", "fileSize", "contentType"],
          properties: {
            fileName: { type: "string" },
            fileSize: { type: "integer" },
            contentType: { type: "string" },
          },
        },
      },
    },
  },
  Attachment: {
    type: "object",
    description: "이슈/댓글에 저장된 첨부파일 메타데이터. 실제 바이너리는 S3 (presigned URL 통해 GET/PUT).",
    properties: {
      id: { type: "string", description: "첨부 ID (uuid)" },
      fileName: { type: "string" },
      fileSize: { type: "integer", description: "바이트" },
      contentType: { type: "string", example: "image/png" },
      s3Key: { type: "string", description: "내부 저장 키. 클라이언트는 download URL 발급 엔드포인트로 접근." },
      uploadedBy: { type: "string", description: "업로더 이름" },
      uploadedAt: { type: "string", format: "date-time" },
    },
  },
  AttachmentUploadResult: {
    type: "object",
    description: "이슈 첨부 업로드 presigned URL 결과 1건. 클라이언트가 uploadUrl 로 PUT 후, 이슈 PATCH 없이도 메타데이터는 서버가 자동 저장.",
    properties: {
      id: { type: "string" },
      fileName: { type: "string" },
      contentType: { type: "string", description: "서버가 파일 확장자로 정한 형식. PUT 의 Content-Type 헤더로 그대로 보낸다(서명에 포함, 다르면 403)" },
      uploadUrl: { type: "string", format: "uri", description: "5분 유효 presigned PUT URL" },
    },
  },
  CommentAttachmentUploadResult: {
    allOf: [
      { $ref: "#/components/schemas/Attachment" },
      {
        type: "object",
        properties: {
          uploadUrl: { type: "string", format: "uri", description: "5분 유효 presigned PUT URL" },
        },
      },
    ],
  },
  AttachmentDownloadUrl: {
    type: "object",
    properties: {
      url: { type: "string", format: "uri", description: "5분 유효 presigned GET URL" },
    },
  },

  // ─── Relay (RLY-2-3) ───
  PublicJwk: {
    type: "object",
    description: "P-256 공개 키 JWK. 개인 키(d)가 들어 있으면 거부한다.",
    required: ["kty", "crv", "x", "y"],
    properties: {
      kty: { type: "string", enum: ["EC"] },
      crv: { type: "string", enum: ["P-256"] },
      x: { type: "string", description: "base64url 43자" },
      y: { type: "string", description: "base64url 43자" },
    },
  },
  RelayDevice: {
    type: "object",
    properties: {
      deviceId: { type: "string", example: "dev_5BsJZSPshSbKBs11uZRzuQ" },
      deviceName: { type: "string", nullable: true },
      orgIds: { type: "array", items: { type: "string" } },
      devicePublicKey: { $ref: "#/components/schemas/PublicJwk" },
      protocolVersions: { type: "array", items: { type: "integer" } },
      loopbackPort: { type: "integer", nullable: true },
      lastSeenAt: { type: "string", format: "date-time", nullable: true },
      revokedAt: { type: "string", format: "date-time", nullable: true },
      browsers: {
        type: "array",
        items: { type: "object", properties: { browserKeyId: { type: "string" }, approvedAt: { type: "string", format: "date-time", nullable: true } } },
      },
    },
  },
};

// ─── Common Response Wrappers ───
const ok = (description, schemaRef) => ({
  description,
  content: {
    "application/json": {
      schema: {
        allOf: [
          { $ref: "#/components/schemas/SuccessResponse" },
          schemaRef ? { type: "object", properties: { data: schemaRef } } : {},
        ],
      },
    },
  },
});

const errorResponse = (description) => ({
  description,
  content: {
    "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } },
  },
});

const commonErrors = {
  400: errorResponse("잘못된 요청"),
  401: errorResponse("인증 실패"),
  403: errorResponse("권한 없음"),
  404: errorResponse("리소스를 찾을 수 없음"),
};

// The device credential, described once and referenced by every route that accepts it (C2 of
// docs/relay-crypto-decision.md — the published spec said v1 and omitted the body hash, so a device
// built from /api/docs produced signatures this server cannot verify).
const DEVICE_AUTH_DOC =
  "`Authorization: Relay-Device <deviceId>.<tsMs>.<sig>` — `sig` 는 ECDSA P-256/SHA-256 r‖s(base64)이며 서명 대상은\n"
  + "```\n"
  + "\"SITKRELAY-DEVAUTH-v2\" ‖ lp(deploymentOrigin) ‖ lp(deviceId) ‖ lp(tsMs) ‖ lp(method) ‖ lp(path) ‖ lp(sha256(body))\n"
  + "```\n"
  + "`lp(x)` = `u16 길이(빅엔디언) ‖ UTF-8 바이트`, `lp(sha256(body))` 만 32바이트 다이제스트 원본을 그대로 감싼다.\n"
  + "`body` 는 **전송한 원본 바이트**다 — 파싱 후 재직렬화한 JSON 은 다른 해시가 되므로 서명에 쓴 바이트를 그대로 보낼 것.\n"
  + "본문이 없으면 `sha256(\"\")` 을 쓴다(필드는 항상 6개).\n\n"
  + "**본문을 보낼 때는 반드시 `content-type: application/json`** 이어야 한다. 서버가 원본 바이트를 잡지 못한 요청은\n"
  + "서명 검증 이전에 400 `DEVICE_AUTH_BODY_UNCAPTURED` 로 거부된다(빈 해시로 떨어지지 않는다).\n\n"
  + "`path` 는 서버가 보는 요청 경로이며 **쿼리스트링은 제외**한다. `|now - tsMs| ≤ 60초`.\n"
  + "기기가 등록된 조직을 `X-Org-Id` 로 함께 보낸다(서명 대상 아님 — 조회 힌트).\n\n"
  + "v1 헤더는 어디서도 검증되지 않는다(라벨이 다르다).\n\n";

// The relay envelope, as the server sees it. Nine outer fields, of which the server reads six and
// stores the rest untouched — see the v1 protocol README (removed in IST-122) §2.1·§6.
const RELAY_ENVELOPE_SCHEMA = {
  type: "object",
  description:
    "프로토콜 §2.1 바깥 봉투. 서버는 `deploymentId`·`targetId`·`conversationId`·`seq`·`expiresAtMs`·`protocolVersion` 만 읽고 "
    + "나머지는 손대지 않고 보관한다. 9개 필드 전부가 AAD 이므로 서버가 한 글자라도 고치면 AEAD 가 열리지 않는다. "
    + "이벤트·키 봉투 경로에서는 문자열(직렬화된 봉투)로 보내도 된다 — 서버는 그대로 저장하고 파싱하지 않는다.",
  required: ["protocolVersion", "deploymentId", "targetId", "conversationId", "seq", "ciphertext"],
  properties: {
    protocolVersion: { type: "integer", enum: [1, 2], example: 2, description: "릴레이 프로토콜 버전. 서버가 받는 값은 `RELAY_PROTOCOL_VERSIONS`(1·2) — 1 은 v1 앱·웹, 2 는 프로토콜 v2 앱" },
    deploymentId: { type: "string", description: "이 배포의 정규 origin(`/api/agent/manifest` 의 `relay.deploymentOrigin`). 다르면 400" },
    keyGeneration: { type: "integer" },
    senderId: { type: "string" },
    targetId: { type: "string", description: "대상 기기. 요청의 `deviceId` 와 같아야 한다" },
    conversationId: { type: "string", description: "경로의 대화 ID 와 같아야 한다. 대화 밖 명령은 예약값 `-`" },
    seq: { type: "integer", minimum: 0 },
    expiresAtMs: { type: "integer", description: "에포크 ms. 본문에 함께 보내면 값이 같아야 한다" },
    direction: { type: "string", enum: ["browser-to-device", "device-to-browser"] },
    ciphertext: { type: "string", description: "base64url. AES-256-GCM 의 ct‖16B tag — 서버는 열 수 없다" },
    signature: { type: "string", description: "base64url 86자. 명령에만 있고 이벤트에는 없다" },
  },
};

// The two batch item shapes the device routes accept, registered as components so the oneOf bodies
// above can point at one definition instead of repeating it.
commonSchemas.RelayEventItem = {
  type: "object",
  required: ["conversationId", "seq", "envelope"],
  properties: {
    conversationId: { type: "string" },
    seq: { type: "integer", minimum: 0, description: "대화 내 단조 증가 순번(봉투의 `seq` 와 같은 값)" },
    generation: { type: "integer", minimum: 0, description: "선택(기본 0). 실행 세대는 암호문 안에 있어 서버가 읽지 못하므로 기기가 선언할 때만 쓴다" },
    kind: { type: "string", default: "event", pattern: "^[a-z][a-z0-9_]{0,31}$", description: "선택. 레코드 종류(`event`·`snapshot`…). **정렬 키의 일부**다 — 스냅샷의 seq 는 그것이 덮는 마지막 이벤트 seq 라 같은 `(generation, seq)` 를 정당하게 공유하므로, 키에 넣지 않으면 한쪽이 다른 쪽을 조용히 덮어쓴다. 서버는 값을 해석하지 않는다" },
    envelope: { oneOf: [{ type: "string" }, RELAY_ENVELOPE_SCHEMA], description: "암호문 봉투. 문자열로 보내면 그대로 보관된다" },
  },
};
commonSchemas.RelayKeyEnvelopeItem = {
  type: "object",
  required: ["conversationId", "keyGeneration", "browserKeyId", "envelope"],
  properties: {
    conversationId: { type: "string" },
    keyGeneration: { type: "integer", minimum: 0 },
    browserKeyId: { type: "string", description: "이 기기에서 승인된 브라우저 키" },
    envelope: { oneOf: [{ type: "string" }, RELAY_ENVELOPE_SCHEMA], description: "수신자 키로 봉인한 기록 키" },
  },
};

// RLY-4-6. Note what is *not* here: no `filename`, no `contentType`. Both live in the sealed
// manifest the uploader writes as chunk 0, and a field for either on this request would be a field
// the server could log (design §7.1).
commonSchemas.RelayAttachmentPresignRequest = {
  type: "object",
  required: ["attachmentId", "direction"],
  properties: {
    attachmentId: { type: "string", example: "att_oLu9IDck7nxUjxSfg4LWRQ" },
    direction: { type: "string", enum: ["put", "get", "delete"] },
    conversationId: { type: "string", description: "기기 경로에서만 (브라우저는 URL 로 준다)" },
    sizeBytes: { type: "integer", description: "`put` 필수 — **암호문** 바이트 수" },
    sha256OfCiphertext: { type: "string", description: "base64url·43자. 브라우저 `put` 은 필수" },
  },
};
commonSchemas.RelayAttachmentPresign = {
  type: "object",
  properties: {
    attachmentId: { type: "string" },
    direction: { type: "string", enum: ["put", "get", "delete"] },
    method: { type: "string", enum: ["PUT", "GET"] },
    url: { type: "string", description: "presigned S3 URL. 이 URL 로 오가는 것은 암호문뿐이다" },
    sizeBytes: { type: "integer" },
    sha256OfCiphertext: { type: "string" },
    expiresInSeconds: { type: "integer" },
    deleted: { type: "boolean", description: "`delete` 응답에만" },
  },
};

const bearer = [{ bearerAuth: [] }];

// ─── Paths ───
const paths = {
  "/health": {
    get: {
      tags: ["System"],
      summary: "헬스 체크",
      responses: { 200: ok("서버 동작 중") },
    },
  },

  // ─── Auth ───
  "/api/auth/signup":
 {
    post: {
      tags: ["Auth"],
      summary: "회원가입",
      description: "첫 사용자는 orgName/orgSlug 로 조직을 생성한다. 이후 가입은 유효한 inviteToken(또는 단일/기본 조직 open 모드)이 있어야만 허용된다. 이메일은 중복 불가.",
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/SignupBody" } } } },
      responses: { 201: ok("회원가입 성공"), 400: commonErrors[400], 403: errorResponse("초대 링크 필요(INVITE_REQUIRED)"), 409: errorResponse("이미 존재하는 사용자/이메일") },
    },
  },
  "/api/auth/login": {
    post: {
      tags: ["Auth"],
      summary: "로그인 (JWT 발급)",
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/LoginBody" } } } },
      responses: { 200: ok("로그인 성공"), 401: commonErrors[401], 403: commonErrors[403] },
    },
  },
  "/api/auth/google": {
    post: {
      tags: ["Auth"],
      summary: "구글 OAuth 로그인/가입",
      description: "mode='signup'(+inviteToken 또는 open 모드)일 때만 신규 계정을 생성한다. 기본(login) 모드에서 미가입 계정은 401 ACCOUNT_NOT_FOUND.",
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/GoogleLoginBody" } } } },
      responses: { 200: ok("로그인 성공"), 401: commonErrors[401] },
    },
  },
  "/api/auth/google/code": {
    post: {
      tags: ["Auth"],
      summary: "구글 OAuth 로그인/가입 (데스크탑 앱, authorization code + PKCE)",
      description:
        "데스크탑 앱이 시스템 브라우저에서 받아 sitk:// 딥링크로 돌려받은 인가 코드를 교환한다(임베디드 웹뷰에서는 패스키가 동작하지 않아 시스템 브라우저를 쓴다). " +
        "서버가 GOOGLE_CLIENT_ID/SECRET 으로 토큰 교환 후 일반 구글 로그인과 동일하게 처리한다.",
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/GoogleCodeLoginBody" } } } },
      responses: { 200: ok("로그인 성공"), 400: commonErrors[400], 401: commonErrors[401] },
    },
  },
  "/api/auth/oauth/desktop-config": {
    get: {
      tags: ["Auth"],
      summary: "데스크탑 앱용 OAuth 클라이언트 ID (공개)",
      description: "데스크탑 앱이 시스템 브라우저 로그인을 시작할 때 필요한 클라이언트 ID. 클라이언트 ID 는 비밀이 아니며 시크릿은 서버에만 있다. 미설정 시 `google: null`.",
      responses: { 200: ok("설정 조회 성공") },
    },
  },
  "/api/auth/slack": {
    post: {
      tags: ["Auth"],
      summary: "Slack OAuth 로그인/가입 (OIDC, authorization code)",
      description: "mode='signup'(+inviteToken 또는 open 모드)일 때만 신규 계정을 생성한다. 기본(login) 모드에서 미가입 계정은 401 ACCOUNT_NOT_FOUND.",
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/SlackLoginBody" } } } },
      responses: { 200: ok("로그인 성공"), 400: commonErrors[400], 401: commonErrors[401] },
    },
  },
  "/api/auth/password-reset/request": {
    post: {
      tags: ["Auth"],
      summary: "비밀번호 재설정 링크 이메일 요청",
      description: "계정 이메일로 재설정 링크를 발송한다. 계정 존재 여부와 무관하게 동일하게 200을 반환한다(열거 방지). 메일 transport 미설정(dev)일 때만 응답에 `devLink`가 포함된다.",
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/RequestResetBody" } } } },
      responses: { 200: ok("요청 접수(발송 시도)"), 400: commonErrors[400] },
    },
  },
  "/api/auth/password-reset/confirm": {
    post: {
      tags: ["Auth"],
      summary: "비밀번호 재설정 확정 (토큰)",
      description: "링크의 일회성 토큰으로 새 비밀번호를 설정한다. 성공 시 기존 세션 토큰은 모두 무효화된다.",
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ResetPasswordBody" } } } },
      responses: { 200: ok("재설정 성공"), 400: commonErrors[400] },
    },
  },
  "/api/auth/me/password-reset-link": {
    get: {
      tags: ["Auth"],
      summary: "본인 비밀번호 재설정 링크 발급 (인증 필요)",
      description: "인증된 사용자(JWT/API 토큰) 본인의 일회성 재설정 링크를 생성·반환한다. MCP `get_password_reset_link` 도구가 사용. 링크 자체가 비밀번호 변경 권한이므로 취급 주의.",
      security: bearer,
      responses: {
        200: ok("발급 성공", { type: "object", properties: { link: { type: "string", format: "uri" }, expiresAt: { type: "string", format: "date-time" } } }),
        401: commonErrors[401],
      },
    },
  },
  "/api/auth/me": {
    get: {
      tags: ["Auth"],
      summary: "내 정보 조회",
      security: bearer,
      responses: { 200: ok("조회 성공", { $ref: "#/components/schemas/PublicUser" }), 401: commonErrors[401] },
    },
    patch: {
      tags: ["Auth"],
      summary: "내 정보 수정",
      security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/UpdateProfileBody" } } } },
      responses: { 200: ok("수정 성공"), 400: commonErrors[400], 401: commonErrors[401] },
    },
    delete: {
      tags: ["Auth"],
      summary: "회원 탈퇴",
      security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/DeleteAccountBody" } } } },
      responses: { 200: ok("탈퇴 성공"), 401: commonErrors[401] },
    },
  },
  "/api/auth/me/password": {
    patch: {
      tags: ["Auth"],
      summary: "비밀번호 변경",
      security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ChangePasswordBody" } } } },
      responses: { 200: ok("변경 성공"), 401: commonErrors[401] },
    },
  },
  "/api/auth/logout": {
    post: {
      tags: ["Auth"],
      summary: "로그아웃",
      security: bearer,
      responses: { 200: ok("로그아웃 성공") },
    },
  },
  "/api/auth/logout-all": {
    post: {
      tags: ["Auth"],
      summary: "모든 기기 로그아웃 (tokenVersion 증가)",
      security: bearer,
      responses: { 200: ok("모든 토큰 무효화") },
    },
  },

  // ─── API Tokens ───
  "/api/auth/me/tokens": {
    get: {
      tags: ["API Tokens"],
      summary: "내 API 토큰 목록",
      security: bearer,
      responses: {
        200: ok("조회 성공", {
          type: "object",
          properties: { tokens: { type: "array", items: { $ref: "#/components/schemas/ApiTokenInfo" } } },
        }),
        401: commonErrors[401],
      },
    },
    post: {
      tags: ["API Tokens"],
      summary: "새 API 토큰 생성 (접두사 `itk_`, 1회성 노출)",
      description: "응답의 token 필드는 이 한 번의 응답에서만 노출됩니다. 만료일을 지정하지 않거나 `never`로 지정하면 만료되지 않습니다.",
      security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateApiTokenBody" } } } },
      responses: { 201: ok("생성 성공", { $ref: "#/components/schemas/CreateApiTokenResponse" }), 400: commonErrors[400] },
    },
  },
  "/api/auth/me/tokens/self": {
    delete: {
      tags: ["API Tokens"],
      summary: "이 요청에 쓴 API 토큰 자체 폐기",
      description: "호출에 사용한 토큰만 삭제한다. 토큰 ID를 받지 않으므로 다른 토큰은 지울 수 없고, 브라우저 JWT 로 부르면 400(TOKEN_SELF_ONLY). `/me/tokens` 의 다른 경로는 API 토큰에 전부 막혀 있지만(새 자격 증명 발급 금지), 자기 자신을 폐기하는 것은 권한이 아니라 회수이므로 스코프 없이 허용한다 — 릴레이 앱의 기기 로그인(`itk_`)이 로그아웃 시 서버의 토큰까지 지울 수 있는 유일한 경로다.",
      security: bearer,
      responses: {
        200: ok("폐기 성공"),
        400: errorResponse("API 토큰이 아닌 호출 (TOKEN_SELF_ONLY)"),
        404: commonErrors[404],
      },
    },
  },
  "/api/auth/me/tokens/bulk-delete": {
    post: {
      tags: ["API Tokens"],
      summary: "API 토큰 일괄 삭제",
      description: "ids 에 든 토큰 중 호출자 소유인 것만 삭제한다(남의 토큰·없는 토큰은 건너뜀). 한 번에 최대 500개. 삭제한 토큰마다 감사로그 `user.token_delete`(meta.bulk=true)를 남긴다. 화면의 선택 삭제·만료 토큰 삭제가 이 경로를 쓴다. API 토큰으로는 호출 불가.",
      security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["ids"],
        properties: { ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 500 } },
      } } } },
      responses: {
        200: ok("삭제 성공", { type: "object", properties: { deleted: { type: "array", items: { type: "string" }, description: "실제로 삭제한 토큰 ID" } } }),
        400: errorResponse("ids 누락·빈 배열·500개 초과 (TOKEN_IDS_REQUIRED)"),
      },
    },
  },
  "/api/auth/me/tokens/{tokenId}": {
    patch: {
      tags: ["API Tokens"],
      summary: "API 토큰 권한 변경",
      description: "토큰 문자열은 그대로 두고 scopes 만 교체한다. 재발급 없이 권한을 좁히거나(부분 회수) 넓힐 수 있다. 단, OAuth 승인으로 발급된 토큰(grantType 있음)은 **줄이는 것만** 가능하다 — 승인 화면에 없던 권한을 나중에 붙이면 앱이 동의받지 않은 접근을 얻는다(400 TOKEN_SCOPE_CONSENT_BOUND). API 토큰으로는 호출 불가.",
      security: bearer,
      parameters: [{ name: "tokenId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["scopes"],
        properties: { scopes: { type: "array", items: { type: "string" }, description: "교체할 스코프 전체. 빈 배열 불가" } },
      } } } },
      responses: {
        200: ok("변경 성공", { type: "object", properties: { info: { type: "object" } } }),
        400: errorResponse("스코프 미선택 · 알 수 없는 스코프 · 승인 범위 초과"),
        403: commonErrors[403],
        404: commonErrors[404],
      },
    },
    delete: {
      tags: ["API Tokens"],
      summary: "API 토큰 폐기",
      security: bearer,
      parameters: [{ name: "tokenId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("폐기 성공"), 403: commonErrors[403], 404: commonErrors[404] },
    },
  },

  // ─── Profile photo ───
  "/api/auth/me/photo/upload-url": {
    post: {
      tags: ["Auth"],
      summary: "프로필 사진 S3 업로드용 presigned URL 발급",
      security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { fileName: { type: "string" }, contentType: { type: "string" }, fileSize: { type: "integer" } }, required: ["fileName"] } } } },
      responses: { 200: ok("발급 성공", { type: "object", properties: { uploadUrl: { type: "string" }, photoKey: { type: "string" } } }), 400: commonErrors[400] },
    },
  },
  "/api/auth/me/photo": {
    patch: {
      tags: ["Auth"],
      summary: "프로필 사진 커밋 (업로드 완료 후 photoKey 저장)",
      security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { photoKey: { type: "string" } }, required: ["photoKey"] } } } },
      responses: { 200: ok("변경 성공"), 400: commonErrors[400] },
    },
    delete: {
      tags: ["Auth"],
      summary: "프로필 사진 삭제",
      security: bearer,
      responses: { 200: ok("삭제 성공") },
    },
  },

  // ─── Admin Users ───
  "/api/auth/users": {
    get: {
      tags: ["Users"],
      summary: "전체 사용자 목록",
      description:
        "page/pageSize 없이 호출하면 전체 배열(하위호환). page 또는 pageSize 를 주면 " +
        "`{ items, page, pageSize, total, totalPages, counts }` 형태로 응답한다. " +
        "counts = `{ total, master, leader, user, inactive }` — 사용자관리 카드 헤더 요약. " +
        "userRole/inactiveOnly 를 적용하기 전 기준이라, 등급 필터가 걸려도 다른 등급 수가 그대로 보인다. " +
        "필터: keyword, actorType(human|agent), teamId, projectId, leaderTeamId, selfOnly, excludeWithdrawn, orgId, " +
        "userRole(master|leader|user), inactiveOnly(true 면 승인대기/비활성만).",
      security: bearer,
      responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/PublicUser" } }) },
    },
  },
  "/api/auth/users/{userId}": {
    patch: {
      tags: ["Users"],
      summary: "사용자 정보 수정",
      security: bearer,
      parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
      responses: { 200: ok("수정 성공") },
    },
    delete: {
      tags: ["Users"],
      summary: "사용자 삭제",
      security: bearer,
      parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("삭제 성공") },
    },
  },
  "/api/auth/users/{userId}/approve": {
    post: {
      tags: ["Users"],
      summary: "사용자 승인",
      security: bearer,
      parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("승인 성공") },
    },
  },
  "/api/auth/users/{userId}/deactivate": {
    patch: {
      tags: ["Users"],
      summary: "사용자 비활성화",
      security: bearer,
      parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("비활성화 성공") },
    },
  },
  "/api/auth/users/{userId}/role": {
    patch: {
      tags: ["Users"],
      summary: "사용자 권한 변경",
      security: bearer,
      parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: {
        required: true,
        content: { "application/json": { schema: { type: "object", properties: { userRole: { type: "string", enum: ["master", "leader", "user"] } }, required: ["userRole"] } } },
      },
      responses: { 200: ok("변경 성공") },
    },
  },
  "/api/auth/users/{userId}/reset-password": {
    patch: {
      tags: ["Users"],
      summary: "관리자 비밀번호 초기화 (방식2: 임시비번 발급)",
      description: "newPassword 미입력 시 강한 임시 비밀번호를 생성해 tempPassword 로 1회 반환. 세션(tokenVersion) 무효화.",
      security: bearer,
      parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: {
        required: false,
        content: { "application/json": { schema: { type: "object", properties: { newPassword: { type: "string" } } } } },
      },
      responses: { 200: ok("초기화 성공") },
    },
  },
  "/api/auth/users/{userId}/reset-link": {
    post: {
      tags: ["Users"],
      summary: "관리자 비밀번호 재설정 링크 발송 (방식1)",
      description: "대상 사용자에게 1회용 재설정 링크를 메일로 발송(사용자가 스스로 재설정). 메일 미구성 시 비-prod 만 data.link 반환. master 전용.",
      security: bearer,
      parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("발송 결과(delivered, to, expiresAt, [link])") },
    },
  },

  // ─── Lookup by Code ───
  "/api/projects/{prefix}": {
    get: {
      tags: ["Lookup"],
      summary: "프로젝트를 약어(prefix)로 조회",
      security: bearer,
      parameters: [{ name: "prefix", in: "path", required: true, schema: { type: "string" }, example: "FON" }],
      responses: { 200: ok("조회 성공", { $ref: "#/components/schemas/Project" }), 404: commonErrors[404] },
    },
  },
  "/api/issues/{code}": {
    get: {
      tags: ["Lookup"],
      summary: "이슈를 코드로 조회 (예: FON-123)",
      security: bearer,
      parameters: [{ name: "code", in: "path", required: true, schema: { type: "string" }, example: "FON-123" }],
      responses: { 200: ok("조회 성공", { $ref: "#/components/schemas/Issue" }), 404: commonErrors[404] },
    },
  },

  // ─── Public (anonymous, read-only) ───
  // No authentication. Only projects with project.isPublicReadable === true are exposed;
  // private or missing ones return 404.
  // Responses have internal identifiers (S3 keys, DB keys) and email-like data stripped out.
  "/api/public/projects/{prefix}": {
    get: {
      tags: ["Public"],
      summary: "공개 프로젝트 메타 + 상태/유형 옵션 (익명)",
      security: [],
      parameters: [{ name: "prefix", in: "path", required: true, schema: { type: "string" }, example: "FON" }, { name: "org", in: "query", schema: { type: "string" }, description: "조직 slug — 지정하면 그 조직의 공개 프로젝트에서만 prefix 를 찾는다" }],
      responses: { 200: ok("조회 성공"), 404: commonErrors[404] },
    },
  },
  "/api/public/projects/{prefix}/issues": {
    get: {
      tags: ["Public"],
      summary: "공개 프로젝트의 이슈 목록 (익명, 페이지)",
      security: [],
      parameters: [
        { name: "prefix", in: "path", required: true, schema: { type: "string" }, example: "FON" },
        { name: "org", in: "query", schema: { type: "string" }, description: "조직 slug — 지정하면 그 조직의 공개 프로젝트에서만 prefix 를 찾는다" },
        { name: "page", in: "query", schema: { type: "integer" } },
        { name: "pageSize", in: "query", schema: { type: "integer" } },
        { name: "keyword", in: "query", schema: { type: "string" } },
        { name: "type", in: "query", schema: { type: "string" } },
        { name: "priority", in: "query", schema: { type: "string" } },
        { name: "status", in: "query", schema: { type: "string" } },
        { name: "tag", in: "query", schema: { type: "string" } },
        { name: "sortBy", in: "query", schema: { type: "string" } },
        { name: "sortOrder", in: "query", schema: { type: "string" } },
      ],
      responses: { 200: ok("조회 성공"), 404: commonErrors[404] },
    },
  },
  "/api/public/projects/{prefix}/dashboard": {
    get: {
      tags: ["Public"],
      summary: "공개 프로젝트 대시보드 집계 (익명)",
      security: [],
      parameters: [{ name: "prefix", in: "path", required: true, schema: { type: "string" }, example: "FON" }, { name: "org", in: "query", schema: { type: "string" }, description: "조직 slug — 지정하면 그 조직의 공개 프로젝트에서만 prefix 를 찾는다" }],
      responses: { 200: ok("조회 성공"), 404: commonErrors[404] },
    },
  },
  "/api/public/projects/{prefix}/releases": {
    get: {
      tags: ["Public"],
      summary: "공개 프로젝트 릴리스 목록 (익명)",
      security: [],
      parameters: [{ name: "prefix", in: "path", required: true, schema: { type: "string" }, example: "FON" }, { name: "org", in: "query", schema: { type: "string" }, description: "조직 slug — 지정하면 그 조직의 공개 프로젝트에서만 prefix 를 찾는다" }],
      responses: { 200: ok("조회 성공"), 404: commonErrors[404] },
    },
  },
  "/api/public/projects/{prefix}/docs": {
    get: {
      tags: ["Public"],
      summary: "공개 프로젝트 문서 목록 (익명, 메타만 · 조직 공개 범위 문서만)",
      security: [],
      parameters: [{ name: "prefix", in: "path", required: true, schema: { type: "string" }, example: "FON" }, { name: "org", in: "query", schema: { type: "string" }, description: "조직 slug — 지정하면 그 조직의 공개 프로젝트에서만 prefix 를 찾는다" }],
      responses: { 200: ok("조회 성공"), 404: commonErrors[404] },
    },
  },
  "/api/public/projects/{prefix}/docs/{docId}": {
    get: {
      tags: ["Public"],
      summary: "공개 프로젝트 문서 단건 (익명, 본문 포함 · 첨부 제외)",
      security: [],
      parameters: [
        { name: "prefix", in: "path", required: true, schema: { type: "string" }, example: "FON" },
        { name: "org", in: "query", schema: { type: "string" }, description: "조직 slug — 지정하면 그 조직의 공개 프로젝트에서만 prefix 를 찾는다" },
        { name: "docId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok("조회 성공"), 404: commonErrors[404] },
    },
  },
  "/api/public/orgs/{slug}/docs": {
    get: {
      tags: ["Public"],
      summary: "조직의 공개 프로젝트 문서 목록 (익명, 메타만)",
      security: [],
      parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공"), 404: commonErrors[404] },
    },
  },
  "/api/public/orgs/{slug}/docs/{spaceId}/{docId}": {
    get: {
      tags: ["Public"],
      summary: "조직의 공개 프로젝트 문서 단건 (익명, 본문 포함)",
      security: [],
      parameters: [
        { name: "slug", in: "path", required: true, schema: { type: "string" } },
        { name: "spaceId", in: "path", required: true, schema: { type: "string" }, description: "공개 프로젝트의 projectId" },
        { name: "docId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok("조회 성공"), 404: commonErrors[404] },
    },
  },
  "/api/public/policy/{kind}": {
    get: {
      tags: ["Public"],
      summary: "개인정보처리방침·이용약관 위치 (익명)",
      description: "시스템 조직(slug `_`)의 공개 정책 프로젝트에 해당 문서가 있으면 `{ redirect: { orgSlug, prefix, projectId, docId } }`, 없으면 내장 기본 문구 `{ title, markdown }` 를 돌려준다. 문서는 태그 `policy:<kind>`·`lang:<lang>` 으로 찾고, 요청 언어가 없으면 다른 언어 문서로 대체한다.",
      security: [],
      parameters: [
        { name: "kind", in: "path", required: true, schema: { type: "string", enum: ["privacy", "terms"] } },
        { name: "lang", in: "query", schema: { type: "string", enum: ["ko", "en"] }, description: "생략하면 요청 로케일 (정책 문서는 ko·en 뿐이라 ja 는 en)" },
      ],
      responses: { 200: ok("조회 성공"), 404: commonErrors[404] },
    },
  },
  "/api/public/issues/{code}": {
    get: {
      tags: ["Public"],
      summary: "공개 이슈 단건 (익명, 댓글·활동로그 포함)",
      security: [],
      parameters: [{ name: "code", in: "path", required: true, schema: { type: "string" }, example: "FON-123" }],
      responses: { 200: ok("조회 성공"), 404: commonErrors[404] },
    },
  },
  "/api/public/issues/{code}/attachments/{attachmentId}/url": {
    get: {
      tags: ["Public"],
      summary: "공개 이슈 첨부 다운로드 URL (익명)",
      security: [],
      parameters: [
        { name: "code", in: "path", required: true, schema: { type: "string" }, example: "FON-123" },
        { name: "attachmentId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok("발급 성공"), 404: commonErrors[404] },
    },
  },
  "/api/public/issues/{code}/comments/{commentId}/attachments/{attachmentId}/url": {
    get: {
      tags: ["Public"],
      summary: "공개 댓글 첨부 다운로드 URL (익명)",
      security: [],
      parameters: [
        { name: "code", in: "path", required: true, schema: { type: "string" }, example: "FON-123" },
        { name: "commentId", in: "path", required: true, schema: { type: "string" } },
        { name: "attachmentId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok("발급 성공"), 404: commonErrors[404] },
    },
  },

  // ─── Orgs (multi-tenant V2) ───
  "/api/orgs": {
    get: {
      tags: ["Orgs"],
      summary: "전체 Org 목록 (platform_admin)",
      description: "컬렉션 항목을 반환. 각 항목은 보관 상태(`archived`)를 포함.",
      security: bearer,
      responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Org" } }), 403: commonErrors[403] },
    },
    post: {
      tags: ["Orgs"],
      summary: "Org 생성 (platform_admin)",
      security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateOrgBody" } } } },
      responses: { 201: ok("생성 성공", { $ref: "#/components/schemas/Org" }), 400: commonErrors[400], 403: commonErrors[403], 409: errorResponse("slug 중복 (SLUG_TAKEN)") },
    },
  },
  "/api/orgs/{orgId}": {
    get: {
      tags: ["Orgs"],
      summary: "Org 메타 조회 (멤버 또는 platform_admin)",
      security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { $ref: "#/components/schemas/Org" }), 403: commonErrors[403], 404: commonErrors[404] },
    },
    patch: {
      tags: ["Orgs"],
      summary: "Org 정보 변경 (이름·아바타·화이트라벨 브랜딩, owner/admin 또는 platform_admin)",
      description: "전달된 필드만 갱신. `avatarColor`/`avatarKey`/`themeId`/`themeMode`/`iconId` 는 `null`(또는 빈 값)로 해제. `avatarKey` 는 업로드 URL 발급 후 받은 값. 브랜딩 값 검증은 `/api/auth/me` 와 동일. `desktopApp` 은 데스크탑 앱 다운로드 안내이며 전부 비우면 해제된다(객체 통째로 교체 — 일부만 보내면 나머지 필드는 지워진다). `downloadItems` 는 다운로드 화면의 추가 항목 배열로 역시 통째로 교체된다. MCP `set_desktop_app` 도구가 기존 값을 합쳐 이 엔드포인트를 호출한다. `envVars` 는 조직 환경변수 맵이며 역시 통째로 교체된다. 필드별 권한이 다르다 — `name`·`avatarColor`·`avatarKey`·`emailLang`·`passwordExpireDays` 는 owner(또는 platform_admin)만(403 `FORBIDDEN`), `envVars` 는 platform_admin 만 바꿀 수 있고, 나머지(브랜딩·`desktopApp`·`downloadItems`·`navMenu`)는 orgRole `admin` 도 가능하다.",
      security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/UpdateOrgBody" } } } },
      responses: { 200: ok("변경 성공", { $ref: "#/components/schemas/Org" }), 400: commonErrors[400], 403: commonErrors[403], 404: commonErrors[404] },
    },
    delete: {
      tags: ["Orgs"],
      summary: "Org 하드 삭제 (cascade, platform_admin)",
      description:
        "보관(`archived=true`)된 Org 만 삭제할 수 있습니다(아니면 400 ORG_NOT_ARCHIVED). " +
        "삭제 전 모든 org 스코프 데이터(6개 테이블)를 S3 백업 버킷(`ORG_BACKUP_BUCKET`, 없으면 업로드 버킷)의 `org-deletes/` 에 단일 JSON 으로 백업하며, " +
        "백업이 실패하면 삭제를 중단합니다(500 ORG_BACKUP_FAILED). 멤버십도 함께 정리됩니다. 되돌릴 수 없습니다.",
      security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }],
      responses: {
        200: ok("삭제 성공", { $ref: "#/components/schemas/DeleteOrgResult" }),
        400: errorResponse("보관되지 않은 Org (ORG_NOT_ARCHIVED)"),
        403: commonErrors[403],
        404: commonErrors[404],
        500: errorResponse("백업 실패로 삭제 중단 (ORG_BACKUP_FAILED)"),
      },
    },
  },
  "/api/orgs/{orgId}/archive": {
    patch: {
      tags: ["Orgs"],
      summary: "Org 보관/해제 (소프트, platform_admin)",
      description: "가역적 소프트 보관. `archived=false` 로 보관 해제. 하드 삭제(DELETE)는 보관된 Org 에만 허용됩니다.",
      security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: false, content: { "application/json": { schema: { $ref: "#/components/schemas/ArchiveOrgBody" } } } },
      responses: { 200: ok("처리 성공", { $ref: "#/components/schemas/Org" }), 403: commonErrors[403], 404: commonErrors[404] },
    },
  },
  "/api/orgs/{orgId}/desktop-app/download": {
    get: {
      tags: ["Orgs"],
      summary: "데스크톱 앱 다운로드 링크 조회 (멤버) — 감사 로그 기록",
      description: "조직 설정의 `desktopApp` 에서 해당 OS 의 다운로드 URL 을 돌려주고 `desktop_app.downloaded` 감사 이벤트를 남긴다. 클라이언트는 받은 url 로 이동한다.",
      security: bearer,
      parameters: [
        { name: "orgId", in: "path", required: true, schema: { type: "string" } },
        { name: "os", in: "query", required: true, schema: { type: "string", enum: ["mac", "win"] } },
      ],
      responses: {
        200: ok("조회 성공", { type: "object", properties: { os: { type: "string", enum: ["mac", "win"] }, url: { type: "string" }, version: { type: "string", nullable: true } } }),
        400: commonErrors[400], 403: commonErrors[403], 404: commonErrors[404],
      },
    },
  },
  "/api/orgs/{orgId}/holidays/import": {
    post: {
      tags: ["Orgs"],
      summary: "공휴일 가져오기 (owner·admin 또는 platform_admin)",
      description: "Nager.Date(date.nager.at)에서 해당 연도 공휴일을 받아 조직 `holidays` 에 합친다. 그 연도의 기존 가져온 항목(source=api)은 새로 받은 것으로 바뀌고, 직접 추가한 항목(custom)은 유지되며 같은 날짜면 custom 이 이긴다. 지역 한정 공휴일(global=false)은 제외. 갱신된 조직을 반환한다.",
      security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["year"], properties: { year: { type: "integer", example: 2027 }, countryCode: { type: "string", example: "KR", description: "생략 시 조직 holidayCountry, 그것도 없으면 KR" } } } } } },
      responses: { 200: ok("가져오기 성공", { type: "object" }), 400: commonErrors[400], 403: commonErrors[403], 502: { description: "외부 공휴일 API 호출 실패 (HOLIDAY_FETCH_FAILED)" } },
    },
  },
  "/api/orgs/{orgId}/avatar/upload-url": {
    post: {
      tags: ["Orgs"],
      summary: "Org 아바타 업로드 URL 발급 (owner 또는 platform_admin)",
      description: "presigned PUT URL 과 `avatarKey` 를 반환. 클라이언트가 이미지를 PUT 한 뒤 PATCH `/api/orgs/{orgId}` 로 `avatarKey` 를 확정한다.",
      security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: false, content: { "application/json": { schema: { $ref: "#/components/schemas/OrgAvatarUploadUrlBody" } } } },
      responses: { 200: ok("발급 성공", { $ref: "#/components/schemas/OrgAvatarUploadUrlResult" }), 403: commonErrors[403] },
    },
  },
  "/api/orgs/{orgId}/members": {
    get: {
      tags: ["Orgs"],
      summary: "조직 멤버 목록 (멤버 또는 platform_admin)",
      description: "status=withdrawn 이면 보관(탈퇴/내보내진) 멤버만, 기본은 활성 멤버만 반환한다.",
      security: bearer,
      parameters: [
        { name: "orgId", in: "path", required: true, schema: { type: "string" } },
        { name: "keyword", in: "query", required: false, schema: { type: "string" } },
        { name: "role", in: "query", required: false, schema: { type: "string", enum: ["platform", "owner", "admin", "member"] } },
        { name: "status", in: "query", required: false, schema: { type: "string", enum: ["active", "withdrawn"] } },
        { name: "page", in: "query", required: false, schema: { type: "integer" } },
        { name: "pageSize", in: "query", required: false, schema: { type: "integer" } },
      ],
      responses: {
        200: ok("조회 성공", { type: "array", items: { type: "object", properties: { userId: { type: "string" }, name: { type: "string" }, email: { type: "string" }, orgRole: { type: "string" }, userRole: { type: "string", nullable: true }, platformRole: { type: "string" }, joinedAt: { type: "string", format: "date-time" }, withdrawn: { type: "boolean" }, withdrawnAt: { type: "string", format: "date-time", nullable: true } } } }),
        403: commonErrors[403],
      },
    },
    post: {
      tags: ["Orgs"],
      summary: "기존 사용자를 멤버로 추가 (owner/admin 또는 platform_admin)",
      description: "타 조직 소속 사용자를 현재 조직에 `member` 로 추가한다(교차 조직 멤버십). 이미 멤버면 멱등(200, 기존 역할 유지). 삭제(tombstone)된 조직은 400 ORG_DELETED. `userId` 는 이 시스템에서 email 과 동일하다.",
      security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: {
        required: true,
        content: { "application/json": { schema: { type: "object", properties: { userId: { type: "string" }, email: { type: "string" } } } } },
      },
      responses: {
        201: ok("추가 성공"),
        200: ok("이미 멤버 (멱등)"),
        400: errorResponse("대상 누락 (INVALID_TARGET) 또는 삭제된 조직 (ORG_DELETED)"),
        403: commonErrors[403],
        404: errorResponse("조직 또는 사용자 없음"),
      },
    },
  },
  "/api/orgs/{orgId}/members/{userId}": {
    delete: {
      tags: ["Orgs"],
      summary: "멤버 내보내기/탈퇴 보관 (master·owner 또는 platform_admin)",
      description: "데이터는 삭제하지 않는다. 멤버십을 보관(withdrawn) 처리하고, 마지막 활성 조직이면 계정을 탈퇴 처리해 로그인을 차단한다. 본인은 삭제 불가(400 CANNOT_DELETE_SELF). 일반/리더 권한은 403.",
      security: bearer,
      parameters: [
        { name: "orgId", in: "path", required: true, schema: { type: "string" } },
        { name: "userId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: {
        200: ok("보관(탈퇴) 처리됨", { type: "object", properties: { withdrawn: { type: "boolean" }, lastOrg: { type: "boolean" }, footprint: { type: "object", properties: { assigned: { type: "integer" }, created: { type: "integer" }, comments: { type: "integer" }, total: { type: "integer" } } }, canPurge: { type: "boolean" } } }),
        400: errorResponse("본인 삭제 불가 (CANNOT_DELETE_SELF)"),
        403: commonErrors[403],
        404: errorResponse("사용자 또는 멤버십 없음"),
      },
    },
  },
  "/api/orgs/{orgId}/members/{userId}/restore": {
    post: {
      tags: ["Orgs"],
      summary: "보관(탈퇴) 멤버 복구 (master·owner 또는 platform_admin)",
      description: "멤버십 보관 표식과 계정 탈퇴 표식을 해제해 다시 활성화한다.",
      security: bearer,
      parameters: [
        { name: "orgId", in: "path", required: true, schema: { type: "string" } },
        { name: "userId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: {
        200: ok("복구됨", { type: "object", properties: { restored: { type: "boolean" } } }),
        403: commonErrors[403],
        404: errorResponse("사용자 또는 멤버십 없음"),
      },
    },
  },
  "/api/orgs/{orgId}/members/{userId}/purge": {
    delete: {
      tags: ["Orgs"],
      summary: "멤버 완전삭제 (master·owner 또는 platform_admin)",
      description: "계정 레코드를 영구 삭제한다. 담당/작성 이슈·댓글 등 작업 흔적이 전혀 없을 때만 허용되며, 흔적이 있으면 409 HAS_FOOTPRINT 로 거부하고 보관 상태를 유지한다. 본인은 삭제 불가.",
      security: bearer,
      parameters: [
        { name: "orgId", in: "path", required: true, schema: { type: "string" } },
        { name: "userId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: {
        200: ok("완전삭제됨", { type: "object", properties: { purged: { type: "boolean" } } }),
        400: errorResponse("본인 삭제 불가 (CANNOT_DELETE_SELF)"),
        403: commonErrors[403],
        404: errorResponse("사용자 없음"),
        409: errorResponse("작업 기록 존재 (HAS_FOOTPRINT)"),
      },
    },
  },
  "/api/orgs/by-slug/{slug}/join": {
    post: {
      tags: ["Orgs"],
      summary: "초대 링크로 현재 계정을 조직에 가입 (인증 사용자)",
      description: "로그인한 사용자가 초대 slug 로 자신을 `member` 로 추가한다. `name` 을 주면 표시 이름을 갱신한다. 이미 멤버면 멱등(200). 존재하지 않거나 삭제된 조직은 404/400.",
      security: bearer,
      parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }],
      requestBody: {
        required: false,
        content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" } } } } },
      },
      responses: {
        201: ok("가입 성공"),
        200: ok("이미 멤버 (멱등)"),
        400: errorResponse("삭제된 조직 (ORG_DELETED)"),
        404: errorResponse("조직 없음 (ORG_NOT_FOUND)"),
      },
    },
  },
  "/api/orgs/{orgId}/members/{userId}/role": {
    patch: {
      tags: ["Orgs"],
      summary: "멤버 Org 역할 변경 (owner/admin 또는 platform_admin)",
      description: "마지막 소유자를 강등하면 400 LAST_OWNER. `admin` 호출자는 owner 를 부여하거나 owner 를 강등할 수 없다(403 FORBIDDEN). 역할 변경은 대상 사용자의 다음 토큰 갱신부터 권한에 반영됩니다.",
      security: bearer,
      parameters: [
        { name: "orgId", in: "path", required: true, schema: { type: "string" } },
        { name: "userId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/UpdateMemberRoleBody" } } } },
      responses: {
        200: ok("변경 성공"),
        400: errorResponse("마지막 소유자 강등 (LAST_OWNER) 또는 잘못된 역할"),
        403: commonErrors[403],
        404: commonErrors[404],
      },
    },
  },
  "/api/orgs/{orgId}/slug": {
    patch: {
      tags: ["Orgs"],
      summary: "Org slug 변경 (owner 또는 platform_admin)",
      description: "옛 slug 는 90일 redirect 후 자동 만료.",
      security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ChangeOrgSlugBody" } } } },
      responses: { 200: ok("변경 성공", { $ref: "#/components/schemas/Org" }), 400: commonErrors[400], 403: commonErrors[403], 409: errorResponse("slug 중복 (SLUG_TAKEN)") },
    },
  },

  // ─── Manage: Teams ───
  "/api/manage/teams": {
    get: { tags: ["Teams"], summary: "팀 목록", security: bearer, responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Team" } }) } },
    post: {
      tags: ["Teams"], summary: "팀 생성", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateTeamBody" } } } },
      responses: { 201: ok("생성 성공", { $ref: "#/components/schemas/Team" }) },
    },
  },
  "/api/manage/teams/{id}": {
    patch: {
      tags: ["Teams"], summary: "팀 수정", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/UpdateTeamBody" } } } },
      responses: { 200: ok("수정 성공") },
    },
    delete: {
      tags: ["Teams"], summary: "팀 삭제", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("삭제 성공") },
    },
  },
  "/api/manage/teams/reorder": {
    post: {
      tags: ["Teams"], summary: "팀 순서 변경", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ReorderBody" } } } },
      responses: { 200: ok("변경 성공") },
    },
  },

  // ─── Manage: Projects ───
  "/api/manage/projects": {
    get: { tags: ["Projects"], summary: "프로젝트 목록", security: bearer, responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Project" } }) } },
    post: {
      tags: ["Projects"], summary: "프로젝트 생성", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateProjectBody" } } } },
      responses: { 201: ok("생성 성공", { $ref: "#/components/schemas/Project" }), 409: errorResponse("중복된 이름/약어") },
    },
  },
  "/api/manage/projects/sample": {
    post: {
      tags: ["Projects"], summary: "'시작하기' 샘플 프로젝트 생성 (master)",
      description: "온보딩 가이드 이슈 + 예시 릴리스가 담긴 GUIDE 프로젝트를 활성 조직에 생성한다. 이미 존재하면 409.",
      security: bearer,
      responses: { 201: ok("생성 성공", { $ref: "#/components/schemas/Project" }), 409: errorResponse("이미 존재함") },
    },
  },
  "/api/manage/projects/{id}": {
    patch: {
      tags: ["Projects"], summary: "프로젝트 수정", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/UpdateProjectBody" } } } },
      responses: { 200: ok("수정 성공") },
    },
  },
  "/api/manage/projects/archived": {
    get: { tags: ["Projects"], summary: "보관된 프로젝트 목록 (master)", security: bearer, responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Project" } }) } },
  },
  "/api/manage/projects/{id}/archive": {
    patch: {
      tags: ["Projects"], summary: "프로젝트 보관/복원 (soft, 가역). 기존 '삭제' 가 이 경로로 매핑됨", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: false, content: { "application/json": { schema: { type: "object", properties: { archived: { type: "boolean", description: "true=보관(기본), false=복원" } } } } } },
      responses: { 200: ok("보관/복원 성공", { $ref: "#/components/schemas/Project" }), 404: errorResponse("프로젝트 없음") },
    },
  },
  "/api/manage/projects/{id}/purge-preview": {
    get: {
      tags: ["Projects"], summary: "완전삭제 대상 개수 미리보기 (보관된 프로젝트만)", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("개수", { type: "object", properties: { issues: { type: "integer" }, links: { type: "integer" }, suggestions: { type: "integer" }, webhooks: { type: "integer" }, assignRefs: { type: "integer" }, releases: { type: "integer" }, activity: { type: "integer" }, mentions: { type: "integer" }, attachments: { type: "integer" } } }), 400: errorResponse("보관되지 않은 프로젝트"), 404: errorResponse("프로젝트 없음") },
    },
  },
  "/api/manage/projects/{id}/purge": {
    post: {
      tags: ["Projects"], summary: "완전삭제 1배치 (비가역, 보관된 프로젝트만). done 까지 반복 호출", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: false, content: { "application/json": { schema: { type: "object", properties: { cursor: { type: "object", description: "직전 호출이 반환한 cursor. 첫 호출은 생략" } } } } } },
      responses: { 200: ok("배치 결과", { type: "object", properties: { deleted: { type: "integer" }, total: { type: "integer" }, done: { type: "boolean" }, cursor: { type: "object", nullable: true } } }), 400: errorResponse("보관되지 않은 프로젝트"), 404: errorResponse("프로젝트 없음") },
    },
  },
  "/api/manage/projects/reorder": {
    post: {
      tags: ["Projects"], summary: "프로젝트 순서 변경", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ReorderBody" } } } },
      responses: { 200: ok("변경 성공") },
    },
  },

  // ─── Manage: Issues ───
  "/api/manage/issues": {
    get: {
      tags: ["Issues"], summary: "전체 이슈 목록 (프로젝트 병합)", security: bearer,
      responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Issue" } }) },
    },
    post: {
      tags: ["Issues"], summary: "이슈 생성", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateIssueBody" } } } },
      responses: { 201: ok("생성 성공", { $ref: "#/components/schemas/Issue" }), 400: commonErrors[400], 409: { description: "WORKLOAD_CONFIRM_REQUIRED — 하루 할당량 초과. data.workload 의 계획을 확인하고 workloadConfirm 을 붙여 다시 보낸다" } },
    },
  },
  "/api/manage/issues/project/{projectId}": {
    get: {
      tags: ["Issues"],
      summary: "프로젝트별 이슈 목록 (기본: 페이지 기반)",
      description:
        "기본 응답 구조는 `{ items, page, pageSize, total, totalPages }` (기본 page=1, pageSize=20). " +
        "`all=true`를 지정하면 모든 이슈를 단일 배열로 반환합니다(대시보드/간트/캘린더 일괄 로드용). " +
        "`status`, `assigneeId`, `type`, `priority`는 콤마로 다중 지정 가능합니다.",
      security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "all", in: "query", schema: { type: "boolean" }, description: "true이면 페이징 없이 전체 배열 반환" },
        { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
        { name: "pageSize", in: "query", schema: { type: "integer", minimum: 1, maximum: 500, default: 20 } },
        { name: "keyword", in: "query", schema: { type: "string" }, description: "title/code 부분 일치" },
        { name: "assigneeId", in: "query", schema: { type: "string" }, description: "콤마 구분 다중 지정 가능" },
        { name: "type", in: "query", schema: { type: "string" }, description: "콤마 구분 다중 지정 가능" },
        { name: "priority", in: "query", schema: { type: "string" }, description: "콤마 구분 다중 지정 가능" },
        { name: "status", in: "query", schema: { type: "string" }, description: "콤마 구분 다중 지정 가능. 예: backlog,in_progress" },
        { name: "resolution", in: "query", schema: { type: "string" }, description: "해결상태 key. 콤마 구분 다중 지정 가능, __none__ 은 미지정" },
        { name: "tag", in: "query", schema: { type: "string" } },
        { name: "startAfter", in: "query", schema: { type: "string", format: "date" }, description: "시작일이 이 값 이상(startDate >=)" },
        { name: "startBefore", in: "query", schema: { type: "string", format: "date" }, description: "시작일이 이 값 이하(startDate <=). 시작일이 없으면 종료일로 판단" },
        { name: "endAfter", in: "query", schema: { type: "string", format: "date" }, description: "종료일이 이 값 이상(endDate >=)" },
        { name: "endBefore", in: "query", schema: { type: "string", format: "date" }, description: "종료일이 이 값 미만(endDate <)" },
        { name: "createdAfter", in: "query", schema: { type: "string", format: "date" }, description: "생성일이 이 값 이상(createdAt >=)" },
        { name: "createdBefore", in: "query", schema: { type: "string", format: "date" }, description: "생성일이 이 값 미만(createdAt <)" },
        { name: "periodFrom", in: "query", schema: { type: "string", format: "date" }, description: "유효기간 필터 시작(inclusive). 유효기간=시작~마감, 둘 중 하나라도 없으면 생성~갱신. periodFrom/periodTo 와 겹치는 이슈만" },
        { name: "periodTo", in: "query", schema: { type: "string", format: "date" }, description: "유효기간 필터 끝(inclusive). periodFrom 참고" },
        { name: "since", in: "query", schema: { type: "string", format: "date-time" }, description: "수정일이 이 값 이상(updatedAt >=)" },
        { name: "updatedBefore", in: "query", schema: { type: "string", format: "date-time" }, description: "수정일이 이 값 미만(updatedAt <)" },
        { name: "accountId", in: "query", schema: { type: "string" }, description: "CRM: 회사(Account) id. 콤마로 다중값" },
        { name: "channel", in: "query", schema: { type: "string" }, description: "CRM: 문의 채널(crm.channel). 콤마로 다중값" },
        { name: "receptionType", in: "query", schema: { type: "string" }, description: "CRM: 접수유형(crm.receptionType). 콤마로 다중값" },
        { name: "sortBy", in: "query", schema: { type: "string", enum: ["code", "title", "type", "status", "priority", "assigneeId", "startDate", "endDate", "createdAt", "updatedAt"] } },
        { name: "sortOrder", in: "query", schema: { type: "string", enum: ["asc", "desc"], default: "asc" } },
        { name: "limit", in: "query", schema: { type: "integer" }, description: "(legacy) 커서 기반 한계 — cursor와 함께 사용" },
        { name: "cursor", in: "query", schema: { type: "string" }, description: "(legacy) base64 ExclusiveStartKey" },
      ],
      responses: {
        200: ok("조회 성공 (필터/정렬/페이지가 지정된 경우 PagedIssues)", { $ref: "#/components/schemas/PagedIssues" }),
      },
    },
  },
  "/api/manage/issues/export": {
    get: {
      tags: ["Issues"],
      summary: "검색 조건(현재 필터) 그대로 이슈 목록을 xlsx 로 내보내기 (ISS-23)",
      description: "`/issues/search` 와 동일한 쿼리 파라미터를 받아 페이지 제한 없이 전체 결과를 xlsx 파일로 스트리밍합니다(코드·제목·유형·상태·우선순위·담당자·보고자·시작/마감/생성/수정일·태그·프로젝트). 상태/유형/우선순위/담당자/보고자/프로젝트는 사람이 읽는 라벨·이름으로 치환됩니다. 담당자·보고자 이름이 포함되므로 `reason` 이 필수이며, 사유·행수·필터가 감사로그(privacy.exported, scope=issues_xlsx)에 기록됩니다.",
      security: bearer,
      parameters: [
        { name: "reason", in: "query", required: true, schema: { type: "string", minLength: 2, maxLength: 500 }, description: "다운로드 사유. 미입력 시 400 PRIVACY_REASON_REQUIRED" },
        { name: "keyword", in: "query", schema: { type: "string" } },
        { name: "q", in: "query", schema: { type: "string" }, description: "검색 DSL (개별 필드보다 우선)" },
        { name: "projectId", in: "query", schema: { type: "string" }, description: "콤마 구분 다중 지정 가능" },
        { name: "assigneeId", in: "query", schema: { type: "string" } },
        { name: "reporterId", in: "query", schema: { type: "string" } },
        { name: "type", in: "query", schema: { type: "string" } },
        { name: "priority", in: "query", schema: { type: "string" } },
        { name: "status", in: "query", schema: { type: "string" } },
        { name: "resolution", in: "query", schema: { type: "string" }, description: "해결상태 key. 콤마 구분 다중 지정 가능, __none__ 은 미지정" },
        { name: "tag", in: "query", schema: { type: "string" } },
        { name: "releaseId", in: "query", schema: { type: "string" } },
        { name: "periodFrom", in: "query", schema: { type: "string", format: "date" } },
        { name: "periodTo", in: "query", schema: { type: "string", format: "date" } },
        { name: "sortBy", in: "query", schema: { type: "string" } },
        { name: "sortOrder", in: "query", schema: { type: "string", enum: ["asc", "desc"] } },
      ],
      responses: {
        200: {
          description: "xlsx 파일",
          content: { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { schema: { type: "string", format: "binary" } } },
        },
      },
    },
  },
  "/api/manage/issues/search": {
    get: {
      tags: ["Issues"],
      summary: "모든 프로젝트에 걸친 페이지 기반 이슈 검색",
      description: "`/issues/project/{projectId}`과 동일한 쿼리 파라미터를 지원하며 프로젝트 구분 없이 필터링·정렬·페이징합니다.",
      security: bearer,
      parameters: [
        { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
        { name: "pageSize", in: "query", schema: { type: "integer", minimum: 1, maximum: 500, default: 20 } },
        { name: "keyword", in: "query", schema: { type: "string" } },
        { name: "assigneeId", in: "query", schema: { type: "string" } },
        { name: "type", in: "query", schema: { type: "string" } },
        { name: "priority", in: "query", schema: { type: "string" } },
        { name: "status", in: "query", schema: { type: "string" } },
        { name: "resolution", in: "query", schema: { type: "string" }, description: "해결상태 key. 콤마 구분 다중 지정 가능, __none__ 은 미지정" },
        { name: "tag", in: "query", schema: { type: "string" } },
        { name: "startAfter", in: "query", schema: { type: "string", format: "date" }, description: "이슈의 startDate가 이 값 이상(startDate >=)" },
        { name: "startBefore", in: "query", schema: { type: "string", format: "date" }, description: "이슈의 startDate가 이 값 이하. 시작일이 없으면 종료일로 판단" },
        { name: "endAfter", in: "query", schema: { type: "string", format: "date" }, description: "이슈의 endDate가 이 값 이상" },
        { name: "endBefore", in: "query", schema: { type: "string", format: "date" }, description: "이슈의 endDate가 이 값 미만(endDate <)" },
        { name: "createdAfter", in: "query", schema: { type: "string", format: "date" }, description: "생성일이 이 값 이상(createdAt >=)" },
        { name: "createdBefore", in: "query", schema: { type: "string", format: "date" }, description: "생성일이 이 값 미만(createdAt <)" },
        { name: "periodFrom", in: "query", schema: { type: "string", format: "date" }, description: "유효기간 필터 시작(inclusive). 유효기간=시작~마감, 둘 중 하나라도 없으면 생성~갱신. periodFrom/periodTo 와 겹치는 이슈만" },
        { name: "periodTo", in: "query", schema: { type: "string", format: "date" }, description: "유효기간 필터 끝(inclusive). periodFrom 참고" },
        { name: "since", in: "query", schema: { type: "string", format: "date-time" }, description: "수정일이 이 값 이상(updatedAt >=)" },
        { name: "updatedBefore", in: "query", schema: { type: "string", format: "date-time" }, description: "수정일이 이 값 미만(updatedAt <)" },
        { name: "accountId", in: "query", schema: { type: "string" }, description: "CRM: 회사(Account) id. 콤마로 다중값" },
        { name: "channel", in: "query", schema: { type: "string" }, description: "CRM: 문의 채널(crm.channel). 콤마로 다중값" },
        { name: "receptionType", in: "query", schema: { type: "string" }, description: "CRM: 접수유형(crm.receptionType). 콤마로 다중값" },
        { name: "sortBy", in: "query", schema: { type: "string", enum: ["code", "title", "type", "status", "priority", "assigneeId", "startDate", "endDate", "createdAt", "updatedAt"] } },
        { name: "sortOrder", in: "query", schema: { type: "string", enum: ["asc", "desc"] } },
      ],
      responses: { 200: ok("조회 성공", { $ref: "#/components/schemas/PagedIssues" }) },
    },
  },
  "/api/manage/tags": {
    get: {
      tags: ["Issues"],
      summary: "전체 이슈에서 사용 중인 태그 목록",
      security: bearer,
      responses: { 200: ok("조회 성공", { type: "array", items: { type: "string" } }) },
    },
  },
  "/api/manage/accounts": {
    get: {
      tags: ["CRM"], summary: "회사(Account) 목록", security: bearer,
      parameters: [{ name: "keyword", in: "query", schema: { type: "string" }, description: "회사명 부분일치" }],
      responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Account" } }) },
    },
    post: {
      tags: ["CRM"], summary: "회사 생성 (같은 org 내 name 중복 시 409)", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["name"], properties: { name: { type: "string" }, memo: { type: "string" }, serviceTypes: { type: "array", items: { type: "string" } } } } } } },
      responses: { 201: ok("생성 성공", { $ref: "#/components/schemas/Account" }) },
    },
  },
  "/api/manage/accounts/{id}": {
    get: {
      tags: ["CRM"], summary: "회사 상세(+담당자 목록)", security: bearer,
      description: "담당자 목록은 개인정보이므로 이름·연락처·이메일이 마스킹되어 반환된다(contactsMasked=true). 원문이 필요하면 reveal=1 과 reason 을 함께 보내며, 열람 사실과 사유가 감사로그(privacy.contacts_revealed)에 기록된다. 원문 한 건만 필요하면 GET /accounts/{id}/contacts/{cid} 를 쓸 것.",
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "string" } },
        { name: "reveal", in: "query", schema: { type: "boolean" }, description: "1 이면 마스킹 해제. reason 필수" },
        { name: "reason", in: "query", schema: { type: "string", minLength: 2, maxLength: 500 }, description: "마스킹 해제 사유. reveal=1 일 때 필수(미입력 시 400 PRIVACY_REASON_REQUIRED)" },
      ],
      responses: { 200: ok("조회 성공", { $ref: "#/components/schemas/Account" }) },
    },
    put: {
      tags: ["CRM"], summary: "회사 수정", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" }, memo: { type: "string" }, serviceTypes: { type: "array", items: { type: "string" } } } } } } },
      responses: { 200: ok("수정 성공", { $ref: "#/components/schemas/Account" }) },
    },
    delete: {
      tags: ["CRM"], summary: "회사 삭제 (master 전용; 참조 이슈 존재 시 409)", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("삭제 성공") },
    },
  },
  "/api/manage/accounts/{id}/contacts": {
    post: {
      tags: ["CRM"], summary: "담당자(Contact) 생성", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["name"], properties: { name: { type: "string" }, phone: { type: "string" }, phones: { type: "array", items: { type: "string" }, description: "복수 연락처. 주면 phone 은 phones[0] 로 자동 세팅" }, email: { type: "string" }, memo: { type: "string" } } } } } },
      responses: { 201: ok("생성 성공", { $ref: "#/components/schemas/Contact" }) },
    },
  },
  "/api/manage/accounts/{id}/contacts/{cid}": {
    get: {
      tags: ["CRM"], summary: "담당자 단건 조회 (마스킹 없음)", security: bearer,
      description: "단건 상세는 대량 노출이 아니므로 원문을 그대로 반환한다. 티켓 상세·접수 폼·담당자 수정 화면이 쓰는 경로.",
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }, { name: "cid", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { $ref: "#/components/schemas/Contact" }) },
    },
    put: {
      tags: ["CRM"], summary: "담당자 수정", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }, { name: "cid", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" }, phone: { type: "string" }, phones: { type: "array", items: { type: "string" }, description: "복수 연락처. 주면 phone 은 phones[0] 로 자동 세팅" }, email: { type: "string" }, memo: { type: "string" } } } } } },
      responses: { 200: ok("수정 성공", { $ref: "#/components/schemas/Contact" }) },
    },
    delete: {
      tags: ["CRM"], summary: "담당자 삭제", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }, { name: "cid", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("삭제 성공") },
    },
  },
  "/api/manage/accounts/export": {
    post: {
      tags: ["CRM"], summary: "회사·담당자 내보내기 데이터 (사유 필수)", security: bearer,
      description: "고객사와 담당자 전체를 내보내기용으로 반환한다. 기본은 마스킹이며 reveal=true 로 원문을 받을 수 있다. 사유는 마스킹 여부와 무관하게 필수이고, 사유·건수·원문 여부가 감사로그(privacy.exported, scope=crm_accounts)에 남는다.",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["reason"], properties: { reason: { type: "string", minLength: 2, maxLength: 500 }, reveal: { type: "boolean", description: "true 면 개인정보 원문 포함" } } } } } },
      responses: { 200: ok("조회 성공", { type: "object", properties: { accounts: { type: "array", items: { $ref: "#/components/schemas/Account" } }, revealed: { type: "boolean" } } }) },
    },
  },
  "/api/manage/contacts/lookup": {
    get: {
      tags: ["CRM"], summary: "담당자 역검색 (전화번호·이름·이메일)", security: bearer,
      description: "전화번호는 숫자만 남겨 부분일치하며 `+82` 국가번호는 `0` 으로 환산한다(010-1234-5678 · 010 1234 5678 · +82 10-1234-5678 · 01012345678 이 서로를 찾는다). 이름·이메일은 대소문자 무시 부분일치. 목록 응답이므로 담당자 정보는 **마스킹**되어 돌아오며, 원문이 필요하면 고른 건을 GET /accounts/{id}/contacts/{cid} 로 다시 읽는다. 최대 20건, 검색어 2자 미만은 400.",
      parameters: [{ name: "q", in: "query", required: true, schema: { type: "string", minLength: 2 }, description: "전화번호·담당자명·이메일 (2자 이상)" }],
      responses: { 200: ok("조회 성공", { type: "array", items: { type: "object", properties: { contact: { $ref: "#/components/schemas/Contact" }, account: { type: "object", properties: { id: { type: "string" }, name: { type: "string" } } } } } }) },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/export": {
    get: {
      tags: ["Issues"], summary: "이슈 1개를 .itk 내보내기용 JSON 으로 반환", security: bearer,
      description: "zip 은 브라우저가 만든다 — 응답은 JSON 문서(`manifest`·`issues`·`people`)와 첨부별 presigned GET(`fileUrls`)이다. 개인정보가 든 다운로드이므로 `reason` 이 필수이며(없으면 400 `PRIVACY_REASON_REQUIRED`) 서버가 감사로그(`privacy.exported`, scope `issue_itk`·`issue_pdf`)를 쓰고, 쓰지 못하면 데이터를 내주지 않는다. 가져오기 형식 상한을 넘는 이슈는 413 또는 400 이며 `warnings` 에 제외된 첨부가 실린다. 고객지원(CRM) 프로젝트는 아직 지원하지 않는다(400).",
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "attachments", in: "query", schema: { type: "string", enum: ["0", "1"] }, description: "첨부·본문 이미지 포함" },
        { name: "subIssues", in: "query", schema: { type: "string", enum: ["0", "1"] }, description: "하위 이슈 포함" },
        { name: "comments", in: "query", schema: { type: "string", enum: ["0", "1"] }, description: "댓글 포함" },
        { name: "reason", in: "query", required: true, schema: { type: "string", minLength: 2, maxLength: 500 }, description: "다운로드 사유. 감사로그에 남는다" },
        { name: "format", in: "query", schema: { type: "string", enum: ["itk", "pdf"] }, description: "감사로그의 다운로드 대상 구분" },
      ],
      responses: { 200: ok("내보내기 데이터"), 404: { description: "이슈 없음 또는 열람 권한 없음" }, 413: { description: "ITK_TOO_LARGE" } },
    },
  },
  "/api/manage/transfer/projects/{projectId}/export": {
    get: {
      tags: ["Projects"], summary: "프로젝트를 .itk 로 내보낼 데이터(페이지 단위)", security: bearer,
      description: "페이지는 저장 순서이고 프로젝트 전체를 메모리에 올리지 않는다. 부모·자식 순서와 파일 안의 chunk 는 브라우저가 정한다. 첫 호출은 `reason` 필수(감사로그 privacy.exported, scope project_itk)이고 이후는 `cursor` 로 이어 받는다. 고객지원(CRM) 프로젝트는 `first.project.template = \"crm\"` 이고 각 페이지에 그 페이지 티켓의 고객사(`accounts`)가 실린다. 담당자 연락처는 `contacts=1` 일 때만 원문으로 포함되며 감사로그 scope 는 crm_itk. 회사가 지워진 티켓은 빠지고 `warnings` 에 ticket_skipped 로 남는다. 마스터·리더만, API 토큰 불가.",
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "reason", in: "query", schema: { type: "string" } }, { name: "cursor", in: "query", schema: { type: "string" } },
        { name: "attachments", in: "query", schema: { type: "string", enum: ["0", "1"] } }, { name: "comments", in: "query", schema: { type: "string", enum: ["0", "1"] } },
        { name: "contacts", in: "query", description: "CRM: 고객사 담당자 연락처 포함", schema: { type: "string", enum: ["0", "1"] } },
      ],
      responses: { 200: ok("페이지") },
    },
  },
  "/api/manage/transfer/docs/export": {
    get: {
      tags: ["Documents"], summary: "문서를 .itk 로 내보낼 데이터(페이지 단위)", security: bearer,
      description: "spaceId 는 org 또는 프로젝트 id. rootDocId 를 주면 그 문서와 하위만. 볼 수 있는 문서만 나간다. 첫 호출은 reason 필수(감사로그 privacy.exported, scope docs_itk), 이후는 cursor. 마스터·리더만, API 토큰 불가.",
      parameters: ["spaceId", "rootDocId", "reason", "cursor", "attachments", "comments", "versions", "reactions"].map((name) => ({ name, in: "query", schema: { type: "string" } })),
      responses: { 200: ok("페이지") },
    },
  },
  "/api/manage/transfer/docs/context": { post: { tags: ["Documents"], summary: "가져올 공간 정보(파일 내용 없이)", security: bearer, responses: { 200: ok("대상·중복·이어 하기") } } },
  "/api/manage/transfer/docs/begin": { post: { tags: ["Documents"], summary: "문서 가져오기 시작: 새 id·코드 계획. 이후 단계는 /manage/transfer/projects/{prepare,chunk,finish,abort,resume}", security: bearer, responses: { 201: ok("token·단계 수"), 400: { description: "ITK_VISIBILITY_REQUIRED·ITK_VISIBILITY_INVALID" }, 409: { description: "ITK_DUPLICATE·ITK_ALREADY_RUNNING·ITK_TARGET_PUBLIC·ITK_WOULD_WIDEN_ACCESS(confirmWiden 필요)" } } } },
  "/api/manage/transfer/projects/context": { post: { tags: ["Projects"], summary: "가져올 대상 정보(파일 내용 없이)", description: "body: target, exportId, sourceMaxMb, sourceTemplate(crm|default). sourceTemplate=crm 이면 조직의 고객사 목록(`accounts: [{id,name}]`)을 함께 준다. 파일과 대상 프로젝트의 종류가 다르면 409 ITK_TEMPLATE_MISMATCH.", security: bearer, responses: { 200: ok("대상 정보") } } },
  "/api/manage/transfer/projects/begin": { post: { tags: ["Projects"], summary: "프로젝트 가져오기 시작: 대상 생성, 코드 계획. 새 프로젝트는 target.teamId 또는 target.orgWide 중 하나가 필수(없으면 400 ITK_ACCESS_CHOICE_REQUIRED). CRM 파일은 header.crm(고객사·담당자)을 싣고 mapping.accounts[ref] 에 기존 고객사 id 또는 \"\"(새로 만들기)를 준다. 빠진 고객사는 같은 이름의 기존 고객사에 합치고, 합친 고객사의 담당자는 이메일·전화번호로 기존 담당자와 연결한다. 이때 phases.crmSteps 가 생기고 고객사·담당자 단계가 릴리스보다 먼저 돈다", security: bearer, responses: { 201: ok("token·단계 수"), 409: { description: "ITK_ACCOUNT_NAME_TAKEN·ITK_TEMPLATE_MISMATCH·ITK_PREFIX_TAKEN·ITK_PROJECT_NOT_EMPTY·ITK_DUPLICATE·ITK_ALREADY_RUNNING·ITK_TARGET_PUBLIC·ITK_WOULD_WIDEN_ACCESS(confirmWiden 필요)" } } } },
  "/api/manage/transfer/projects/resume": { post: { tags: ["Projects"], summary: "중단된 가져오기 이어 하기", security: bearer, responses: { 200: ok("token·다음 단계") } } },
  "/api/manage/transfer/projects/prepare": { post: { tags: ["Projects"], summary: "지금 차례인 chunk 의 첨부 업로드 URL(이미 올린 파일 제외, 크기를 서명하고 작업당 총량을 제한)", security: bearer, responses: { 200: ok("uploads") } } },
  "/api/manage/transfer/projects/chunk": { post: { tags: ["Projects"], summary: "한 단계 처리(고객사·담당자·릴리스·이슈·링크·문서). 내용은 begin 의 chunkHashes 와 일치해야 한다(400 ITK_CHUNK_MISMATCH). 순서대로, 시간이 모자라면 done:false", security: bearer, responses: { 200: ok("done·nextSeq"), 409: { description: "ITK_OUT_OF_ORDER·ITK_CHUNK_BUSY" } } } },
  "/api/manage/transfer/projects/finish": { post: { tags: ["Projects"], summary: "가져오기 확정. 이후 첨부를 내려받을 수 있다", security: bearer, responses: { 200: ok("완료") } } },
  "/api/manage/transfer/projects/abort": { post: { tags: ["Projects"], summary: "가져오기 되돌리기(여러 번 호출, done 까지). 다른 사람의 기록이 있으면 프로젝트는 남기고 keptProject:true. 이 가져오기가 만든 고객사·담당자도 지우되, 다른 티켓이 쓰는 것은 남긴다", security: bearer, responses: { 200: ok("done") } } },
  "/api/manage/transfer/org/export": { get: { tags: ["Orgs"], summary: "IST-89-5 조직 전체 .itk 의 머리(멤버·팀·설정·프로젝트 목록). 마스터이면서 조직 소유자·관리자. 각 프로젝트는 /manage/transfer/projects/{id}/export 로 같은 사유와 함께 받는다", security: bearer, parameters: [{ name: "reason", in: "query", required: true, schema: { type: "string" } }], responses: { 200: ok("exportId·head·projects·warnings"), 400: { description: "PRIVACY_REASON_REQUIRED" }, 403: { description: "ITK_FORBIDDEN_ORG" } } } },
  "/api/manage/transfer/org/context": { post: { tags: ["Orgs"], summary: "조직 가져오기 대상 정보(멤버·보관 멤버·팀·프로젝트 이름·설정 키·같은 파일 가져온 이력·재개). 본문은 exportId 만", security: bearer, responses: { 200: ok("members·teams·projects·config·duplicates·resume") } } },
  "/api/manage/transfer/org/begin": { post: { tags: ["Orgs"], summary: "없는 사람을 보관 멤버로(로그인 불가), 없는 팀·설정 키를 만든다. 시간이 모자라면 done:false — 같은 요청을 다시 보낸다. mapping.users 값은 멤버 id·''·'__create__'", security: bearer, responses: { 200: ok("done·token·userMap·teamMap·parts·added"), 400: { description: "ITK_INVALID·ITK_MAPPING_INVALID" }, 409: { description: "ITK_DUPLICATE(confirmDuplicate 필요)·ITK_ALREADY_RUNNING" } } } },
  "/api/manage/transfer/org/part": { post: { tags: ["Orgs"], summary: "프로젝트(또는 org = 조직 문서) 하나를 끝난 것으로 기록. 그 부분의 가져오기(exportId)가 이 사람·이 가져오기 시작 뒤에 커밋됐을 때만 marked:true. skipped:true 로 건너뛴다", security: bearer, responses: { 200: ok("marked·parts") } } },
  "/api/manage/transfer/org/project": { post: { tags: ["Orgs"], summary: "이슈 없는 프로젝트를 가져오기에서 정한 id 로 만든다(반복 안전)", security: bearer, responses: { 200: ok("projectId"), 409: { description: "ITK_PREFIX_TAKEN·ITK_NAME_TAKEN" } } } },
  "/api/manage/transfer/org/finish": { post: { tags: ["Orgs"], summary: "모든 부분이 끝났거나 건너뛰어졌을 때 가져오기를 기록(org.imported)", security: bearer, responses: { 200: ok("done"), 409: { description: "ITK_OUT_OF_ORDER" } } } },
  "/api/manage/transfer/org/abort": { post: { tags: ["Orgs"], summary: "가져오기 중단. 들어온 프로젝트는 남기고, begin 이 만든 팀·보관 멤버 가운데 쓰이지 않는 것만 지운다", security: bearer, responses: { 200: ok("done·kept") } } },
  "/api/manage/transfer/issues/context": {
    post: {
      tags: ["Issues"], summary: ".itk 가져오기 대상 정보", security: bearer,
      description: "파일 내용 없이 프로젝트 id 와 내보내기 id 만 받아 대상의 상태·유형·우선순위·해결상태·커스텀 필드 옵션, 첨부 크기 상한, 같은 내보내기를 가져온 기록을 돌려준다. 브라우저는 파일을 로컬에서 검증한 뒤 이것만으로 미리보기를 그린다. API 토큰으로는 호출할 수 없다.",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["projectId"], properties: { projectId: { type: "string" }, exportId: { type: "string" } } } } } },
      responses: { 200: ok("대상 정보"), 400: { description: "ITK_CRM_UNSUPPORTED·ITK_PROJECT_ARCHIVED" } },
    },
  },
  "/api/manage/transfer/issues/preview": {
    post: {
      tags: ["Issues"], summary: ".itk 가져오기 검증과 토큰 발급", security: bearer,
      description: "사용자가 확인한 뒤에 호출한다. 브라우저가 압축을 푼 JSON 을 검증하고, 사용자 매칭 결과·모르는 상태/유형/우선순위/해결상태/커스텀 필드·크기 초과로 제외될 첨부·같은 파일을 가져온 기록을 돌려준다. 이후 단계에 쓸 `token`(2시간, 한 번만 커밋 가능)을 발급한다. API 토큰으로는 호출할 수 없다. 이슈는 만들지 않으며, 커밋되지 않고 만료된 같은 조직의 업로드를 함께 정리한다.",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["projectId", "payload"], properties: { projectId: { type: "string" }, payload: { type: "object", description: "`{ manifest, issues, people }`. 최대 5 MB" } } } } } },
      responses: { 200: ok("미리보기"), 400: { description: "ITK_INVALID·ITK_VERSION_UNSUPPORTED·ITK_KIND_UNSUPPORTED·ITK_CRM_UNSUPPORTED" }, 413: { description: "ITK_TOO_LARGE" } },
    },
  },
  "/api/manage/transfer/issues/prepare": {
    post: {
      tags: ["Issues"], summary: ".itk 첨부 업로드용 presigned URL 발급", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["projectId", "token", "files"], properties: { projectId: { type: "string" }, token: { type: "string" }, files: { type: "array", items: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, size: { type: "integer" }, contentType: { type: "string" }, role: { type: "string", enum: ["attachment", "inline"] } } } } } } } } },
      responses: { 200: ok("`{ uploads: [{ fileId, url, headers }] }`"), 400: { description: "ITK_TOKEN_INVALID" }, 413: { description: "ITK_FILE_TOO_LARGE" } },
    },
  },
  "/api/manage/transfer/issues/commit": {
    post: {
      tags: ["Issues"], summary: ".itk 가져오기 실행", security: bearer,
      description: "payload 를 다시 검증하고 업로드를 확인한 뒤 이슈 트리를 만든다. 이슈 코드는 대상 프로젝트에서 새로 매기고 원래 코드는 `importedFrom` 에 남는다. 사람 매칭은 `mapping.users` 로 보낸 것만 적용한다(보내지 않은 사람은 비움). 같은 토큰으로 두 번 커밋하면 409 `ITK_ALREADY_USED`. 실패하면 만든 이슈·링크·첨부를 되돌리고 422 를 돌려준다. 계정은 만들지 않는다.",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["projectId", "token", "payload"], properties: { projectId: { type: "string" }, token: { type: "string" }, payload: { type: "object" }, confirmDuplicate: { type: "boolean", description: "같은 파일을 다시 가져올 때 true" }, personalData: { type: "string", enum: ["name_only", "name_email", "anonymize"], description: "매칭하지 않은 사람의 정보 처리. 기본 name_only. 서버가 저장 시 적용한다(본문의 @이름·이메일 포함)" }, mapping: { type: "object", properties: { users: { type: "object", additionalProperties: { type: "string" }, description: "people.ref → userId. 빈 문자열은 비움" }, status: { type: "object", additionalProperties: { type: "string" } }, type: { type: "object", additionalProperties: { type: "string" } }, priority: { type: "object", additionalProperties: { type: "string" } }, resolution: { type: "object", additionalProperties: { type: "string" } }, customField: { type: "object", additionalProperties: { type: "string" } }, defaultResolution: { type: "string", description: "완료 범주로 들어오는 이슈의 해결상태가 비어 있을 때 사용" } } } } } } } },
      responses: { 201: ok("가져오기 결과"), 400: { description: "ITK_TOKEN_INVALID·ITK_MAPPING_INVALID·ITK_FILE_MISSING" }, 409: { description: "ITK_DUPLICATE·ITK_ALREADY_USED" }, 422: { description: "ITK_IMPORT_FAILED(전부 되돌림)·ITK_IMPORT_FAILED_FILES(첨부가 남음, `data.filesRemoved`)·ITK_IMPORT_PARTIAL(`data.leftover` 에 남은 이슈 코드)" } },
    },
  },
  "/api/manage/privacy/export-log": {
    post: {
      tags: ["CRM"], summary: "브라우저가 생성하는 다운로드의 개인정보 열람 이력 기록", security: bearer,
      description: "활동/감사 CSV 처럼 클라이언트가 직접 파일을 만드는 다운로드용. 파일을 쓰기 전에 호출하며, 실패하면 다운로드를 진행하지 않는다. 감사로그에 privacy.exported 로 남는다.",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["scope", "reason"], properties: { scope: { type: "string", enum: ["org_activity_csv", "user_audit_csv", "issues_xlsx", "crm_accounts", "issue_itk", "docs_itk", "issue_pdf", "project_itk", "crm_itk"] }, reason: { type: "string", minLength: 2, maxLength: 500 }, rowCount: { type: "integer" }, filters: { type: "object" } } } } } },
      responses: { 200: ok("기록 성공") },
    },
  },
  "/api/manage/stats/crm": {
    get: {
      tags: ["CRM"], summary: "CRM KPI 집계", security: bearer,
      description: "receivedAt(폴백 createdAt) 이 month 내인 티켓 기준. 장애/이관 판정은 taxonomy semantic 플래그(isFault/isTransfer).\n" +
        "SLA 지표는 서버가 상태 전이에서 기록한 issue.sla 가 있는 티켓만 센다 — 이 기능 이전에 만들어진 티켓은 첫 응답·SLA 집계에서 빠진다(활동로그 역산 없음). " +
        "목표 시간은 접수유형(reception_type) 택소노미 항목의 slaFirstResponseMin·slaResolveMin(분).",
      parameters: [
        { name: "projectId", in: "query", required: true, schema: { type: "string" } },
        { name: "month", in: "query", schema: { type: "string", example: "2026-05" }, description: "YYYY-MM. 미지정 시 당월" },
      ],
      responses: {
        200: ok("조회 성공", {
          type: "object",
          properties: {
            month: { type: "string" },
            projectId: { type: "string" },
            totals: { type: "object", properties: { received: { type: "integer" }, resolved: { type: "integer" }, unresolved: { type: "integer" } } },
            fault: { type: "object", properties: { count: { type: "integer" }, rate: { type: "number" }, misjudgedCount: { type: "integer" }, misjudgedRate: { type: "number" } } },
            avgResolutionMinutes: { type: "integer", description: "완료 티켓의 평균 처리시간(분). 보류(pausesSla 상태에 머문 시간)는 제외" },
            avgFirstResponseMinutes: { type: "integer", description: "접수 → 첫 응답(상태가 처음 todo 범주를 벗어난 시각) 평균(분). 기록이 있는 티켓만" },
            sla: {
              type: "object",
              description: "목표가 설정돼 있고 판정에 필요한 사실이 있는 티켓만 집계. rate = met / (met + breached) 백분율",
              properties: {
                firstResponse: { type: "object", properties: { met: { type: "integer" }, breached: { type: "integer" }, rate: { type: "number" } } },
                resolve: { type: "object", properties: { met: { type: "integer" }, breached: { type: "integer" }, rate: { type: "number" } } },
              },
            },
            reopen: { type: "object", description: "재오픈(done → 비 done) 이력이 있는 티켓 수와 접수 대비 비율", properties: { count: { type: "integer" }, rate: { type: "number" } } },
            firstCallResolution: { type: "object", description: "완료 + 이관 아님 + 재오픈 없음", properties: { count: { type: "integer" }, rate: { type: "number" } } },
            transferredCount: { type: "integer" },
            byChannel: { type: "object", additionalProperties: { type: "integer" } },
            byServiceType: { type: "object", additionalProperties: { type: "integer" } },
            byMajorCategory: { type: "object", additionalProperties: { type: "integer" } },
            byAccount: { type: "array", items: { type: "object", properties: { accountId: { type: "string" }, name: { type: "string" }, count: { type: "integer" } } } },
          },
        }),
      },
    },
  },
  "/api/documents/docs": {
    get: {
      tags: ["Docs"], summary: "프로젝트의 문서 목록 (메타만, 본문 미포함)", security: bearer,
      parameters: [
        { name: "spaceId", in: "query", schema: { type: "string", default: "org" }, description: "'org', projectId, 또는 'all'(접근 가능한 전체)" },
        { name: "spaceIds", in: "query", schema: { type: "string" }, description: "spaceId=all 일 때만 사용. 대상 id(조직 문서는 org, 나머지는 projectId)를 콤마로 나열해 범위를 좁힌다(내 프로젝트만 보기 등). 접근 권한은 그대로 검사" },
      ],
      responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Document" } }) },
    },
    post: {
      tags: ["Docs"], summary: "문서 생성", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["title"], properties: { spaceId: { type: "string", default: "org" }, title: { type: "string" }, summary: { type: "string" }, bodyHtml: { type: "string" }, bodyFormat: { type: "string", enum: ["html", "markdown"] }, parentId: { type: "string" }, order: { type: "number" }, visibility: { type: "string", enum: ["org", "team", "private"] }, teamIds: { type: "array", items: { type: "string" }, description: "visibility=team 일 때 공개할 팀들" }, tags: { type: "array", items: { type: "string" } } } } } } },
      responses: { 201: ok("생성 성공", { $ref: "#/components/schemas/Document" }) },
    },
  },
  "/api/documents/docs/by-user/{userId}": {
    get: {
      tags: ["Docs"], summary: "특정 사용자가 작성한 문서 목록 (뷰어 가시성 필터, 메타만)", security: bearer,
      parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Document" } }) },
    },
  },
  "/api/documents/tags": {
    get: {
      tags: ["Docs"], summary: "문서 태그 목록 (뷰어가 볼 수 있는 문서의 고유 태그)", security: bearer,
      responses: { 200: ok("조회 성공", { type: "array", items: { type: "string" } }) },
    },
  },
  "/api/documents/stats": {
    get: {
      tags: ["Docs"], summary: "프로젝트별 문서 개수 (사이드바용, 뷰어 가시성 필터)", security: bearer,
      responses: { 200: ok("조회 성공", { type: "object", additionalProperties: { type: "integer" }, example: { org: 3, "prj_123": 5 } }) },
    },
  },
  "/api/documents/code/{code}": {
    get: {
      tags: ["Docs"], summary: "문서코드로 문서 조회 (공유링크, 예: DEV-1)", security: bearer,
      parameters: [{ name: "code", in: "path", required: true, schema: { type: "string", example: "DEV-1" } }],
      responses: { 200: ok("조회 성공", { $ref: "#/components/schemas/Document" }) },
    },
  },
  "/api/documents/docs/search": {
    get: {
      tags: ["Docs"], summary: "조직 전체 문서 검색 (제목+본문)", security: bearer,
      parameters: [
        { name: "keyword", in: "query", required: true, schema: { type: "string" } },
        { name: "limit", in: "query", required: false, description: "최대 반환 건수(1~100). 미지정 시 전체", schema: { type: "integer", minimum: 1, maximum: 100 } },
      ],
      responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Document" } }) },
    },
  },
  "/api/documents/docs/reorder": {
    post: {
      tags: ["Docs"], summary: "페이지 트리 일괄 재배치 (parentId/order)", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["items"], properties: { spaceId: { type: "string", default: "org" }, items: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" }, parentId: { type: "string", nullable: true }, order: { type: "number" } } } } } } } } },
      responses: { 200: ok("재배치 후 목록", { type: "array", items: { $ref: "#/components/schemas/Document" } }) },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}": {
    get: {
      tags: ["Docs"], summary: "문서 상세 (본문 포함)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { $ref: "#/components/schemas/Document" }) },
    },
    patch: {
      tags: ["Docs"], summary: "문서 수정 (제목/본문 변경 시 이전 내용이 버전으로 스냅샷)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { content: { "application/json": { schema: { type: "object", properties: { title: { type: "string" }, summary: { type: "string" }, bodyHtml: { type: "string" }, bodyFormat: { type: "string" }, parentId: { type: "string", nullable: true }, order: { type: "number" }, visibility: { type: "string", enum: ["org", "team", "private"], description: "작성자/관리자만 변경 가능" }, teamIds: { type: "array", items: { type: "string" }, description: "작성자/관리자만 변경 가능" }, tags: { type: "array", items: { type: "string" } } } } } } },
      responses: { 200: ok("수정 성공", { $ref: "#/components/schemas/Document" }) },
    },
    delete: {
      tags: ["Docs"], summary: "문서 삭제 (작성자/관리자; 하위 문서는 상위로 재부모화)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("삭제 성공") },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}/move": {
    post: {
      tags: ["Docs"], summary: "문서(+하위 트리) 프로젝트 이동 — 버전/댓글/반응 동반, 문서코드는 대상 prefix 로 재부여", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["targetSpaceId"], properties: { targetSpaceId: { type: "string", description: "'org' 또는 projectId" } } } } } },
      responses: { 200: ok("이동 후 문서", { type: "object" }) },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}/versions": {
    get: {
      tags: ["Docs"], summary: "버전 목록 (최신순, 본문 미포함)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/DocumentVersion" } }) },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}/versions/{ts}": {
    get: {
      tags: ["Docs"], summary: "버전 상세 (본문 포함)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }, { name: "ts", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { $ref: "#/components/schemas/DocumentVersion" }) },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}/restore": {
    post: {
      tags: ["Docs"], summary: "버전 복원 (복원 직전 내용도 버전으로 보존)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["ts"], properties: { ts: { type: "string" } } } } } },
      responses: { 200: ok("복원 성공", { $ref: "#/components/schemas/Document" }) },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}/backlinks": {
    get: {
      tags: ["Docs"], summary: "이 문서를 링크한 문서 목록(백링크)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { type: "array", items: { type: "object", properties: { id: { type: "string" }, spaceId: { type: "string" }, title: { type: "string" }, updatedAt: { type: "string" } } } }) },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}/comments": {
    get: {
      tags: ["Docs"], summary: "문서 댓글 목록 (작성순)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { type: "array", items: { type: "object", properties: { id: { type: "string" }, ts: { type: "string" }, authorId: { type: "string" }, authorName: { type: "string" }, body: { type: "string" } } } }) },
    },
    post: {
      tags: ["Docs"], summary: "문서 댓글 작성 (plain text, 최대 5000자, 본문 또는 첨부 필수)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { body: { type: "string" }, id: { type: "string", description: "클라이언트 생성 id (첨부 presign 선행용)" }, attachments: { type: "array", items: { type: "object" }, description: "comments/upload-urls 응답 메타" } } } } } },
      responses: { 201: ok("작성 성공", { type: "object" }) },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}/attachments/upload-urls": {
    post: {
      tags: ["Docs"], summary: "문서 첨부 업로드 URL 발급 + 메타 등록 (문서당 최대 10개)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["files"], properties: { files: { type: "array", items: { type: "object", properties: { fileName: { type: "string" }, fileSize: { type: "integer" }, contentType: { type: "string" } } } } } } } } },
      responses: { 200: ok("발급 성공", { type: "array", items: { type: "object", properties: { id: { type: "string" }, fileName: { type: "string" }, uploadUrl: { type: "string" } } } }) },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}/attachments/{attachmentId}": {
    delete: {
      tags: ["Docs"], summary: "문서 첨부 삭제 (S3 포함)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }, { name: "attachmentId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("삭제 성공") },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}/attachments/{attachmentId}/url": {
    get: {
      tags: ["Docs"], summary: "문서 첨부 다운로드 URL", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }, { name: "attachmentId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { type: "object", properties: { url: { type: "string" } } }) },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}/comments/upload-urls": {
    post: {
      tags: ["Docs"], summary: "댓글 첨부 업로드 URL 발급 (메타는 댓글 작성/수정 시 함께 저장)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["commentId", "files"], properties: { commentId: { type: "string" }, files: { type: "array", items: { type: "object", properties: { fileName: { type: "string" }, fileSize: { type: "integer" }, contentType: { type: "string" } } } } } } } } },
      responses: { 200: ok("발급 성공", { type: "array", items: { type: "object", properties: { id: { type: "string" }, fileName: { type: "string" }, s3Key: { type: "string" }, uploadUrl: { type: "string" } } } }) },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}/comments/{commentId}/attachments/{attachmentId}/url": {
    get: {
      tags: ["Docs"], summary: "댓글 첨부 다운로드 URL", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }, { name: "commentId", in: "path", required: true, schema: { type: "string" } }, { name: "attachmentId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { type: "object", properties: { url: { type: "string" } } }) },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}/comments/{commentId}": {
    patch: {
      tags: ["Docs"], summary: "문서 댓글 수정 (작성자 본인만, attachments 전달 시 전체 교체+제거분 S3 삭제)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }, { name: "commentId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { body: { type: "string" }, attachments: { type: "array", items: { type: "object" } } } } } } },
      responses: { 200: ok("수정 성공", { type: "object" }) },
    },
    delete: {
      tags: ["Docs"], summary: "문서 댓글 삭제 (작성자/관리자)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }, { name: "commentId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("삭제 성공") },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}/reactions": {
    get: {
      tags: ["Docs"], summary: "문서 반응 집계 (좋아요/싫어요 + 내 반응)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { type: "object", properties: { like: { type: "integer" }, dislike: { type: "integer" }, mine: { type: "string", nullable: true, enum: ["like", "dislike", null] } } }) },
    },
  },
  "/api/documents/docs/{spaceId}/{docId}/reaction": {
    put: {
      tags: ["Docs"], summary: "내 반응 설정/취소 (value: like|dislike|null)", security: bearer,
      parameters: [{ name: "spaceId", in: "path", required: true, schema: { type: "string" } }, { name: "docId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { value: { type: "string", nullable: true, enum: ["like", "dislike", null] } } } } } },
      responses: { 200: ok("반영 후 집계", { type: "object", properties: { like: { type: "integer" }, dislike: { type: "integer" }, mine: { type: "string", nullable: true } } }) },
    },
  },
  "/api/manage/config/taxonomies": {
    get: {
      tags: ["Config"], summary: "CRM 분류체계 목록", security: bearer,
      responses: { 200: ok("조회 성공", { type: "array", items: { type: "object" } }) },
    },
    put: {
      tags: ["Config"], summary: "분류체계 upsert (master 전용)", security: bearer,
      description: "항목(items)은 { key, label, color?, children? } 에 의미 플래그가 붙는다 — reception_type 은 isFault 와 SLA 목표 slaFirstResponseMin·slaResolveMin(분, 선택), resolution_method 는 isTransfer.",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["key", "label"], properties: { key: { type: "string", example: "channel" }, label: { type: "object" }, levels: { type: "integer", enum: [1, 3] }, items: { type: "array", items: { type: "object" } } } } } } },
      responses: { 200: ok("저장 성공", { type: "object" }) },
    },
  },
  "/api/manage/config/taxonomies/{key}": {
    delete: {
      tags: ["Config"], summary: "분류체계 삭제 (master 전용)", security: bearer,
      parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("삭제 성공") },
    },
  },
  "/api/manage/config/taxonomies/seed": {
    post: {
      tags: ["Config"], summary: "CRM 분류체계 기본값 시딩 (master 전용)", security: bearer,
      description: "빠진 기본 분류/항목만 병합(기존 커스터마이즈 보존). body.key 지정 시 해당 분류만 시딩, 미지정 시 전체 + CRM 상태셋.",
      requestBody: { content: { "application/json": { schema: { type: "object", properties: { key: { type: "string", description: "특정 분류만 시딩(예: service_type). 미지정 시 전체" } } } } } },
      responses: { 200: ok("시딩 성공"), 403: commonErrors[403] },
    },
  },
  "/api/manage/stats/dashboard": {
    get: {
      tags: ["Issues"],
      summary: "대시보드 집계 (집계 카운트만 반환)",
      description: "대시보드 화면에서 필요한 totals, byPriority, byProjectStatus, byAssignee, recent 10건을 반환합니다. periodFrom/periodTo 지정 시 유효기간(시작~마감, 없으면 생성~갱신) 겹침 기준으로 집계 대상 이슈를 필터합니다(팀 워크로드 기간 필터).",
      security: bearer,
      parameters: [
        { name: "teamId", in: "query", schema: { type: "string" }, description: "지정 시 해당 팀 프로젝트로 집계 범위 제한" },
        { name: "periodFrom", in: "query", schema: { type: "string", format: "date" }, description: "유효기간 필터 시작(inclusive)" },
        { name: "periodTo", in: "query", schema: { type: "string", format: "date" }, description: "유효기간 필터 끝(inclusive)" },
      ],
      responses: {
        200: ok("조회 성공", {
          type: "object",
          properties: {
            totals: {
              type: "object",
              properties: {
                total: { type: "integer" }, dueSoon: { type: "integer" }, overdue: { type: "integer" },
                createdThisWeek: { type: "integer" }, unassigned: { type: "integer" },
              },
            },
            byPriority: { type: "object", additionalProperties: { type: "integer" } },
            byProjectStatus: { type: "object", additionalProperties: { type: "object", additionalProperties: { type: "integer" } } },
            byAssignee: { type: "object", additionalProperties: { type: "object", properties: { total: { type: "integer" }, dueSoon: { type: "integer" }, overdue: { type: "integer" } } } },
            byReporter: { type: "object", additionalProperties: { type: "integer" }, description: "보고(생성)자 userId → 이슈 수 (기간 필터 반영)" },
            recent: { type: "array", items: { $ref: "#/components/schemas/Issue" } },
          },
        }),
      },
    },
  },
  "/api/manage/workload/plan": {
    post: {
      tags: ["Issues"],
      summary: "하루 할당량 초과 미리보기 (IST-65)",
      description: "저장 전 이슈(issue: id?·projectId·priority·status·startDate·endDate·workMinutes·assigneeIds)를 넣으면 담당자별 날짜 부하를 계산해 미뤄야 할 이슈 목록(moves)을 돌려준다. 하루 용량 = 조직 dailyQuotaHours(기본 8h) × 그날 근무 비율(근무 요일·조직 공휴일·개인 휴무 off/half/quarter/work). 진행 중·리뷰 중은 미루지 않고 blocked 는 미룬다. 우선순위가 낮은 것부터, 같으면 먼저 할당된 것부터 미루며, 그날 여유가 있으면 시작일을 두고 완료일만 늘린다. 아무것도 바꾸지 않는다.",
      security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["issue"], properties: { issue: { type: "object" }, userIds: { type: "array", items: { type: "string" } }, today: { type: "string", example: "2027-01-04" } } } } } },
      responses: { 200: ok("계획", { type: "object", properties: { today: { type: "string" }, quotaMinutes: { type: "integer" }, users: { type: "array", items: { type: "object" } }, moves: { type: "array", items: { type: "object", properties: { issueId: { type: "string", nullable: true }, isTarget: { type: "boolean" }, projectId: { type: "string" }, code: { type: "string" }, title: { type: "string", nullable: true }, from: { type: "object" }, to: { type: "object" } } } } } }), 400: commonErrors[400] },
    },
  },
  "/api/manage/workload/apply": {
    post: {
      tags: ["Issues"],
      summary: "미리보기한 일정 미루기 적용 (IST-65)",
      description: "plan 의 moves 중 기존 이슈만 보낸다(isTarget 은 이슈 저장에 함께 반영). 날짜는 뒤로만 움직일 수 있고(WORKLOAD_MOVE_BACKWARDS), 각 이슈에 scheduleDelay({ days, totalDays, from, to, causeId, causeCode, causeTitle, at }) 와 '며칠·무엇 때문에 미뤄졌는지' 활동로그가 남고 담당자·작성자에게 알림이 간다. scheduleDelay 는 서버 전용 필드로, 다른 경로로 날짜를 바꾸면 지워진다.",
      security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { moves: { type: "array", items: { type: "object", properties: { issueId: { type: "string" }, projectId: { type: "string" }, to: { type: "object", properties: { startDate: { type: "string" }, endDate: { type: "string" } } } } } }, cause: { type: "object", description: "미루게 만든 이슈(먼저 저장한 뒤 보낸다) — 밀린 이슈의 이력·scheduleDelay 에 남는다", properties: { issueId: { type: "string" }, code: { type: "string" }, title: { type: "string" } } } } } } } },
      responses: { 200: ok("적용", { type: "object" }), 400: commonErrors[400], 403: commonErrors[403] },
    },
  },
  "/api/orgs/{orgId}/members/{userId}/work-schedule": {
    patch: {
      tags: ["Orgs"],
      summary: "멤버 근무일 지정 (마스터·리더·owner·admin·platform_admin)",
      description: "본인 설정(PATCH /api/auth/me)과 같은 필드 workWeekdays·workDayOverrides 를 다른 멤버에게 지정한다.",
      security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }, { name: "userId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { workWeekdays: { type: "array", items: { type: "integer" } }, workDayOverrides: { type: "object" } } } } } },
      responses: { 200: ok("저장", { type: "object" }), 403: commonErrors[403], 404: commonErrors[404] },
    },
  },
  "/api/manage/stats/my-due-soon": {
    get: {
      tags: ["Issues"],
      summary: "전체 조직의 내 마감 임박 이슈",
      description: "내가 속한 모든 조직(보관된 멤버십 제외)에서 나에게 배정된(주·보조 담당자) 상위 이슈 중 마감일이 오늘~3일 이내인 미완료 이슈를 마감일 순으로 최대 20건 반환합니다. 조직마다 담당자 인덱스를 한 번 조회하며, 각 조직의 프로젝트 권한과 기밀 프로젝트 규칙을 그 조직 기준으로 적용합니다.",
      security: bearer,
      responses: {
        200: ok("조회 성공", {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" }, code: { type: "string" }, title: { type: "string" },
              projectId: { type: "string" }, projectName: { type: "string" },
              status: { type: "string" }, statusLabel: { type: "string" }, priority: { type: "string" },
              assigneeId: { type: "string" }, assigneeIds: { type: "array", items: { type: "string" } },
              endDate: { type: "string", format: "date" },
              orgId: { type: "string" }, orgName: { type: "string" }, orgSlug: { type: "string" },
            },
          },
        }),
      },
    },
  },
  "/api/manage/stats/workload": {
    get: {
      tags: ["Issues"],
      summary: "담당자별 워크로드(미완료 업무량)",
      description: "담당자(userIds) 또는 팀(teamId/teamName — 보관되지 않은 팀원 전체)의 미완료 업무량을 반환합니다. 최상위 이슈만, 활성 조직·호출자 접근 가능 프로젝트 범위로 집계합니다. from/to 를 주면 그 기간과 일정이 겹치는 미완료 이슈 수(overlapping)를 함께 계산합니다. userIds/teamId/teamName 중 하나는 필수이며 대상은 최대 50명입니다.",
      security: bearer,
      parameters: [
        { name: "userIds", in: "query", schema: { type: "string" }, description: "쉼표로 구분한 userId 목록. 활성 조직 멤버가 아닌 id 는 무시" },
        { name: "teamId", in: "query", schema: { type: "string" }, description: "팀 id — 그 팀의 보관되지 않은 멤버 전원을 대상에 추가" },
        { name: "teamName", in: "query", schema: { type: "string" }, description: "팀 이름(대소문자 무시) — teamId 대신 사용 가능" },
        { name: "from", in: "query", schema: { type: "string", format: "date" }, description: "기간 겹침 계산 시작(inclusive, YYYY-MM-DD)" },
        { name: "to", in: "query", schema: { type: "string", format: "date" }, description: "기간 겹침 계산 끝(inclusive, YYYY-MM-DD)" },
        { name: "excludeIssueId", in: "query", schema: { type: "string" }, description: "집계에서 뺄 이슈 id(수정 중인 이슈)" },
      ],
      responses: {
        200: ok("조회 성공", {
          type: "object",
          properties: {
            team: { type: "object", nullable: true, properties: { id: { type: "string" }, name: { type: "string" } } },
            users: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  userId: { type: "string" },
                  name: { type: "string", nullable: true },
                  open: { type: "integer", description: "미완료 이슈 수" },
                  inProgress: { type: "integer", description: "진행 계열(doing) 이슈 수" },
                  overdue: { type: "integer", description: "마감일 경과 미완료 수" },
                  dueSoon: { type: "integer", description: "오늘~3일 내 마감 미완료 수" },
                  byPriority: { type: "object", additionalProperties: { type: "integer" } },
                  overlapping: { type: "integer", nullable: true, description: "from/to 와 일정이 겹치는 미완료 수(from/to 미지정 시 null)" },
                  overlappingItems: {
                    type: "array", nullable: true,
                    description: "from/to 와 일정이 겹치는 미완료 이슈(시작일 오름차순, 시작일 없음은 뒤). from/to 미지정 시 null",
                    items: {
                      type: "object",
                      properties: {
                        id: { type: "string" }, code: { type: "string" }, title: { type: "string" }, projectId: { type: "string" },
                        status: { type: "string" }, priority: { type: "string" },
                        startDate: { type: "string", nullable: true }, endDate: { type: "string", nullable: true },
                      },
                    },
                  },
                  inProgressItems: {
                    type: "array",
                    description: "진행 중 이슈(마감일 오름차순, 마감일 없음은 뒤)",
                    items: {
                      type: "object",
                      properties: {
                        id: { type: "string" }, code: { type: "string" }, title: { type: "string" }, projectId: { type: "string" },
                        status: { type: "string" }, priority: { type: "string" },
                        startDate: { type: "string", nullable: true }, endDate: { type: "string", nullable: true },
                      },
                    },
                  },
                },
              },
            },
          },
        }),
        400: errorResponse("userIds/teamId 누락 · 날짜 형식 오류 · 대상 50명 초과"),
        404: errorResponse("팀을 찾을 수 없음"),
      },
    },
  },
  "/api/manage/issues/assignee/{assigneeId}": {
    get: {
      tags: ["Issues"], summary: "담당자별 이슈 목록", security: bearer,
      parameters: [{ name: "assigneeId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Issue" } }) },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}": {
    get: {
      tags: ["Issues"], summary: "이슈 단건 조회", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok("조회 성공", { $ref: "#/components/schemas/Issue" }), 404: commonErrors[404] },
    },
    patch: {
      tags: ["Issues"], summary: "이슈 수정", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/UpdateIssueBody" } } } },
      responses: { 200: ok("수정 성공", { $ref: "#/components/schemas/Issue" }), 409: { description: "WORKLOAD_CONFIRM_REQUIRED — 하루 할당량 초과(API 토큰 요청). data.workload 의 계획을 확인하고 workloadConfirm 을 붙여 다시 보낸다" } },
    },
    delete: {
      tags: ["Issues"], summary: "이슈 삭제 (하위이슈 포함)", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok("삭제 성공") },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/raw": {
    put: {
      tags: ["Issues"], summary: "이슈 RAW 업데이트 (마이그레이션용)", description: "일반 수정 필드(UpdateIssueBody)에서 code·projectId·resolvedAt·workloadConfirm·editorImageKeys 를 뺀 필드만 저장한다.", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
      responses: { 200: ok("수정 성공") },
    },
  },

  // ─── Comments ───
  "/api/manage/issues/{projectId}/{issueId}/comments": {
    get: {
      tags: ["Comments"], summary: "댓글 목록 (옵션 트리)", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "threaded", in: "query", schema: { type: "boolean" }, description: "true면 parentCommentId 기반 트리(replies[])" },
      ],
      responses: { 200: ok() },
    },
    post: {
      tags: ["Comments"], summary: "댓글 추가", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CommentBody" } } } },
      responses: { 201: ok("생성 성공") },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/comments/{commentId}": {
    patch: {
      tags: ["Comments"], summary: "댓글 수정", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "commentId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CommentBody" } } } },
      responses: { 200: ok("수정 성공") },
    },
    delete: {
      tags: ["Comments"], summary: "댓글 삭제", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "commentId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok("삭제 성공") },
    },
  },

  // ─── Attachments ───
  "/api/manage/editor/image-upload": {
    post: {
      tags: ["Attachments"], summary: "에디터 이미지 업로드 URL 발급", description: "응답의 contentType 을 PUT 의 Content-Type 헤더로 그대로 보낸다(서명에 포함, 다르면 403). 이미지만 가능하고 SVG 는 거부한다.", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/EditorImageBody" } } } },
      responses: { 200: ok("URL 발급 성공") },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/attachments/upload-urls": {
    post: {
      tags: ["Attachments"],
      summary: "이슈 첨부파일 업로드 presigned URL 발급 (다중)",
      description: "응답의 uploadUrl 로 클라이언트가 직접 S3 PUT. 메타데이터(`Attachment`)는 서버가 자동으로 이슈에 append. 응답에는 uploadUrl 외에 id/fileName 만 포함 — 나머지 필드는 이슈 GET 시 attachments[] 로 확인.",
      security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/AttachmentUploadBody" } } } },
      responses: {
        200: ok("URL 발급 성공", { type: "array", items: { $ref: "#/components/schemas/AttachmentUploadResult" } }),
        400: errorResponse("files 누락 또는 이슈당 첨부 개수 초과"),
        404: errorResponse("이슈를 찾을 수 없음"),
      },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/attachments": {
    post: {
      tags: ["Attachments"],
      summary: "이슈 첨부파일 직접 업로드 (multipart/form-data)",
      description: "presigned 2단계 없이 파일 바이너리를 form-data(`files` 필드, 다중 가능)로 직접 전송. 서버가 S3 PUT + 메타데이터 자동 append. 응답으로 저장된 `Attachment` 배열 반환. (참고: AWS Lambda 배포 환경은 API Gateway 페이로드 한도 6MB 적용)",
      security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: {
        required: true,
        content: {
          "multipart/form-data": {
            schema: {
              type: "object",
              required: ["files"],
              properties: {
                files: { type: "array", items: { type: "string", format: "binary" }, description: "업로드할 파일 (다중)" },
              },
            },
          },
        },
      },
      responses: {
        200: ok("업로드 성공", { type: "array", items: { $ref: "#/components/schemas/Attachment" } }),
        400: errorResponse("files 누락 또는 개수/크기 초과"),
        404: errorResponse("이슈를 찾을 수 없음"),
      },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/attachments/{attachmentId}/url": {
    get: {
      tags: ["Attachments"],
      summary: "이슈 첨부파일 다운로드 presigned URL 발급",
      security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "attachmentId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: {
        200: ok("URL 발급 성공", { $ref: "#/components/schemas/AttachmentDownloadUrl" }),
        404: errorResponse("이슈 또는 첨부파일을 찾을 수 없음"),
      },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/attachments/{attachmentId}": {
    delete: {
      tags: ["Attachments"],
      summary: "이슈 첨부파일 삭제",
      description: "이슈에서 메타데이터 제거 + S3 객체 삭제 시도(실패해도 메타데이터는 제거됨). 트리거 `attachment.removed` 발사.",
      security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "attachmentId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: {
        200: ok("삭제 성공"),
        404: errorResponse("이슈 또는 첨부파일을 찾을 수 없음"),
      },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/comments/upload-urls": {
    post: {
      tags: ["Attachments"],
      summary: "댓글 첨부파일 업로드 presigned URL 발급 (다중)",
      description: "댓글 작성 전에 첨부를 먼저 업로드. 응답으로 받은 메타데이터 배열을 댓글 POST 의 `attachments` 필드에 그대로 넣어 댓글을 생성한다.",
      security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CommentAttachmentUploadBody" } } } },
      responses: {
        200: ok("URL 발급 성공", { type: "array", items: { $ref: "#/components/schemas/CommentAttachmentUploadResult" } }),
        400: errorResponse("commentId/files 누락"),
        404: errorResponse("이슈를 찾을 수 없음"),
      },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/comments/{commentId}/attachments/{attachmentId}/url": {
    get: {
      tags: ["Attachments"],
      summary: "댓글 첨부파일 다운로드 presigned URL 발급",
      security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "commentId", in: "path", required: true, schema: { type: "string" } },
        { name: "attachmentId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: {
        200: ok("URL 발급 성공", { $ref: "#/components/schemas/AttachmentDownloadUrl" }),
        404: errorResponse("이슈/댓글/첨부 중 하나를 찾을 수 없음"),
      },
    },
  },

  // ─── Releases ───
  "/api/manage/releases": {
    get: { tags: ["Releases"], summary: "전체 릴리스 목록", security: bearer, responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Release" } }) } },
    post: {
      tags: ["Releases"], summary: "릴리스 생성", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateReleaseBody" } } } },
      responses: {
        201: ok("생성 성공", { $ref: "#/components/schemas/Release" }),
        400: errorResponse("필수 누락 또는 코드 형식 위반 (RELEASE_CODE_REQUIRED, RELEASE_CODE_INVALID)"),
        409: errorResponse("같은 프로젝트 내 코드 중복 (RELEASE_CODE_DUPLICATE)"),
      },
    },
  },
  "/api/manage/releases/project/{projectId}": {
    get: {
      tags: ["Releases"], summary: "프로젝트별 릴리스 목록", security: bearer,
      parameters: [{ name: "projectId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Release" } }) },
    },
  },
  "/api/manage/releases/{projectId}/{releaseId}": {
    get: {
      tags: ["Releases"], summary: "단건 릴리스 조회(이력 포함)", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "releaseId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: {
        200: ok("조회 성공", { $ref: "#/components/schemas/Release" }),
        404: errorResponse("릴리스 없음 (NOT_FOUND)"),
      },
    },
    patch: {
      tags: ["Releases"], summary: "릴리스 수정", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "releaseId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/UpdateReleaseBody" } } } },
      responses: {
        200: ok("수정 성공"),
        400: errorResponse("코드 형식 위반 (RELEASE_CODE_REQUIRED, RELEASE_CODE_INVALID)"),
        409: errorResponse("같은 프로젝트 내 코드 중복 (RELEASE_CODE_DUPLICATE)"),
      },
    },
    delete: {
      tags: ["Releases"], summary: "릴리스 삭제", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "releaseId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok("삭제 성공") },
    },
  },
  "/api/manage/releases/{projectId}/{releaseId}/start": {
    post: {
      tags: ["Releases"], summary: "릴리스 진행 시작 (planned → in_progress)", security: bearer,
      description: "상태만 바꾼다. 완료(complete)와 달리 묶인 이슈를 done 으로 만들지 않는다.",
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "releaseId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok("진행 상태로 변경됨"), 404: commonErrors[404] },
    },
  },
  "/api/manage/releases/{projectId}/{releaseId}/complete": {
    post: {
      tags: ["Releases"], summary: "릴리스 완료 (연결 이슈 done 처리)", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "releaseId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok("완료 처리 성공") },
    },
  },

  // ─── Config: Status Options ───
  "/api/manage/config/statuses": {
    get: { tags: ["Config"], summary: "상태 옵션 목록", security: bearer, responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/StatusOption" } }) } },
    put: {
      tags: ["Config"], summary: "상태 옵션 upsert", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/StatusUpsertBody" } } } },
      responses: { 200: ok("저장 성공") },
    },
  },
  "/api/manage/config/statuses/{key}": {
    delete: {
      tags: ["Config"], summary: "상태 옵션 삭제", security: bearer,
      parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("삭제 성공") },
    },
  },
  "/api/manage/config/statuses/reorder": {
    post: {
      tags: ["Config"], summary: "상태 옵션 순서 변경", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ReorderStatusBody" } } } },
      responses: { 200: ok("변경 성공") },
    },
  },

  // ─── Notifications ───
  "/api/manage/notifications": {
    get: { tags: ["Notifications"], summary: "내 알림 목록", security: bearer, responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Notification" } }) } },
  },
  "/api/manage/notifications/unread-count": {
    get: { tags: ["Notifications"], summary: "읽지 않은 알림 수", security: bearer, responses: { 200: ok("조회 성공") } },
  },
  "/api/manage/notifications/{notificationId}/read": {
    patch: {
      tags: ["Notifications"], summary: "알림 읽음 처리", security: bearer,
      parameters: [{ name: "notificationId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("처리 성공") },
    },
  },
  "/api/manage/notifications/read-all": {
    post: { tags: ["Notifications"], summary: "전체 알림 읽음 처리", security: bearer, responses: { 200: ok("처리 성공") } },
  },

  // ─── Agents (Phase 2-1) — master only ───
  "/api/auth/agents": {
    post: {
      tags: ["Agents"], summary: "에이전트 생성 (master)", security: bearer,
      description:
        "actorType=agent 사용자 + 기본 itk_ 토큰 발급. token은 응답에서만 노출. " +
        "소속 조직은 요청자(토큰 주인)의 활성 조직(X-Org-Id 또는 lastActiveOrgId)을 따르며, 활성 조직이 없으면 400 NO_ACTIVE_ORG. " +
        "ownerUserId 미지정 시 요청자 본인. scopes 미지정 시 기본 스코프(issues:read, issues:write, comments:write).",
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["name"],
        properties: {
          name: { type: "string", example: "claude-bot" },
          ownerUserId: { type: "string" },
          vendor: { type: "string", example: "claude" },
          model: { type: "string", example: "opus-4-7" },
          projectIds: { type: "array", items: { type: "string" } },
          allProjects: { type: "boolean", description: "조직의 전 프로젝트 접근(이후 생성되는 프로젝트 포함). true 면 projectIds 는 무시된다. 프로젝트 범위만 넓힐 뿐 조직 관리 권한은 주지 않으며, 기밀 프로젝트에서는 자신이 등록한 이슈만 보인다" },
          scopes: { type: "array", items: { type: "string" }, description: "기본 토큰의 스코프. 미지정 시 기본 스코프" },
          expiresAt: { type: "string", nullable: true, description: "ISO 8601 · \"never\" · null(무기한)" },
        },
      } } } },
      responses: { 201: ok("생성 성공") },
    },
    get: {
      tags: ["Agents"], summary: "에이전트 목록 (master)", security: bearer,
      description: "요청자의 활성 조직에 속한 에이전트만 반환. 응답에 서버가 허용하는 scopes 카탈로그와 defaultScopes 포함.",
      responses: { 200: ok("조회 성공") },
    },
  },
  "/api/auth/agents/{userId}": {
    delete: {
      tags: ["Agents"], summary: "에이전트 비활성화 (master)", security: bearer,
      parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
      description: "disabled=true + tokenVersion bump으로 모든 토큰 무효화.",
      responses: { 200: ok("처리 성공") },
    },
  },
  "/api/auth/agents/{userId}/tokens": {
    get: {
      tags: ["Agents"], summary: "에이전트 토큰 목록 (master)", security: bearer,
      parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
      description: "해시만 저장하므로 원문 토큰은 반환하지 않는다(prefix·스코프·만료·마지막 사용만).",
      responses: { 200: ok("조회 성공") },
    },
    post: {
      tags: ["Agents"], summary: "에이전트 토큰 추가 발급 (master)", security: bearer,
      parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
      description:
        "에이전트는 비밀번호가 없어 스스로 토큰을 만들 수 없으므로 master 가 대신 발급한다. token 원문은 이 응답에서만 노출. " +
        "API 토큰으로는 호출할 수 없다(403 TOKEN_ORIGIN_FORBIDDEN) — 토큰이 토큰을 찍어내지 못하게 한다.",
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["name"],
        properties: {
          name: { type: "string", example: "녹취변환 서비스" },
          scopes: { type: "array", items: { type: "string" } },
          expiresAt: { type: "string", nullable: true },
        },
      } } } },
      responses: { 201: ok("발급 성공") },
    },
  },
  "/api/auth/agents/{userId}/tokens/{tokenId}": {
    delete: {
      tags: ["Agents"], summary: "에이전트 토큰 폐기 (master)", security: bearer,
      parameters: [
        { name: "userId", in: "path", required: true, schema: { type: "string" } },
        { name: "tokenId", in: "path", required: true, schema: { type: "string" } },
      ],
      description: "해당 토큰만 즉시 무효화. 나머지 토큰과 에이전트 자체는 유지.",
      responses: { 200: ok("처리 성공") },
    },
  },

  // ─── Activity Log (Phase 2-2) ───
  "/api/manage/issues/{projectId}/{issueId}/activity": {
    get: {
      tags: ["Activity Log"], summary: "이슈 활동 이력", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "limit", in: "query", schema: { type: "integer", default: 50, maximum: 200 } },
        { name: "cursor", in: "query", schema: { type: "string" } },
      ],
      responses: { 200: ok("최신순 EVENT 항목") },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/agent-events": {
    post: {
      tags: ["Activity Log"], summary: "에이전트 세션 시작·종료를 이슈 활동 로그에 남김 (IST-50)", security: bearer,
      description: "브라우저가 이슈에서 연 에이전트 세션을 보고한다. 세션 id 당 한 줄(중복 보고는 무시), 종료는 시작 줄이 있는 세션만 남고 소요 시간은 시작 줄 기준으로 서버가 계산한다. 알림·웹훅·트리거를 발생시키지 않는다.",
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["event", "sessionId"], properties: {
        event: { type: "string", enum: ["started", "restarted", "ended"], description: "restarted 는 끝난 세션이 다시 시작된 경우 — 그 세션의 마지막 줄이 종료일 때만 남는다" },
        sessionId: { type: "string" },
        runner: { type: "string", description: "started 전용" },
        model: { type: "string", description: "started 전용" },
        permissionMode: { type: "string", description: "started 전용" },
        reason: { type: "string", enum: ["exited", "failed", "stopped"], description: "ended 전용" },
        endedAt: { type: "integer", description: "ended 전용 — 종료(마지막 활동) 시각 epoch ms" },
      } } } } },
      responses: { 200: ok("{ recorded, activity }") },
    },
  },
  "/api/manage/projects/{projectId}/activity": {
    get: {
      tags: ["Activity Log"], summary: "프로젝트 활동 타임라인", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "since", in: "query", schema: { type: "string", format: "date-time" }, description: "이 시각 이후 이벤트만" },
        { name: "limit", in: "query", schema: { type: "integer", default: 50 } },
        { name: "cursor", in: "query", schema: { type: "string" } },
      ],
      responses: { 200: ok("이벤트 배열 + nextCursor") },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/history": {
    get: {
      tags: ["Activity Log"], summary: "이슈 변경 이력(되돌리기 메타 포함)", security: bearer,
      description: "이슈의 활동로그를 최신순으로, 각 이벤트의 before/after delta 와 revertable(되돌리기 가능) 플래그와 함께 반환.",
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "limit", in: "query", schema: { type: "integer", default: 200 } },
      ],
      responses: { 200: ok("이력 항목 배열", { type: "array", items: { type: "object", properties: {
        eventId: { type: "string" }, ts: { type: "string", format: "date-time" }, eventType: { type: "string" },
        actorId: { type: "string", nullable: true }, actorType: { type: "string" },
        before: { type: "object", nullable: true }, after: { type: "object", nullable: true },
        revertable: { type: "boolean" },
      } } }) },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/revert": {
    post: {
      tags: ["Activity Log"], summary: "특정 시점으로 이슈 복원", security: bearer,
      description: "선택 이벤트 '직전 상태'로 이슈를 복원한다(그 이벤트와 이후 변경을 모두 되돌림). 복원 자체가 새 활동로그 이벤트로 기록되어 재복원 가능. dryRun=true 면 적용 없이 복원 patch(계획)만 반환.",
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["eventId"],
        properties: {
          eventId: { type: "string", description: "이 이벤트 직전 상태로 복원" },
          dryRun: { type: "boolean", default: false, description: "true 면 적용 없이 계획만" },
        },
      } } } },
      responses: {
        200: ok("복원 결과", { type: "object", properties: {
          dryRun: { type: "boolean" }, targetEventId: { type: "string" },
          patch: { type: "object" }, fields: { type: "array", items: { type: "string" } },
          applied: { type: "boolean" }, reason: { type: "string", nullable: true },
        } }),
        400: errorResponse("eventId 누락"),
        404: errorResponse("이슈/이벤트 없음"),
      },
    },
  },

  // ─── Webhooks (Phase 3-1) ───
  "/api/manage/webhooks/events": {
    get: { tags: ["Webhooks"], summary: "지원 이벤트 목록", security: bearer, responses: { 200: ok("string 배열") } },
  },
  "/api/manage/webhooks": {
    post: {
      tags: ["Webhooks"], summary: "웹훅 등록 (webhooks:admin)", security: bearer,
      description: "secret은 생성 응답에서만 노출. 발송 시 X-Signature: sha256=<hmac> 헤더 동봉. 등록 가능 이벤트는 GET /webhooks/events 참고. 4회 시도(0,1,2,4초) 후 lastStatus 기록.",
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["projectId", "url", "events"],
        properties: {
          projectId: { type: "string" },
          url: { type: "string", example: "https://webhook.site/uuid" },
          events: { type: "array", items: { type: "string" }, example: ["issue.created", "comment.added"] },
          secret: { type: "string", description: "미지정 시 자동 생성 (24byte hex)" },
        },
      } } } },
      responses: { 201: ok("생성 성공") },
    },
  },
  "/api/manage/webhooks/{projectId}": {
    get: {
      tags: ["Webhooks"], summary: "프로젝트 웹훅 목록 (secret 제외)", security: bearer,
      parameters: [{ name: "projectId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok() },
    },
  },
  "/api/manage/webhooks/{projectId}/{id}": {
    delete: {
      tags: ["Webhooks"], summary: "웹훅 삭제 (webhooks:admin)", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "id", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok() },
    },
  },

  // ─── Git integration (GitHub / GitLab / Gitea, bidirectional) ───
  "/api/git/{provider}/webhook": {
    post: {
      tags: ["Git"], summary: "Git 웹훅 수신 (전역·비인증, 서명검증)",
      description: "GitHub/GitLab/Gitea 웹훅 수신. integration 식별은 ?integrationId=. 서명검증(GitHub: X-Hub-Signature-256, Gitea: X-Gitea-Signature, GitLab: X-Gitlab-Token)에 실패하면 401 WEBHOOK_SIGNATURE_INVALID(integration 미존재는 404). PR/커밋 텍스트의 이슈코드를 prefix 로 프로젝트 해석 후 integration.projectIds 스코프(비어있으면 조직 전체)에 속한 이슈에 GITREF 를 연결하고 git_linked 활동을 기록한다. 닫기 키워드 매칭 시 이벤트별 statusMap(prOpened/prMerged/prClosed/commit)에 설정된 상태로 자동전환.",
      parameters: [
        { name: "provider", in: "path", required: true, schema: { type: "string", enum: ["github", "gitlab", "gitea"] } },
        { name: "integrationId", in: "query", required: true, schema: { type: "string" }, description: "웹훅을 받을 git 연동 ID" },
      ],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
      responses: { 200: ok("수신 성공"), 401: errorResponse("서명 검증 실패 (WEBHOOK_SIGNATURE_INVALID)"), 404: errorResponse("integration 없음 (NOT_FOUND)"), 400: errorResponse("잘못된 프로바이더/본문") },
    },
  },
  "/api/git/integrations": {
    get: {
      tags: ["Git"], summary: "활성 org 조직 레벨 git 연동 목록", security: bearer,
      description: "활성 조직(X-Org-Id)의 조직 레벨 git 연동을 배열로 반환. secret/token 은 hasSecret/hasToken boolean 으로만 노출. 응답 data[]: { id, provider, repo, projectIds, statusMap:{prOpened,prMerged,prClosed,commit}, autoBranchStatus, enabled, hasSecret, hasToken, createdAt, updatedAt }.",
      responses: { 200: ok("data: git 연동 배열"), 403: commonErrors[403] },
    },
    post: {
      tags: ["Git"], summary: "조직 레벨 git 연동 생성 (master + webhooks:admin)", security: bearer,
      description: "조직 레벨 멀티프로젝트 git 연동을 생성한다. projectIds 가 비어있으면 조직 전체 이슈를 대상으로 한다. secret/token 은 응답에 raw 로 노출하지 않는다(hasSecret/hasToken boolean).",
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["provider"],
        properties: {
          provider: { type: "string", enum: ["github", "gitlab", "gitea"] },
          repo: { type: "string", example: "owner/repo" },
          secret: { type: "string", description: "웹훅 서명검증 시크릿" },
          token: { type: "string", description: "아웃바운드 API 토큰(양방향 회신용)" },
          projectIds: { type: "array", items: { type: "string" }, description: "대상 프로젝트 ID 목록(빈 배열=조직 전체)" },
          statusMap: {
            type: "object",
            description: "이벤트별 자동 상태전환 맵. 각 값은 상태 key 또는 null/빈값(off).",
            properties: {
              prOpened: { type: "string", nullable: true, description: "PR open/reopen 시 전환할 상태 key" },
              prMerged: { type: "string", nullable: true, description: "PR merged 시 전환할 상태 key" },
              prClosed: { type: "string", nullable: true, description: "PR closed(머지 아님) 시 전환할 상태 key" },
              commit: { type: "string", nullable: true, description: "커밋 push 시 전환할 상태 key" },
            },
          },
          branchTemplate: { type: "string", nullable: true, description: "브랜치 이름 규칙. {code}/{slug}/{type} 치환, 빈값이면 {code}-{slug}. 예: feature/{code}-{slug}" },
          autoBranchStatus: { type: "string", nullable: true, description: "이 상태 key 로 전이되면 자동으로 브랜치 생성(null=off). 암호화 대상 아님." },
          enabled: { type: "boolean" },
        },
      } } } },
      responses: { 201: ok("생성 성공"), 400: errorResponse("알 수 없는 프로바이더 (PROVIDER_UNKNOWN)"), 403: commonErrors[403] },
    },
  },
  "/api/git/integrations/{id}": {
    patch: {
      tags: ["Git"], summary: "조직 레벨 git 연동 수정 (master + webhooks:admin)", security: bearer,
      description: "부분 수정. secret/token 미전달 시 기존값 유지(빈 문자열은 해제). statusMap 은 전달 시 통째 교체(각 값은 상태 key 또는 null/빈값=off).",
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object",
        properties: {
          provider: { type: "string", enum: ["github", "gitlab", "gitea"] },
          repo: { type: "string", example: "owner/repo" },
          secret: { type: "string", description: "웹훅 서명검증 시크릿(빈값=해제)" },
          token: { type: "string", description: "아웃바운드 API 토큰(빈값=해제)" },
          projectIds: { type: "array", items: { type: "string" } },
          statusMap: {
            type: "object",
            description: "이벤트별 자동 상태전환 맵(통째 교체). 각 값은 상태 key 또는 null/빈값(off).",
            properties: {
              prOpened: { type: "string", nullable: true },
              prMerged: { type: "string", nullable: true },
              prClosed: { type: "string", nullable: true },
              commit: { type: "string", nullable: true },
            },
          },
          branchTemplate: { type: "string", nullable: true, description: "브랜치 이름 규칙(빈값=기본 {code}-{slug})." },
          autoBranchStatus: { type: "string", nullable: true, description: "이 상태 key 로 전이 시 자동 브랜치 생성(null/빈값=off)." },
          enabled: { type: "boolean" },
        },
      } } } },
      responses: { 200: ok("수정 성공"), 400: errorResponse("알 수 없는 프로바이더 (PROVIDER_UNKNOWN)"), 403: commonErrors[403], 404: errorResponse("integration 없음 (NOT_FOUND)") },
    },
    delete: {
      tags: ["Git"], summary: "조직 레벨 git 연동 삭제 (master + webhooks:admin)", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("삭제 성공"), 403: commonErrors[403] },
    },
  },
  "/api/git/integrations/{id}/branch": {
    post: {
      tags: ["Git"], summary: "이슈용 브랜치 생성 (master + webhooks:admin)", security: bearer,
      description: "integration.provider 로 실제 원격 브랜치를 생성한다. 이름은 이슈코드+제목 슬러그(예: FON-123-login-fix). 토큰 미설정 시 NO_TOKEN, gitea/gogs 는 baseUrl 미설정 시 NO_BASEURL, azuredevops 는 NOT_SUPPORTED. 성공 시 GITREF(kind:branch) 저장 + git_branch_created 활동 기록. 응답 data: { name, url }.",
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["issueCode"],
        properties: {
          issueCode: { type: "string", example: "FON-123", description: "브랜치를 붙일 이슈 코드" },
          base: { type: "string", description: "기준 브랜치(미지정 시 main)" },
        },
      } } } },
      responses: { 200: ok("data: { name, url }"), 400: errorResponse("issueCode 누락/토큰 없음/미지원 (ISSUE_CODE_REQUIRED, NO_TOKEN, NO_BASEURL, NOT_SUPPORTED)"), 403: commonErrors[403], 404: errorResponse("integration/이슈 없음 (NOT_FOUND)") },
    },
  },
  "/api/git/integrations/{id}/branch-name": {
    get: {
      tags: ["Git"], summary: "브랜치 이름 규칙 미리보기 (복사용, 토큰 불필요)", security: bearer,
      description: "실제 브랜치를 만들지 않고 이름 규칙만 반환한다(사용자가 직접 만들 때 복사용). 응답 data: { name }.",
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "string" } },
        { name: "issueCode", in: "query", required: true, schema: { type: "string" }, description: "이슈 코드(예: FON-123)" },
      ],
      responses: { 200: ok("data: { name }"), 400: errorResponse("issueCode 누락 (ISSUE_CODE_REQUIRED)"), 404: errorResponse("이슈 없음 (NOT_FOUND)") },
    },
  },
  "/api/git/refs": {
    get: {
      tags: ["Git"], summary: "이슈의 GITREF 목록", security: bearer,
      parameters: [
        { name: "projectId", in: "query", required: true, schema: { type: "string" } },
        { name: "issueId", in: "query", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok("GITREF 배열"), 400: commonErrors[400], 403: commonErrors[403] },
    },
  },
  "/api/git/refs/{refId}": {
    delete: {
      tags: ["Git"], summary: "GITREF 삭제", security: bearer,
      parameters: [
        { name: "refId", in: "path", required: true, schema: { type: "string" } },
        { name: "projectId", in: "query", required: true, schema: { type: "string" } },
        { name: "issueId", in: "query", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok(), 400: commonErrors[400], 403: commonErrors[403] },
    },
  },

  // ─── Comments threading / reactions (Phase 4-1) ───
  "/api/manage/issues/{projectId}/{issueId}/comments/{commentId}/reactions": {
    post: {
      tags: ["Comments"], summary: "댓글 이모지 리액션 토글", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "commentId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["emoji"],
        properties: { emoji: { type: "string", example: "👍" } },
      } } } },
      responses: { 200: ok("업데이트된 댓글 (reactions 객체 포함)") },
    },
  },

  // ─── Suggestions (Phase 4-2) ───
  "/api/manage/issues/{projectId}/{issueId}/suggestions": {
    post: {
      tags: ["Suggestions"], summary: "이슈 변경 제안 생성", security: bearer,
      description: "에이전트는 직접 변경 대신 제안만. 사람이 accept하면 적용. 화이트리스트 필드: status, priority, assigneeId, assigneeIds, type, title, description, releaseId, startDate, endDate, estimatePoints, workMinutes, tags, parentId.",
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["targetField", "proposedValue"],
        properties: {
          targetField: { type: "string", example: "priority" },
          proposedValue: { description: "임의 값 (필드 타입에 따라)" },
          rationale: { type: "string" },
        },
      } } } },
      responses: { 201: ok() },
    },
    get: {
      tags: ["Suggestions"], summary: "제안 목록", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "status", in: "query", schema: { type: "string", enum: ["pending", "accepted", "rejected"] } },
      ],
      responses: { 200: ok() },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/suggestions/{sid}/accept": {
    post: {
      tags: ["Suggestions"], summary: "제안 승인 (이슈에 적용 + Activity 기록)", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "sid", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok() },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/suggestions/{sid}/reject": {
    post: {
      tags: ["Suggestions"], summary: "제안 거절", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "sid", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok() },
    },
  },

  // ─── Issue Links / Blocker (Phase 5-1) ───
  "/api/manage/issues/blocked": {
    get: {
      tags: ["Issue Links"], summary: "차단된 이슈 목록", security: bearer,
      parameters: [{ name: "projectId", in: "query", required: true, schema: { type: "string" } }],
      responses: { 200: ok("isBlocked=true 이슈") },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/escalate": {
    post: {
      tags: ["CRM"], summary: "티켓 → 개발 이슈 이관 (IST-11)", security: bearer,
      description:
        "CRM 템플릿 프로젝트의 티켓을 비-CRM 프로젝트의 개발 이슈로 만든다. 본문은 서버가 조직 언어로 조립하며 " +
        "담당자(Contact)의 이름·전화·이메일은 절대 복사하지 않는다(고객사명과 티켓 코드만). 티켓 본문은 " +
        "`includeDescription: true` 일 때만 옮긴다(기본 false — 상담원이 본문에 연락처를 적어 두는 일이 잦다). " +
        "두 이슈는 blocks/blocked-by 로 연결되고 티켓은 `crm_transferred` 로 이동한다. " +
        "**이슈가 만들어진 뒤에는 실패해도 201 이다** — 링크·상태 단계의 실패는 `warnings`(요청 로케일) 로 " +
        "돌려주고 500 을 던지지 않는다. 500 은 오류 메시지가 'Internal server error' 로 덮여 사용자가 재시도하고, " +
        "고아 이슈가 하나 더 생기기 때문. 링크가 실패하면 티켓 상태도 바꾸지 않는다. " +
        "`Idempotency-Key` 헤더 지원(24h) — 재시도가 새 이슈를 만들지 않게 클라이언트가 보낸다.",
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["targetProjectId"],
        properties: {
          targetProjectId: { type: "string", description: "대상(개발) 프로젝트 id — CRM 템플릿 불가" },
          title: { type: "string", description: "생략하면 티켓 제목. 200자로 자른다" },
          assigneeId: { type: "string", description: "생성될 이슈의 담당자 userId. 비우면 대상 프로젝트의 autoTriage 규칙을 따른다" },
          includeDescription: { type: "boolean", default: false, description: "티켓 본문을 개발 이슈 본문에 함께 옮길지. 본문에 고객 연락처가 적혀 있을 수 있어 기본은 false" },
        },
      } } } },
      responses: {
        201: ok("이관 완료", { type: "object", properties: {
          issue: { type: "object", description: "생성된 개발 이슈" },
          ticket: { type: "object", description: "갱신된 티켓 (상태 변경을 건너뛰었으면 원본 그대로)" },
          warnings: { type: "array", items: { type: "string" }, description: "건너뛰거나 실패한 단계의 안내 문구(요청 로케일). 비어 있지 않으면 화면에 함께 보여야 한다" },
        } }),
        400: errorResponse("CRM 티켓이 아니거나 대상 프로젝트가 잘못됨"),
        404: errorResponse("티켓 또는 대상 프로젝트 없음"),
        409: errorResponse("이미 완료된 티켓"),
      },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/links": {
    post: {
      tags: ["Issue Links"], summary: "링크 생성 (양방향 자동)", security: bearer,
      description: "relation: blocks/blocked-by/duplicates/duplicated-by/relates-to. internal은 targetCode 또는 targetProjectId+targetIssueId. external은 externalRef.",
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["relation"],
        properties: {
          relation: { type: "string", enum: ["blocks", "blocked-by", "duplicates", "duplicated-by", "relates-to"] },
          targetCode: { type: "string", example: "FON-123" },
          targetProjectId: { type: "string" },
          targetIssueId: { type: "string" },
          externalRef: { type: "object", properties: { type: { type: "string" }, url: { type: "string" }, note: { type: "string" } } },
        },
      } } } },
      responses: { 201: ok() },
    },
    get: {
      tags: ["Issue Links"], summary: "이슈 링크 목록", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok() },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/links/{linkId}": {
    delete: {
      tags: ["Issue Links"], summary: "링크 삭제 (양방향 정리)", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "linkId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok() },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/links/{linkId}/resolve": {
    post: {
      tags: ["Issue Links"], summary: "externalRef 해제", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
        { name: "linkId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok() },
    },
  },

  // ─── Custom Fields (Phase 5-2) ───
  "/api/manage/config/custom-fields": {
    get: { tags: ["Config"], summary: "커스텀 필드 정의 목록", security: bearer, responses: { 200: ok() } },
    put: {
      tags: ["Config"], summary: "커스텀 필드 정의 추가/갱신 (master)", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["key", "type"],
        properties: {
          key: { type: "string", example: "prUrl", description: "영문자로 시작하는 41자 이내 식별자" },
          label: { type: "string" },
          type: { type: "string", enum: ["text", "number", "select", "date", "url"] },
          options: { type: "array", items: { type: "string" }, description: "select 타입 필수" },
          appliesTo: { type: "string", enum: ["issue", "project"] },
          required: { type: "boolean" },
        },
      } } } },
      responses: { 200: ok() },
    },
  },
  "/api/manage/config/custom-fields/{key}": {
    delete: {
      tags: ["Config"], summary: "커스텀 필드 정의 삭제 (master)", security: bearer,
      parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok() },
    },
  },

  // ─── Triage (Phase 5-3) / Defer (Phase 5-5) ───
  "/api/manage/triage": {
    get: {
      tags: ["Domain"], summary: "트리아지 인박스 (status=triage)", security: bearer,
      parameters: [{ name: "projectId", in: "query", required: true, schema: { type: "string" } }],
      description: "프로젝트의 autoTriage=true이면 무할당 신규 이슈가 자동 status=triage로 분류됨.",
      responses: { 200: ok("priority desc + createdAt asc 정렬") },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/defer": {
    post: {
      tags: ["Domain"], summary: "이슈 연기", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: { required: false, content: { "application/json": { schema: {
        type: "object",
        properties: {
          until: { type: "string", format: "date-time", description: "미래 ISO 시각. 없으면 무기한 연기" },
          reason: { type: "string" },
        },
      } } } },
      responses: { 200: ok() },
    },
  },
  "/api/manage/issues/{projectId}/{issueId}/resume": {
    post: {
      tags: ["Domain"], summary: "연기 해제", security: bearer,
      parameters: [
        { name: "projectId", in: "path", required: true, schema: { type: "string" } },
        { name: "issueId", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok() },
    },
  },
  "/api/manage/issues/deferred": {
    get: {
      tags: ["Domain"], summary: "연기된 이슈 목록", security: bearer,
      parameters: [{ name: "projectId", in: "query", required: true, schema: { type: "string" } }],
      responses: { 200: ok() },
    },
  },

  // ─── Bulk (Phase 6-1) ───
  "/api/manage/issues/bulk": {
    post: {
      tags: ["Issues"], summary: "이슈 벌크 처리 (create/update/delete)", security: bearer,
      description: "최대 100건. 각 op는 독립 처리(부분 실패 허용). 응답 results[]에 index/success/data/error.",
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["operations"],
        properties: {
          operations: {
            type: "array", maxItems: 100,
            items: {
              type: "object", required: ["op", "payload"],
              properties: {
                op: { type: "string", enum: ["create", "update", "delete"] },
                payload: { type: "object" },
              },
            },
          },
        },
      } } } },
      responses: { 200: ok() },
    },
  },

  // ─── Admin usage (Phase 7-3) ───
  "/api/manage/admin/usage": {
    get: {
      tags: ["Admin"], summary: "월별 호출수 (master)", security: bearer,
      parameters: [{ name: "month", in: "query", schema: { type: "string", example: "2026-04" } }],
      responses: { 200: ok("{ month, usage: [{ userId, count, lastAt }] }") },
    },
  },

  // ─── Agent endpoints (Phase 10-4) ───
  "/api/agent/guide": {
    get: { tags: ["Agent"], summary: "도메인 가이드 (마크다운)", security: bearer, responses: { 200: { description: "text/markdown" } } },
  },
  "/api/agent/prompts": {
    get: { tags: ["Agent"], summary: "표준 프롬프트 셋", security: bearer, responses: { 200: ok() } },
  },
  "/api/agent/context": {
    get: {
      tags: ["Agent"], summary: "동적 컨텍스트 (요청자/프로젝트 기준)", security: bearer,
      parameters: [{ name: "projectId", in: "query", schema: { type: "string" } }],
      responses: { 200: ok() },
    },
  },

  // ─── OAuth Device Flow (Phase 10-1) ───
  "/.well-known/issue-tracker-agent.json": {
    get: { tags: ["OAuth"], summary: "Discovery 매니페스트", description: "인증 불필요. 환경별 oauth/api/mcp/agent endpoint 노출.", responses: { 200: ok() } },
  },
  "/api/oauth/device/authorize": {
    post: {
      tags: ["OAuth"], summary: "Device Authorization (RFC 8628)",
      description: "인증 불필요. 등록된 client_id: claude-code, claude-desktop, claude-cowork, cli-generic. 배포가 해당 client_id 의 시크릿(OAUTH_DEVICE_CLIENT_SECRET_*)을 설정했다면 client_secret 필수(verified 클라이언트) — 미설정 시 unverified 로 취급되어 issues:delete·webhooks:admin·triggers:admin·agents:admin·config:admin 은 요청 자체가 400 invalid_scope. 알 수 없는 스코프도 거부한다.",
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["client_id"],
        properties: {
          client_id: { type: "string" },
          client_secret: { type: "string", description: "verified 클라이언트만" },
          scope: { type: "string", description: "공백/콤마 분리. 미지정 시 클라이언트 기본값" },
        },
      } } } },
      responses: {
        200: { description: "{ device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval, scope }" },
        400: { description: "invalid_client · invalid_scope" },
        401: { description: "invalid_client (client_secret 불일치)" },
      },
    },
  },
  "/api/oauth/device/token": {
    post: {
      tags: ["OAuth"], summary: "Device Token Polling",
      description: "인증 불필요. grant_type=urn:ietf:params:oauth:grant-type:device_code. 미승인이면 400 authorization_pending. 토큰은 승인 시점이 아니라 이 교환 시점에 발급되며, 조건부 상태전이(approved→consumed)로 **정확히 한 번만** 반환된다 — 두 번째 폴링은 400 invalid_grant. 스코프는 사용자가 승인 화면에서 고른 것만, 만료는 클라이언트별 유한 기간.",
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["grant_type", "device_code", "client_id"],
        properties: {
          grant_type: { type: "string", example: "urn:ietf:params:oauth:grant-type:device_code" },
          device_code: { type: "string" },
          client_id: { type: "string" },
          client_secret: { type: "string", description: "verified 클라이언트만" },
        },
      } } } },
      responses: {
        200: { description: "{ access_token, token_type: 'Bearer', expires_in, scope }" },
        400: { description: "authorization_pending · access_denied · expired_token · invalid_grant · invalid_client" },
      },
    },
  },
  "/api/oauth/device/requests/{user_code}": {
    get: {
      tags: ["OAuth"], summary: "승인 대기 요청 상세 (승인 화면용, 사이트 로그인 필요)", security: bearer,
      description: "승인 화면이 표시하는 값의 유일한 출처. 요청한 앱의 이름·게시자·검증상태·요청 스코프·토큰 유효기간을 **서버에 저장된 스냅샷**으로 돌려준다(클라이언트가 보낸 값을 되비추지 않는다). API 토큰으로는 호출할 수 없다(scopePolicy DENY).",
      parameters: [{ name: "user_code", in: "path", required: true, schema: { type: "string" }, example: "ABCD-EFGH" }],
      responses: {
        200: ok("조회 성공", { type: "object", properties: {
          userCode: { type: "string" },
          client: { type: "object", properties: { clientId: { type: "string" }, displayName: { type: "string" }, publisher: { type: "string", nullable: true }, website: { type: "string", nullable: true }, trustLevel: { type: "string", enum: ["verified", "unverified"] } } },
          scopes: { type: "array", items: { type: "object", properties: { scope: { type: "string" }, privileged: { type: "boolean" } } } },
          defaultScopes: { type: "array", items: { type: "string" }, description: "기본 체크되는 비특권 스코프" },
          tokenLifetimeSeconds: { type: "integer" },
          consentVersion: { type: "integer" },
          expiresAt: { type: "string", nullable: true },
        } }),
        404: errorResponse("user_code 없음"),
        410: errorResponse("만료됨"),
      },
    },
  },
  "/api/oauth/device/approve": {
    post: {
      tags: ["OAuth"], summary: "사용자 승인 (사이트 로그인 필요)", security: bearer,
      description: "approved_scopes 는 필수이며, 요청에 담긴 스코프이자 그 클라이언트에 허용된 스코프의 부분집합이어야 한다(아니면 400). 승인은 동의만 기록하고 토큰은 만들지 않는다 — 토큰은 /token 교환에서 나온다. pending 상태에서만 성공하므로 동시 승인은 하나만 이긴다(409).",
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["user_code", "approved_scopes"],
        properties: {
          user_code: { type: "string", example: "ABCD-EFGH" },
          approved_scopes: { type: "array", items: { type: "string" }, description: "사용자가 화면에서 고른 스코프. 빈 배열 불가" },
          consent_version: { type: "integer", description: "요청 상세의 consentVersion. 불일치면 409" },
        },
      } } } },
      responses: {
        200: ok("승인됨", { type: "object", properties: { clientId: { type: "string" }, clientName: { type: "string" }, scopes: { type: "array", items: { type: "string" } }, tokenLifetimeSeconds: { type: "integer" } } }),
        400: errorResponse("스코프 미선택 · 요청에 없는 스코프"),
        404: errorResponse("user_code 없음"),
        409: errorResponse("이미 처리됨 · consent 버전 불일치"),
        410: errorResponse("만료됨"),
      },
    },
  },
  "/api/oauth/device/deny": {
    post: {
      tags: ["OAuth"], summary: "사용자 거절", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["user_code"],
        properties: { user_code: { type: "string" } },
      } } } },
      responses: { 200: ok() },
    },
  },
  "/oauth/device": {
    get: {
      tags: ["OAuth"], summary: "웹 앱이 없는 배포용 안내 페이지 (HTML 대체)",
      parameters: [{ name: "user_code", in: "query", schema: { type: "string" } }],
      responses: { 200: { description: "text/html" } },
    },
  },

  // ─── Auth: setup, invites, audit, platform roles ───
  "/api/auth/setup-status": {
    get: { tags: ["Auth"], summary: "가입 정책 (초기 설정 / 공개 가입 노출 여부)", responses: { 200: ok("조회 성공", { type: "object", properties: { needsSetup: { type: "boolean" }, openSignup: { type: "boolean", description: "단일/기본 조직일 때만 true — 로그인 화면에 공개 가입 링크 노출" }, defaultOrg: { type: "object", nullable: true, properties: { orgId: { type: "string" }, slug: { type: "string" }, name: { type: "string" } } } } }) } },
  },
  "/api/auth/invite/{token}": {
    get: { tags: ["Auth"], summary: "초대 토큰 검증 + 가입 폼 프리필", parameters: [{ name: "token", in: "path", required: true, schema: { type: "string" } }], responses: { 200: ok("유효", { type: "object", properties: { orgId: { type: "string" }, orgSlug: { type: "string" }, orgName: { type: "string" }, email: { type: "string", nullable: true } } }), 400: errorResponse("무효/만료/사용됨") } },
  },
  "/api/auth/debug/dynamodb": {
    get: { tags: ["Auth"], summary: "DynamoDB 연결 점검 (개발용)", responses: { 200: ok("점검 결과") } },
  },
  "/api/auth/invite": {
    post: {
      tags: ["Auth"], summary: "조직 초대 메일 발송", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["email"], properties: { email: { type: "string" }, orgSlug: { type: "string" } } } } } },
      responses: {
        200: ok("초대 생성됨(메일 발송 여부는 delivered 로 구분). 발송 실패해도 링크는 반환된다.", {
          type: "object",
          properties: {
            link: { type: "string" },
            delivered: { type: "boolean" },
            deliveryReason: { type: "string", nullable: true, enum: ["send-error", "disabled", "no-template", "no-recipient", "dev-fallback", "skipped", null] },
            deliveryError: { type: "string", nullable: true, description: "deliveryReason=send-error 일 때 전송 실패 원인" },
          },
        }),
        400: commonErrors[400],
      },
    },
  },
  "/api/auth/invite-link": {
    post: {
      tags: ["Auth"], summary: "공유용 초대 링크 생성 (이메일 바인딩 없음)", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { orgSlug: { type: "string" } } } } } },
      responses: { 200: ok("생성 성공", { type: "object", properties: { link: { type: "string" }, expiresAt: { type: "string", format: "date-time" } } }), 400: commonErrors[400] },
    },
  },
  "/api/auth/me/audit": {
    get: {
      tags: ["Audit"], summary: "내 감사 로그", security: bearer,
      parameters: [{ name: "limit", in: "query", schema: { type: "integer", default: 50 } }, { name: "cursor", in: "query", schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { type: "object", properties: { items: { type: "array", items: { $ref: "#/components/schemas/AuditLog" } }, cursor: { type: "string", nullable: true } } }) },
    },
  },
  "/api/auth/users/audit": {
    get: {
      tags: ["Audit"], summary: "전체 사용자 감사 로그 (master)", security: bearer,
      parameters: [{ name: "limit", in: "query", schema: { type: "integer", default: 100 } }, { name: "cursor", in: "query", schema: { type: "string" } }, { name: "orgId", in: "query", schema: { type: "string" }, description: "조직 스코프(선택)" }],
      responses: { 200: ok("조회 성공", { type: "object", properties: { items: { type: "array", items: { $ref: "#/components/schemas/AuditLog" } }, cursor: { type: "string", nullable: true } } }), 403: commonErrors[403] },
    },
  },
  "/api/auth/users/{userId}/audit": {
    get: {
      tags: ["Audit"], summary: "특정 사용자 감사 로그 (master)", security: bearer,
      parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }, { name: "limit", in: "query", schema: { type: "integer", default: 100 } }, { name: "cursor", in: "query", schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { type: "object", properties: { items: { type: "array", items: { $ref: "#/components/schemas/AuditLog" } }, cursor: { type: "string", nullable: true } } }), 403: commonErrors[403] },
    },
  },
  "/api/auth/users/{userId}/platform-role": {
    patch: {
      tags: ["Auth"], summary: "플랫폼 등급 변경 (platform_admin)", security: bearer,
      parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["platformRole"], properties: { platformRole: { type: "string", enum: ["platform_admin", "platform_user"] } } } } } },
      responses: { 200: ok("변경 성공"), 403: commonErrors[403] },
    },
  },

  // ─── Orgs: my memberships, per-org profile, tier, audit, hard delete ───
  "/api/orgs/me": {
    get: { tags: ["Orgs"], summary: "내 조직 멤버십 목록", security: bearer, responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Membership" } }) } },
  },
  "/api/orgs/{orgId}/members/{userId}/user-role": {
    patch: {
      tags: ["Orgs"], summary: "조직별 사용자 등급 변경 (owner/per-org master/platform_admin)", security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }, { name: "userId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["userRole"], properties: { userRole: { type: "string", enum: ["master", "leader", "user"] } } } } } },
      responses: { 200: ok("변경 성공", { $ref: "#/components/schemas/Membership" }), 403: commonErrors[403] },
    },
  },
  "/api/orgs/{orgId}/me/avatar/upload-url": {
    post: {
      tags: ["Orgs"], summary: "조직별 프로필 사진 업로드 URL 발급", security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { content: { "application/json": { schema: { type: "object", properties: { fileName: { type: "string" }, contentType: { type: "string" }, fileSize: { type: "integer" } } } } } },
      responses: { 200: ok("발급 성공", { type: "object", properties: { uploadUrl: { type: "string" }, photoKey: { type: "string" } } }) },
    },
  },
  "/api/orgs/{orgId}/me/profile": {
    patch: {
      tags: ["Orgs"], summary: "조직별 내 프로필(표시명·색·사진) 변경", security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { displayName: { type: "string", nullable: true }, color: { type: "string", nullable: true }, photoKey: { type: "string", nullable: true } } } } } },
      responses: { 200: ok("변경 성공", { $ref: "#/components/schemas/Membership" }) },
    },
  },
  "/api/orgs/{orgId}/audit": {
    get: {
      tags: ["Audit"], summary: "조직 감사 로그 (owner·admin/platform_admin)", security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }, { name: "limit", in: "query", schema: { type: "integer", default: 30 } }, { name: "cursor", in: "query", schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { type: "object", properties: { items: { type: "array", items: { $ref: "#/components/schemas/AuditLog" } }, cursor: { type: "string", nullable: true } } }), 403: commonErrors[403] },
    },
  },
  "/api/orgs/{orgId}/usage": {
    get: {
      tags: ["Orgs"], summary: "조직 사용량 — 프로젝트/이슈/댓글/멤버/문서 수 + 첨부 수·용량 (owner·admin/platform_admin)", security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }],
      responses: {
        200: ok("조회 성공", { type: "object", properties: { projects: { type: "integer" }, issues: { type: "integer" }, comments: { type: "integer" }, members: { type: "integer" }, documents: { type: "integer", description: "문서 수 (조직 문서 + 프로젝트 문서)" }, attachments: { type: "object", properties: { count: { type: "integer", description: "이슈 + 문서 첨부 수" }, bytes: { type: "integer", description: "첨부 총 용량(byte)" } } }, subIssues: { type: "integer" }, tags: { type: "integer", description: "유니크 태그 수" }, links: { type: "integer" }, suggestions: { type: "integer" }, webhooks: { type: "integer" }, releases: { type: "integer" }, activity: { type: "integer", description: "활동 기록 수" }, notifications: { type: "integer", description: "알림 수" }, audit: { type: "integer", description: "감사 기록 수" }, statuses: { type: "integer", description: "상태 옵션 수" }, types: { type: "integer", description: "이슈 유형 수" }, tokens: { type: "integer", description: "멤버 API 토큰 수" }, teams: { type: "integer" }, roles: { type: "object", description: "등급별 인원수", properties: { master: { type: "integer" }, leader: { type: "integer" }, user: { type: "integer" } } }, triggers: { type: "integer" } } }),
        403: commonErrors[403],
      },
    },
  },
  "/api/orgs/{orgId}/purge-preview": {
    get: {
      tags: ["Orgs"], summary: "조직 완전삭제 영향 미리보기 (platform_admin, archived)", security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("미리보기", { type: "object", properties: { projects: { type: "integer" }, issues: { type: "integer" }, releases: { type: "integer" }, attachments: { type: "integer" }, total: { type: "integer" } } }), 403: commonErrors[403] },
    },
  },
  "/api/orgs/{orgId}/purge": {
    post: {
      tags: ["Orgs"], summary: "조직 완전삭제 1배치 (platform_admin, archived) — done=false 면 반복 호출", security: bearer,
      parameters: [{ name: "orgId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { content: { "application/json": { schema: { type: "object", properties: { cursor: { type: "object", nullable: true } } } } } },
      responses: { 200: ok("배치 결과", { type: "object", properties: { deleted: { type: "integer" }, total: { type: "integer" }, done: { type: "boolean" }, cursor: { type: "object", nullable: true } } }), 403: commonErrors[403] },
    },
  },

  // ─── Lookup: reverse mention references ───
  "/api/issues/{code}/mentions": {
    get: {
      tags: ["Lookup"], summary: "이슈 백레퍼런스(이 이슈를 멘션한 곳)", security: bearer,
      parameters: [{ name: "code", in: "path", required: true, schema: { type: "string" }, example: "FON-123" }],
      responses: { 200: ok("조회 성공", { type: "array", items: { type: "object" } }) },
    },
  },

  // ─── Config: issue type options, upload limits ───
  "/api/manage/config/types": {
    get: { tags: ["Config"], summary: "이슈 유형 옵션 목록", security: bearer, responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/TypeOption" } }) } },
    put: {
      tags: ["Config"], summary: "이슈 유형 옵션 추가/갱신 (master)", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["key", "label"], properties: { key: { type: "string" }, label: { type: "string" }, color: { type: "string" }, order: { type: "integer" } } } } } },
      responses: { 200: ok("저장 성공", { $ref: "#/components/schemas/TypeOption" }), 403: commonErrors[403] },
    },
  },
  "/api/manage/config/types/reorder": {
    post: {
      tags: ["Config"], summary: "이슈 유형 순서 변경 (master)", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ReorderStatusBody" } } } },
      responses: { 200: ok("변경 성공"), 403: commonErrors[403] },
    },
  },
  "/api/manage/config/types/{key}": {
    delete: {
      tags: ["Config"], summary: "이슈 유형 옵션 삭제 (master)", security: bearer,
      parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("삭제 성공"), 403: commonErrors[403] },
    },
  },
  "/api/manage/config/resolutions": {
    get: { tags: ["Config"], summary: "해결상태 옵션 목록", security: bearer, responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/ResolutionOption" } }) } },
    put: {
      tags: ["Config"], summary: "해결상태 옵션 추가/갱신 (master)", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["key", "label"], properties: { key: { type: "string" }, label: { type: "string" }, color: { type: "string" }, order: { type: "integer" } } } } } },
      responses: { 200: ok("저장 성공", { $ref: "#/components/schemas/ResolutionOption" }), 403: commonErrors[403] },
    },
  },
  "/api/manage/config/resolutions/reorder": {
    post: {
      tags: ["Config"], summary: "해결상태 순서 변경 (master)", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ReorderStatusBody" } } } },
      responses: { 200: ok("변경 성공"), 403: commonErrors[403] },
    },
  },
  "/api/manage/config/resolutions/{key}": {
    delete: {
      tags: ["Config"], summary: "해결상태 옵션 삭제 (master)", security: bearer,
      parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("삭제 성공"), 403: commonErrors[403] },
    },
  },
  "/api/manage/config/upload-limit": {
    get: { tags: ["Config"], summary: "업로드 한도 메타", security: bearer, responses: { 200: ok("조회 성공", { type: "object", properties: { defaultMb: { type: "integer" }, maxMb: { type: "integer" } } }) } },
  },

  // ─── Config: email templates ───
  "/api/manage/config/email-templates": {
    get: {
      tags: ["Config"], summary: "메일 템플릿 카탈로그 조회", security: bearer,
      description: "org-scoped 우선, 없으면 전역 폴백, 그래도 없으면 빌트인 기본값을 합성해 반환. X-Org-Id 헤더 필수.",
      parameters: [
        { name: "lang", in: "query", schema: { type: "string", enum: ["ko", "en"], default: "ko" }, description: "조회 언어. 미지정 시 ko." },
      ],
      responses: {
        200: ok("조회 성공", {
          type: "object",
          properties: {
            categories: { type: "array", items: { type: "object", properties: { key: { type: "string" }, labelKo: { type: "string" }, labelEn: { type: "string" } } } },
            langs: { type: "array", items: { type: "string" }, example: ["ko", "en"] },
            defaultLang: { type: "string", example: "ko" },
            items: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  key: { type: "string", example: "issue.assigned" },
                  category: { type: "string", example: "issue" },
                  channel: { type: "string", enum: ["transactional", "notification"] },
                  recipient: { type: "string", example: "담당자로 지정된 사용자" },
                  vars: { type: "array", items: { type: "string" }, description: "본문에서 사용 가능한 {{변수}} 목록" },
                  lang: { type: "string", example: "ko" },
                  subject: { type: "string" },
                  html: { type: "string" },
                  text: { type: "string" },
                  enabled: { type: "boolean" },
                  source: { type: "string", enum: ["org", "global", "builtin"], description: "현재 적용 중인 템플릿 출처" },
                  hasOrgOverride: { type: "boolean", description: "org-scoped 오버라이드 행이 존재하는지 여부" },
                },
              },
            },
          },
        }),
        401: commonErrors[401], 403: commonErrors[403],
      },
    },
  },
  "/api/manage/config/email-templates/preview": {
    post: {
      tags: ["Config"], summary: "메일 템플릿 미리보기 렌더링", security: bearer,
      description: "subject/html/text 에 {{변수}}를 치환해 렌더링 결과를 반환. 저장하지 않음.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                subject: { type: "string", example: "[{{siteName}}] {{issueCode}} 담당자로 지정되었습니다" },
                html: { type: "string", example: "<p>{{message}}</p>" },
                text: { type: "string", example: "{{message}}" },
                vars: { type: "object", description: "치환할 변수 맵", example: { siteName: "MyApp", issueCode: "FON-1", message: "새 담당자가 되었습니다." } },
              },
            },
          },
        },
      },
      responses: {
        200: ok("렌더링 성공", {
          type: "object",
          properties: {
            subject: { type: "string" },
            html: { type: "string" },
            text: { type: "string" },
          },
        }),
        401: commonErrors[401],
      },
    },
  },
  "/api/manage/config/email-templates/test": {
    post: {
      tags: ["Config"], summary: "메일 템플릿 테스트 발송 (owner)", security: bearer,
      description: "선택한 템플릿을 지정 주소로 즉시 발송. 발송 ON/OFF 설정과 무관하게 강제 발송하며, 변수는 [varName] 더미로 채운다(orgName 만 실제 조직명). 결과만 반환하고 이력은 저장하지 않음.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["key", "to"],
              properties: {
                key: { type: "string", description: "템플릿 키", example: "member.signup.applicant" },
                lang: { type: "string", description: "발송 언어(미지정 시 조직 emailLang)", example: "ko" },
                to: { type: "string", format: "email", description: "수신자 이메일", example: "test@example.com" },
              },
            },
          },
        },
      },
      responses: {
        200: ok("발송 시도 결과", {
          type: "object",
          properties: {
            to: { type: "string" },
            key: { type: "string" },
            lang: { type: "string" },
            subject: { type: "string" },
            transport: { type: "string", enum: ["smtp", "ses", "dev"], description: "dev 면 콘솔 로깅만(미발송)" },
            delivered: { type: "boolean" },
            devFallback: { type: "boolean" },
          },
        }),
        401: commonErrors[401], 403: commonErrors[403],
      },
    },
  },
  "/api/manage/config/email-templates/seed": {
    post: {
      tags: ["Config"], summary: "메일 템플릿 초기값 시딩 (master)", security: bearer,
      description: "빌트인 기본값을 org-scoped 행으로 기록. overwrite=false(기본)이면 기존 편집은 보존(attribute_not_exists 조건부 쓰기). master 전용.",
      requestBody: {
        required: false,
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                overwrite: { type: "boolean", default: false, description: "true 이면 기존 편집도 빌트인으로 덮어씀" },
              },
            },
          },
        },
      },
      responses: {
        200: ok("시딩 성공", {
          type: "object",
          properties: {
            written: { type: "integer", description: "새로 기록된 행 수" },
            skipped: { type: "integer", description: "이미 존재해 건너뛴 행 수" },
          },
        }),
        401: commonErrors[401], 403: commonErrors[403],
      },
    },
  },
  "/api/manage/config/email-templates/{key}/{lang}": {
    put: {
      tags: ["Config"], summary: "메일 템플릿 저장/오버라이드 (master)", security: bearer,
      description: "key/lang 에 해당하는 org-scoped 템플릿을 저장. 없으면 생성, 있으면 덮어씀. master 전용.",
      parameters: [
        { name: "key", in: "path", required: true, schema: { type: "string", example: "issue.assigned" }, description: "템플릿 키" },
        { name: "lang", in: "path", required: true, schema: { type: "string", enum: ["ko", "en"] }, description: "언어" },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                subject: { type: "string" },
                html: { type: "string" },
                text: { type: "string" },
                enabled: { type: "boolean", default: true, description: "false 이면 이 템플릿 메일 발송 비활성화" },
              },
            },
          },
        },
      },
      responses: {
        200: ok("저장 성공"),
        400: commonErrors[400], 401: commonErrors[401], 403: commonErrors[403], 404: commonErrors[404],
      },
    },
    delete: {
      tags: ["Config"], summary: "메일 템플릿 오버라이드 삭제 (master)", security: bearer,
      description: "org-scoped 오버라이드 행 삭제 → 전역/빌트인 기본값으로 복원. master 전용.",
      parameters: [
        { name: "key", in: "path", required: true, schema: { type: "string", example: "issue.assigned" }, description: "템플릿 키" },
        { name: "lang", in: "path", required: true, schema: { type: "string", enum: ["ko", "en"] }, description: "언어" },
      ],
      responses: {
        200: ok("삭제 성공"),
        401: commonErrors[401], 403: commonErrors[403], 404: commonErrors[404],
      },
    },
  },

  // ─── Tags ───
  "/api/manage/tags/summary": {
    get: { tags: ["Tags"], summary: "태그 + 사용 개수", security: bearer, responses: { 200: ok("조회 성공", { type: "array", items: { type: "object", properties: { name: { type: "string" }, count: { type: "integer" } } } }) } },
  },
  "/api/manage/tags/{name}": {
    delete: {
      tags: ["Tags"], summary: "태그 삭제(모든 이슈에서 제거)", security: bearer,
      parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("삭제 성공", { type: "object", properties: { updated: { type: "integer" } } }) },
    },
  },

  // ─── Stats: sidebar ───
  "/api/manage/stats/sidebar": {
    get: { tags: ["Stats"], summary: "사이드바 통계(임박/지연/이번 주/미할당 + 담당자별 워크로드)", security: bearer, responses: { 200: ok("조회 성공", { type: "object" }) } },
  },

  // ─── Triggers (global, master) ───
  "/api/manage/triggers/events": {
    get: { tags: ["Triggers"], summary: "지원 이벤트·포맷·발송종류 목록", security: bearer, responses: { 200: ok("조회 성공", { type: "object", properties: { events: { type: "array", items: { type: "string" } }, formats: { type: "array", items: { type: "string" } }, kinds: { type: "array", items: { type: "string" }, description: "webhook | email | agent(개인 트리거 전용)" }, emailDefaults: { type: "object", description: "이메일 트리거의 기본 제목·본문 템플릿", properties: { subject: { type: "string" }, html: { type: "string" }, text: { type: "string" } } } } }) } },
  },
  "/api/manage/triggers": {
    get: { tags: ["Triggers"], summary: "트리거 목록 (master)", security: bearer, responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Trigger" } }), 403: commonErrors[403] } },
    post: {
      tags: ["Triggers"], summary: "트리거 생성 (master)", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["name", "events", "delivery"], properties: { name: { type: "string" }, projectIds: { type: "array", items: { type: "string" } }, events: { type: "array", items: { type: "string" } }, filter: { type: "object", nullable: true }, enabled: { type: "boolean" }, delivery: { $ref: "#/components/schemas/TriggerDelivery_Config" } } } } } },
      responses: { 201: ok("생성 성공", { $ref: "#/components/schemas/Trigger" }), 403: commonErrors[403] },
    },
  },
  "/api/manage/triggers/{id}": {
    get: { tags: ["Triggers"], summary: "트리거 조회 (master)", security: bearer, parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { 200: ok("조회 성공", { $ref: "#/components/schemas/Trigger" }), 404: commonErrors[404] } },
    patch: {
      tags: ["Triggers"], summary: "트리거 수정 (master)", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" }, projectIds: { type: "array", items: { type: "string" } }, events: { type: "array", items: { type: "string" } }, filter: { type: "object", nullable: true }, delivery: { $ref: "#/components/schemas/TriggerDelivery_Config" }, enabled: { type: "boolean" } } } } } },
      responses: { 200: ok("수정 성공", { $ref: "#/components/schemas/Trigger" }), 403: commonErrors[403] },
    },
    delete: { tags: ["Triggers"], summary: "트리거 삭제 (master)", security: bearer, parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { 200: ok("삭제 성공"), 403: commonErrors[403] } },
  },
  "/api/manage/triggers/{id}/secret": {
    get: {
      tags: ["Triggers"], summary: "트리거 HMAC secret 조회 (master, 평문)", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("조회 성공", { type: "object", properties: { secret: { type: "string" } } }), 404: commonErrors[404] },
    },
  },
  "/api/manage/triggers/{id}/deliveries": {
    get: {
      tags: ["Triggers"], summary: "트리거 전송 이력 (master)", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }, { name: "limit", in: "query", schema: { type: "integer", default: 20 } }],
      responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/TriggerDelivery" } }) },
    },
  },
  "/api/manage/triggers/{id}/test": {
    post: {
      tags: ["Triggers"], summary: "트리거 테스트 발사 (master)", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { content: { "application/json": { schema: { type: "object", properties: { projectId: { type: "string" }, eventType: { type: "string" }, sampleData: { type: "object" } } } } } },
      responses: { 200: ok("발사 결과"), 403: commonErrors[403] },
    },
  },

  // ─── Personal triggers and their agent-job queue (docs/design-personal-triggers.md) ───
  // Every route here is the caller's own. There is no "act for another user": the owner comes from
  // the session, and a record belonging to someone else answers 404 rather than 403.
  "/api/manage/triggers/me": {
    get: { tags: ["Triggers"], summary: "내 개인 트리거 목록", security: bearer, responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/Trigger" } }) } },
    post: {
      tags: ["Triggers"], summary: "개인 트리거 생성 (scope: triggers:me)", security: bearer,
      description: "`delivery.kind=agent` 는 개인 트리거에서만 쓸 수 있다. 이슈 계열(issue.*·comment.*)과 배포 계열(release.*)은 한 트리거에 섞을 수 없고, 생성 후 바꿀 수도 없다.",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["name", "events", "delivery"], properties: { name: { type: "string" }, projectIds: { type: "array", items: { type: "string" } }, events: { type: "array", items: { type: "string" } }, filter: { type: "object", nullable: true, description: "담당자 조건은 서버가 매칭 시점에 덧붙인다 — 여기에 쓰지 않아도 되고, 빼도 무효화되지 않는다." }, enabled: { type: "boolean" }, delivery: { $ref: "#/components/schemas/TriggerDelivery_Config" } } } } } },
      responses: { 201: ok("생성 성공", { $ref: "#/components/schemas/Trigger" }), 400: commonErrors[400] },
    },
  },
  "/api/manage/triggers/me/{id}": {
    get: { tags: ["Triggers"], summary: "개인 트리거 조회", security: bearer, parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { 200: ok("조회 성공", { $ref: "#/components/schemas/Trigger" }), 404: commonErrors[404] } },
    patch: { tags: ["Triggers"], summary: "개인 트리거 수정", security: bearer, parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } }, responses: { 200: ok("수정 성공", { $ref: "#/components/schemas/Trigger" }), 404: commonErrors[404] } },
    delete: { tags: ["Triggers"], summary: "개인 트리거 삭제", security: bearer, parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { 200: ok("삭제 성공"), 404: commonErrors[404] } },
  },
  "/api/manage/triggers/me/{id}/deliveries": {
    get: { tags: ["Triggers"], summary: "개인 트리거 전송 이력", security: bearer, parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }, { name: "limit", in: "query", schema: { type: "integer", default: 20 } }], responses: { 200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/TriggerDelivery" } }) } },
  },
  "/api/manage/triggers/me/{id}/test": {
    post: {
      tags: ["Triggers"], summary: "개인 트리거 프롬프트 미리보기",
      description: "치환된 프롬프트를 돌려줄 뿐 큐에 넣지 않는다 — 테스트 버튼으로 무인 세션이 시작되면 안 된다.",
      security: bearer, parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { content: { "application/json": { schema: { type: "object", properties: { projectId: { type: "string" }, issueId: { type: "string" }, releaseId: { type: "string" } } } } } },
      responses: { 200: ok("치환 결과", { type: "object", properties: { prompt: { type: "string" }, truncated: { type: "boolean" }, permissionMode: { type: "string" }, runnerId: { type: "string" }, model: { type: "string", nullable: true } } }), 403: commonErrors[403] },
    },
  },
  "/api/manage/triggers/me/jobs": {
    get: {
      tags: ["Triggers"], summary: "내 에이전트 작업 큐",
      description: "`stale` 은 서버가 계산한다(대기 중 + staleAfterHours 경과). 클라이언트 시계로 판정하면 데스크톱 두 대가 다른 답을 낸다. 프롬프트는 목록에 실리지 않는다 — claim 한 컴퓨터에만 준다.",
      security: bearer, parameters: [
        { name: "limit", in: "query", schema: { type: "integer", default: 100 } },
        { name: "device", in: "query", schema: { type: "string" }, description: "`Authorization: Relay-Device` 로 호출할 때 필수 — 서명한 기기와 같아야 한다(서명은 쿼리를 덮지 않는다)." },
      ],
      responses: { 200: ok("조회 성공", { type: "object", properties: { serverNow: { type: "string", format: "date-time" }, jobs: { type: "array", items: { $ref: "#/components/schemas/AgentJob" } } } }) },
    },
  },
  "/api/manage/triggers/me/jobs/{id}/claim": {
    post: {
      tags: ["Triggers"], summary: "작업 claim",
      description: "접근 권한을 다시 확인한 뒤 `queued` 인 작업만 조건부로 `claimed` 로 바꿔 그 작업의 임대를 주고(소유자당 잠금은 없다 — 동시 실행 수는 릴레이 앱 설정, IST-29), 그 작업 전용 토큰을 준다. `stale` 인 작업은 409 — 사용자가 목록에서 `force: true` 로 직접 시작할 때만 통과한다. `serverNow`·`leaseUntil` 은 데스크톱이 자기 중단 기한을 계산하는 데 쓴다.",
      security: bearer, parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["claimedBy"], properties: { claimedBy: { type: "string", description: "실행 컴퓨터 식별자" }, force: { type: "boolean" }, approvedDefinitionVersion: { type: "string", description: "앱이 사전 승인한 트리거 정의 버전. 현재 버전과 다르면 409(TRIGGER_APPROVAL_STALE). 기기 서명으로 호출할 때는 필수" } } } } } },
      responses: { 200: ok("claim 성공", { type: "object", properties: { job: { type: "object", description: "`sessionTitle` 은 세션 목록에 보일 제목(`이슈코드 이슈제목`, 한 줄·80자)" }, jobToken: { type: "string", description: "이 작업 전용 itk_ 토큰. 세션의 --mcp-config 에만 쓴다" }, serverNow: { type: "string", format: "date-time" }, leaseUntil: { type: "string", format: "date-time" } } }), 409: commonErrors[409] },
    },
  },
  "/api/manage/triggers/me/jobs/{id}": {
    patch: {
      tags: ["Triggers"], summary: "작업 상태 보고·리스 연장 (scope: agents:jobs:update 또는 소유자 세션)",
      description: "잡 토큰이 닿는 유일한 경로다. 바꿀 수 있는 것은 상태·세션ID·오류뿐 — 프롬프트·권한 모드·소유자·잡 신원은 바꿀 수 없고 리스 만료 시각은 서버가 정한다. 첫 턴이 끝나 `done` 을 보내면 LOCK 이 풀린다(세션은 idle 로 남는다).",
      security: bearer, parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["claimedBy"], properties: { claimedBy: { type: "string" }, status: { type: "string", enum: ["running", "waiting_permission", "done", "failed", "cancelled"] }, sessionId: { type: "string" }, error: { type: "string" } } } } } },
      responses: { 200: ok("보고 성공", { type: "object", properties: { status: { type: "string" }, leaseUntil: { type: "string", nullable: true }, serverNow: { type: "string" } } }), 409: commonErrors[409] },
    },
  },
  "/api/manage/triggers/me/jobs/{id}/cancel": {
    post: {
      tags: ["Triggers"], summary: "작업 취소",
      description: "대기 중이면 바로 닫는다. 실행 중이면 `cancelling` 으로 두고 토큰만 폐기한다 — 에이전트가 실제로 멈췄는지는 데스크톱만 알 수 있으므로 LOCK 은 그 확인을 기다린다.",
      security: bearer, parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("취소 요청됨", { type: "object", properties: { status: { type: "string", enum: ["cancelled", "cancelling"] } } }), 409: commonErrors[409] },
    },
  },

  // ─── Agent (Bearer) ───
  "/api/agent/manifest": {
    get: { tags: ["Agent"], summary: "서버 기능 매니페스트(스코프·레이트리밋·인텐트·엔드포인트·릴레이)", security: bearer, responses: { 200: ok("조회 성공", { type: "object", properties: { relay: { type: "object", description: "릴레이 앱 진입점. enabled 는 RELAY_AGENT_ENABLED, deploymentOrigin 은 FRONT_URL 의 origin(미설정이면 null)", properties: { enabled: { type: "boolean" }, protocolVersions: { type: "array", items: { type: "integer" } }, deploymentOrigin: { type: "string", nullable: true } } } } }) } },
  },
  "/api/agent/quota": {
    get: { tags: ["Agent"], summary: "현재 토큰의 분/월 레이트리밋 상태", security: bearer, responses: { 200: ok("조회 성공", { type: "object", properties: { limit: { type: "object" }, used: { type: "object" }, resetAt: { type: "string" } } }) } },
  },
  "/api/agent/usage": {
    get: { tags: ["Agent"], summary: "이번 달 AI 토큰 사용량(조직·사용자). /quota 의 호출 수와 달리 모델 비용 단위", security: bearer, responses: { 200: ok("조회 성공", { type: "object", properties: { month: { type: "string" }, org: { type: "object" }, user: { type: "object" }, configured: { type: "boolean" }, billingEnabled: { type: "boolean" } } }) } },
  },
  "/api/agent/ask": {
    post: {
      tags: ["Agent"], summary: "자연어 질의 — 도구 호출로 변환해 실행하고 답변·화면이동 지시를 반환",
      description: "기본 읽기 전용. allowWrites=true 로 쓰기 도구를 열더라도 실제 변경은 승인 단계를 거친다.",
      security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["question"], properties: { question: { type: "string" }, context: { type: "object", properties: { route: { type: "string" }, projectId: { type: "string" }, issueCode: { type: "string" } } }, history: { type: "array", items: { type: "object" } }, allowWrites: { type: "boolean", default: false } } } } } },
      responses: {
        200: ok("응답", { type: "object", properties: { answer: { type: "string" }, stopReason: { type: "string" }, refusalCategory: { type: "string", nullable: true }, navigation: { type: "object", nullable: true }, toolCalls: { type: "array", items: { type: "object" } }, usage: { type: "object" }, steps: { type: "integer" } } }),
        400: commonErrors[400],
        429: { description: "run 토큰 예산 초과 (AI_BUDGET_EXCEEDED)" },
        503: { description: "AI provider 미설정 (AI_NOT_CONFIGURED)" },
      },
    },
  },
  "/api/agent/intents": {
    get: { tags: ["Agent"], summary: "인텐트 카탈로그", security: bearer, responses: { 200: ok("조회 성공", { type: "array", items: { type: "object", properties: { intent: { type: "string" }, scope: { type: "string" }, costClass: { type: "string" }, dryRunSupported: { type: "boolean" }, description: { type: "object" }, inputSchema: { type: "object" } } } }) } },
    post: {
      tags: ["Agent"], summary: "인텐트 실행/시뮬레이션", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["intent"], properties: { intent: { type: "string" }, params: { type: "object" }, dryRun: { type: "boolean" } } } } } },
      responses: { 200: ok("실행 결과", { type: "object", properties: { intent: { type: "string" }, dryRun: { type: "boolean" }, result: { type: "object" } } }), 400: commonErrors[400] },
    },
  },
  "/api/agent/scheduled": {
    post: {
      tags: ["Agent"], summary: "예약 실행 진입점 — 주기 점검을 1회 수행하고 트리거를 발사", security: bearer,
      description: "코드에는 타이머가 없다. Lambda 는 EventBridge, 단독설치는 cron 이 이 엔드포인트를 호출한다. 읽기 전용 검사만 허용 — 아무도 보지 않는 시각에 변경을 적용하면 '사용자가 먼저 승인한다' 가 성립하지 않는다.",
      requestBody: { content: { "application/json": { schema: { type: "object", properties: { projectId: { type: "string" }, checks: { type: "array", items: { type: "string", enum: ["find_risks", "weekly_report", "triage_inbox"] } } } } } } },
      responses: { 200: ok("실행 결과", { type: "object", properties: { ranAt: { type: "string" }, results: { type: "object" } } }), 400: commonErrors[400] },
    },
  },
  "/api/agent/permissions": {
    get: {
      tags: ["Agent"], summary: "도구별 권한 — 무엇을 읽고, 무엇을 바꾸고, 외부로 나가는지", security: bearer,
      description: "scope 문자열이 답하지 못하는 질문에 답한다. API 토큰으로 호출하면 그 토큰의 scope 기준으로 granted 가 채워지고, 권한 없는 도구도 granted=false 로 함께 반환된다 — '이걸 허용하면 무엇이 되는가' 를 볼 수 있어야 하기 때문.",
      responses: { 200: ok("조회 성공", { type: "object", properties: { scoped: { type: "boolean" }, scopes: { type: "array", items: { type: "object" } }, tools: { type: "array", items: { type: "object", properties: { tool: { type: "string" }, scope: { type: "string" }, readsData: { type: "boolean" }, changesData: { type: "boolean" }, sendsExternally: { type: "boolean" }, dryRunSupported: { type: "boolean" }, consequence: { type: "string", nullable: true }, granted: { type: "boolean" } } } } } }) },
    },
  },
  "/api/agent/runs": {
    get: {
      tags: ["Agent"], summary: "실행(run) 목록 — 활성 조직 범위, 최신순", security: bearer,
      parameters: [
        { name: "limit", in: "query", schema: { type: "integer", default: 20 } },
        { name: "cursor", in: "query", schema: { type: "string" } },
        { name: "mine", in: "query", schema: { type: "boolean" }, description: "true 면 본인이 실행한 run 만" },
      ],
      responses: { 200: ok("조회 성공", { type: "object", properties: { items: { type: "array", items: { type: "object" } }, nextCursor: { type: "string", nullable: true } } }) },
    },
  },
  "/api/agent/runs/{runId}": {
    get: {
      tags: ["Agent"], summary: "실행(run) 이벤트 이력", security: bearer,
      parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
      description: "record = 에이전트가 연 run(상태·도구 호출·승인·토큰). changes = 실제 변경 이벤트와 되돌리기 가능 여부. AIW-2-4 이전 run 은 record 가 null 이고 changes 만 있다.",
      responses: { 200: ok("조회 성공", { type: "object", properties: { runId: { type: "string" }, record: { type: "object", nullable: true }, changes: { type: "object", properties: { events: { type: "array", items: { type: "object", properties: { eventType: { type: "string" }, reversible: { type: "boolean" }, irreversibleReason: { type: "string", nullable: true } } } }, reversibleCount: { type: "integer" }, irreversibleCount: { type: "integer" } } } } }), 404: commonErrors[404] },
    },
  },
  "/api/agent/runs/{runId}/approve": {
    post: {
      tags: ["Agent"], summary: "승인 — run 에 저장된 제안을 실제로 적용", security: bearer,
      description: "요청 본문에 변경 내용을 담지 않는다. 미리보기 시점에 서버가 저장해 둔 제안만 적용하므로, 승인한 것과 적용되는 것이 다를 수 없다. run 이 awaiting_approval 이 아니면 409.",
      parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
      responses: {
        200: ok("적용 결과", { type: "object", properties: { runId: { type: "string" }, applied: { type: "array", items: { type: "object" } } } }),
        409: { description: "승인 대기 상태가 아님 (RUN_NOT_AWAITING_APPROVAL) 또는 제안 없음 (RUN_NO_PROPOSALS)" },
      },
    },
  },
  "/api/agent/runs/{runId}/reject": {
    post: {
      tags: ["Agent"], summary: "거절 — run 을 취소하고 아무것도 적용하지 않음", security: bearer,
      parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { content: { "application/json": { schema: { type: "object", properties: { reason: { type: "string" } } } } } },
      responses: { 200: ok("취소됨", { type: "object" }), 409: { description: "승인 대기 상태가 아님" } },
    },
  },
  // ─── Relay devices (RLY-2-3) ───
  // The whole surface answers 404 while RELAY_AGENT_ENABLED is off, and every route is scoped to
  // the caller's own devices in the active org.
  "/api/agent/devices": {
    get: {
      tags: ["Agent"], summary: "내 릴레이 기기 목록 (활성 조직)", security: bearer,
      description: "본인이 등록한 기기만. 브라우저 공개 키는 내려주지 않는다(승인된 브라우저 키 ID·승인시각만).",
      responses: {
        200: ok("조회 성공", { type: "array", items: { $ref: "#/components/schemas/RelayDevice" } }),
        404: errorResponse("릴레이 비활성 (RELAY_DISABLED)"),
      },
    },
  },
  "/api/agent/devices/enroll": {
    post: {
      tags: ["Agent"], summary: "기기 등록 시작 — 일회용 연결 요청 발급", security: bearer,
      description: "브라우저 공개 키를 담아 5분짜리 연결 요청을 만든다. **확인 코드는 내려주지 않는다** — RLY-4-4 부터 서버가 코드를 뽑지 않고 양쪽이 두 공개 키에서 유도한다(아래 SAS). 서버가 준 코드는 서버가 고른 코드이므로, 서버가 브라우저 키를 바꿔치기해도 두 화면의 숫자가 같아졌을 것이다. FRONT_URL 미설정 시 RELAY_DEPLOYMENT_ORIGIN_MISSING.",
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["browserPublicKey", "browserKeyId"],
        properties: {
          browserPublicKey: { $ref: "#/components/schemas/PublicJwk" },
          browserKeyId: { type: "string", example: "brw_19CAqY3_VUp3r-nz-R9mxA" },
          deviceName: { type: "string", nullable: true },
        },
      } } } },
      responses: {
        200: ok("연결 요청 생성", { type: "object", properties: {
          pairingId: { type: "string", example: "pair_zGXqvyeSkOnjFVYyQRmpxw" },
          expiresAt: { type: "string", format: "date-time" },
          deploymentOrigin: { type: "string", example: "https://issue.example.com" },
        } }),
        400: commonErrors[400],
        404: errorResponse("릴레이 비활성 (RELAY_DISABLED)"),
      },
    },
  },
  "/api/agent/devices/pairings/{pairingId}": {
    get: {
      tags: ["Agent"], summary: "연결 요청 조회 — 릴레이 앱이 딥 링크의 pairingId 로 읽는다",
      description: "`sitk://pair?pairingId=…` 에는 등록 ID 만 들어 있으므로(설계서 §6 2단계) 앱이 브라우저 공개 키를 여기서 받는다. **확인 코드는 없다** — 앱이 이 브라우저 키와 자기 신원 키로 직접 유도해 네이티브 창에 띄우고, 브라우저도 같은 값을 계산한다.\n\n**인증 헤더가 없다(RLY-4-10).** 다만 pairingId 로 할 수 있는 일은 **조회와 제안뿐**이다(RLY-4-11) — 기기 생성·토큰 발급은 인증된 브라우저의 `finalize` 가 한다.\n\n**소유자 이메일은 마스킹된다(RLY-4-11, D3).** 이 제품에서 `userId` 는 이메일 그 자체이므로 무인증 응답에서 빠졌고(`userEmail` 은 `pri***@example.com` 형태), 원문은 인증된 `…/result` 가 돌려준다. `orgId` 는 사람이 아니라 불투명 핸들이고 네이티브 창이 조직명을 표시하므로 남는다.",
      parameters: [{ name: "pairingId", in: "path", required: true, schema: { type: "string" } }],
      responses: {
        200: ok("조회 성공", { type: "object", properties: {
          pairingId: { type: "string", example: "pair_zGXqvyeSkOnjFVYyQRmpxw" },
          browserKeyId: { type: "string", example: "brw_19CAqY3_VUp3r-nz-R9mxA" },
          browserPublicKey: { $ref: "#/components/schemas/PublicJwk" },
          expiresAt: { type: "string", format: "date-time" },
          deploymentOrigin: { type: "string", example: "https://issue.example.com" },
          orgId: { type: "string" },
          userName: { type: "string", nullable: true, description: "네이티브 창의 \"어느 계정\" 줄" },
          userEmail: { type: "string", nullable: true, description: "마스킹됨 (privacyMask.maskEmail)" },
          deviceName: { type: "string", nullable: true },
          createdAt: { type: "string", format: "date-time", nullable: true, description: "브라우저가 등록을 시작한 시각. 앱은 링크가 도착한 시각보다 1분 넘게 이른 등록을 거부한다 (IST-122 R)" },
        } }),
        404: errorResponse("연결 요청 없음 (PAIRING_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
        409: errorResponse("이미 소비된 연결 요청 (PAIRING_CONSUMED)"),
        410: errorResponse("만료된 연결 요청 (PAIRING_EXPIRED)"),
      },
    },
  },
  "/api/agent/devices/pairings/{pairingId}/proposals": {
    post: {
      tags: ["Agent"], summary: "기기 제안 — 앱이 등록하려는 키를 제시한다 (RLY-4-11, 무인증)",
      description: "**아무것도 만들지 않는다.** 기기도, 토큰도, 할당량 소비도 없다 — 제안 레코드 한 줄이 전부다. 등록 식별자를 주운 쪽이 여기까지는 올 수 있고, 여기서 멈춘다는 것이 RLY-4-11 의 전부다(RLY-4-10 의 `POST /devices/{pairingId}/approve` 를 대체한다).\n\ndeviceSignature 는 `\"SITKRELAY-ENROLL-v2\" ‖ lp(deploymentOrigin) ‖ lp(pairingId) ‖ lp(confirmCode) ‖ lp(browserKeyId) ‖ lp(browserPub SEC1)` 에 대한 ECDSA P-256/SHA-256 64바이트 r‖s(base64). lp 는 u16 big-endian 길이 접두, SEC1 은 비압축 65바이트(docs/relay-crypto-decision.md).\n\n`confirmCode` 는 서버가 준 값이 아니라 양쪽이 유도한 SAS 다 — `SHA-256(\"SITKRELAY-SAS-v1\" ‖ lp(deploymentOrigin) ‖ lp(pairingId) ‖ lp(browserPub SEC1) ‖ lp(devicePub SEC1))` 의 앞 4바이트 big-endian u32 mod 10^6, 6자리. 서버는 같은 값을 다시 계산해 서명을 검증한다. **그 서명이 증명하는 것은 \"이 키의 개인 반쪽을 가지고 있다\" 뿐이며 권한이 아니다** — 권한은 아래 finalize 다.\n\n한 등록 요청이 담을 수 있는 제안 수에는 상한이 있다(초과 시 RELAY_PROPOSAL_LIMIT). 같은 키가 다시 제안하면 자기 항목을 대체한다.",
      parameters: [{ name: "pairingId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["devicePublicKey", "deviceName", "loopbackPort", "protocolVersions", "deviceSignature"],
        properties: {
          devicePublicKey: { $ref: "#/components/schemas/PublicJwk" },
          deviceName: { type: "string" },
          loopbackPort: { type: "integer", example: 27411 },
          protocolVersions: { type: "array", items: { type: "integer" }, example: [2], description: "이 기기가 말하는 릴레이 프로토콜 버전. 서버의 `RELAY_PROTOCOL_VERSIONS`(1·2)와 겹쳐야 한다" },
          deviceSignature: { type: "string", description: "base64 64바이트 r‖s" },
        },
      } } } },
      responses: {
        202: ok("제안 접수 — 사람의 확인 대기", { type: "object", properties: {
          pairingId: { type: "string" },
          deviceKeyId: { type: "string", example: "dk_1c4…", description: "`dk_` + base64url(sha256(devicePub SEC1)). 앞 8자가 두 화면에 뜨는 키 지문이다." },
          expiresAt: { type: "string", format: "date-time" },
        } }),
        400: errorResponse("서명 검증 실패 (ENROLL_SIGNATURE_INVALID) 또는 입력 오류"),
        404: errorResponse("연결 요청 없음 (PAIRING_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
        409: errorResponse("이미 소비된 연결 요청 (PAIRING_CONSUMED)"),
        410: errorResponse("만료된 연결 요청 (PAIRING_EXPIRED)"),
        429: errorResponse("제안 수 초과 (RELAY_PROPOSAL_LIMIT) · IP 분당 한도 (RATE_LIMIT_EXCEEDED)"),
      },
    },
    get: {
      tags: ["Agent"], summary: "제안 목록 — 등록을 시작한 브라우저가 읽는다 (RLY-4-11)", security: bearer,
      description: "**로그인한 소유자만** — 남의 등록 요청은 404 다.\n\n브라우저는 각 제안의 `devicePublicKey` 와 자기 서명 키로 SAS 를 직접 유도해 화면에 띄운다. **서버는 SAS 를 주지 않는다**(RLY-4-4 C3) — 서버가 줄 수 있는 코드는 서버가 고를 수 있는 코드다.",
      parameters: [{ name: "pairingId", in: "path", required: true, schema: { type: "string" } }],
      responses: {
        200: ok("제안 목록", { type: "object", properties: {
          pairingId: { type: "string" },
          expiresAt: { type: "string", format: "date-time" },
          browserKeyId: { type: "string" },
          proposals: { type: "array", items: { type: "object", properties: {
            deviceKeyId: { type: "string" },
            devicePublicKey: { $ref: "#/components/schemas/PublicJwk" },
            deviceName: { type: "string", nullable: true },
            loopbackPort: { type: "integer" },
            protocolVersions: { type: "array", items: { type: "integer" } },
            proposedAt: { type: "string", format: "date-time" },
          } } },
        } }),
        404: errorResponse("연결 요청 없음/타인 소유 (PAIRING_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
      },
    },
  },
  "/api/agent/devices/pairings/{pairingId}/finalize": {
    post: {
      tags: ["Agent"], summary: "등록 확정 — 사람이 확인한 제안 하나를 기기로 만든다 (RLY-4-11)", security: bearer,
      description: "**이 표면에서 기기를 만드는 유일한 경로이며, 인증된 소유자만 부를 수 있다.** 사용자는 브라우저가 유도한 SAS·키 지문과 앱의 네이티브 창에 뜬 값을 비교한 뒤 확인하고, 브라우저가 그 제안의 `deviceKeyId` 를 여기에 싣는다. 이름이 가리키는 제안이 없으면 404 이고 \"가장 최근 것\" 같은 추측은 하지 않는다.\n\n확정 시점에 소유자의 조직 자격을 다시 확인하고(ORG_ACCESS_LOST), 등록 요청을 1회 소비하며, 감사로그 `relay.device_enrolled` 를 남긴다. **같은 컴퓨터(기기 공개 키)의 기존 등록은 소유자가 누구든 회수된다** — 앱의 `enrollments` 는 배포 서버당 한 줄이라 둘째 등록이 첫째를 덮으므로, 서버만 살려 두면 아무도 모르는 무만료 토큰이 남는다(RLY-4-11 D4).\n\n**`agentToken` 은 여기서 내려가지도, 여기서 만들어지지도 않는다.** 브라우저는 그 자격 증명을 쓸 일이 없고, 확정이 기록하는 것은 결정(어느 제안이 뽑혔고 어느 기기가 됐는가)뿐이다 — 민팅은 앱이 부르는 아래 `…/result` 안에서 일어난다(RLY-4-12: 원문 토큰이 저장소에 앉는 구간을 없앤다).",
      parameters: [{ name: "pairingId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["deviceKeyId"],
        properties: { deviceKeyId: { type: "string", example: "dk_1c4…" } },
      } } } },
      responses: {
        200: ok("등록 완료", { type: "object", properties: {
          deviceId: { type: "string", example: "dev_5BsJZSPshSbKBs11uZRzuQ" },
          devicePublicKey: { $ref: "#/components/schemas/PublicJwk" },
          deviceKeyId: { type: "string" },
          loopbackPort: { type: "integer" },
          deviceName: { type: "string", nullable: true },
          protocolVersions: { type: "array", items: { type: "integer" } },
          browserKeyId: { type: "string" },
          supersededDeviceIds: { type: "array", items: { type: "string" } },
        } }),
        400: errorResponse("제안 서명 재검증 실패 (ENROLL_SIGNATURE_INVALID)"),
        403: errorResponse("소유자의 조직 접근 상실 (ORG_ACCESS_LOST)"),
        404: errorResponse("연결 요청 없음/타인 소유 (PAIRING_NOT_FOUND) · 제안 없음 (RELAY_PROPOSAL_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
        409: errorResponse("이미 소비된 연결 요청 (PAIRING_CONSUMED)"),
        410: errorResponse("만료된 연결 요청 (PAIRING_EXPIRED)"),
        429: errorResponse("기기 수 초과 (RELAY_DEVICE_LIMIT)"),
      },
    },
  },
  "/api/agent/devices/pairings/{pairingId}/result": {
    get: {
      tags: ["Agent"], summary: "등록 결과 수령 — 제안한 기기가 자기 키로 서명해 받아 간다 (RLY-4-11)",
      description: "인증은 **제안한 키의 새 서명**이다. 제안 본문을 재생해도 받을 수 없고, 다른 키로는 401 이다.\n\n    Authorization: Relay-Pairing <deviceKeyId>.<tsMs>.<sig>\n\n`sig` 는 `\"SITKRELAY-PAIRPOLL-v1\" ‖ lp(deploymentOrigin) ‖ lp(pairingId) ‖ lp(deviceKeyId) ‖ lp(tsMs) ‖ lp(method) ‖ lp(path)` 에 대한 ECDSA P-256/SHA-256 64바이트 r‖s(base64). 허용 시각차는 60초.\n\n답은 넷이다 — 사람이 아직 확인하지 않았으면 `pending`, 다른 제안이 확정됐으면 `declined`(등록 식별자를 주운 쪽이 결국 듣는 답), 이 제안이 확정됐으면 `approved` 와 함께 `agentToken` 이 **딱 한 번** 내려간다. 두 번째 요청은 `collected` 이고 토큰은 null 이다 — 앱은 이것을 종결로 보고 다시 연결하라고 안내한다(RLY-4-12).\n\n**토큰은 이 호출이 만든다**(RLY-4-12) — 확정은 결정만 기록하고, 민팅은 이 수령의 원자적 1회 claim 안에서 일어난다. 그래서 원문 `itk_` 가 저장소에 앉아 있는 구간이 없다. 확정과 수령 사이에 그 기기가 회수·대체됐으면 410(`DEVICE_REVOKED`)이고 토큰은 만들어지지 않는다.\n\n소유자의 원문 이메일(`userId`·`userEmail`)은 여기에 실린다 — 무인증 조회에서 뺀 값이며(D3), 받는 쪽은 사람이 방금 승인한 키의 보유자다.",
      parameters: [{ name: "pairingId", in: "path", required: true, schema: { type: "string" } }],
      responses: {
        200: ok("대기·거절·승인", { type: "object", properties: {
          status: { type: "string", enum: ["pending", "declined", "approved", "collected"] },
          deviceId: { type: "string", nullable: true },
          orgId: { type: "string", nullable: true },
          userId: { type: "string", nullable: true },
          userName: { type: "string", nullable: true },
          userEmail: { type: "string", nullable: true },
          agentToken: { type: "string", nullable: true, description: "앱의 자격 증명. 한 번만 내려간다." },
        } }),
        401: errorResponse("자격 증명 없음 (DEVICE_AUTH_REQUIRED) · 서명 불일치 (DEVICE_AUTH_INVALID) · 시각 어긋남 (DEVICE_AUTH_SKEW)"),
        403: errorResponse("소유자의 조직 접근 상실 (ORG_ACCESS_LOST)"),
        404: errorResponse("연결 요청 없음 (PAIRING_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
        410: errorResponse("만료된 연결 요청 (PAIRING_EXPIRED) · 확정 후 회수·대체된 기기 (DEVICE_REVOKED)"),
      },
    },
  },
  "/api/agent/devices/{deviceId}": {
    delete: {
      tags: ["Agent"], summary: "기기 회수 — revokedAt 설정(멱등)", security: bearer,
      description: "소유자의 브라우저 세션(Bearer) 또는 **그 기기 자신**(`Authorization: Relay-Device …`, RLY-4-10 — 앱의 \"이 서버 연결 해제\")만. 타인의 기기는 404이고, 기기 자격 증명으로는 자기 자신만 회수할 수 있다. 레코드는 남기고 회수 표시만 한다 — deviceId 는 재사용하지 않는다.\n\n등록 때 발급한 `agentToken` 도 같이 폐기된다(`tokensRevoked`). 끊긴 기기가 이슈를 읽고 쓰는 토큰을 남겨 두면 회수가 회수가 아니게 된다.",
      parameters: [{ name: "deviceId", in: "path", required: true, schema: { type: "string" } }],
      responses: {
        200: ok("회수됨", { type: "object", properties: { deviceId: { type: "string" }, revokedAt: { type: "string", format: "date-time" }, tokensRevoked: { type: "integer" } } }),
        404: errorResponse("기기 없음/타인 소유 (DEVICE_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
      },
    },
  },
  "/api/agent/devices/{deviceId}/heartbeat": {
    post: {
      tags: ["Agent"], summary: "기기 생존 보고 — 권한 임대 발급·갱신 (RLY-2-11)",
      description:
        "이 라우트만 **기기 자격 증명**으로 인증한다(소유자 JWT 불가).\n\n"
        + DEVICE_AUTH_DOC
        + "임대는 60초, 갱신 권장 주기는 15초다. 임대 거부가 회원 탈퇴·기기 회수·조직 접근 상실이 앱에 도달하는 유일한 경로다.",
      parameters: [
        { name: "deviceId", in: "path", required: true, schema: { type: "string" } },
        { name: "X-Org-Id", in: "header", required: true, schema: { type: "string" } },
      ],
      // C2: the body is inside the signature (`lp(sha256(body))`), so it is not optional — a device
      // that sends none signs `sha256("")` and a device that sends one signs those exact bytes.
      // Since C1 a declared body must also arrive as application/json, or the request is refused
      // before the signature is checked (DEVICE_AUTH_BODY_UNCAPTURED).
      requestBody: {
        required: true,
        content: { "application/json": { schema: { type: "object", properties: {
          protocolVersions: { type: "array", items: { type: "integer" }, example: [2], description: "이 기기가 말하는 릴레이 프로토콜 버전. 서버의 `RELAY_PROTOCOL_VERSIONS`(1·2)와 겹쳐야 한다" },
          runningConversations: { type: "integer", minimum: 0 },
          deviceName: { type: "string", description: "앱에서 정한 이 컴퓨터의 이름. 보내면 기기 행이 그 이름으로 갱신된다(비워 보내거나 생략하면 저장된 이름 유지). 라벨일 뿐이며 권한은 서명에서 온다." },
        } } } },
      },
      responses: {
        200: ok("임대 갱신됨", { type: "object", properties: {
          leaseUntil: { type: "integer", description: "임대 만료(에포크 ms, 서버 벽시계)" },
          renewEveryMs: { type: "integer", example: 15000 },
          serverNowMs: { type: "integer", description: "이 응답 시점의 서버 시각(에포크 ms)" },
          revoked: { type: "boolean" },
          orgIds: { type: "array", items: { type: "string" } },
        } }),
        400: errorResponse("조직 미지정 (NO_ACTIVE_ORG) · 프로토콜 버전 (RELAY_PROTOCOL_UNSUPPORTED) · 실행 수 (RELAY_INVALID_RUNNING_COUNT)"),
        401: errorResponse("자격 증명 없음 (DEVICE_AUTH_REQUIRED) · 서명 불일치 (DEVICE_AUTH_INVALID) · 시각 어긋남 (DEVICE_AUTH_SKEW)"),
        403: errorResponse("소유자의 조직 접근 상실 (ORG_ACCESS_LOST)"),
        404: errorResponse("릴레이 비활성 (RELAY_DISABLED)"),
        410: errorResponse("회수된 기기 (DEVICE_REVOKED)"),
      },
    },
  },
  "/api/agent/devices/{deviceId}/agent-token": {
    post: {
      tags: ["Agent"], summary: "기기의 에이전트 토큰 재발급 (IST-62)",
      description:
        "앱이 가진 `agentToken` 을 서버가 더 받지 않을 때(토큰 화면에서 삭제 등) 앱이 새 토큰을 받는 경로. **기기 자격 증명**으로만 인증하며 자기 자신만 부를 수 있다.\n\n"
        + DEVICE_AUTH_DOC
        + "회수된 기기·조직 접근을 잃은 소유자는 거부한다. 이 기기에 묶인 기존 토큰은 먼저 폐기되고, 감사로그 `relay.agent_token_reissued` 를 남긴다. 접근을 끊으려면 토큰이 아니라 기기 연결을 해제해야 한다.",
      parameters: [
        { name: "deviceId", in: "path", required: true, schema: { type: "string" } },
        { name: "X-Org-Id", in: "header", required: true, schema: { type: "string" } },
      ],
      responses: {
        200: ok("재발급됨 — 원문은 이 응답에서 한 번만", { type: "object", properties: {
          deviceId: { type: "string" },
          agentToken: { type: "string", description: "`itk_…` — 범위 issues:read issues:write comments:write" },
        } }),
        401: errorResponse("자격 증명 없음 (DEVICE_AUTH_REQUIRED) · 서명 불일치 (DEVICE_AUTH_INVALID) · 시각 어긋남 (DEVICE_AUTH_SKEW)"),
        403: errorResponse("소유자의 조직 접근 상실 (ORG_ACCESS_LOST)"),
        404: errorResponse("릴레이 비활성 (RELAY_DISABLED)"),
        410: errorResponse("회수된 기기 (DEVICE_REVOKED)"),
      },
    },
  },
  "/api/agent/devices/{deviceId}/browsers/{browserKeyId}/revoke": {
    post: {
      tags: ["Agent"], summary: "기기가 승인한 브라우저 하나 회수 (IST-122 R)",
      description:
        "앱이 이 기기로 승인한 브라우저를 회수했을 때 서버 사본에도 `revokedAt` 을 남기는 경로. **기기 자격 증명**으로만 인증하며 자기 자신만 부를 수 있다.\n\n"
        + DEVICE_AUTH_DOC
        + "회수된 브라우저에는 더 이상 명령·키 봉투를 큐잉하지 않고, 같은 컴퓨터를 다시 페어링해도 새 등록으로 옮기지 않는다. 다시 불러도 같은 결과(멱등). 감사로그 `relay.browser_revoked`.",
      parameters: [
        { name: "deviceId", in: "path", required: true, schema: { type: "string" } },
        { name: "browserKeyId", in: "path", required: true, schema: { type: "string" } },
        { name: "X-Org-Id", in: "header", required: true, schema: { type: "string" } },
      ],
      responses: {
        200: ok("회수됨", { type: "object", properties: {
          deviceId: { type: "string" },
          browserKeyId: { type: "string" },
          revokedAt: { type: "string", format: "date-time" },
        } }),
        401: errorResponse("자격 증명 없음 (DEVICE_AUTH_REQUIRED) · 서명 불일치 (DEVICE_AUTH_INVALID) · 시각 어긋남 (DEVICE_AUTH_SKEW)"),
        404: errorResponse("릴레이 비활성 (RELAY_DISABLED) · 이 기기에 승인된 브라우저가 아님 (BROWSER_NOT_FOUND)"),
        410: errorResponse("회수된 기기 (DEVICE_REVOKED)"),
      },
    },
  },
  // ── RLY-4-2: the server relay. Bodies are ciphertext envelopes; the server routes and counts. ──
  "/api/agent/devices/{deviceId}/commands": {
    get: {
      tags: ["Agent"], summary: "중계 명령 수신 (기기 인증, 롱폴)",
      description:
        "**기기 자격 증명 전용.**\n\n" + DEVICE_AUTH_DOC
        + "브라우저가 이 기기로 보낸 암호문 봉투를 커서 순서로 받는다. `after` 는 **배타적**이라, 받은 `cursor` 를 그대로 다시 보내면 "
        + "유실도 중복도 없다. `cursor` 는 불투명 문자열이다(내부 정렬 키).\n\n"
        + "`wait` 은 최대 25초 롱폴이며 **서버가 `RELAY_LONGPOLL=true` 일 때만 실제로 대기**한다(인프로세스 알림이라 Lambda 에서는 "
        + "의미가 없다). 꺼져 있으면 `wait` 을 받아 무시하고 즉시 응답하므로, 클라이언트는 자체 백오프를 유지해야 한다. "
        + "대기 후에도 없으면 `commands: []` 와 **같은 `cursor`** 를 돌려준다.",
      parameters: [
        { name: "deviceId", in: "path", required: true, schema: { type: "string" } },
        { name: "X-Org-Id", in: "header", required: true, schema: { type: "string" } },
        { name: "after", in: "query", schema: { type: "string" }, description: "직전 응답의 `cursor`(배타적). 생략하면 보관 중인 처음부터" },
        { name: "wait", in: "query", schema: { type: "integer", minimum: 0, maximum: 25 }, description: "롱폴 초. 범위를 벗어나면 잘린다" },
        { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 500, default: 50 } },
      ],
      responses: {
        200: ok("명령 목록", { type: "object", properties: {
          commands: { type: "array", items: { type: "object", properties: {
            commandId: { type: "string" },
            conversationId: { type: "string" },
            seq: { type: "integer" },
            expiresAtMs: { type: "integer", nullable: true },
            envelope: { type: "string", description: "봉투 원문(문자열). 기기가 파싱해 검증·복호화한다" },
            sizeBytes: { type: "integer" },
            state: { type: "string", enum: ["pending", "accepted", "rejected", "completed"] },
            createdAt: { type: "string", format: "date-time" },
            cursor: { type: "string" },
          } } },
          cursor: { type: "string", nullable: true },
          waited: { type: "boolean", description: "실제로 롱폴 대기를 했는지" },
        } }),
        400: errorResponse("조직 미지정 (NO_ACTIVE_ORG) · 본문 미포착 (DEVICE_AUTH_BODY_UNCAPTURED)"),
        401: errorResponse("기기 인증 (DEVICE_AUTH_REQUIRED · DEVICE_AUTH_INVALID · DEVICE_AUTH_SKEW)"),
        404: errorResponse("URL 의 기기가 서명한 기기와 다름 (DEVICE_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
        410: errorResponse("회수된 기기 (DEVICE_REVOKED)"),
        429: errorResponse("사용자별 분당 한도 (RELAY_RATE_LIMITED, `Retry-After`)"),
      },
    },
  },
  "/api/agent/devices/{deviceId}/commands/{commandId}/ack": {
    post: {
      tags: ["Agent"], summary: "중계 명령 수신·실행 보고 (기기 인증)",
      description:
        "**기기 자격 증명 전용.**\n\n" + DEVICE_AUTH_DOC
        + "상태는 프로토콜이 기록하는 세 가지뿐이며 **단조**다(`pending < accepted < completed|rejected`). 낮거나 같은 단계로 다시 "
        + "보내면 200 으로 **기록된 상태를 그대로** 돌려준다 — 재전송·순서 역전이 실패 경로가 되지 않도록 의도한 것이다.\n\n"
        + "`resultEnvelope` 도 암호문이며 봉투 크기 한도를 함께 적용받는다. **전달 확인은 실행 성공이 아니다**(설계서 §7).",
      parameters: [
        { name: "deviceId", in: "path", required: true, schema: { type: "string" } },
        { name: "commandId", in: "path", required: true, schema: { type: "string" } },
        { name: "X-Org-Id", in: "header", required: true, schema: { type: "string" } },
      ],
      requestBody: {
        required: true,
        content: { "application/json": { schema: {
          type: "object", required: ["state"],
          properties: {
            state: { type: "string", enum: ["accepted", "rejected", "completed"] },
            resultEnvelope: { oneOf: [{ type: "string" }, RELAY_ENVELOPE_SCHEMA], description: "선택. 암호문 그대로 보관된다" },
          },
        } } },
      },
      responses: {
        200: ok("기록됨", { type: "object", properties: {
          commandId: { type: "string" }, state: { type: "string" }, ackedAt: { type: "string", format: "date-time" },
        } }),
        400: errorResponse("상태 값 (RELAY_INVALID_STATE) · 식별자 (RELAY_INVALID_COMMAND_ID) · 본문 미포착 (DEVICE_AUTH_BODY_UNCAPTURED)"),
        401: errorResponse("기기 인증 (DEVICE_AUTH_INVALID · DEVICE_AUTH_SKEW)"),
        404: errorResponse("명령 없음 (RELAY_COMMAND_NOT_FOUND) · 기기 불일치 (DEVICE_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
        410: errorResponse("회수된 기기 (DEVICE_REVOKED)"),
        413: errorResponse("봉투 크기 (RELAY_ENVELOPE_TOO_LARGE) · 사용자 보관 용량 (RELAY_STORAGE_FULL)"),
        429: errorResponse("분당 한도 (RELAY_RATE_LIMITED)"),
      },
    },
  },
  "/api/agent/devices/{deviceId}/events": {
    post: {
      tags: ["Agent"], summary: "중계 이벤트 보고 (기기 인증, 배치 허용)",
      description:
        "**기기 자격 증명 전용.**\n\n" + DEVICE_AUTH_DOC
        + "한 건 또는 배열(최대 64건). `(conversationId, generation, seq, kind)` 로 **유일**하며, 재전송은 오류가 아니라 "
        + "`duplicates` 로 보고된다 — 앱은 수신 확인까지 전송 대기 기록을 유지하므로 중복은 정상 동작이다(설계서 §8).\n\n"
        + "`generation` 은 **선택(기본 0)** 이다. 실행 세대는 암호문 안에 있어(프로토콜 §4.1) 서버가 읽을 수 없으므로, 기기가 "
        + "선언할 때만 묶음 키로 쓴다. 선언하지 않으면 유일성은 `(conversationId, seq, kind)` 가 된다.\n\n"
        + "`kind` 도 **선택(기본 `event`)** 이며 유일성 키의 일부다 — 스냅샷의 `seq` 는 그것이 덮는 마지막 이벤트 seq 이므로 "
        + "같은 `(generation, seq)` 를 정당하게 공유한다. 키에 없으면 한쪽이 다른 쪽을 조용히 덮어쓴다.\n\n"
        + "대화는 **처음 쓴 사람의 것**이 된다. 다른 사용자의 대화 ID 로 쓰려 하면 404.",
      parameters: [
        { name: "deviceId", in: "path", required: true, schema: { type: "string" } },
        { name: "X-Org-Id", in: "header", required: true, schema: { type: "string" } },
      ],
      requestBody: {
        required: true,
        content: { "application/json": { schema: {
          oneOf: [
            { $ref: "#/components/schemas/RelayEventItem" },
            { type: "array", maxItems: 64, items: { $ref: "#/components/schemas/RelayEventItem" } },
            { type: "object", properties: { items: { type: "array", maxItems: 64, items: { $ref: "#/components/schemas/RelayEventItem" } } } },
          ],
        } } },
      },
      responses: {
        200: ok("저장됨", { type: "object", properties: {
          accepted: { type: "integer" },
          duplicates: { type: "integer" },
          cursors: { type: "array", items: { type: "object", properties: {
            conversationId: { type: "string" }, cursor: { type: "integer", description: "이 배치에서 가장 큰 seq" },
          } } },
        } }),
        400: errorResponse("배치 크기 (RELAY_BATCH_TOO_LARGE) · 메타데이터 (RELAY_INVALID_SEQ · RELAY_INVALID_GENERATION) · 봉투 (RELAY_INVALID_ENVELOPE) · 본문 미포착 (DEVICE_AUTH_BODY_UNCAPTURED)"),
        401: errorResponse("기기 인증 (DEVICE_AUTH_INVALID · DEVICE_AUTH_SKEW)"),
        404: errorResponse("남의 대화 (CONVERSATION_NOT_FOUND) · 기기 불일치 (DEVICE_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
        410: errorResponse("회수된 기기 (DEVICE_REVOKED)"),
        413: errorResponse("봉투 크기 (RELAY_ENVELOPE_TOO_LARGE) · 보관 용량 (RELAY_STORAGE_FULL)"),
        429: errorResponse("분당 한도 (RELAY_RATE_LIMITED)"),
      },
    },
  },
  "/api/agent/devices/{deviceId}/key-envelopes": {
    post: {
      tags: ["Agent"], summary: "기록 키 봉투 전달 (기기 인증)",
      description:
        "**기기 자격 증명 전용.**\n\n" + DEVICE_AUTH_DOC
        + "대화·키 세대별 기록 키를 **승인된 브라우저 키에만** 봉투로 올린다(설계서 §7.2). 승인 목록에 없는 `browserKeyId` 는 "
        + "403 `BROWSER_NOT_APPROVED` — 서버는 키를 갖지 않아 서명을 검증할 수 없고, 검증한다고 주장하지도 않는다.\n\n"
        + "같은 `(대화, keyGeneration, browserKeyId)` 를 다시 올리면 **교체**된다(재승인 후 재포장이 정상 경로이며, 같은 기록을 "
        + "여러 번 올려도 실행 권한은 생기지 않는다).",
      parameters: [
        { name: "deviceId", in: "path", required: true, schema: { type: "string" } },
        { name: "X-Org-Id", in: "header", required: true, schema: { type: "string" } },
      ],
      requestBody: {
        required: true,
        content: { "application/json": { schema: {
          oneOf: [
            { $ref: "#/components/schemas/RelayKeyEnvelopeItem" },
            { type: "array", maxItems: 64, items: { $ref: "#/components/schemas/RelayKeyEnvelopeItem" } },
          ],
        } } },
      },
      responses: {
        200: ok("저장됨", { type: "object", properties: { stored: { type: "integer" }, replaced: { type: "integer" } } }),
        400: errorResponse("배치 크기 (RELAY_BATCH_TOO_LARGE) · 세대 (RELAY_INVALID_GENERATION) · 봉투 (RELAY_INVALID_ENVELOPE)"),
        401: errorResponse("기기 인증 (DEVICE_AUTH_INVALID)"),
        403: errorResponse("미승인 브라우저 키 (BROWSER_NOT_APPROVED)"),
        404: errorResponse("남의 대화 (CONVERSATION_NOT_FOUND) · 기기 불일치 (DEVICE_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
        413: errorResponse("봉투 크기 (RELAY_ENVELOPE_TOO_LARGE) · 보관 용량 (RELAY_STORAGE_FULL)"),
        429: errorResponse("분당 한도 (RELAY_RATE_LIMITED)"),
      },
    },
  },
  "/api/agent/devices/{deviceId}/attachments/presign": {
    post: {
      tags: ["Agent"], summary: "암호화 첨부 presign (기기 인증)",
      description:
        "**기기 자격 증명 전용.**\n\n" + DEVICE_AUTH_DOC
        + "이미 **암호화된** 첨부를 S3 에 올리거나(`put`) 내려받거나(`get`) 지우기(`delete`) 위한 presigned URL 을 받는다. "
        + "키는 `upload/relay/<orgId>/<conversationId>/<attachmentId>` 이며, 공유 해제 시 이 접두 전체가 삭제된다.\n\n"
        + "서버가 저장하는 것은 `{ attachmentId, sizeBytes, createdAt }` 뿐이다 — **파일명·형식은 없다**(설계서 §7.1). "
        + "이름·MIME·원본 크기·해시는 앱이 봉인해 넣은 청크 0(매니페스트) 안에 있고, 크기·형식·경로 검사는 복호화하는 앱이 다시 한다.\n\n"
        + "`delete` 는 앱이 원격 업로드를 복호화한 뒤 검사에 실패해 되돌릴 때 쓴다(브라우저에는 열려 있지 않다).",
      parameters: [
        { name: "deviceId", in: "path", required: true, schema: { type: "string" } },
        { name: "X-Org-Id", in: "header", required: true, schema: { type: "string" } },
      ],
      requestBody: {
        required: true,
        content: { "application/json": { schema: { $ref: "#/components/schemas/RelayAttachmentPresignRequest" } } },
      },
      responses: {
        200: ok("presigned URL", { $ref: "#/components/schemas/RelayAttachmentPresign" }),
        400: errorResponse("첨부 ID (RELAY_INVALID_ATTACHMENT_ID) · 방향 (RELAY_INVALID_DIRECTION) · 크기 (RELAY_INVALID_ATTACHMENT_SIZE)"),
        401: errorResponse("기기 인증 (DEVICE_AUTH_INVALID)"),
        404: errorResponse("공유되지 않은/남의 대화 (CONVERSATION_NOT_FOUND) · 없는 첨부 (RELAY_ATTACHMENT_NOT_FOUND) · 기기 불일치 (DEVICE_NOT_FOUND)"),
        413: errorResponse("첨부 크기 (RELAY_ATTACHMENT_TOO_LARGE) · 보관 용량 (RELAY_STORAGE_FULL)"),
        429: errorResponse("분당 한도 (RELAY_RATE_LIMITED)"),
      },
    },
  },
  "/api/agent/relay/conversations/{conversationId}/commands": {
    post: {
      tags: ["Agent"], summary: "중계 명령 전송 (브라우저, 소유자 JWT)", security: bearer,
      description:
        "브라우저가 대상 기기로 암호문 명령을 보낸다. **API 토큰 불가**(scopePolicy DENY) — 토큰으로 남의 컴퓨터를 움직일 수 있으면 "
        + "승인된 브라우저 키라는 설계가 무의미해진다.\n\n"
        + "서버가 검사하는 것은 바깥 메타데이터와 인증 문맥뿐이다 — 기기 소유자 여부, `browserKeyId` 가 그 기기의 승인 목록에 있는지, "
        + "봉투의 `deploymentId`/`targetId`/`conversationId` 가 이 배포·요청과 일치하는지, `protocolVersion`, 크기·대기열·빈도.\n\n"
        + "`commandId` 기준 **멱등**이다: 같은 값으로 다시 보내면 `created: false` 와 함께 처음 것이 유지된다(암호문이 달라도 교체되지 "
        + "않는다). 대화는 처음 쓴 사람의 것이 되고, 남의 대화·기기는 404 다.",
      parameters: [
        { name: "conversationId", in: "path", required: true, schema: { type: "string" }, description: "불투명 대화 ID. 대화 밖 명령은 `-`" },
      ],
      requestBody: {
        required: true,
        content: { "application/json": { schema: {
          type: "object", required: ["deviceId", "commandId", "browserKeyId", "envelope"],
          properties: {
            deviceId: { type: "string", description: "봉투의 `targetId` 와 같아야 한다" },
            commandId: { type: "string", description: "멱등 키" },
            browserKeyId: { type: "string", description: "이 기기에서 승인된 브라우저 키" },
            envelope: RELAY_ENVELOPE_SCHEMA,
            expiresAtMs: { type: "integer", description: "선택. 보내면 봉투의 값과 같아야 한다(서명 대상이므로 조정하지 않는다)" },
          },
        } } },
      },
      responses: {
        200: ok("대기열에 등록됨", { type: "object", properties: {
          commandId: { type: "string" },
          created: { type: "boolean", description: "false = 같은 commandId 가 이미 있었다(멱등)" },
          state: { type: "string" },
          cursor: { type: "string" },
          deviceId: { type: "string" },
        } }),
        400: errorResponse("배포 불일치 (RELAY_DEPLOYMENT_MISMATCH) · 대상 기기 불일치 (RELAY_TARGET_MISMATCH) · 대화 불일치 (RELAY_CONVERSATION_MISMATCH) · 만료 불일치 (RELAY_EXPIRY_MISMATCH) · 프로토콜 (RELAY_PROTOCOL_UNSUPPORTED) · 봉투 (RELAY_ENVELOPE_OBJECT_REQUIRED)"),
        403: errorResponse("미승인 브라우저 키 (BROWSER_NOT_APPROVED) · 사람 아닌 호출자 (RELAY_HUMAN_REQUIRED)"),
        404: errorResponse("남의/없는 기기 (DEVICE_NOT_FOUND) · 남의 대화 (CONVERSATION_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
        410: errorResponse("회수된 기기 (DEVICE_REVOKED)"),
        413: errorResponse("봉투 크기 (RELAY_ENVELOPE_TOO_LARGE) · 보관 용량 (RELAY_STORAGE_FULL)"),
        429: errorResponse("기기 대기열 (RELAY_QUEUE_FULL) · 분당 한도 (RELAY_RATE_LIMITED) — 둘 다 `Retry-After`"),
      },
    },
  },
  "/api/agent/relay/conversations/{conversationId}/events": {
    get: {
      tags: ["Agent"], summary: "중계 이벤트 구독 (브라우저, 소유자 JWT)", security: bearer,
      description:
        "기기가 올린 암호문 이벤트를 `seq` 순서로 읽는다. `after` 는 **배타적**이며, `generation` 을 주면 그 세대만, 주지 않으면 "
        + "`(generation, seq)` 순으로 전부 훑는다(세대를 모르고 재접속한 브라우저용).\n\n"
        + "`wait` 롱폴은 기기 경로와 같은 조건이다 — `RELAY_LONGPOLL=true` 가 아니면 받아서 무시하고 즉시 응답한다.\n\n"
        + "소유자 전용. 같은 조직의 다른 사용자에게도 404 다(설계서 §7.4 — 멤버십은 접근 권한이 아니다).",
      parameters: [
        { name: "conversationId", in: "path", required: true, schema: { type: "string" } },
        { name: "after", in: "query", schema: { type: "integer" }, description: "직전 `cursor`(배타적). 생략/`-1` 은 처음부터" },
        { name: "generation", in: "query", schema: { type: "integer" } },
        { name: "kind", in: "query", schema: { type: "string" }, description: "`snapshot` 만, `event` 만 등. 생략하면 전부" },
        { name: "wait", in: "query", schema: { type: "integer", minimum: 0, maximum: 25 } },
        { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 500, default: 100 } },
      ],
      responses: {
        200: ok("이벤트 목록", { type: "object", properties: {
          events: { type: "array", items: { type: "object", properties: {
            conversationId: { type: "string" },
            seq: { type: "integer" },
            generation: { type: "integer" },
            kind: { type: "string", example: "event", description: "`snapshot` 과 이벤트는 같은 seq 를 공유할 수 있으므로 이 값으로 구분한다" },
            envelope: { type: "string", description: "봉투 원문(문자열)" },
            sizeBytes: { type: "integer" },
            createdAt: { type: "string", format: "date-time" },
          } } },
          cursor: { type: "integer", description: "마지막 seq. 없으면 요청한 `after` 그대로" },
          generation: { type: "integer", nullable: true },
          waited: { type: "boolean" },
        } }),
        404: errorResponse("남의/없는 대화 (CONVERSATION_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
        429: errorResponse("분당 한도 (RELAY_RATE_LIMITED)"),
      },
    },
  },
  "/api/agent/relay/conversations/{conversationId}/commands/{commandId}": {
    get: {
      tags: ["Agent"], summary: "보낸 명령의 응답 읽기 (브라우저, 소유자 JWT)", security: bearer,
      description:
        "기기가 `ack` 로 올린 `resultEnvelope` 를 읽는다. **이벤트 스트림이 없는 두 경우에 유일한 응답 경로**다 —\n"
        + "① 대화에 묶이지 않은 제어 명령(`conversationId` 가 예약값 `-`, 프로토콜 §2.3. 중계 세션이 가장 먼저 보내는 "
        + "`capabilities.get` 이 여기 해당한다), ② 공유하지 않은 대화의 명령(서버에 이벤트·키 봉투가 하나도 없다).\n\n"
        + "권한은 **대화가 아니라 기기**로 본다. 제어 대화 `-` 는 조직 전체가 함께 쓰는 리터럴이라 소유자를 두지 않기 때문이며 "
        + "(먼저 쓴 사람이 `-` 를 소유하면 나머지 전원이 404 가 된다), 명령 행은 기기 아래에 있고 기기는 소유자 전용이다. "
        + "그래서 `deviceId` 가 필수이고, 경로의 대화와 명령 행의 대화가 다르면 404 다.\n\n"
        + "`wait` 은 **아직 응답이 없을 때만** 대기한다(기기 경로와 같은 롱폴 조건). `state` 만 있고 `resultEnvelope` 가 "
        + "`null` 이면 전달 보고일 뿐 실행 결과가 아니다(설계서 §7).",
      parameters: [
        { name: "conversationId", in: "path", required: true, schema: { type: "string" }, description: "대화 밖 명령은 `-`" },
        { name: "commandId", in: "path", required: true, schema: { type: "string" } },
        { name: "deviceId", in: "query", required: true, schema: { type: "string" }, description: "명령을 보낸 대상 기기(저장 키의 일부)" },
        { name: "wait", in: "query", schema: { type: "integer", minimum: 0, maximum: 25 } },
      ],
      responses: {
        200: ok("명령 상태와 응답 봉투", { type: "object", properties: {
          commandId: { type: "string" },
          conversationId: { type: "string" },
          deviceId: { type: "string" },
          state: { type: "string", enum: ["pending", "accepted", "rejected", "completed"] },
          ackedAt: { type: "string", format: "date-time", nullable: true },
          resultEnvelope: { type: "string", nullable: true, description: "기기가 봉인한 응답. 아직 없으면 null" },
          expiresAtMs: { type: "integer", nullable: true },
          createdAt: { type: "string", format: "date-time" },
          waited: { type: "boolean" },
        } }),
        400: errorResponse("기기 미지정 (RELAY_INVALID_DEVICE_ID) · 식별자 (RELAY_INVALID_COMMAND_ID)"),
        404: errorResponse("명령 없음/다른 대화의 명령 (RELAY_COMMAND_NOT_FOUND) · 남의 기기 (DEVICE_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
        410: errorResponse("회수된 기기 (DEVICE_REVOKED)"),
        429: errorResponse("분당 한도 (RELAY_RATE_LIMITED)"),
      },
    },
  },
  "/api/agent/relay/conversations/{conversationId}/key-envelopes": {
    get: {
      tags: ["Agent"], summary: "기록 키 봉투 조회 (브라우저, 소유자 JWT)", security: bearer,
      description:
        "이 브라우저가 열 수 있는 기록 키 봉투를 세대 순으로 받는다. `browserKeyId` 를 주면 그 키의 것만 돌려주며, 그 키는 대화가 "
        + "묶인 기기의 승인 목록에 있어야 한다(없으면 403). 서버는 봉투를 열 수 없고 키를 갖지 않는다.",
      parameters: [
        { name: "conversationId", in: "path", required: true, schema: { type: "string" } },
        { name: "browserKeyId", in: "query", schema: { type: "string" } },
      ],
      responses: {
        200: ok("키 봉투 목록", { type: "object", properties: {
          keyEnvelopes: { type: "array", items: { type: "object", properties: {
            conversationId: { type: "string" },
            keyGeneration: { type: "integer" },
            browserKeyId: { type: "string" },
            envelope: { type: "string" },
            sizeBytes: { type: "integer" },
            createdAt: { type: "string", format: "date-time" },
          } } },
        } }),
        403: errorResponse("미승인 브라우저 키 (BROWSER_NOT_APPROVED)"),
        404: errorResponse("남의/없는 대화 (CONVERSATION_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
        429: errorResponse("분당 한도 (RELAY_RATE_LIMITED)"),
      },
    },
  },
  "/api/agent/relay/conversations/{conversationId}/attachments/presign": {
    post: {
      tags: ["Agent"], summary: "암호화 첨부 presign (브라우저, 소유자 JWT)", security: bearer,
      description:
        "브라우저가 **봉인을 끝낸** 첨부를 올리거나(`put`) 미리보기를 위해 내려받기(`get`) 위한 presigned URL. 평문은 이 API 를 "
        + "지나가지 않는다 — 지나가는 것은 URL 뿐이고 그 끝에 있는 것은 암호문이다(설계서 §7.1).\n\n"
        + "`put` 에는 `sha256OfCiphertext` 가 **필수**다. 앱이 내려받은 뒤 그 값과 대조하기 때문이며, 값이 없으면 대조가 공허해진다. "
        + "`delete` 는 브라우저에 열려 있지 않다(앱이 내려받는 중인 첨부를 지울 수 있게 된다).\n\n"
        + "대화는 **이미 공유 중**이어야 한다 — 서버에 소유 기록이 없는 대화는 공유되지 않은 대화이고, 남의 대화와 같은 404 다.",
      parameters: [{ name: "conversationId", in: "path", required: true, schema: { type: "string" } }],
      requestBody: {
        required: true,
        content: { "application/json": { schema: { $ref: "#/components/schemas/RelayAttachmentPresignRequest" } } },
      },
      responses: {
        200: ok("presigned URL", { $ref: "#/components/schemas/RelayAttachmentPresign" }),
        400: errorResponse("첨부 ID (RELAY_INVALID_ATTACHMENT_ID) · 방향 (RELAY_INVALID_DIRECTION) · 체크섬 (RELAY_ATTACHMENT_CHECKSUM_REQUIRED)"),
        404: errorResponse("공유되지 않은/남의 대화 (CONVERSATION_NOT_FOUND) · 없는 첨부 (RELAY_ATTACHMENT_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
        413: errorResponse("첨부 크기 (RELAY_ATTACHMENT_TOO_LARGE) · 보관 용량 (RELAY_STORAGE_FULL)"),
        429: errorResponse("분당 한도 (RELAY_RATE_LIMITED)"),
      },
    },
  },
  "/api/agent/relay/conversations/{conversationId}": {
    delete: {
      tags: ["Agent"], summary: "공유 해제 — 서버 사본 삭제 (소유자 JWT)", security: bearer,
      description:
        "이 대화의 서버 사본(이벤트·키 봉투·소유 기록)을 지운다. 이미 기기에 전달된 명령은 기기 대기열 쪽 키를 쓰므로 함께 지우지 "
        + "않고 보관 기간이 지나면 만료된다.\n\n"
        + "응답의 `backupRetentionDays` 는 설계서 §7 의 \"백업 보존 정책에 따른 삭제 시점은 안내한다\" 를 위한 값이다 — 라이브 "
        + "테이블에서는 지금 사라졌고, 백업에는 이 기간까지 남아 있을 수 있다.",
      parameters: [{ name: "conversationId", in: "path", required: true, schema: { type: "string" } }],
      responses: {
        200: ok("삭제됨", { type: "object", properties: {
          events: { type: "integer" }, keyEnvelopes: { type: "integer" },
          attachments: { type: "integer" },
          attachmentObjects: { type: "integer", description: "S3 에서 지운 암호화 첨부 객체 수" },
          conversations: { type: "integer" },
          backupRetentionDays: { type: "integer" },
        } }),
        404: errorResponse("남의/없는 대화 (CONVERSATION_NOT_FOUND) · 릴레이 비활성 (RELAY_DISABLED)"),
      },
    },
  },
  "/api/agent/relay/usage": {
    get: {
      tags: ["Agent"], summary: "중계 사용량·한도 (소유자 JWT)", security: bearer,
      description:
        "이 사용자가 중계에 보관 중인 건수·바이트와 배포별 한도. 한도를 화면에 먼저 보여주고 413 을 나중에 설명하지 않기 위한 것이다.\n\n"
        + "**RLY-5-6**: `counters` 는 서버가 볼 수 있는 중계 상태다 — 대기 중인 명령 수(`queueDepth`), 가장 오래 기다린 명령의 "
        + "나이(`oldestPendingAgeMs`, 빈 대기열이면 `null`), 보관 바이트(`storedBytes`), 이번 1분 창의 요청 수"
        + "(`requestsLastMinute`, 429 를 결정하는 그 카운터). 앱 쪽 수치(명령→첫 이벤트 지연·폴링 요청량)는 서버가 볼 수 없으므로 "
        + "릴레이 앱의 `metrics.get` 에서 읽는다. 단계별 활성화 기준은 `docs/relay-rollout.md`.\n\n"
        + "이 호출도 분당 요청 한도에 **포함된다**. 다른 경로가 전부 429 가 된 뒤에도 계속 물어볼 수 있는 경로를 남기지 않기 위해서다.",
      responses: {
        200: ok("사용량", { type: "object", properties: {
          used: { type: "object", properties: {
            items: { type: "integer" }, bytes: { type: "integer" },
            commands: { type: "integer" }, events: { type: "integer" }, keyEnvelopes: { type: "integer" },
          } },
          counters: { type: "object", description: "RLY-5-6 서버 쪽 측정치", properties: {
            devices: { type: "integer", description: "회수되지 않은 기기 수" },
            queueDepth: { type: "integer", description: "이 사용자의 기기들에 쌓인 미수신 명령 합계" },
            oldestPendingAgeMs: { type: "integer", nullable: true, description: "가장 오래 대기 중인 명령의 나이(ms). 대기열이 비면 null" },
            storedBytes: { type: "integer" },
            requestsLastMinute: { type: "integer" },
          } },
          limits: { type: "object", properties: {
            maxDevices: { type: "integer", example: 4 },
            maxPendingCommandsPerDevice: { type: "integer", example: 200 },
            maxEnvelopeBytes: { type: "integer", example: 262144 },
            maxStoredBytesPerUser: { type: "integer", example: 104857600 },
            maxRequestsPerMinute: { type: "integer", example: 600 },
            maxEventBatch: { type: "integer", example: 64 },
            retentionDays: { type: "integer", example: 30 },
          } },
        } }),
        404: errorResponse("릴레이 비활성 (RELAY_DISABLED)"),
      },
    },
  },
  "/api/agent/relay/purge": {
    post: {
      tags: ["Agent"], summary: "보관 기간 지난 중계 기록 정리 (플랫폼 관리자)", security: bearer,
      description:
        "보관 창(기본 30일, `RELAY_RETENTION_DAYS`)을 지난 명령·이벤트·키 봉투를 지운다. **cron 과 같은 작업**이며 cron 이 없는 "
        + "배포와 손으로 확인할 때를 위한 경로다 — 스케줄러에서는 `relayService.purgeExpired()` 를 직접 부른다.\n\n"
        + "DynamoDB 에서는 보관 창이 테이블 TTL 이므로 이 호출은 `ttlManaged: true` 와 함께 아무것도 지우지 않고 끝난다(전체 스캔을 "
        + "하지 않는다). PostgreSQL 에서는 스스로 만료되는 것이 없으므로 **이 작업만이** 보관 창을 집행하며, 지운 바이트를 소유자 "
        + "사용량에서 되돌린다.",
      responses: {
        200: ok("정리 결과", { type: "object", properties: {
          commands: { type: "integer" }, events: { type: "integer" }, keyEnvelopes: { type: "integer" },
          ttlManaged: { type: "boolean", description: "true = DynamoDB TTL 이 맡고 있어 이 호출은 아무것도 지우지 않았다" },
          retentionDays: { type: "integer" },
          before: { type: "string", format: "date-time" },
        } }),
        403: errorResponse("플랫폼 관리자 아님 (RELAY_PURGE_FORBIDDEN)"),
        404: errorResponse("릴레이 비활성 (RELAY_DISABLED)"),
      },
    },
  },
  "/api/agent/runs/{runId}/revert": {
    post: {
      tags: ["Agent"], summary: "실행 되돌리기(기본 dryRun=true)", security: bearer,
      parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }, { name: "dryRun", in: "query", schema: { type: "boolean", default: true } }],
      responses: { 200: ok("되돌리기 계획/결과", { type: "object" }), 404: commonErrors[404] },
    },
  },

  // ─── MCP (JSON-RPC 2.0) ───
  // ── Site widget (사이트 위젯) ──
  "/api/widget/config": {
    get: {
      tags: ["Widget"], summary: "위젯 부트스트랩 정보 (무인증)",
      description: "스크립트 태그의 공개 키로 조직·프로젝트 이름과 기본값을 돌려준다. 이슈 데이터는 담기지 않는다. originAllowed 가 false 면 패널은 아무것도 렌더하지 않는다.",
      parameters: [
        { name: "key", in: "query", required: true, schema: { type: "string" }, description: "위젯 공개 키(wk_…)" },
        { name: "origin", in: "query", required: true, schema: { type: "string" }, description: "위젯을 심은 페이지의 오리진" },
      ],
      responses: { 200: ok("data: { orgId, orgName, projectName, name, defaults, locale, originAllowed }"), 403: errorResponse("사용 중지된 위젯 (WIDGET_DISABLED)"), 404: errorResponse("알 수 없는 키 (WIDGET_NOT_FOUND)") },
    },
  },
  "/api/widget/session": {
    post: {
      tags: ["Widget"], summary: "위젯 토큰 발급 (동의 화면 전용, 브라우저 세션만)", security: bearer,
      description: "동의 팝업이 호출한다. API 토큰으로는 호출할 수 없다(scopePolicy DENY). origin 이 연동의 허용 목록에 없으면 거부. 발급 토큰은 issues:read·issues:write·comments:write, 만료 30일.",
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["key", "origin"],
        properties: { key: { type: "string" }, origin: { type: "string", example: "https://admin.customer.com" } },
      } } } },
      responses: { 201: ok("data: { token, orgId, expiresAt, scopes[], userName, userAvatar, userColor, teamColor }"), 403: errorResponse("허용되지 않은 오리진 (WIDGET_ORIGIN_NOT_ALLOWED) · 조직 멤버 아님 (NO_MEMBERSHIP)") },
    },
  },
  "/api/widget/signout": {
    post: {
      tags: ["Widget"], summary: "위젯 로그아웃 (제시한 토큰만 폐기)", security: bearer,
      description: "패널이 들고 있던 토큰을 폐기한다. 계정을 바꿔 쓰는 공용 PC 때문에 있다. 제시한 토큰 자신만 폐기하므로 남을 로그아웃시킬 수 없다. /session 과 달리 위젯 토큰으로 호출할 수 있다 — 자격증명 발급이 아니라 회수이기 때문.",
      responses: { 200: ok("data: { revoked: true }"), 400: errorResponse("API 토큰이 아님 (TOKEN_NOT_FOUND)"), 401: commonErrors[401] },
    },
  },
  "/api/widget/page-issues": {
    get: {
      tags: ["Widget"], summary: "이 페이지의 내 이슈", security: bearer,
      description: "요청자가 **작성·담당·구독**한 이슈만 반환한다. 관계 없는 이슈는 건수도 노출하지 않는다. 비밀 프로젝트 가시성 검사를 통과한 것만 담긴다.",
      parameters: [
        { name: "key", in: "query", required: true, schema: { type: "string" } },
        { name: "origin", in: "query", required: true, schema: { type: "string" } },
        { name: "url", in: "query", required: true, schema: { type: "string" }, description: "현재 페이지 주소" },
      ],
      responses: { 200: ok("data: { items: [{ id, code, title, status, resolution, priority, updatedAt, relation[] }] }"), 403: commonErrors[403] },
    },
  },
  "/api/widget/issues": {
    post: {
      tags: ["Widget"], summary: "위젯에서 이슈 등록 (multipart)", security: bearer,
      description: "연동의 프로젝트·기본값으로 이슈를 만들고, 스크린샷을 첨부한 뒤 페이지 인덱스에 기록한다. 알림·활동로그·트리거는 일반 이슈 등록과 같은 경로를 탄다. Idempotency-Key 지원. 첨부만 실패하면 이슈는 남고 attachmentFailed=true 로 알린다.",
      requestBody: { required: true, content: { "multipart/form-data": { schema: {
        type: "object", required: ["key", "origin", "title", "pageUrl"],
        properties: {
          key: { type: "string" }, origin: { type: "string" },
          title: { type: "string" }, description: { type: "string" },
          priority: { type: "string", enum: ["urgent", "critical", "high", "medium", "low"] },
          pageUrl: { type: "string" }, pageTitle: { type: "string" },
          viewport: { type: "string", example: "1440x900" }, ua: { type: "string" },
          extra: { type: "string", description: "호스트가 setContext() 로 넣은 값(JSON 문자열)" },
          screenshot: { type: "string", format: "binary", description: "PNG/JPEG, 5MB 이하" },
        },
      } } } },
      responses: { 201: ok("data: { id, code, attachmentFailed }"), 400: errorResponse("제목 누락 · 페이지 주소 오류"), 403: commonErrors[403] },
    },
  },
  "/api/widget/issues/{code}": {
    get: {
      tags: ["Widget"], summary: "위젯 상세", security: bearer,
      description: "이 위젯이 등록했고, 요청자가 작성·담당·구독하며, 가시성 검사를 통과한 이슈만 반환한다. 그 밖은 404(존재를 숨긴다).",
      parameters: [
        { name: "code", in: "path", required: true, schema: { type: "string" }, example: "FON-123" },
        { name: "key", in: "query", required: true, schema: { type: "string" } },
        { name: "origin", in: "query", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok("data: 이슈 상세 + attachments[].url(presigned) + commentCount"), 404: commonErrors[404] },
    },
  },
  "/api/widget/issues/{code}/comments": {
    get: {
      tags: ["Widget"], summary: "위젯 댓글 목록", security: bearer,
      parameters: [
        { name: "code", in: "path", required: true, schema: { type: "string" } },
        { name: "key", in: "query", required: true, schema: { type: "string" } },
        { name: "origin", in: "query", required: true, schema: { type: "string" } },
      ],
      responses: { 200: ok("data: { items: [{ id, userId, userName, content, createdAt }] }"), 404: commonErrors[404] },
    },
    post: {
      tags: ["Widget"], summary: "위젯에서 댓글 작성", security: bearer,
      description: "일반 댓글 등록과 같은 경로를 타므로 멘션·알림·개인 카드가 그대로 동작한다.",
      parameters: [{ name: "code", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["key", "origin", "content"],
        properties: { key: { type: "string" }, origin: { type: "string" }, content: { type: "string" } },
      } } } },
      responses: { 201: ok("생성된 댓글"), 404: commonErrors[404] },
    },
  },
  // ── Org plugins (IST-60) ──
  "/api/plugins": {
    get: {
      tags: ["Plugins"], summary: "내가 사용 대상인 활성 플러그인 (사이드바 메뉴용)", security: bearer,
      responses: { 200: ok("data: [{ id, name, version, pages:[{key,title}] }]") },
    },
    post: {
      tags: ["Plugins"], summary: "플러그인 설치 (조직 owner/admin). API 토큰(config:admin)으로 올리면 대기(pending) 설치가 된다", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["manifest", "pages"],
        properties: {
          manifest: { type: "object", description: "{ id, name, version, pages:[{key,title,file,menu}], permissions[], updateFields[] }" },
          pages: { type: "object", additionalProperties: { type: "string" }, description: "파일명 → HTML 문자열 (페이지당 2MB)" },
          settings: { type: "object", description: "{ audience:{all,teamIds,userIds}, projectIds }" },
        },
      } } } },
      responses: { 200: ok("설치된 플러그인 (status active|pending, warnings)"), 400: errorResponse("PLUGIN_INVALID_MANIFEST / PLUGIN_AUDIENCE_REQUIRED"), 403: commonErrors[403], 409: errorResponse("PLUGIN_EXISTS") },
    },
  },
  "/api/plugins/manage": {
    get: { tags: ["Plugins"], summary: "설치된 플러그인 전체 (조직 owner/admin, 사람만)", security: bearer, responses: { 200: ok("data: Plugin[]"), 403: commonErrors[403] } },
  },
  "/api/plugins/{id}": {
    patch: {
      tags: ["Plugins"], summary: "설정·켜기/끄기 (조직 owner/admin, 사람만)", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { enabled: { type: "boolean" }, settings: { type: "object" } } } } } },
      responses: { 200: ok("갱신된 플러그인"), 403: commonErrors[403], 404: errorResponse("PLUGIN_NOT_FOUND") },
    },
    delete: {
      tags: ["Plugins"], summary: "플러그인 삭제 (번들·키-값 삭제, 이슈별 데이터는 남김)", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("data: { id }"), 403: commonErrors[403], 404: errorResponse("PLUGIN_NOT_FOUND") },
    },
  },
  "/api/plugins/{id}/bundle": {
    put: {
      tags: ["Plugins"], summary: "새 버전 올리기. 권한이 늘거나 API 토큰으로 올리면 대기(pending)로 돌아간다", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["manifest", "pages"], properties: { manifest: { type: "object" }, pages: { type: "object" } } } } } },
      responses: { 200: ok("갱신된 플러그인"), 400: errorResponse("PLUGIN_INVALID_MANIFEST"), 403: commonErrors[403] },
    },
  },
  "/api/plugins/{id}/approve": {
    post: {
      tags: ["Plugins"], summary: "대기 설치·권한 증가 승인 (조직 owner/admin, 사람만)", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["bundleId"], properties: { bundleId: { type: "string", description: "검토한 번들 — 그 사이 새 번들이 올라왔으면 409 PLUGIN_BUNDLE_CHANGED" } } } } } },
      responses: { 200: ok("승인된 플러그인"), 400: errorResponse("PLUGIN_AUDIENCE_REQUIRED"), 403: commonErrors[403] },
    },
  },
  "/api/plugins/{id}/context": {
    get: {
      tags: ["Plugins"], summary: "실행 컨텍스트 — 역할·대상 프로젝트·승인된 권한 (사용 대상만, 아니면 404)", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("data: { plugin, me, roles:{audience,operator}, projects, lang }"), 404: errorResponse("PLUGIN_NOT_FOUND") },
    },
  },
  "/api/plugins/{id}/pages/{pageKey}": {
    get: {
      tags: ["Plugins"], summary: "페이지 HTML 문자열 (srcdoc 주입용 — URL 로 내보내지 않는다)", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }, { name: "pageKey", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("data: { pageKey, title, html }"), 404: errorResponse("PLUGIN_NOT_FOUND / PLUGIN_PAGE_NOT_FOUND") },
    },
  },
  "/api/plugins/{id}/issue-data/{projectId}/{issueId}": {
    get: {
      tags: ["Plugins"], summary: "이슈별 플러그인 데이터 조회 (pluginData 권한, 대상 프로젝트만)", security: bearer,
      parameters: ["id", "projectId", "issueId"].map((name) => ({ name, in: "path", required: true, schema: { type: "string" } })),
      responses: { 200: ok("data: { data }"), 403: errorResponse("PLUGIN_OUT_OF_SCOPE") },
    },
    put: {
      tags: ["Plugins"], summary: "이슈별 플러그인 데이터 쓰기 (8KB, null 이면 삭제 — 다른 플러그인 값은 그대로)", security: bearer,
      parameters: ["id", "projectId", "issueId"].map((name) => ({ name, in: "path", required: true, schema: { type: "string" } })),
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { data: { type: "object", nullable: true } } } } } },
      responses: { 200: ok("data: { data }"), 403: errorResponse("PLUGIN_OUT_OF_SCOPE") },
    },
  },
  "/api/widget/integrations": {
    get: {
      tags: ["Widget"], summary: "위젯 연동 목록 (org owner/admin · widget:admin)", security: bearer,
      responses: { 200: ok("data: { integrations: [...] }"), 403: commonErrors[403] },
    },
    post: {
      tags: ["Widget"], summary: "위젯 연동 생성 (org owner/admin · widget:admin)", security: bearer,
      requestBody: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["projectId", "allowedOrigins"],
        properties: {
          name: { type: "string" },
          projectId: { type: "string" },
          allowedOrigins: { type: "array", items: { type: "string" }, description: "오리진 정확 일치. 와일드카드 없음." },
          defaults: { type: "object", properties: { type: { type: "string", nullable: true }, priority: { type: "string", nullable: true }, tags: { type: "array", items: { type: "string" } } } },
          urlRule: { type: "object", properties: { stripQuery: { type: "boolean" }, collapseIds: { type: "boolean" } } },
          enabled: { type: "boolean" },
        },
      } } } },
      responses: { 201: ok("생성 성공 (data.key = 스크립트 태그에 넣을 공개 키)"), 400: errorResponse("오리진/프로젝트 오류 (WIDGET_INVALID)"), 403: commonErrors[403] },
    },
  },
  "/api/widget/integrations/{id}": {
    patch: {
      tags: ["Widget"], summary: "위젯 연동 수정 (org owner/admin · widget:admin)", security: bearer,
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
      responses: { 200: ok("수정 성공"), 403: commonErrors[403], 404: commonErrors[404] },
    },
    delete: {
      tags: ["Widget"], summary: "위젯 연동 삭제 (org owner/admin · widget:admin)", security: bearer,
      description: "연동과 페이지 인덱스만 지운다. 이미 등록된 이슈는 남는다.",
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("data: { deleted }"), 403: commonErrors[403] },
    },
  },
  "/api/widget/integrations/{id}/rotate-key": {
    post: {
      tags: ["Widget"], summary: "위젯 키 재발급 (org owner/admin · widget:admin)", security: bearer,
      description: "기존 스크립트 태그는 즉시 동작을 멈춘다. 이미 등록된 이슈와 인덱스는 그대로 이 연동에 남는다.",
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok("새 key 를 담은 연동"), 403: commonErrors[403], 404: commonErrors[404] },
    },
  },
  "/api/mcp": {
    get: { tags: ["MCP"], summary: "MCP 서버 상태", responses: { 200: ok("상태", { type: "object", properties: { ok: { type: "boolean" }, service: { type: "string" }, transport: { type: "string" }, version: { type: "string" } } }) } },
    post: {
      tags: ["MCP"], summary: "MCP JSON-RPC 2.0 디스패처 (Bearer)", security: bearer,
      description: "메소드: initialize, ping, tools/list, tools/call, resources/list, resources/templates/list, resources/read, prompts/list, prompts/get.",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["jsonrpc", "method"], properties: { jsonrpc: { type: "string", example: "2.0" }, id: { oneOf: [{ type: "string" }, { type: "integer" }], nullable: true }, method: { type: "string" }, params: { type: "object" } } } } } },
      responses: { 200: { description: "JSON-RPC 2.0 응답", content: { "application/json": { schema: { type: "object", properties: { jsonrpc: { type: "string" }, id: {}, result: { type: "object" }, error: { type: "object" } } } } } }, 401: commonErrors[401] },
    },
  },
};

const swaggerDocument = {
  openapi: "3.0.0",
  info: {
    title: "Issue Tracker API",
    version: "1.0.0",
    description:
      [
        "이슈 트래커 백엔드 API 명세. JWT Bearer(`Authorization: Bearer <jwt>`) 또는 개인 API 토큰(`Authorization: Bearer itk_<tokenId>_<secret>`)으로 인증합니다.",
        "",
        "## 공통 헤더",
        "- `X-Org-Id: <orgId>` — 멀티테넌트 조직 스코프. 모든 `/api/manage/*` 요청은 이 헤더로 활성 조직을 지정한다(미지정 시 멤버십/lastActiveOrgId로 폴백, 단일테넌트면 생략 가능). 팀·프로젝트 생성도 이 조직에 귀속",
        "- `Idempotency-Key: <uuid>` — POST /issues, /comments, /releases 멱등 처리 (24h 캐시). 응답 헤더 `Idempotent-Replay: true`로 재호출 식별",
        "- `X-RateLimit-Limit` / `X-RateLimit-Remaining` — 분당 한도(사람 600, 에이전트 300). 초과 시 429 + `Retry-After: 60`",
        "- 웹훅 발송 헤더: `X-Signature: sha256=<hmac>`, `X-Webhook-Id`, `X-Event-Type`",
        "",
        "## 공통 쿼리 파라미터",
        "- `?fields=id,status,assignee.name` — dot-path 응답 projection (Phase 6-2)",
        "- `?q=status:open AND assignee:me priority:high updated:>7d blocked:false deferred:false` — 검색 DSL (Phase 6-3, /issues/search)",
        "- `?cursor=<base64>` — 페이지 커서 (Phase 6-4, /issues/search). 사용 시 page 무시",
        "",
        "## 토큰 스코프",
        "API 토큰의 `scopes`: `issues:read`, `issues:write`, `issues:delete`, `comments:write`, `webhooks:admin`, `triggers:admin`, `triggers:me`, `agents:admin`, `config:admin`.",
        "스코프는 **중앙 정책표(`src/config/scopePolicy.js`)**로 모든 API 토큰 요청에 강제된다 — 라우트마다 선택적으로 붙이는 방식이 아니다.",
        "- 읽기(GET/HEAD)는 대체로 `issues:read`, 쓰기는 `issues:write`. 댓글 경로만 `comments:write` 로도 통과한다(이슈 본문 수정은 불가).",
        "- 설정·웹훅·트리거·에이전트 관리 경로는 각각 `config:admin`·`webhooks:admin`·`triggers:admin`·`agents:admin`.",
        "- 개인 트리거(`/api/manage/triggers/me`)는 `triggers:me`. 조직 트리거 스코프와 나눠 둔 이유는 개인 트리거가 소유자의 컴퓨터에서 프롬프트를 실행시키기 때문이다.",
        "- `agents:jobs:update` 는 서버가 작업 하나에 발급하는 토큰만 갖는다. 정확히 `PATCH /api/manage/triggers/me/jobs/{id}` 하나에만 쓰이며 사용자가 요청할 수 없다.",
        "- 토큰 발급·비밀번호 변경·초대·OAuth 승인 경로는 **어떤 스코프로도 API 토큰 접근 불가**(403 SCOPE_NOT_ALLOWED).",
        "- 정책표에 없는 경로는 기본 거부(403 SCOPE_UNCLASSIFIED). 스코프 부족은 403 INSUFFICIENT_SCOPE.",
        "- 기존 토큰 호환 확인이 필요하면 `SCOPE_ENFORCE=warn` 으로 1회 배포해 거부 대상만 로그로 수집한 뒤 기본값(`deny`)으로 되돌린다.",
        "",
        "## 하루 할당량과 일정 미루기 (IST-65)",
        "담당자의 하루 작업시간 합이 조직 할당량(`dailyQuotaHours`, 기본 8h)을 넘으면 후순위 이슈를 뒤로 미룬다.",
        "- 하루 용량 = 할당량 × 그날 근무 비율. 근무 요일(`workWeekdays`), 조직 공휴일(`holidays`), 날짜별 예외(`workDayOverrides`: `off` 전일·`half` 반일·`quarter` 반반일(2h) 휴무, `work` 특근)로 정한다.",
        "- 하루짜리 이슈를 먼저 채우고, 여러 날 이슈는 남은 시간을 앞날부터 채운다(`workMinutes` 기준, 날짜별 시간은 저장하지 않는다).",
        "- 미루는 순서: 우선순위가 낮은 것부터, 같으면 먼저 할당된 것부터. 진행 중·리뷰 중은 미루지 않고 `blocked` 는 미룬다. 밀 수 있는 것이 없으면 바꾼 이슈 자신을 다음 근무일로.",
        "- 미루는 방법: 그날 여유가 있으면 시작일은 두고 종료일만 늘리고, 없으면 시작·종료일을 함께 옮긴다. 작업시간 총량은 그대로. 밀린 날도 넘치면 연쇄로 미룬다.",
        "- 밀린 이슈에는 `scheduleDelay`(`days`·`totalDays`·원인 이슈 `causeCode`)와 이력이 남는다. 다른 경로로 날짜를 바꾸면 지워진다.",
        "",
        "**호출 방법**",
        "- 미리보기·적용: `POST /api/manage/workload/plan` → (사용자 확인) → 이슈 저장 → `POST /api/manage/workload/apply`(원인 이슈 `cause` 포함). 웹 화면이 쓰는 경로.",
        "- API 토큰 요청(REST·MCP·트리거)의 이슈 생성·수정은 넘칠 경우 **저장하지 않고** `409 WORKLOAD_CONFIRM_REQUIRED` + `data.workload`(계획)를 돌려준다. 같은 요청에 `workloadConfirm: \"apply\"`(계획대로 미루고 저장) 또는 `\"keep\"`(초과한 채 저장)을 붙여 다시 보낸다. 브라우저 세션은 화면 확인창으로 대신하므로 해당 없음.",
        "- 설정: 개인 `PATCH /api/auth/me`(`workWeekdays`·`workDayOverrides`), 멤버 대리 지정 `PATCH /api/orgs/{orgId}/members/{userId}/work-schedule`(마스터·리더·조직 관리자), 조직 `PATCH /api/orgs/{orgId}`(`holidays`·`holidayCountry`·`dailyQuotaHours`), 공휴일 가져오기 `POST /api/orgs/{orgId}/holidays/import`(Nager.Date).",
        "",
        "📥 [swagger.json 다운로드](/api/docs.json)",
      ].join("\n"),
  },
  servers: [
    { url: "http://localhost:3000", description: "Local" },
    { url: "https://your-api-gateway-url.example.com", description: "Prod" },
  ],
  tags: [
    { name: "System" },
    { name: "Auth" },
    { name: "API Tokens" },
    { name: "Users" },
    { name: "Lookup" },
    { name: "Public", description: "익명(비로그인) 읽기 전용 — project.isPublicReadable 인 프로젝트만 노출" },
    { name: "Orgs", description: "멀티테넌트 조직 관리 (생성·보관·하드 삭제, platform_admin)" },
    { name: "Teams" },
    { name: "Projects" },
    { name: "Issues" },
    { name: "Comments" },
    { name: "Attachments" },
    { name: "Releases" },
    { name: "Config" },
    { name: "CRM", description: "고객지원 티켓 모드 — 회사(Account)/담당자(Contact) + KPI 집계" },
    { name: "Notifications" },
    { name: "Agents", description: "에이전트 사용자 (Phase 2-1)" },
    { name: "Activity Log", description: "변경 이벤트 타임라인 (Phase 2-2)" },
    { name: "Webhooks", description: "프로젝트 스코프 웹훅 + HMAC 서명 (Phase 3-1)" },
    { name: "Suggestions", description: "에이전트 제안 → 사람 승인 워크플로 (Phase 4-2)" },
    { name: "Widget", description: "사이트 위젯 — 고객사 페이지에 심는 플로팅 이슈 접수 위젯" },
    { name: "Issue Links", description: "Blocker/Duplicate 등 양방향 링크 (Phase 5-1)" },
    { name: "Domain", description: "Triage / Defer / 도메인 확장 (Phase 5-3, 5-5)" },
    { name: "Admin", description: "마스터 전용 운영 엔드포인트 (Phase 7-3)" },
    { name: "Docs", description: "문서 — 조직·프로젝트 단위, 트리·버전·댓글·반응 (경로는 /api/documents 유지)" },
    { name: "Agent", description: "에이전트 가이드/프롬프트/컨텍스트 (Phase 10-4)" },
    { name: "OAuth", description: "OAuth 2.0 Device Flow + Discovery (Phase 10-1, 10-2)" },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT | itk_",
      },
    },
    schemas: commonSchemas,
  },
  paths,
};

function docsAuth(req, res, next) {
  const cookieHeader = req.headers.cookie || "";
  const cookieToken = (cookieHeader.match(/(?:^|;\s*)docs_token=([^;]+)/) || [])[1];
  const queryToken = req.query.token;
  const token = queryToken || cookieToken;
  if (!token) {
    return res.status(401).type("html").send("<h2>Unauthorized</h2><p>로그인 후 접근하세요.</p>");
  }
  try {
    jwt.verify(token, process.env.JWT_SECRET);
    if (queryToken && queryToken !== cookieToken) {
      res.setHeader("Set-Cookie", `docs_token=${queryToken}; Path=/api/docs; HttpOnly; SameSite=Lax; Max-Age=3600`);
    }
    return next();
  } catch {
    return res.status(401).type("html").send("<h2>Unauthorized</h2><p>유효하지 않은 토큰입니다.</p>");
  }
}

function registerSwagger(app) {
  // CloudFront routes only /api/* to the API origin, so docs are exposed at /api/docs.
  // /api/docs.json is public (no auth required), /api/docs UI requires JWT (cookie or ?token=).
  app.get("/api/docs.json", (req, res) => {
    return res.status(200).json(swaggerDocument);
  });
  app.use("/api/docs", docsAuth, swaggerUi.serve, swaggerUi.setup(swaggerDocument));
}

module.exports = registerSwagger;
