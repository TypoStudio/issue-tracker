const { t, resolveRequestLocale } = require("../i18n");

function errorHandler(err, req, res, next) {
  console.error(err);

  const statusCode = err.statusCode || 500;
  const errorCode = err.errorCode || "INTERNAL_SERVER_ERROR";

  // Thrown messages may be either an i18n key ("errors.auth.user_not_found") or a
  // literal string. t() returns unknown keys unchanged, so literals pass through as-is
  // and only migrated call sites get localized. err.messageVars fills {placeholder} tokens.
  const locale = resolveRequestLocale(req);
  // err.messageKeys — several validation failures at once: each { key, vars } is translated
  // and joined, so a multi-error message localizes as a whole rather than as one opaque string.
  const message = Array.isArray(err.messageKeys) && err.messageKeys.length
    ? err.messageKeys.map(k => t(k.key, locale, k.vars)).join(", ")
    : t(err.message || "Error", locale, err.messageVars);

  // RFC 6750 challenge: on 401/403 the client can automatically detect which token/scope is required.
  // - missing/failed auth → Bearer realm
  // - insufficient scope → Bearer error="insufficient_scope" + scope list
  if (statusCode === 401) {
    res.set(
      "WWW-Authenticate",
      `Bearer realm="issue-tracker", error="invalid_token", error_description="${escapeHeader(message)}"`
    );
  } else if (statusCode === 403 && errorCode === "INSUFFICIENT_SCOPE") {
    const required = Array.isArray(err.requiredScopes) ? err.requiredScopes.join(" ") : "";
    res.set(
      "WWW-Authenticate",
      `Bearer error="insufficient_scope", scope="${escapeHeader(required)}"`
    );
  }

  // Keeping all failure responses in the same format
  // simplifies success/error branching on the frontend.
  // A 5xx (an unhandled exception and the like) can carry internal details in its original
  // message — table names, SDK internals — so the client only gets a generic message. The detail
  // stays in the server log via the console.error above.
  const clientMessage = statusCode >= 500 ? "Internal server error" : message;
  return res.status(statusCode).json({
    success: false,
    message: clientMessage,
    error: {
      code: errorCode,
      ...(Array.isArray(err.requiredScopes) ? { requiredScopes: err.requiredScopes } : {}),
    },
    // A 4xx that hands back something to act on — e.g. the workload plan with
    // WORKLOAD_CONFIRM_REQUIRED, which the caller confirms by sending the request again.
    ...(statusCode < 500 && err.data !== undefined ? { data: err.data } : {}),
  });
}

function escapeHeader(s) {
  // RFC 7230: header values allow visible ASCII only. Strip non-ASCII such as Korean.
  return String(s)
    .replace(/[\r\n"\\]/g, "")
    .replace(/[^\x20-\x7E]/g, "");
}

module.exports = errorHandler;
