const svc = require("../services/issueManagerService");
const auditSvc = require("../services/auditService");
const { getUserScope } = require("../middleware/roleMiddleware");
const { t, resolveRequestLocale } = require("../i18n");

const SINGLE_TENANT_MODE = process.env.SINGLE_TENANT_MODE === "true";

// Assert the target team belongs to the active org; remaining part of #3, guarding bare-id mutations.
// A per-org master passes masterOnly because they are a master in their own org, so mutations of
// another org's team have to be blocked here.
// Single-tenant mode, no active org, and legacy teams (without an orgId) all pass through.
async function assertTeamInActiveOrg(req, id) {
  if (SINGLE_TENANT_MODE || !req.activeOrgId) return;
  const team = await svc.getTeam(id);
  if (team && team.orgId && team.orgId !== req.activeOrgId) {
    const e = new Error(t("errors.role.forbidden_default", resolveRequestLocale(req)));
    e.statusCode = 403; e.errorCode = "FORBIDDEN"; throw e;
  }
}

exports.getTeams = async (req, res, next) => {
  try {
    const scope = getUserScope(req);
    let teams = await svc.getTeams(req.activeOrgId);
    if (!scope.unrestricted) {
      const allowedProjects = new Set(scope.projectIds || []);
      if (allowedProjects.size) {
        const allProjects = await svc.getProjects(req.activeOrgId);
        const teamIds = new Set(allProjects.filter(p => allowedProjects.has(p.id)).map(p => p.teamId).filter(Boolean));
        teams = teams.filter(t => teamIds.has(t.id));
      } else {
        teams = [];
      }
    }
    res.json({ success: true, data: teams });
  } catch (e) { next(e); }
};

exports.createTeam = async (req, res, next) => {
  try {
    const { name, color } = req.body;
    if (!name) { const e = new Error(t("errors.team.name_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    // Automatically assigned to the active org. Unknown org → empty string = a global team.
    const team = await svc.createTeam({ name, color, orgId: req.activeOrgId });
    auditSvc.recordFromReq(req, "team.created", { meta: { teamId: team.id, name: team.name } });
    res.status(201).json({ success: true, data: team });
  } catch (e) { next(e); }
};

exports.updateTeam = async (req, res, next) => {
  try {
    await assertTeamInActiveOrg(req, req.params.id);
    const team = await svc.updateTeam(req.params.id, req.body);
    auditSvc.recordFromReq(req, "team.updated", { meta: { teamId: req.params.id, name: team?.name, fields: Object.keys(req.body || {}) } });
    res.json({ success: true, data: team });
  } catch (e) { next(e); }
};

exports.reorderTeams = async (req, res, next) => {
  try {
    const { orders } = req.body;
    if (!Array.isArray(orders)) { const e = new Error(t("errors.team.orders_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    for (const { id, order } of orders) {
      await svc.updateTeam(id, { order });
    }
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};

exports.deleteTeam = async (req, res, next) => {
  try {
    await assertTeamInActiveOrg(req, req.params.id);
    await svc.deleteTeam(req.params.id);
    auditSvc.recordFromReq(req, "team.deleted", { meta: { teamId: req.params.id } });
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};
