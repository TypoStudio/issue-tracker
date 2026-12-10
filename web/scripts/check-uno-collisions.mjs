// Finds places where a UnoCSS utility name accidentally collides with one of this app's pre-UnoCSS class names.
// Background: bare class names the app used with its own meaning — `.btn-action.outline`, for one — collided
// with the identically named UnoCSS utility (outline-style:solid), and unintended styling showed up app-wide.
// Run it as the UnoCSS migration continues (or in CI) to confirm the same thing doesn't happen again.
//
// The four class-binding forms it inspects:
//   1. class="foo bar"                (static classes)
//   2. :class="{ foo: cond }"         (object form, with a colon)
//   3. :class="{ foo }"               (object shorthand)
//   4. :class="['foo', cond ? 'a' : 'b']"  (string literals in the array form)
//
// Usage: node scripts/check-uno-collisions.mjs [--exclude=file1.vue,file2.vue]

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(__dirname, "../src");

// UnoCSS (presetWind3) utility names that are valid on their own, with no suffix.
// Update this list as new utilities come into use.
const RISKY_WORDS = [
  "outline", "hidden", "block", "inline", "flex", "grid", "table", "contents",
  "static", "fixed", "absolute", "relative", "sticky",
  "visible", "invisible", "collapse", "isolate",
  "italic", "underline", "truncate", "uppercase", "lowercase", "capitalize", "antialiased",
  "resize", "container", "grow", "shrink", "ring", "shadow", "rounded", "border",
  "group", "peer",
];

// Files deliberately converted to UnoCSS utilities are excluded by default.
// Add each newly migrated file to this array to keep the list current.
const DEFAULT_MIGRATED = [
  "LoadingInline.vue", "PublicLockNotice.vue", "LangIcon.vue", "StatusCategoryFilter.vue",
  "AssigneeFilter.vue", "MentionDropdown.vue", "TypeDropdown.vue", "UserAvatar.vue",
  "ThemeSettings.vue", "AssigneeSelect.vue", "GlobalDialog.vue", "PwaInstallPrompt.vue",
  "ProjectPicker.vue", "MoveToParentModal.vue", "ProjectTabBar.vue",
  "ComboSelect.vue", "PurgeConfirmModal.vue", "FileAttachments.vue", "SubIssueSection.vue",
  "IssueLinkSection.vue", "OrgSwitcher.vue", "OrgSelectModal.vue", "OrgInfoEditModal.vue",
  "IssueInfoProps.vue", "AgentActions.vue", "SidebarSettingsPanel.vue", "EmailTemplateEditModal.vue",
  "DashboardView.vue", "UserManageView.vue", "ForcePasswordChangeModal.vue",
];

const cliExclude = (process.argv.find((a) => a.startsWith("--exclude=")) || "")
  .replace("--exclude=", "")
  .split(",")
  .filter(Boolean);
const EXCLUDED = new Set([...DEFAULT_MIGRATED, ...cliExclude]);

const riskySet = new Set(RISKY_WORDS);

// Recurses by hand rather than using fs.globSync (Node 22+) so it works on any Node version
// (this project's package.json engines still allows Node 20.19).
function findVueFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...findVueFiles(full));
    else if (entry.endsWith(".vue")) out.push(full);
  }
  return out;
}

function checkStaticClass(content) {
  const hits = [];
  // Matches only a genuinely static class="…" with no leading ':', avoiding false positives where the
  // 'class="' substring inside ':class="[…]"' would be caught (a JS variable name in an array binding, say).
  for (const m of content.matchAll(/(?<!:)class="([^"]*)"/g)) {
    const tokens = m[1].split(/\s+/).filter(Boolean);
    for (const tok of tokens) {
      if (riskySet.has(tok)) hits.push({ kind: "static class", token: tok });
    }
  }
  return hits;
}

function checkObjectClass(content) {
  const hits = [];
  // :class="{ foo: cond, bar: cond2 }"
  for (const m of content.matchAll(/:class="\{([^}]*)\}"/g)) {
    const body = m[1];
    // the key: value form
    for (const km of body.matchAll(/['"]?([A-Za-z][\w-]*)['"]?\s*:/g)) {
      if (riskySet.has(km[1])) hits.push({ kind: "object class (key:)", token: km[1] });
    }
    // shorthand { foo, bar } — colon-less tokens only
    for (const part of body.split(",")) {
      const t = part.trim();
      if (/^[A-Za-z][\w-]*$/.test(t) && riskySet.has(t)) {
        hits.push({ kind: "object class (shorthand)", token: t });
      }
    }
  }
  return hits;
}

function checkArrayClass(content) {
  const hits = [];
  for (const m of content.matchAll(/:class="\[([^\]]*)\]"/g)) {
    const body = m[1];
    for (const sm of body.matchAll(/['"]([A-Za-z][\w-]*)['"]/g)) {
      if (riskySet.has(sm[1])) hits.push({ kind: "array class literal", token: sm[1] });
    }
  }
  return hits;
}

function main() {
  const files = findVueFiles(SRC_DIR);
  let totalHits = 0;
  for (const file of files) {
    const rel = path.relative(SRC_DIR, file);
    const base = path.basename(file);
    if (EXCLUDED.has(base)) continue;
    const content = readFileSync(file, "utf-8");
    const hits = [
      ...checkStaticClass(content),
      ...checkObjectClass(content),
      ...checkArrayClass(content),
    ];
    if (hits.length) {
      totalHits += hits.length;
      console.log(`\n${rel}`);
      for (const h of hits) console.log(`  [${h.kind}] "${h.token}"`);
    }
  }
  if (totalHits === 0) {
    console.log("충돌 없음 — UnoCSS 유틸리티 이름과 겹치는 기존 클래스가 발견되지 않았습니다.");
  } else {
    console.log(`\n총 ${totalHits}건 발견. 위 클래스들이 실제로 UnoCSS 유틸리티 의도가 아니라면`);
    console.log("이름을 바꾸거나(예: outline → outlined), 마이그레이션 대상이면 DEFAULT_MIGRATED 에 추가하세요.");
    process.exitCode = 1;
  }
}

main();
