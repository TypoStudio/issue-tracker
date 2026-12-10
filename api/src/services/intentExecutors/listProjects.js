// list_projects: the projects of the active org, with their prefix and template.
//
// READ-ONLY. params: { keyword?, template? }
//
// Every issue-creating tool takes a projectPrefix, and a project with no issues in it cannot be
// found through search — so without this the agent has no way to turn "고객지원 프로젝트" into a
// prefix. `template` is part of the answer because a ticket may only be filed into a CRM project.

const issueSvc = require("../issueManagerService");

exports.intent = "list_projects";
exports.scope = "issues:read";
exports.costClass = "cheap";
exports.dryRunSupported = true;
exports.description = {
  what: "활성 조직의 프로젝트 목록 — id·접두어(prefix)·이름·템플릿",
  when: "사용자가 프로젝트를 이름으로 말했을 때 접두어를 알아내거나, 그 프로젝트가 고객지원(template=crm)인지 확인할 때",
  returns: "[{ id, prefix, name, template, teamId }] — template 은 'default'(일반 이슈) 또는 'crm'(고객지원 티켓)",
  pitfalls: ["보관(archived)된 프로젝트는 빠짐", "create_ticket 은 template 이 'crm' 인 프로젝트에만 가능"],
};

exports.inputSchema = {
  type: "object",
  properties: {
    keyword: { type: "string", description: "이름·접두어 부분일치 필터" },
    template: { type: "string", enum: ["default", "crm"], description: "템플릿으로 거르기" },
  },
  additionalProperties: false,
};

exports.validate = (params) => ({
  keyword: params.keyword ? String(params.keyword).trim().toLowerCase() : null,
  template: params.template ? String(params.template) : null,
});

exports.run = async ({ params, req }) => {
  const v = exports.validate(params);
  const projects = await issueSvc.getProjects(req?.activeOrgId);

  const items = (projects || [])
    .map(p => ({
      id: p.id,
      prefix: p.prefix || null,
      name: p.name || "",
      // Older projects predate the field; they are regular issue projects.
      template: p.template || "default",
      teamId: p.teamId || null,
    }))
    .filter(p => !v.template || p.template === v.template)
    .filter(p => !v.keyword
      || p.name.toLowerCase().includes(v.keyword)
      || String(p.prefix || "").toLowerCase().includes(v.keyword));

  return { items, total: items.length };
};
