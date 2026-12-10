# Themes & Icon Packs (Plugin)

이 폴더의 `.css` 파일은 **외부 플러그인 형태의 디자인 테마**다.
같은 흐름으로 **아이콘 팩**도 `/public/icons/<id>.json` 파일로 관리한다.
앱 부팅 시 `themeStore` 가 활성 테마의 `.css` 를 `<link id="active-theme">` 태그로 주입하고,
`iconStore` 가 활성 아이콘 팩 JSON 을 `loadIconPack(path)` 으로 로드한다.

사용자는 **프로필 → 설정 → 테마 (플러그인)** 에서 테마/모드/아이콘 팩을 선택한다.

## 우선순위

1. **사용자 프로필 (DB)** — 로그인 후 가장 우선. `users.themeId` / `users.themeMode` / `users.iconId`
2. **localStorage** — 같은 브라우저에서 마지막 선택. 게스트/로그인 전 단계
3. **manifest.json** — 앱 전체 디폴트 (`theme_default`, `theme_default_mode`, `icon_default`)
4. **하드 fallback** — 테마 `default` / 모드 `light` / 아이콘 미적용

`themeStore.setActiveTheme` / `setMode`, `iconStore.setActiveIcon` 호출 시:
- localStorage 즉시 업데이트 (`theme-id`, `theme-mode`, `icon-id`)
- 로그인 상태(JWT 보유)면 `PATCH /api/auth/me { themeId | themeMode | iconId }` 로 silent 동기화 (실패 무시)

---

## manifest.json — 카탈로그 정의

테마/아이콘 팩 카탈로그는 `public/manifest.json` 에서만 정의된다. 코드 변경 없이 manifest 만 갱신해도 즉시 반영된다.

```json
{
  "theme_default": "default",
  "theme_default_mode": "light",
  "themes": [
    { "id": "default",  "name": "Default (Cobalt)", "path": "/themes/default.css" },
    { "id": "midnight", "name": "Midnight (Teal)",  "path": "/themes/midnight.css" }
  ],

  "icon_default": "phosphor-regular",
  "icon_packs": [
    { "id": "phosphor-regular", "name": "Phosphor Regular", "path": "/icons/phosphor-regular.json" },
    { "id": "phosphor-duotone", "name": "Phosphor Duotone", "path": "/icons/phosphor-duotone.json" },
    { "id": "lucide",           "name": "Lucide",           "path": "/icons/lucide.json" }
  ]
}
```

- `path` 는 두 가지 형식 지원:
  1. **루트경로 절대 경로** — 예 `"/themes/default.css"` (앱이 같은 origin 에서 서빙되는 파일)
  2. **외부 URL** — `http://` / `https://` 로 시작 (예 `"https://cdn.example.com/themes/x.css"`)
- 외부 URL 사용 시 주의:
  - CSS: `<link>` 태그가 cross-origin CSS 를 별도 CORS 헤더 없이 로드 가능 (이미지/폰트 fetch 만 CORS 필요).
  - 아이콘 팩 JSON: `fetch()` 로 읽기 때문에 응답에 `Access-Control-Allow-Origin` 이 있어야 한다 (GitHub Raw, jsDelivr, Vercel, S3+CORS 등 정적 호스팅은 대부분 허용).
  - CSP 가 적용된 환경이라면 `style-src` / `connect-src` 에 해당 origin 을 추가.
  - 임의의 외부 CSS 는 `:root` 토큰뿐 아니라 모든 셀렉터를 재정의할 수 있다. 신뢰 가능한 origin 만 등록할 것.
- `id` 는 영숫자/`-`/`_` 64자 이하 (서버 검증 패턴).
- 항목을 추가/제거/순서변경 한 후 `dist/manifest.json` 만 덮어쓰고 CloudFront invalidate 하면 다음 새로고침부터 반영된다.

---

## 새 테마 만들기

1. **복사로 시작**: `default.css` 를 새 파일로 복사.
   ```sh
   cp public/themes/default.css public/themes/sunset.css
   ```
