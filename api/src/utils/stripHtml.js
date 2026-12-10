// Converts rich-text (HTML) bodies such as comments into plain text for notifications.
// External channels (Google Chat cards, Slack, Chatto) and in-app notifications either do not
// render markup or escape it, which would leak raw <p>/<b> tags — so the tags are stripped
// before sending.
// Block boundaries (<br>, </p>, …) are preserved as newlines so sentences do not run together.
function stripHtml(s) {
  return String(s == null ? "" : s)
    // script/style: drop the element and its contents entirely
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")
    // block boundaries → newline
    .replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .replace(/<\/\s*(p|div|li|h[1-6]|tr|blockquote)\s*>/gi, "\n")
    // strip the remaining tags
    .replace(/<[^>]+>/g, "")
    // decode the common entities
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    // tidy up whitespace
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .trim();
}

module.exports = { stripHtml };
