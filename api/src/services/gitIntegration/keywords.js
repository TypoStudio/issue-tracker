// Issue-code and closing-keyword extraction helpers, shared by every provider.
// Issue code: <PREFIX>-<number> (e.g. FON-123) — starts with an uppercase letter, and the prefix
// is uppercase letters and digits.
// Closing keywords: an issue code preceded by close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved.

const CLOSE_KEYWORDS = "close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved";
const CODE_CORE = "[A-Z][A-Z0-9]*-\\d+";

// Extract every issue code from the text (deduplicated, uppercase preserved).
function extractIssueCodes(text) {
  if (!text) return [];
  const re = new RegExp(`\\b${CODE_CORE}\\b`, "g");
  const out = new Set();
  let m;
  while ((m = re.exec(String(text))) !== null) out.add(m[0]);
  return [...out];
}

// Extract only the issue codes preceded by a closing keyword, as in "closes FON-1" or "fix #FON-2".
function extractCloses(text) {
  if (!text) return [];
  const re = new RegExp(`\\b(?:${CLOSE_KEYWORDS})\\b[:\\s]+#?(${CODE_CORE})\\b`, "gi");
  const out = new Set();
  let m;
  while ((m = re.exec(String(text))) !== null) out.add(m[1].toUpperCase());
  return [...out];
}

module.exports = { extractIssueCodes, extractCloses };
