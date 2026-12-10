// Email template catalog — built-in defaults (ko/en) for every situational email.
//
// This file is the single source of "which emails exist". emailTemplateService
// merges DB overrides (org-scoped → global) on top of this catalog.
//
// Each template:
//   category   : 'member' | 'org' | 'issue'  (settings-screen group)
//   recipient  : recipient description (shown on the settings screen)
//   channel    : 'transactional' (always sent) | 'notification' (opt-in alert)
//   vars       : list of {{variables}} usable in the body (settings-screen help)
//   i18n       : { ko: { subject, html, text }, en: {...} }
//
// Variables available to every template: siteName, orgName.
// Substitution is a plain {{key}} string replace (no conditionals or loops).

"use strict";

// Supported languages — matches the frontend i18n set (ko/en).
const SUPPORTED_LANGS = ["ko", "en"];
const DEFAULT_LANG = "ko";

const TEMPLATES = {
  // ─── Members ──────────────────────────────────────────────────────────────
  "member.signup.applicant": {
    category: "member",
    channel: "transactional",
    recipient: "가입 당사자",
    vars: ["siteName", "orgName", "userName", "approved", "loginLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] 가입 신청이 접수되었습니다",
        html:
          "<p>{{userName}}님, <b>{{orgName}}</b> 가입 신청이 접수되었습니다.</p>"
          + "<p>관리자 승인 후 로그인하실 수 있습니다. 승인되면 다시 안내 메일을 보내드립니다.</p>"
          + "<p><a href=\"{{loginLink}}\">{{siteName}} 바로가기</a></p>",
        text:
          "{{userName}}님, {{orgName}} 가입 신청이 접수되었습니다.\n"
          + "관리자 승인 후 로그인하실 수 있습니다. 승인되면 다시 안내 메일을 보내드립니다.\n"
          + "{{loginLink}}",
      },
      en: {
        subject: "[{{siteName}}] Your sign-up request was received",
        html:
          "<p>Hi {{userName}}, your request to join <b>{{orgName}}</b> has been received.</p>"
          + "<p>You can sign in once an administrator approves your account. We'll email you again when that happens.</p>"
          + "<p><a href=\"{{loginLink}}\">Go to {{siteName}}</a></p>",
        text:
          "Hi {{userName}}, your request to join {{orgName}} has been received.\n"
          + "You can sign in once an administrator approves your account. We'll email you again when that happens.\n"
          + "{{loginLink}}",
      },
    },
  },

  "member.signup.masters": {
    category: "member",
    channel: "notification",
    recipient: "조직 마스터 전원",
    vars: ["siteName", "orgName", "applicantName", "applicantEmail", "manageLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{orgName}} 새 가입 신청: {{applicantName}}",
        html:
          "<p><b>{{orgName}}</b>에 새 가입 신청이 접수되었습니다.</p>"
          + "<ul><li>이름: {{applicantName}}</li><li>이메일: {{applicantEmail}}</li></ul>"
          + "<p>아래에서 승인/거절을 처리하세요.</p>"
          + "<p><a href=\"{{manageLink}}\">회원 관리 열기</a></p>",
        text:
          "{{orgName}}에 새 가입 신청이 접수되었습니다.\n"
          + "이름: {{applicantName}}\n이메일: {{applicantEmail}}\n"
          + "회원 관리: {{manageLink}}",
      },
      en: {
        subject: "[{{siteName}}] {{orgName}} new sign-up request: {{applicantName}}",
        html:
          "<p>A new sign-up request was submitted to <b>{{orgName}}</b>.</p>"
          + "<ul><li>Name: {{applicantName}}</li><li>Email: {{applicantEmail}}</li></ul>"
          + "<p>Review and approve or reject it below.</p>"
          + "<p><a href=\"{{manageLink}}\">Open member management</a></p>",
        text:
          "A new sign-up request was submitted to {{orgName}}.\n"
          + "Name: {{applicantName}}\nEmail: {{applicantEmail}}\n"
          + "Member management: {{manageLink}}",
      },
    },
  },

  "member.approved": {
    category: "member",
    channel: "transactional",
    recipient: "가입 당사자",
    vars: ["siteName", "orgName", "userName", "loginLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] 가입이 승인되었습니다",
        html:
          "<p>{{userName}}님, <b>{{orgName}}</b> 가입이 승인되었습니다. 이제 로그인하실 수 있습니다.</p>"
          + "<p><a href=\"{{loginLink}}\">로그인하기</a></p>",
        text:
          "{{userName}}님, {{orgName}} 가입이 승인되었습니다. 이제 로그인하실 수 있습니다.\n{{loginLink}}",
      },
      en: {
        subject: "[{{siteName}}] Your account has been approved",
        html:
          "<p>Hi {{userName}}, your access to <b>{{orgName}}</b> has been approved. You can sign in now.</p>"
          + "<p><a href=\"{{loginLink}}\">Sign in</a></p>",
        text:
          "Hi {{userName}}, your access to {{orgName}} has been approved. You can sign in now.\n{{loginLink}}",
      },
    },
  },

  "member.password_reset": {
    category: "member",
    channel: "transactional",
    recipient: "비밀번호 재설정을 요청한 본인",
    vars: ["siteName", "resetLink", "expireMins"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] 비밀번호 재설정 안내",
        html:
          "<p>아래 버튼/링크에서 비밀번호를 재설정하세요. <b>{{expireMins}}분</b> 내에만 유효합니다.</p>"
          + "<p><a href=\"{{resetLink}}\">비밀번호 재설정</a></p>"
          + "<p style=\"word-break:break-all;color:#666\">{{resetLink}}</p>"
          + "<p style=\"color:#999\">본인이 요청하지 않았다면 이 메일을 무시하세요.</p>",
        text:
          "아래 링크에서 비밀번호를 재설정하세요 ({{expireMins}}분 내 유효):\n{{resetLink}}\n\n"
          + "본인이 요청하지 않았다면 이 메일을 무시하세요.",
      },
      en: {
        subject: "[{{siteName}}] Reset your password",
        html:
          "<p>Use the button/link below to reset your password. It is valid for <b>{{expireMins}} minutes</b> only.</p>"
          + "<p><a href=\"{{resetLink}}\">Reset password</a></p>"
          + "<p style=\"word-break:break-all;color:#666\">{{resetLink}}</p>"
          + "<p style=\"color:#999\">If you didn't request this, you can ignore this email.</p>",
        text:
          "Use the link below to reset your password (valid for {{expireMins}} minutes):\n{{resetLink}}\n\n"
          + "If you didn't request this, you can ignore this email.",
      },
    },
  },

  // ─── Organization ─────────────────────────────────────────────────────────
  "org.invite": {
    category: "org",
    channel: "transactional",
    recipient: "초대받은 이메일",
    vars: ["siteName", "orgName", "inviterName", "inviteLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{orgName}} 조직 초대",
        html:
          "<p>{{inviterName}}님이 <b>{{orgName}}</b> 조직에 초대했습니다.</p>"
          + "<p>아래 버튼/링크에서 가입하면 자동으로 <b>{{orgName}}</b> 조직 가입 신청이 진행됩니다. (관리자 승인 후 이용 가능)</p>"
          + "<p><a href=\"{{inviteLink}}\">{{orgName}} 조직에 가입하기</a></p>"
          + "<p style=\"word-break:break-all;color:#666\">{{inviteLink}}</p>",
        text:
          "{{inviterName}}님이 {{orgName}} 조직에 초대했습니다.\n"
          + "아래 링크에서 가입하면 자동으로 {{orgName}} 조직 가입 신청이 진행됩니다 (관리자 승인 후 이용 가능):\n"
          + "{{inviteLink}}",
      },
      en: {
        subject: "[{{siteName}}] Invitation to join {{orgName}}",
        html:
          "<p>{{inviterName}} invited you to join <b>{{orgName}}</b>.</p>"
          + "<p>Sign up with the button/link below to automatically request to join <b>{{orgName}}</b> (available after an admin approves).</p>"
          + "<p><a href=\"{{inviteLink}}\">Join {{orgName}}</a></p>"
          + "<p style=\"word-break:break-all;color:#666\">{{inviteLink}}</p>",
        text:
          "{{inviterName}} invited you to join {{orgName}}.\n"
          + "Sign up with the link below to automatically request to join {{orgName}} (available after an admin approves):\n"
          + "{{inviteLink}}",
      },
    },
  },

  "org.join.masters": {
    category: "org",
    channel: "notification",
    recipient: "조직 마스터 전원",
    vars: ["siteName", "orgName", "applicantName", "applicantEmail", "manageLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{orgName}} 조직 참여 신청: {{applicantName}}",
        html:
          "<p><b>{{orgName}}</b> 조직에 참여 신청이 접수되었습니다.</p>"
          + "<ul><li>이름: {{applicantName}}</li><li>이메일: {{applicantEmail}}</li></ul>"
          + "<p><a href=\"{{manageLink}}\">회원 관리 열기</a></p>",
        text:
          "{{orgName}} 조직에 참여 신청이 접수되었습니다.\n"
          + "이름: {{applicantName}}\n이메일: {{applicantEmail}}\n{{manageLink}}",
      },
      en: {
        subject: "[{{siteName}}] {{orgName}} join request: {{applicantName}}",
        html:
          "<p>A request to join <b>{{orgName}}</b> was submitted.</p>"
          + "<ul><li>Name: {{applicantName}}</li><li>Email: {{applicantEmail}}</li></ul>"
          + "<p><a href=\"{{manageLink}}\">Open member management</a></p>",
        text:
          "A request to join {{orgName}} was submitted.\n"
          + "Name: {{applicantName}}\nEmail: {{applicantEmail}}\n{{manageLink}}",
      },
    },
  },

  // ─── Issues (opt-in notifications) ────────────────────────────────────────
  // Issue emails go out at the same moment as the in-app notification. Variables:
  // actorName (sender), issueCode, issueTitle, message (the composed notification
  // text) and issueLink. issueTitle is filled in at send time by re-reading the
  // issue (notificationService.maybeSendIssueEmail).
  "issue.assigned": {
    category: "issue",
    channel: "notification",
    recipient: "담당자로 지정된 사용자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "message", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}} 담당자로 지정되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<p>{{message}}</p>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">이슈 열기</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{message}}\n\n{{detail}}\n\n{{issueLink}}",
      },
      en: {
        subject: "[{{siteName}}] You were assigned to {{issueCode}}",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<p>{{message}}</p>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">Open issue</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{message}}\n\n{{detail}}\n\n{{issueLink}}",
      },
    },
  },

  "issue.mentioned": {
    category: "issue",
    channel: "notification",
    recipient: "멘션된 사용자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "message", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}}에서 멘션되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<p>{{message}}</p>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">이슈 열기</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{message}}\n\n{{detail}}\n\n{{issueLink}}",
      },
      en: {
        subject: "[{{siteName}}] You were mentioned in {{issueCode}}",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<p>{{message}}</p>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">Open issue</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{message}}\n\n{{detail}}\n\n{{issueLink}}",
      },
    },
  },

  "issue.commented": {
    category: "issue",
    channel: "notification",
    recipient: "이슈 담당자·관련자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "message", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}}에 새 댓글",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<p>{{message}}</p>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">이슈 열기</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{message}}\n\n{{detail}}\n\n{{issueLink}}",
      },
      en: {
        subject: "[{{siteName}}] New comment on {{issueCode}}",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<p>{{message}}</p>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">Open issue</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{message}}\n\n{{detail}}\n\n{{issueLink}}",
      },
    },
  },

  // Issue updated — covers every issue edit including status changes (title,
  // description, priority, due date, participants and so on). Replaces the old
  // issue.status_changed; message carries which fields changed and how.
  "issue.updated": {
    category: "issue",
    channel: "notification",
    recipient: "이슈 담당자·관련자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "message", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}} 이슈가 업데이트되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<p>{{message}}</p>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">이슈 열기</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{message}}\n\n{{detail}}\n\n{{issueLink}}",
      },
      en: {
        subject: "[{{siteName}}] {{issueCode}} was updated",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<p>{{message}}</p>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">Open issue</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{message}}\n\n{{detail}}\n\n{{issueLink}}",
      },
    },
  },

  // Document comments and mentions — the issue pair's shape, with the comment text riding in
  // detail/detailBlock and a link that opens the doc by its code.
  "doc.commented": {
    category: "doc",
    channel: "notification",
    recipient: "문서 작성자·참여자",
    vars: ["siteName", "orgName", "actorName", "docCode", "docTitle", "message", "detail", "detailBlock", "docLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{docCode}} 문서에 새 댓글",
        html:
          "<p><b>{{docCode}}</b> {{docTitle}}</p>"
          + "<p>{{message}}</p>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{docLink}}\">문서 열기</a></p>",
        text: "{{docCode}} {{docTitle}}\n{{message}}\n\n{{detail}}\n\n{{docLink}}",
      },
      en: {
        subject: "[{{siteName}}] New comment on {{docCode}}",
        html:
          "<p><b>{{docCode}}</b> {{docTitle}}</p>"
          + "<p>{{message}}</p>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{docLink}}\">Open document</a></p>",
        text: "{{docCode}} {{docTitle}}\n{{message}}\n\n{{detail}}\n\n{{docLink}}",
      },
    },
  },

  "doc.mentioned": {
    category: "doc",
    channel: "notification",
    recipient: "멘션된 사용자",
    vars: ["siteName", "orgName", "actorName", "docCode", "docTitle", "message", "detail", "detailBlock", "docLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{docCode}} 문서에서 멘션되었습니다",
        html:
          "<p><b>{{docCode}}</b> {{docTitle}}</p>"
          + "<p>{{message}}</p>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{docLink}}\">문서 열기</a></p>",
        text: "{{docCode}} {{docTitle}}\n{{message}}\n\n{{detail}}\n\n{{docLink}}",
      },
      en: {
        subject: "[{{siteName}}] You were mentioned in {{docCode}}",
        html:
          "<p><b>{{docCode}}</b> {{docTitle}}</p>"
          + "<p>{{message}}</p>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{docLink}}\">Open document</a></p>",
        text: "{{docCode}} {{docTitle}}\n{{message}}\n\n{{detail}}\n\n{{docLink}}",
      },
    },
  },

  // Trigger-only events. The personal notifications never fire on these — they exist so a
  // trigger's mail body is set in 메일 설정 like every other mail, instead of in the adapter.
  "issue.created": {
    category: "trigger",
    channel: "trigger",
    recipient: "트리거에 설정된 수신자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "projectName", "occurredAt", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}} 이슈가 생성되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>프로젝트: {{projectName}}</li><li>작업자: {{actorName}}</li><li>시각: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">이슈 열기</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
      en: {
        subject: "[{{siteName}}] {{issueCode}} was created",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>Project: {{projectName}}</li><li>Actor: {{actorName}}</li><li>Time: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">Open issue</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
    },
  },

  "issue.deleted": {
    category: "trigger",
    channel: "trigger",
    recipient: "트리거에 설정된 수신자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "projectName", "occurredAt", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}} 이슈가 삭제되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>프로젝트: {{projectName}}</li><li>작업자: {{actorName}}</li><li>시각: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}",
      },
      en: {
        subject: "[{{siteName}}] {{issueCode}} was deleted",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>Project: {{projectName}}</li><li>Actor: {{actorName}}</li><li>Time: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}",
      },
    },
  },

  "issue.linked": {
    category: "trigger",
    channel: "trigger",
    recipient: "트리거에 설정된 수신자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "projectName", "occurredAt", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}} 이슈가 연결되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>프로젝트: {{projectName}}</li><li>작업자: {{actorName}}</li><li>시각: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">이슈 열기</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
      en: {
        subject: "[{{siteName}}] {{issueCode}} was linked",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>Project: {{projectName}}</li><li>Actor: {{actorName}}</li><li>Time: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">Open issue</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
    },
  },

  "issue.unlinked": {
    category: "trigger",
    channel: "trigger",
    recipient: "트리거에 설정된 수신자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "projectName", "occurredAt", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}} 이슈 연결이 해제되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>프로젝트: {{projectName}}</li><li>작업자: {{actorName}}</li><li>시각: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">이슈 열기</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
      en: {
        subject: "[{{siteName}}] {{issueCode}} was unlinked",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>Project: {{projectName}}</li><li>Actor: {{actorName}}</li><li>Time: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">Open issue</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
    },
  },

  "issue.unblocked": {
    category: "trigger",
    channel: "trigger",
    recipient: "트리거에 설정된 수신자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "projectName", "occurredAt", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}} 이슈의 블로커가 해제되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>프로젝트: {{projectName}}</li><li>작업자: {{actorName}}</li><li>시각: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">이슈 열기</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
      en: {
        subject: "[{{siteName}}] {{issueCode}} was unblocked",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>Project: {{projectName}}</li><li>Actor: {{actorName}}</li><li>Time: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">Open issue</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
    },
  },

  "release.created": {
    category: "trigger",
    channel: "trigger",
    recipient: "트리거에 설정된 수신자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "projectName", "occurredAt", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}} 배포가 생성되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>프로젝트: {{projectName}}</li><li>작업자: {{actorName}}</li><li>시각: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}",
      },
      en: {
        subject: "[{{siteName}}] Release {{issueCode}} was created",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>Project: {{projectName}}</li><li>Actor: {{actorName}}</li><li>Time: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}",
      },
    },
  },

  "release.completed": {
    category: "trigger",
    channel: "trigger",
    recipient: "트리거에 설정된 수신자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "projectName", "occurredAt", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}} 배포가 완료되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>프로젝트: {{projectName}}</li><li>작업자: {{actorName}}</li><li>시각: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}",
      },
      en: {
        subject: "[{{siteName}}] Release {{issueCode}} was completed",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>Project: {{projectName}}</li><li>Actor: {{actorName}}</li><li>Time: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}",
      },
    },
  },

  "release.deleted": {
    category: "trigger",
    channel: "trigger",
    recipient: "트리거에 설정된 수신자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "projectName", "occurredAt", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}} 배포가 삭제되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>프로젝트: {{projectName}}</li><li>작업자: {{actorName}}</li><li>시각: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}",
      },
      en: {
        subject: "[{{siteName}}] Release {{issueCode}} was deleted",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>Project: {{projectName}}</li><li>Actor: {{actorName}}</li><li>Time: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}",
      },
    },
  },

  "attachment.added": {
    category: "trigger",
    channel: "trigger",
    recipient: "트리거에 설정된 수신자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "projectName", "occurredAt", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}} 이슈에 첨부가 추가되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>프로젝트: {{projectName}}</li><li>작업자: {{actorName}}</li><li>시각: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">이슈 열기</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
      en: {
        subject: "[{{siteName}}] A file was attached to {{issueCode}}",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>Project: {{projectName}}</li><li>Actor: {{actorName}}</li><li>Time: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">Open issue</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
    },
  },

  "attachment.removed": {
    category: "trigger",
    channel: "trigger",
    recipient: "트리거에 설정된 수신자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "projectName", "occurredAt", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}} 이슈의 첨부가 삭제되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>프로젝트: {{projectName}}</li><li>작업자: {{actorName}}</li><li>시각: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">이슈 열기</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
      en: {
        subject: "[{{siteName}}] A file was removed from {{issueCode}}",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>Project: {{projectName}}</li><li>Actor: {{actorName}}</li><li>Time: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">Open issue</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
    },
  },

  "agent.risk_detected": {
    category: "trigger",
    channel: "trigger",
    recipient: "트리거에 설정된 수신자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "projectName", "occurredAt", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}} 위험이 감지되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>프로젝트: {{projectName}}</li><li>작업자: {{actorName}}</li><li>시각: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">이슈 열기</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
      en: {
        subject: "[{{siteName}}] Risk detected on {{issueCode}}",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>Project: {{projectName}}</li><li>Actor: {{actorName}}</li><li>Time: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">Open issue</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
    },
  },

  "agent.report_ready": {
    category: "trigger",
    channel: "trigger",
    recipient: "트리거에 설정된 수신자",
    vars: ["siteName", "orgName", "actorName", "issueCode", "issueTitle", "projectName", "occurredAt", "detail", "detailBlock", "issueLink"],
    i18n: {
      ko: {
        subject: "[{{siteName}}] {{issueCode}} 리포트가 준비되었습니다",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>프로젝트: {{projectName}}</li><li>작업자: {{actorName}}</li><li>시각: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">이슈 열기</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
      en: {
        subject: "[{{siteName}}] Report ready for {{issueCode}}",
        html:
          "<p><b>{{issueCode}}</b> {{issueTitle}}</p>"
          + "<ul><li>Project: {{projectName}}</li><li>Actor: {{actorName}}</li><li>Time: {{occurredAt}}</li></ul>"
          + "{{detailBlock}}"
          + "<p><a href=\"{{issueLink}}\">Open issue</a></p>",
        text: "{{issueCode}} {{issueTitle}}\n{{projectName}} · {{actorName}} · {{occurredAt}}\n\n{{detail}}\n{{issueLink}}",
      },
    },
  },
};

// Category display order and labels (settings-screen group headers).
const CATEGORIES = [
  { key: "member", labelKo: "회원 관련", labelEn: "Members" },
  { key: "org", labelKo: "조직 관련", labelEn: "Organization" },
  { key: "issue", labelKo: "이슈 관련", labelEn: "Issues" },
  { key: "doc", labelKo: "문서 관련", labelEn: "Documents" },
  { key: "trigger", labelKo: "트리거 이벤트", labelEn: "Trigger events" },
];

module.exports = { TEMPLATES, CATEGORIES, SUPPORTED_LANGS, DEFAULT_LANG };
