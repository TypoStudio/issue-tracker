// Some clients — MCP agents in particular — mistakenly escape an HTML body into entities one
// extra time. Stored as-is, the frontend faithfully renders the stored value, so tags like <p>
// show up on screen as literal text.
// At the write boundary this undoes exactly one level, and only when the whole document is escaped.
// A legitimate comment that merely quotes a tag (e.g. "don't use &lt;div&gt;") is left alone.

const BLOCK_TAGS = "p|div|ul|ol|li|h[1-6]|pre|blockquote|table|tr|td";

// Both conditions must hold before this is treated as the mistake:
//  1) there is not a single real tag — if even one is mixed in, the body used HTML deliberately;
//  2) there are two or more closing block tags — i.e. a whole document came through, not a
//     quotation of one or two tags.
function looksFullyEscaped(text) {
  if (/<[a-z/!]/i.test(text)) return false;
  const closers = text.match(new RegExp(`&lt;\\/(?:${BLOCK_TAGS})&gt;`, "gi"));
  return !!closers && closers.length >= 2;
}

function decodeEscapedHtml(input) {
  const text = String(input == null ? "" : input);
  if (!text || !looksFullyEscaped(text)) return text;
  return text
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&apos;/gi, "'")
    // &amp; must come last — that ordering also restores an original &nbsp; that arrived as &amp;nbsp;.
    .replace(/&amp;/gi, "&");
}

module.exports = { decodeEscapedHtml, looksFullyEscaped };
