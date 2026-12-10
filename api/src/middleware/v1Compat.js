// V1 compatibility middleware.
//
// Fills in the active org context for the legacy V1 endpoints (/api/issues, /api/projects,
// /api/manage, …) that the V2 router (/api/o/:orgId/...) did not match.
//
// - SINGLE_TENANT_MODE=true: injects DEFAULT_ORG_ID automatically and sets Deprecation/Sunset headers.
// - Multi-tenant mode: falls back to the X-Org-Id header; 400 when it is absent.
//
// Global endpoints (auth, the org list, docs) need no active org, so they pass through early.

const SINGLE_TENANT_MODE = process.env.SINGLE_TENANT_MODE === "true";
const DEFAULT_ORG_ID = process.env.DEFAULT_ORG_ID;
const V1_SUNSET = process.env.V1_SUNSET_DATE || "2027-05-31";

const GLOBAL_PATH_PREFIXES = [
  "/api/auth",
  "/api/orgs",
  "/api/docs",
  "/api/health",
  "/api/.well-known",
];

function isGlobalPath(reqPath) {
  return GLOBAL_PATH_PREFIXES.some(p => reqPath === p || reqPath.startsWith(p + "/"));
}

function configError(message) {
  const err = new Error(message);
  err.statusCode = 500;
  err.errorCode = "V1_COMPAT_CONFIG";
  return err;
}

function clientError(message, errorCode, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  return err;
}

function v1Compat(req, res, next) {
  // An active org context already present means the V2 router set it — pass through.
  if (req.activeOrgId) return next();

  // Global endpoints pass through.
  if (isGlobalPath(req.path)) return next();

  if (SINGLE_TENANT_MODE) {
    if (!DEFAULT_ORG_ID) {
      return next(configError("errors.org.single_tenant_missing_default"));
    }
    req.activeOrgId = DEFAULT_ORG_ID;
    setDeprecationHeaders(res, req, DEFAULT_ORG_ID);
    return next();
  }

  // Multi-tenant fallback: the X-Org-Id header.
  const orgIdHeader = req.headers["x-org-id"];
  if (orgIdHeader) {
    req.activeOrgId = orgIdHeader;
    setDeprecationHeaders(res, req, orgIdHeader);
    return next();
  }

  return next(clientError(
    "활성 Org 컨텍스트가 없습니다. URL 의 /api/o/<orgId> 또는 X-Org-Id 헤더가 필요합니다.",
    "NO_ACTIVE_ORG",
    400
  ));
}

function setDeprecationHeaders(res, req, orgId) {
  res.setHeader("Deprecation", "true");
  res.setHeader("Sunset", V1_SUNSET);
  // RFC 8288: point at the successor via the Link header.
  const successor = `/api/o/${orgId}${req.originalUrl.replace(/^\/api/, "")}`;
  res.setHeader("Link", `<${successor}>; rel="successor-version"`);
}

module.exports = {
  v1Compat,
  isGlobalPath,
  V1_SUNSET,
  GLOBAL_PATH_PREFIXES,
};
