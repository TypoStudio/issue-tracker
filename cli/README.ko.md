# @simple-tracker/agent

AI 클라이언트를 Issue Tracker 호스트에 한 명령으로 연결하는 온보딩 CLI입니다.

> English: [README.md](./README.md)

## 사용

```bash
npx -y @simple-tracker/agent connect https://issuetracker.example.com
```

옵션:

- `--client claude-code | claude-desktop | claude-cowork | cli-generic`
  (기본값: `claude-code`)
- `--scope "issues:read issues:write comments:write"`
  (동일한 값이 기본값)
- `--write-mcp <path>` — MCP 설정 파일에 `issue-tracker` 항목을 바로 병합합니다.
- `--print-token` — 토큰을 화면에 출력합니다. 기본은 출력하지 않습니다.
- `--allow-insecure` — loopback host(`127.0.0.1`·`localhost`)에 한해 `http://` 연결을 허용합니다.
- `--allow-endpoint <origin>` — 매니페스트가 다른 origin의 endpoint를 가리킬 때만 필요합니다. 반복 지정 가능.

## 동작

1. `<host>/.well-known/issue-tracker-agent.json`을 읽습니다.
2. `POST /api/oauth/device/authorize`로 device code를 요청합니다.
3. 브라우저를 열어 사용자가 로그인한 뒤, 어떤 앱이 무엇을 요구하는지 확인하고 허용할 권한을
   골라 승인하거나 거부하게 합니다.
4. `POST /api/oauth/device/token`을 폴링해 토큰을 받습니다.
5. 토큰을 소유자만 읽을 수 있는 파일(`~/.config/issue-tracker-agent/credentials.json`, 0600)에
   저장하고 MCP 설정 JSON을 출력합니다.

발급된 토큰에는 사용자가 실제로 고른 권한만 담기므로 `--scope` 로 요청한 것보다 좁을 수 있고,
검증되지 않은 클라이언트는 30일 뒤 만료됩니다. 높은 권한 스코프(`issues:delete`·
`webhooks:admin`·`triggers:admin`·`agents:admin`·`config:admin`)는 배포가 해당 클라이언트에
시크릿을 등록하고 CLI 가 그것을 제시하지 않는 한 2번 단계에서 거부됩니다.

## 전송 정책

`https`만 허용합니다. `--allow-insecure`를 붙여도 loopback host에서만 `http`가 통과합니다.
매니페스트가 알려준 device·token·MCP endpoint는 접속한 host와 같은 origin이어야 하며,
다르면 `--allow-endpoint <origin>`으로 명시해야 합니다. 중간자가 Device Flow 응답과 발급 토큰을
관찰·변조하는 경로를 막기 위한 것입니다.

## 토큰 보관

토큰은 화면에 출력하지 않고 소유자 전용 파일에 저장합니다.

- 기본 저장 위치: `~/.config/issue-tracker-agent/credentials.json` (Windows는 `%APPDATA%`),
  권한 `0600`, host별로 한 항목.
- `--write-mcp <path>`를 주면 그 MCP 설정 파일에 `issue-tracker` 서버 항목까지 바로 병합합니다.
- 터미널에 꼭 찍어야 한다면 `--print-token`을 명시하세요. 그 값은 셸 기록·CI 로그에 남습니다.

매니페스트가 준 설치 명령에 토큰을 끼워 넣어 보여주지 않습니다 — 복사할 명령과 자격 증명이
같은 신뢰 경계에 놓이기 때문입니다.

## 토큰 회수

제품의 `/settings/agents`를 사용하거나 다음을 실행하세요.

```bash
curl -X DELETE https://.../api/auth/me/tokens/<tokenId> \
  -H "Authorization: Bearer $(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["https://..."]["token"])' ~/.config/issue-tracker-agent/credentials.json)"
```

`tokenId`는 연결이 끝날 때 화면에 표시됩니다.
