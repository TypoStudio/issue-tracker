// Default text of the service policies, as markdown. ensureSystemOrg seeds these as editable
// documents in the system org's public policy project; /api/public/policy serves them directly when
// no such document exists. Written for every deployment (hosted, self-hosted, Standalone), so the
// text names "the operator" rather than a company.

const POLICY_DEFAULTS = {
  privacy: {
    ko: {
      title: "개인정보처리방침",
      markdown: `시행일: 2026-11-29

이 개인정보처리방침은 이 이슈 트래커 서비스(웹·API·Simple Issue Tracker 앱·단독버전 포함, 이하 “서비스”)를 운영하는 자(이하 “운영자”)가 이용자의 개인정보를 어떻게 처리하는지 설명합니다. 서비스는 각 배포 서버마다 독립적으로 운영되며, 이 방침은 지금 접속한 서버에 적용됩니다. 운영자는 「개인정보 보호법」 등 관계 법령을 준수합니다.

## 1. 처리하는 개인정보 항목

운영자는 서비스 제공에 필요한 최소한의 개인정보만 처리합니다.

- 계정 정보: 이름, 이메일 주소, 비밀번호(복원할 수 없는 해시로만 저장), 소속 조직·팀, 역할
- 소셜 로그인 정보(사용 시): Google·Slack 등 연동 서비스가 제공하는 계정 식별자, 이름, 이메일, 프로필 이미지
- 서비스 이용 중 이용자가 입력한 정보: 이슈·댓글·문서·첨부파일·배포 정보 등 업무 데이터와 그 안에 포함된 정보
- 고객지원(CRM) 담당자 정보(조직이 해당 기능을 쓸 때): 고객사 담당자의 이름·전화번호·이메일
- 설정 정보: 표시 언어, 테마, 알림 설정, 연동 채널(Google Chat·Slack 등) 정보
- 자동으로 생성·수집되는 정보: 접속 IP 주소, 브라우저·기기 정보(User-Agent), 접속·활동 기록(활동로그·감사로그), API 토큰 사용 기록, 요청 횟수 집계

## 2. 개인정보의 처리 목적

- 회원 가입·로그인·본인 확인, 비밀번호 재설정 등 계정 관리
- 이슈관리·타임라인·배포관리·문서관리 등 협업 기능 제공
- 담당 지정·멘션·댓글 등에 따른 알림 발송(앱 내 알림, 이메일, 연동 채널)
- 보안 사고 예방, 부정 이용 방지, 접근 기록 보관, 서비스 안정성 확보
- 문의 응대 및 고지 사항 전달

운영자는 위 목적 외의 용도로 개인정보를 이용하지 않으며, 광고·마케팅 목적의 추적이나 프로파일링을 하지 않습니다.

## 3. 보유 및 이용 기간

- 계정 정보: 회원 탈퇴 또는 조직에서의 계정 삭제 시까지. 탈퇴한 계정은 로그인이 차단되며, 조직의 업무 기록(이슈·댓글·활동로그)에 남은 이름은 기록의 연속성을 위해 조직이 보관하는 동안 함께 보관될 수 있습니다.
- 업무 데이터: 해당 데이터를 소유한 조직이 삭제하거나 조직이 해지될 때까지
- 접속·감사 기록: 보안 및 분쟁 대응을 위해 운영자 또는 조직이 정한 기간 동안
- 요청 횟수 집계·일회용 인증 정보(비밀번호 재설정 링크, 기기 연결 요청 등): 용도를 다하면 자동 만료·삭제
- 관계 법령에서 보존을 요구하는 경우 그 법령이 정한 기간

## 4. 개인정보의 파기

보유 기간이 지나거나 처리 목적이 달성된 개인정보는 지체 없이 파기합니다. 전자적 파일은 복구할 수 없는 방법으로 삭제하고, 출력물은 분쇄하거나 소각합니다. 다른 법령에 따라 보존해야 하는 경우에는 다른 정보와 분리해 보관합니다.

## 5. 개인정보의 제3자 제공

운영자는 이용자의 개인정보를 제3자에게 제공하지 않습니다. 다만 이용자가 사전에 동의한 경우, 또는 법령에 근거가 있거나 수사기관이 법령에 정해진 절차에 따라 요청한 경우에는 예외로 합니다.

서비스 안에서 이용자가 작성한 정보는 같은 조직의 구성원, 그리고 조직이 공개로 설정한 프로젝트의 경우 그 공개 범위의 사람이 볼 수 있습니다.

## 6. 개인정보 처리의 위탁 및 외부 서비스

운영자는 서비스 제공을 위해 아래와 같은 외부 서비스를 사용할 수 있습니다. 실제 사용 여부와 업체는 서버의 설정에 따라 다르며, 운영자가 켠 기능에 한해 해당 업무에 필요한 정보만 전달됩니다.

- 클라우드 인프라(서버·데이터베이스·파일 저장소 호스팅): 예) Amazon Web Services
- 이메일 발송: 알림·비밀번호 재설정 메일 발송
- 소셜 로그인: Google, Slack
- 알림 연동: Google Chat, Slack 등 조직이 연결한 메신저
- AI 기능(조직이 사용하는 경우): 요청 처리에 필요한 이슈·문서 내용을 AI 모델 제공자에게 전송

위 서비스 가운데 서버가 국외에 있는 경우 개인정보가 국외로 이전될 수 있습니다. 이 경우 운영자는 관계 법령에 따른 고지·보호조치를 이행합니다. 직접 설치(단독설치·단독버전)한 서버는 설치한 조직의 환경 안에서만 처리됩니다.

## 7. 이용자의 권리와 행사 방법

이용자는 언제든지 자신의 개인정보에 대해 열람·정정·삭제·처리정지를 요구할 수 있습니다.

- 이름·언어·알림 등은 사용자 설정 화면에서 직접 확인하고 수정할 수 있습니다.
- 그 밖의 요청은 소속 조직의 관리자 또는 아래 개인정보 보호책임자에게 하시면 지체 없이 조치합니다.
- 법정대리인이나 위임을 받은 자를 통해서도 권리를 행사할 수 있습니다.

## 8. 개인정보의 안전성 확보 조치

- 전송 구간 암호화(HTTPS)와 비밀번호·API 토큰의 해시 저장
- 역할·조직 단위의 접근 권한 관리와 접속 기록 보관
- 고객지원 담당자 정보는 목록에서 서버가 마스킹하며, 원문 열람과 개인정보가 담긴 파일 내려받기는 사유를 남기고 감사로그에 기록
- Simple Issue Tracker 앱은 이 컴퓨터에 저장하는 정보를 운영체제 보호 저장소(키체인 등)의 키로 암호화

## 9. 자동 수집 장치(쿠키 등)

서비스는 로그인 상태 유지와 언어·테마 같은 화면 설정을 위해 브라우저 저장소(localStorage 등)를 사용합니다. 광고나 행동 추적을 위한 쿠키·분석 도구는 사용하지 않습니다. 브라우저 설정에서 저장소를 지울 수 있으며, 이 경우 다시 로그인해야 할 수 있습니다.

## 10. 개인정보 보호책임자

개인정보 처리에 관한 문의·불만·피해 구제는 이 서버의 운영자가 지정한 개인정보 보호책임자에게 하실 수 있습니다. 연락처를 모르는 경우 소속 조직의 관리자를 통해 문의하십시오.

## 11. 권익 침해 구제 방법

개인정보 침해에 대한 상담이나 신고가 필요하면 아래 기관에 문의할 수 있습니다.

- 개인정보침해 신고센터: (국번없이) 118, privacy.kisa.or.kr
- 개인정보 분쟁조정위원회: 1833-6972, www.kopico.go.kr
- 대검찰청: (국번없이) 1301, www.spo.go.kr
- 경찰청: (국번없이) 182, ecrm.police.go.kr

## 12. 방침의 변경

이 방침을 바꾸는 경우 시행 7일 전부터 서비스 화면을 통해 알립니다. 이용자의 권리에 중대한 변경이 있으면 30일 전에 알립니다.`,
    },
    en: {
      title: "Privacy Policy",
      markdown: `Effective date: 2026-11-29

This Privacy Policy explains how the party operating this issue tracker service (the web app, API, the Simple Issue Tracker app and Standalone, together the “Service”) — the “Operator” — handles your personal information. Each deployment of the Service is run independently, and this policy applies to the server you are using now. The Operator complies with applicable data protection laws, including the Personal Information Protection Act of Korea.

## 1. Information we process

We process only the personal information needed to provide the Service.

- Account information: name, email address, password (stored only as a one-way hash), organization, team, and role
- Social sign-in information (if used): account identifier, name, email and profile image provided by Google, Slack or a similar service
- Content you enter: issues, comments, documents, attachments, releases and any information they contain
- Customer support (CRM) contacts, if your organization uses that feature: contact names, phone numbers and email addresses
- Preferences: display language, theme, notification settings and connected channels (Google Chat, Slack, etc.)
- Automatically generated information: IP address, browser and device information (User-Agent), access and activity records (activity and audit logs), API token usage and request counts

## 2. Why we process it

- To create and manage accounts, sign you in, verify identity and reset passwords
- To provide collaboration features such as issues, timeline, releases and documents
- To send notifications for assignments, mentions and comments (in-app, email, connected channels)
- To keep the Service secure, prevent abuse, keep access records and maintain reliability
- To answer inquiries and send service notices

We do not use personal information for any other purpose, and we do not track or profile you for advertising or marketing.

## 3. How long we keep it

- Account information: until you leave or your account is removed from the organization. A withdrawn account can no longer sign in; your name may remain on the organization’s work records (issues, comments, activity logs) for as long as the organization keeps them, so the history stays readable.
- Content: until the organization that owns it deletes it or the organization is closed
- Access and audit records: for the period set by the Operator or the organization for security and dispute handling
- Request counters and one-time credentials (password reset links, device pairing requests, etc.): expire and are deleted automatically once used up
- Longer, where a law requires us to keep information for a specific period

## 4. Deletion

When the retention period ends or the purpose is fulfilled, we delete personal information without delay. Electronic files are deleted so they cannot be recovered, and printed records are shredded or incinerated. Information that a law requires us to keep is stored separately from other data.

## 5. Sharing with third parties

We do not share your personal information with third parties, except with your prior consent, where a law requires it, or when an investigative authority requests it through legal procedures.

What you write in the Service is visible to members of your organization and, for projects the organization makes public, to anyone within that public scope.

## 6. Service providers

The Operator may use the following kinds of external services to run the Service. Which ones are used depends on how this server is configured, and only the information needed for an enabled feature is passed on.

- Cloud infrastructure (hosting for servers, databases and file storage), e.g. Amazon Web Services
- Email delivery: notification and password reset emails
- Social sign-in: Google, Slack
- Notification channels: Google Chat, Slack and other messengers your organization connects
- AI features, if your organization uses them: the issue or document content needed for a request is sent to the AI model provider

Where any of these providers operate outside your country, personal information may be transferred abroad; the Operator provides the notices and safeguards the law requires. A self-hosted or Standalone server processes data only within the environment of the organization that installed it.

## 7. Your rights

You may ask at any time to access, correct, delete or stop the processing of your personal information.

- You can view and change your name, language and notification settings yourself in your user settings.
- For anything else, contact your organization’s administrator or the privacy officer below, and we will act without delay.
- You may also exercise these rights through a legal representative or an authorized agent.

## 8. Security measures

- Encryption in transit (HTTPS) and hashed storage of passwords and API tokens
- Role- and organization-based access control, and retention of access records
- Customer support contact details are masked by the server in lists; viewing them in full or downloading files containing personal information requires a stated reason and is recorded in the audit log
- The Simple Issue Tracker app encrypts what it stores on your computer with a key kept in the operating system’s protected storage (such as the Keychain)

## 9. Cookies and similar technologies

The Service uses browser storage (such as localStorage) to keep you signed in and to remember display preferences like language and theme. We do not use advertising or behavioral-tracking cookies or analytics tools. You can clear this storage in your browser settings; you may then need to sign in again.

## 10. Privacy officer

For questions, complaints or remedies regarding personal information, contact the privacy officer designated by the Operator of this server. If you do not know how to reach them, ask your organization’s administrator.

## 11. Remedies

If you need advice on or want to report a privacy violation, you may also contact the authority responsible for data protection in your country. In Korea:

- Personal Information Infringement Report Center: 118, privacy.kisa.or.kr
- Personal Information Dispute Mediation Committee: 1833-6972, www.kopico.go.kr

## 12. Changes to this policy

We will announce changes to this policy in the Service at least 7 days before they take effect, or 30 days before for changes that significantly affect your rights.`,
    },
  },
  terms: {
    ko: {
      title: "이용약관",
      markdown: `시행일: 2026-11-29

이 약관은 이 이슈 트래커 서비스(웹·API·Simple Issue Tracker 앱·단독버전 포함, 이하 “서비스”)를 운영하는 자(이하 “운영자”)와 서비스를 이용하는 자(이하 “이용자”) 사이의 권리·의무와 책임을 정합니다. 서비스는 각 배포 서버마다 독립적으로 운영되며, 이 약관은 지금 접속한 서버에 적용됩니다.

## 1. 목적

이 약관은 이용자가 서비스를 이용하는 조건과 절차, 운영자와 이용자의 권리·의무 및 책임 사항을 정하는 것을 목적으로 합니다.

## 2. 용어의 정의

- 서비스: 이슈관리·타임라인·배포관리·문서관리·알림·API·MCP·AI 에이전트 등 이 서버가 제공하는 모든 기능
- 운영자: 이 서버를 설치하거나 호스팅해 서비스를 제공하는 자
- 이용자: 이 약관에 따라 서비스에 접속해 이용하는 자(계정 없이 공개 프로젝트를 열람하는 자 포함)
- 조직: 서비스 안에서 이용자들이 함께 쓰는 작업 공간. 조직의 소유자·관리자는 구성원과 설정을 관리합니다.
- 콘텐츠: 이용자가 서비스에 올린 이슈·댓글·문서·첨부파일 등 모든 정보

## 3. 약관의 효력과 변경

- 이 약관은 서비스 화면에 게시해 효력이 생기며, 이용자가 회원 가입하거나 서비스를 이용하면 이 약관에 동의한 것으로 봅니다.
- 운영자는 관계 법령을 위반하지 않는 범위에서 약관을 바꿀 수 있습니다. 바꾸는 경우 시행 7일 전부터 서비스 화면을 통해 알리며, 이용자에게 불리하거나 중대한 변경은 30일 전에 알립니다.
- 이용자가 바뀐 약관에 동의하지 않으면 이용을 중단하고 탈퇴할 수 있습니다. 시행일 이후에도 계속 이용하면 바뀐 약관에 동의한 것으로 봅니다.

## 4. 계정

- 이용자는 정확한 정보로 가입해야 하며, 정보가 바뀌면 사용자 설정에서 고쳐야 합니다.
- 계정·비밀번호·API 토큰은 이용자가 직접 관리하며, 다른 사람에게 빌려주거나 양도할 수 없습니다. 유출이 의심되면 즉시 비밀번호를 바꾸고 토큰을 폐기한 뒤 조직 관리자에게 알려야 합니다.
- 가입 방식(초대·공개 가입·관리자 승인 등)은 서버와 조직의 설정에 따릅니다.

## 5. 조직과 관리자의 책임

- 조직의 소유자·관리자는 구성원의 초대·권한·보관(탈퇴) 처리와 조직 설정, 공개 프로젝트 지정, 외부 연동(메신저·AI 등) 사용 여부를 결정하고 그 결과에 책임을 집니다.
- 조직이 서비스에 고객사 담당자 등 제3자의 개인정보를 저장하는 경우, 그 수집·이용에 필요한 근거와 동의를 갖추는 것은 조직의 책임입니다.
- 프로젝트를 공개로 설정하면 그 내용은 로그인하지 않은 사람도 볼 수 있습니다. 공개하기 전에 민감한 정보가 없는지 확인하십시오.

## 6. 콘텐츠의 권리

- 이용자가 올린 콘텐츠의 권리는 이용자 또는 그 이용자가 속한 조직에 있습니다.
- 운영자는 서비스를 제공·유지·보호하는 데 필요한 범위(저장·백업·복제·전송·화면 표시·검색 색인 등)에서만 콘텐츠를 이용하며, 그 밖의 목적으로 이용하거나 공개하지 않습니다.
- 이용자는 콘텐츠를 올릴 정당한 권리가 있어야 하며, 콘텐츠가 다른 사람의 권리를 침해해 생긴 분쟁은 올린 이용자가 책임집니다.

## 7. 금지 행위

이용자는 다음 행위를 해서는 안 됩니다.

- 다른 사람의 계정·토큰을 무단으로 쓰거나 다른 사람을 사칭하는 행위
- 서비스나 서버에 권한 없이 접근하거나, 보안 장치를 우회·무력화하거나, 취약점을 악용하는 행위
- 비정상적인 대량 요청, 자동화 도구의 남용 등으로 서비스 운영을 방해하는 행위
- 악성 코드나 불법 콘텐츠를 올리거나 퍼뜨리는 행위
- 다른 사람의 개인정보를 동의 없이 수집·공개하거나 저작권 등 권리를 침해하는 행위
- 그 밖에 관계 법령이나 이 약관을 위반하는 행위

## 8. 서비스의 제공·변경·중단

- 운영자는 서비스를 안정적으로 제공하도록 노력합니다. 다만 점검·교체·장애·천재지변·외부 서비스(클라우드·메일·연동 서비스) 장애 등으로 서비스가 일시 중단될 수 있습니다.
- 운영자는 기능을 추가·변경·종료할 수 있으며, 이용자에게 중대한 영향이 있는 경우 미리 알립니다.
- 이용자가 직접 설치(단독설치·단독버전)한 서버는 설치한 자가 운영자이며, 그 서버의 백업·보안·업데이트는 설치한 자가 책임집니다.

## 9. 이용 제한

운영자 또는 조직 관리자는 이용자가 이 약관이나 관계 법령을 위반한 경우 경고·일시 정지·계정 보관 등의 방법으로 이용을 제한할 수 있습니다. 긴급한 경우가 아니면 사유를 먼저 알립니다.

## 10. 탈퇴와 데이터

- 이용자는 언제든지 조직 관리자에게 요청하거나 정해진 절차에 따라 탈퇴할 수 있습니다. 탈퇴한 계정은 로그인이 차단됩니다.
- 이용자가 조직에서 작성한 콘텐츠와 기록(이슈·댓글·활동로그)은 조직의 업무 기록으로서 조직이 삭제할 때까지 남을 수 있습니다.
- 조직이 삭제되면 그 조직의 데이터는 운영자가 정한 절차(백업 후 삭제 등)에 따라 처리됩니다. 필요한 데이터는 삭제 전에 내보내 두십시오.
- 개인정보 처리에 관한 사항은 개인정보처리방침을 따릅니다.

## 11. 면책과 책임의 제한

- 서비스는 운영자가 정한 범위에서 “있는 그대로” 제공되며, 운영자는 서비스가 특정 목적에 맞는다는 것이나 오류·중단이 전혀 없다는 것을 보증하지 않습니다.
- 운영자는 천재지변·외부 서비스 장애 등 불가항력, 이용자의 귀책 사유, 이용자 간 또는 이용자와 제3자 사이의 분쟁, 이용자가 올린 콘텐츠로 인한 손해에 대해서는 책임지지 않습니다.
- 운영자는 고의 또는 중대한 과실이 없는 한 서비스 이용으로 생긴 간접·특별·결과적 손해에 대해 책임지지 않습니다. 다만 관계 법령이 이와 달리 정하는 경우에는 그에 따릅니다.
- AI 기능의 결과는 참고용이며, 이용자는 그 내용을 확인한 뒤 사용해야 합니다.

## 12. 준거법과 관할

이 약관은 대한민국 법률에 따라 해석됩니다. 서비스 이용과 관련해 분쟁이 생기면 「민사소송법」에 따른 관할 법원에 소를 제기할 수 있습니다.

## 13. 부칙

이 약관은 2026년 11월 29일부터 시행합니다.`,
    },
    en: {
      title: "Terms of Service",
      markdown: `Effective date: 2026-11-29

These Terms of Service set out the rights, obligations and responsibilities between the party operating this issue tracker service (the web app, API, the Simple Issue Tracker app and Standalone, together the “Service”) — the “Operator” — and the people who use it (“Users”). Each deployment of the Service is run independently, and these terms apply to the server you are using now.

## 1. Purpose

These terms describe the conditions and procedures for using the Service, and the rights, obligations and responsibilities of the Operator and Users.

## 2. Definitions

- Service: every feature this server provides, including issues, timeline, releases, documents, notifications, the API, MCP and AI agents
- Operator: whoever installs or hosts this server and provides the Service
- User: anyone who accesses and uses the Service under these terms, including people viewing public projects without an account
- Organization: a shared workspace within the Service. An organization's owners and admins manage its members and settings.
- Content: any information Users put into the Service, such as issues, comments, documents and attachments

## 3. Effect and changes

- These terms take effect when posted in the Service. By signing up for or using the Service, you agree to them.
- The Operator may change these terms to the extent permitted by law. Changes are announced in the Service at least 7 days before they take effect, or 30 days before for changes that are unfavorable to Users or otherwise significant.
- If you do not agree to the changed terms, you may stop using the Service and close your account. Continuing to use the Service after the effective date means you accept the changed terms.

## 4. Accounts

- You must sign up with accurate information and keep it up to date in your user settings.
- You are responsible for your account, password and API tokens, and may not lend or transfer them to anyone else. If you suspect a leak, change your password, revoke your tokens and tell your organization's administrator right away.
- How you can join (invitation, open signup, admin approval, etc.) depends on how the server and organization are configured.

## 5. Organizations and administrators

- An organization's owners and admins decide on member invitations, roles and removal, organization settings, which projects are public, and whether external integrations (messengers, AI, etc.) are used, and they are responsible for those decisions.
- If an organization stores personal information about third parties, such as customer contacts, it is the organization's responsibility to have the legal basis and consent needed for that.
- Content in a public project can be seen by anyone, including people who are not signed in. Check for sensitive information before making a project public.

## 6. Your content

- Rights to Content stay with the User who posted it or with that User's organization.
- The Operator uses Content only as needed to provide, maintain and protect the Service — storing, backing up, copying, transmitting, displaying and indexing it for search — and does not use or disclose it for any other purpose.
- You must have the right to post your Content, and you are responsible for any dispute arising because it infringes someone else's rights.

## 7. Prohibited conduct

You must not:

- Use another person's account or token without permission, or impersonate someone else
- Access the Service or server without authorization, bypass or disable security measures, or exploit vulnerabilities
- Disrupt the Service with abnormal volumes of requests or abuse of automated tools
- Upload or distribute malicious code or unlawful content
- Collect or disclose other people's personal information without consent, or infringe copyright or other rights
- Otherwise violate applicable law or these terms

## 8. Providing, changing and suspending the Service

- The Operator strives to provide the Service reliably. The Service may, however, be temporarily unavailable because of maintenance, replacement, failures, natural disasters, or outages of external services (cloud, email or integrations).
- The Operator may add, change or discontinue features, and will give advance notice of changes that significantly affect Users.
- For a server you install yourself (self-hosted or Standalone), you are the Operator and are responsible for its backups, security and updates.

## 9. Restrictions

If a User violates these terms or applicable law, the Operator or the organization's administrators may restrict use by warning, temporarily suspending or archiving the account. Except in urgent cases, the reason is given first.

## 10. Leaving the Service and your data

- You may leave at any time by asking your organization's administrator or following the procedure provided. A withdrawn account can no longer sign in.
- Content and records you created in an organization (issues, comments, activity logs) are the organization's work records and may remain until the organization deletes them.
- When an organization is deleted, its data is handled according to the Operator's procedure (for example, backed up and then deleted). Export anything you need before deletion.
- The handling of personal information is governed by the Privacy Policy.

## 11. Disclaimers and limitation of liability

- The Service is provided “as is” within the scope set by the Operator. The Operator does not warrant that the Service is fit for any particular purpose or free of errors or interruptions.
- The Operator is not liable for force majeure such as natural disasters or external service outages, for causes attributable to Users, for disputes between Users or between Users and third parties, or for damage caused by Content Users post.
- Except in cases of intent or gross negligence, the Operator is not liable for indirect, special or consequential damages arising from use of the Service, unless applicable law provides otherwise.
- Output from AI features is for reference only; review it before relying on it.

## 12. Governing law and jurisdiction

These terms are governed by the laws of the Republic of Korea. Any dispute about the Service may be brought before the court with jurisdiction under the Civil Procedure Act of Korea.

## 13. Effective date

These terms take effect on November 29, 2026.`,
    },
  },
};

module.exports = { POLICY_DEFAULTS };
