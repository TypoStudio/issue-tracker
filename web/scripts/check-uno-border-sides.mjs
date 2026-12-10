// Finds uses of a directional border-width utility (border-t/b/l/r) alongside border-solid or
// border-dashed — which style all four sides — without zeroing out the opposite axis.
//
// Background: we chose not to add a global border reset (*{border-width:0}) — see the other incident — so
// writing `border-t border-solid` puts style:solid on the other three sides too, and their width falls back
// to the browser default (medium ≈ 3px), producing an unintended thick border box.
// This actually bit the attachments and sub-issues sections (2026-07-05).
//
// Usage: node scripts/check-uno-border-sides.mjs

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(__dirname, "../src");

// Only directional tokens that don't end in '-0' — that is, those declaring a positive width — are inspected.
const POS_DIR_RE = /^border-[tblrxy](-[1-9]\d*)?$/;
const STYLE_WORDS = new Set(["border-solid", "border-dashed"]);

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

function checkLine(toks) {
  const posSet = new Set(toks.filter((t) => POS_DIR_RE.test(t)));
  const hasStyle = toks.some((t) => STYLE_WORDS.has(t));
  if (!posSet.size || !hasStyle) return [];

  const problems = [];
  for (const d of posSet) {
    const side = d.split("-")[1]; // t/b/l/r
    const zeroedOpposite = {
      t: toks.includes("border-b-0") || toks.includes("border-y-0"),
      b: toks.includes("border-t-0") || toks.includes("border-y-0"),
      l: toks.includes("border-r-0") || toks.includes("border-x-0"),
      r: toks.includes("border-l-0") || toks.includes("border-x-0"),
    };
    const zeroedPerp = {
      t: toks.includes("border-x-0") || (toks.includes("border-l-0") && toks.includes("border-r-0")),
      b: toks.includes("border-x-0") || (toks.includes("border-l-0") && toks.includes("border-r-0")),
      l: toks.includes("border-y-0") || (toks.includes("border-t-0") && toks.includes("border-b-0")),
      r: toks.includes("border-y-0") || (toks.includes("border-t-0") && toks.includes("border-b-0")),
    };
    if (!zeroedOpposite[side] || !zeroedPerp[side]) {
      problems.push(d);
    }
  }
  return problems;
}

function main() {
  const files = findVueFiles(SRC_DIR);
  let totalHits = 0;
  for (const file of files) {
    const rel = path.relative(SRC_DIR, file);
    const content = readFileSync(file, "utf-8");
    const lines = content.split("\n");
    lines.forEach((line, i) => {
      const m = line.match(/(?<!:)class="([^"]*)"/);
      if (!m) return;
      const toks = m[1].split(/\s+/).filter(Boolean);
      const problems = checkLine(toks);
      if (problems.length) {
        totalHits += problems.length;
        console.log(`${rel}:${i + 1}  [${problems.join(", ")}]  나머지 면이 0 처리되지 않음`);
        console.log(`  ${m[1]}`);
      }
    });
  }
  if (totalHits === 0) {
    console.log("문제 없음 — 방향성 border + style 조합이 모두 안전하게 0 처리됨.");
  } else {
    console.log(`\n총 ${totalHits}건. 예: border-t → border-x-0 border-b-0 을 함께 추가하세요.`);
    process.exitCode = 1;
  }
}

main();