2. **토큰 값 수정**: `:root` 와 `[data-theme="dark"]` 두 블록의 토큰을 원하는 값으로 변경.
3. **manifest 등록**: `public/manifest.json` 의 `themes` 배열에 한 줄 추가.
   ```json
   { "id": "sunset", "name": "Sunset", "path": "/themes/sunset.css" }
   ```
4. **확인**: 프로필 → 설정 → 테마 (플러그인) 에서 새 테마를 선택해 시각 확인.

## 새 아이콘 팩 만들기

1. `public/icons/<id>.json` 을 만들고 `IconPack` 인터페이스(`src/plugins/iconPlugin.ts`) 형태로 작성.
   - 키: `priority`, `type`, `status`, `statusCategory`, `nav`, `notification`, `action`
   - 값: SVG inner HTML 문자열 (path/circle/rect 등)
2. manifest 의 `icon_packs` 배열에 한 줄 추가.
   ```json
   { "id": "tabler", "name": "Tabler", "path": "/icons/tabler.json" }
   ```
3. 프로필 → 설정 → 테마 (플러그인) 에서 선택.

---

## 필수 토큰 (테마 CSS)

`default.css` 와 동일한 토큰 셋을 정의해야 화면이 깨지지 않는다.

### Brand
`--primary-50` ~ `--primary-950` (11단계),
`--primary-rgb` (예: `51, 109, 252` — alpha 동적 계산용),
`--brand-gradient`,
`--on-primary` (주 색으로 채운 면 위의 글자·아이콘)

### Neutrals
`--neutral-0` ~ `--neutral-950` (13단계: `0/25/50/100/200/300/400/500/600/700/800/900/950`)

### Semantic (각 라이트/베이스/다크 3단)
`--success-light/base/dark`,
`--warning-light/base/dark`,
`--danger-light/base/dark`,
`--info-light/base/dark`,
`--purple-light/base/dark`

### Spacing
`--space-1/2/3/4/5/6/8/10/12/16`

### Radius
`--radius-sm/md/lg/xl/2xl/full`

### Shadow
`--shadow-xs/sm/md/xl`

### Motion
`--ease-default`, `--duration-fast`, `--duration-normal`

### Type
`--font-display`, `--font-body`, `--font-mono`,
`--text-xs/sm/base/md/lg/xl/2xl`

### Layout
`--sidebar-w`, `--header-h`

### Surfaces
`--bg-canvas`, `--bg-sidebar`

### Sidebar (다크 영역, 라이트 모드에서도 어두운 톤이 기본)
`--sidebar-text-primary`, `--sidebar-text-body`, `--sidebar-text-muted`,
`--sidebar-hover-bg`, `--sidebar-border`, `--sidebar-border-strong`,
`--sidebar-search-bg`, `--sidebar-search-bg-focus`

### Overlays
`--overlay-modal`, `--overlay-strong`, `--overlay-image`

### Focus / Progress
`--focus-ring`, `--progress-bar-track`, `--progress-bar-glow`, `--progress-bar-fill`

---

## 다크 모드 오버라이드

`[data-theme="dark"]` 블록에서 다음을 **반드시** 재정의:
- `--primary-50/100/200/500/600/700` — 다크 배경 가독성
- 모든 `--neutral-*` (인버트)
- 모든 `--*-light` (rgba 알파 형태로)
- 모든 `--*-dark` (텍스트 색)
- `--shadow-xs/sm/md/xl` (어두운 그림자)
- `--bg-canvas` (다크 캔버스 그라디언트)

`--bg-sidebar`, `--sidebar-*` 토큰은 라이트/다크 모두 동일하게 어두운 사이드바를 유지하는 게 디자인 가이드(`web/DESIGN.md` §1)다.

---

## 디자인 가이드

테마 작성 전에 `web/DESIGN.md` 를 참고. 9개 섹션(Color/Typography/Components/...)에
이 토큰들이 어디에 어떻게 쓰이는지 정리되어 있다.

가이드를 따르지 않은 hard-coded 값을 발견하면:
1. 어떤 의미인지 식별 (브랜드? 사이드바? 오버레이?)
2. 해당 토큰이 이미 있으면 토큰으로 치환
3. 없으면 이 README 의 "필수 토큰" 표에 새 항목을 추가하고 모든 번들 테마에 정의 후 사용
