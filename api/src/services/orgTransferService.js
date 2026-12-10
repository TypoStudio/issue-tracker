// IST-89-5: a whole org to one `.itk` and back — people, teams, option lists, every project and the
// org's own documents.
//
// The org file is a container. Its header (this service) carries the people, teams and settings; each
// project and the org documents are complete files of their own kind stored inside it, and the
// browser imports each one through the project/document steps exactly as if it had been opened on
// its own. So a part is resumable, checked and undoable the way those already are, and this service
// only adds what a single project cannot do:
//
//   begin    creates the people the file has that the target does not — archived, never signed in —
//            and the teams and option keys it lacks. Repeatable: it answers `done: false` when it ran
//            out of time and the same call carries on, because every id it creates is derived from
//            the file and the target org
//   part     records a part as imported (or skipped), so a later visit continues after it
//   finish   records the import; abort stops it and removes what begin created while unused
//
// A part's import names the org import's token, which is what lets it assign issues to the archived
// members begin created. No other import may name an archived member.

const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const svc = require("./issueManagerService");
const fileSvc = require("./fileService");
const auditSvc = require("./auditService");
const authSvc = require("./authService");
const orgSvc = require("./orgService");
const customFieldSvc = require("./customFieldService");
const { getRepos } = require("../repositories");
const { activeMembership } = require("../middleware/roleMiddleware");
const { FORMAT, FORMAT_VERSION, ORG_LIMITS, parseOrgHeader, stripControl, isEmail, isOptionKey } = require("./itkFormat");

const base = () => require("./issueTransferService").internals;
const fail = (code, status, detail) => base().fail(code, status, detail);

const TOKEN_TYPE = "itk-org-import";
// What the importer picks for a person to have them created as an archived member.
const CREATE = "__create__";
const BEGIN_BUDGET_MS = 15000;
const CONFIG_KEY_RE = /^[a-z][a-z0-9_]{1,32}$/;

const nowIso = () => new Date().toISOString();
const sha = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");
// The same file into the same org always yields the same team id, which is what lets begin repeat.
const derivedId = (orgId, exportId, ref) => {
  const h = sha(`itk-org:${orgId}:${exportId}:${ref}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const jobKey = (orgId, id) => `upload/org-imports/${orgId}/${id}/_job.json`;
// Every run of one file in one org, for spotting a second import and resuming the first.
const indexKey = (orgId, exportId) => `upload/org-imports/${orgId}/x/${sha(exportId)}.json`;
const own = (o, k) => !!o && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k);

async function readJson(key) {
  try {
    return await fileSvc.getPrivateJson(key);
  } catch (e) {
    if (e?.name === "NoSuchKey" || e?.$metadata?.httpStatusCode === 404) return null;
    throw e;
  }
}

// Moving a whole org touches every project, every member and the option lists, so it is for the
// org's owner or admins, and the route already requires a master (projects are created).
function assertOrgAdmin(req) {
  if (req.currentUser?.platformRole === "platform_admin") return;
  const m = activeMembership(req);
  if (!m || (m.orgRole !== "owner" && m.orgRole !== "admin")) throw fail("ITK_FORBIDDEN_ORG", 403);
}

// ── Export ──────────────────────────────────────────────────────────────────────────────────────

const clip = (v, max = 200) => stripControl(v).slice(0, max);
const colorOf = (v) => (typeof v === "string" && /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : "");
const label = (o) => clip(o.label || o.key).trim() || String(o.key);

// The tree as the format holds it. A node it could not hold is left out and named in the warnings.
function taxItemsOut(items, depth, warnings, where) {
  const out = [];
  for (const n of Array.isArray(items) ? items : []) {
    if (!n || !isOptionKey(n.key) || depth > ORG_LIMITS.TAX_DEPTH) { warnings.push({ kind: "trimmed", name: where }); continue; }
    const node = { key: n.key, label: label(n) };
    for (const k of ["slaFirstResponseMin", "slaResolveMin"]) if (Number.isFinite(n[k]) && n[k] > 0 && n[k] <= 525600) node[k] = Math.round(n[k]);
    const children = taxItemsOut(n.children, depth + 1, warnings, where);
    if (children.length) node.children = children;
    out.push(node);
  }
  return out;
}

async function exportOrgHeader(req, { reason }) {
  assertOrgAdmin(req);
  const orgId = req.activeOrgId;
  const meId = base().actorId(req);
  const { stableRef } = base();
  const warnings = [];
  const [org, rawUsers, teams, projects, statuses, types, resolutions, fields, taxonomies] = await Promise.all([
    orgSvc.getOrgById(orgId), getRepos().userRepo.listUsers(), svc.getTeams(orgId), svc.getProjects(orgId),
    svc.getStatusOptions(orgId), svc.getTypeOptions(orgId), svc.getResolutionOptions(orgId).catch(() => []),
    customFieldSvc.listCustomFields(orgId).catch(() => []), svc.getTaxonomies(orgId).catch(() => []),
  ]);

  const orgTeams = teams.filter((x) => x && x.orgId === orgId);
  const teamRef = new Map(orgTeams.map((x) => [x.id, stableRef("t", x.id)]));
  // The same reference a project or document file gives a person, so the parts need no mapping of their own.
  const users = [];
  const emails = new Set();
  const add = (u, m) => {
    const id = u.UserID;
    let email = [u.email, id].find(isEmail) || "";
    if (emails.has(email.toLowerCase())) email = "";
    if (email) emails.add(email.toLowerCase());
    users.push({
      ref: stableRef("p", id), name: clip(m?.displayName || u.name || id), email,
      userRole: ["master", "leader", "user"].includes(m?.userRole) ? m.userRole : "user",
      withdrawn: m?.withdrawn === true || u.withdrawn === true,
      teamRef: teamRef.get(m?.teamId) || null,
    });
  };
  for (const u of rawUsers) {
    if ((u.actorType || "human") !== "human" || String(u.UserID).startsWith("DEVICE#")) continue;
    const m = (Array.isArray(u.memberships) ? u.memberships : []).find((x) => x && x.orgId === orgId);
    if (m) add(u, m);
  }
  if (users.length > ORG_LIMITS.USERS) throw fail("ITK_TOO_LARGE", 413, `more than ${ORG_LIMITS.USERS} members`);
  // A platform admin can export an org they are not in; the file still says who made it.
  if (!users.some((u) => u.ref === stableRef("p", meId))) add({ UserID: meId, name: base().actorName(req), email: req.currentUser?.email }, null);

  const option = (o) => ({ key: o.key, label: label(o), color: colorOf(o.color), order: Number.isFinite(o.order) ? o.order : 0 });
  const keep = (list, where) => (list || []).filter((o) => { const ok = o && isOptionKey(o.key); if (!ok) warnings.push({ kind: "trimmed", name: where }); return ok; }).slice(0, ORG_LIMITS.OPTIONS);
  const config = {
    statuses: keep(statuses, "statuses").map((o) => ({ ...option(o), category: isOptionKey(o.category) ? o.category : "", pausesSla: o.pausesSla === true })),
    types: keep(types, "types").map(option),
    resolutions: keep(resolutions, "resolutions").map(option),
    customFields: (fields || []).filter((f) => f && CONFIG_KEY_RE.test(f.key)).slice(0, 64).map((f) => ({
      key: f.key, label: label(f), type: f.type, appliesTo: f.appliesTo || "issue", required: f.required === true,
      ...(f.type === "select" || f.type === "multiselect" ? { options: (f.options || []).map((o) => clip(o)).filter(Boolean).slice(0, ORG_LIMITS.FIELD_OPTIONS) } : {}),
    })),
    taxonomies: (taxonomies || []).filter((x) => x && CONFIG_KEY_RE.test(x.key)).slice(0, ORG_LIMITS.TAXONOMIES).map((x) => ({
      key: x.key, label: label(x), levels: Number.isInteger(x.levels) ? x.levels : 1, items: taxItemsOut(x.items, 1, warnings, `taxonomy ${x.key}`),
    })),
  };

  const live = projects.filter((p) => p.archived !== true);
  if (live.length > ORG_LIMITS.PARTS - 1) throw fail("ITK_TOO_LARGE", 413, `more than ${ORG_LIMITS.PARTS - 1} projects`);
  const exportId = crypto.randomUUID();
  return {
    exportId, warnings,
    head: {
      manifest: {
        format: FORMAT, formatVersion: FORMAT_VERSION, kind: "org", exportId, exportedAt: nowIso(), exportedBy: stableRef("p", meId),
        source: { orgSlug: clip(org?.slug), orgName: clip(org?.name) },
      },
      users, teams: orgTeams.map((x) => ({ ref: teamRef.get(x.id), name: clip(x.name).trim() || x.id, color: colorOf(x.color) })), config,
    },
    // What the browser exports next, one project file each. Archived projects stay behind.
    projects: live.map((p) => ({ id: p.id, name: clip(p.name), prefix: clip(p.prefix), template: p.template === "crm" ? "crm" : "default", color: colorOf(p.color), confidential: p.confidential === true, teamRef: teamRef.get(p.teamId) || null })),
    auditReason: reason,
  };
}

// ── Import: context ─────────────────────────────────────────────────────────────────────────────

// Everyone the org has, archived included: a person in the file may well be one of its former members.
async function orgPeople(orgId) {
  const users = await authSvc.getAllUsers(orgId);
  return users.filter((u) => u.actorType === "human" && !u.disabled).map((u) => ({ userId: u.userId, name: u.name || u.userId, email: (u.email || "").toLowerCase(), withdrawn: u.withdrawn === true }));
}

function signToken(claims) {
  return jwt.sign({ typ: TOKEN_TYPE, ...claims }, base().tokenKey(), { expiresIn: "7d", algorithm: "HS256" });
}

async function loadJob(req, token) {
  let claims;
  try {
    claims = jwt.verify(String(token || ""), base().tokenKey(), { algorithms: ["HS256"] });
  } catch {
    throw fail("ITK_TOKEN_INVALID", 400);
  }
  if (claims.typ !== TOKEN_TYPE || claims.orgId !== req.activeOrgId || claims.userId !== base().actorId(req)) throw fail("ITK_TOKEN_INVALID", 400);
  const job = await readJson(jobKey(claims.orgId, claims.orgImportId));
  if (!job || job.userId !== claims.userId) throw fail("ITK_TOKEN_INVALID", 400);
  return job;
}

function resumeOf(orgId, job) {
  return { token: signToken({ orgId, userId: job.userId, orgImportId: job.orgImportId }), userMap: job.userMap, teamMap: job.teamMap, parts: job.parts };
}

async function importContext(req, { exportId }) {
  assertOrgAdmin(req);
  const orgId = req.activeOrgId;
  const meId = base().actorId(req);
  const id = typeof exportId === "string" && exportId.length <= 200 ? exportId : "";
  const [members, teams, projects, statuses, types, resolutions, fields, taxonomies, index] = await Promise.all([
    orgPeople(orgId), svc.getTeams(orgId), svc.getProjects(orgId),
    svc.getStatusOptions(orgId), svc.getTypeOptions(orgId), svc.getResolutionOptions(orgId).catch(() => []),
    customFieldSvc.listCustomFields(orgId).catch(() => []), svc.getTaxonomies(orgId).catch(() => []),
    id ? readJson(indexKey(orgId, id)) : null,
  ]);
  const runs = Array.isArray(index?.runs) ? index.runs : [];
  const running = runs.find((r) => r.status === "running" && r.userId === meId);
  const job = running ? await readJson(jobKey(orgId, running.orgImportId)) : null;
  const keys = (list) => (list || []).map((o) => o.key);
  return {
    members,
    teams: teams.filter((x) => x.orgId === orgId).map((x) => ({ id: x.id, name: x.name })),
    projects: projects.map((p) => ({ name: p.name, prefix: String(p.prefix || "").toUpperCase() })),
    config: { statuses: keys(statuses), types: keys(types), resolutions: keys(resolutions), customFields: keys(fields), taxonomies: keys(taxonomies) },
    duplicates: runs.filter((r) => r.status === "committed").map((r) => ({ importedAt: r.importedAt || null })),
    resume: job ? resumeOf(orgId, job) : null,
  };
}

// ── Import: begin ───────────────────────────────────────────────────────────────────────────────

class OutOfTime extends Error {}

async function readIndex(orgId, exportId) {
  const index = await readJson(indexKey(orgId, exportId));
  return { runs: Array.isArray(index?.runs) ? index.runs : [] };
}

// The keys the target lacks are added; one it has is left exactly as configured there.
async function addMissingConfig(orgId, config, inTime) {
  const added = { statuses: 0, types: 0, resolutions: 0, customFields: 0, taxonomies: 0 };
  const [statuses, types, resolutions, fields, taxonomies] = await Promise.all([
    svc.getStatusOptions(orgId), svc.getTypeOptions(orgId), svc.getResolutionOptions(orgId).catch(() => []),
    customFieldSvc.listCustomFields(orgId).catch(() => []), svc.getTaxonomies(orgId).catch(() => []),
  ]);
  const has = (list) => new Set((list || []).map((o) => o.key));
  const run = async (kind, items, known, put) => {
    for (const o of items) {
      if (known.has(o.key)) continue;
      inTime();
      await put(o);
      added[kind]++;
    }
  };
  await run("statuses", config.statuses, has(statuses), (o) => svc.putStatusOption(o.key, o.label, o.color, o.order, o.category || undefined, orgId, o.pausesSla));
  await run("types", config.types, has(types), (o) => svc.putTypeOption(o.key, o.label, o.color, o.order, orgId));
  await run("resolutions", config.resolutions, has(resolutions), (o) => svc.putResolutionOption(o.key, o.label, o.color, o.order, orgId));
  await run("customFields", config.customFields, has(fields), (f) => customFieldSvc.putCustomField(orgId, { key: f.key, label: f.label, type: f.type, options: f.options || undefined, appliesTo: f.appliesTo, required: f.required }));
  await run("taxonomies", config.taxonomies, has(taxonomies), (x) => svc.putTaxonomy(orgId, { key: x.key, label: x.label, levels: x.levels, items: x.items }));
  return added;
}

// A person picked "create" gets an archived membership: on the existing account with that address
// if there is one, else on a new account that cannot sign in. The account of an existing person is
// never changed beyond that one membership.
async function bringInArchived(orgId, slug, user, teamId, importedFrom) {
  const email = user.email.toLowerCase();
  const existing = (await authSvc.findUserById(email)) || (await authSvc.findUserByEmail(email));
  const userId = existing ? (existing.UserID || existing.userId) : (await authSvc.createArchivedAccount({ email, name: user.name, importedFrom })).UserID;
  const fresh = await getRepos().userRepo.getById(userId);
  // An earlier call of this same import that ran out of time may have made either of them.
  const ours = (v) => v?.orgImportId === importedFrom.orgImportId;
  const created = !existing || ours(fresh?.importedFrom);
  let membership = (Array.isArray(fresh?.memberships) ? fresh.memberships : []).find((m) => m && m.orgId === orgId);
  if (!membership) {
    membership = await orgSvc.addMembership({ userId, orgId, slug, orgRole: "member", userRole: "user", projectIds: [], teamId: teamId || null, withdrawn: true, orgImportId: importedFrom.orgImportId });
  }
  return { userId, created, addedMembership: ours(membership) };
}

async function beginImport(req, { payload: raw, mapping, confirmDuplicate }) {
  assertOrgAdmin(req);
  const deadline = (req.itkStartedAt || Date.now()) + BEGIN_BUDGET_MS;
  const inTime = () => { if (Date.now() > deadline) throw new OutOfTime(); };
  const orgId = req.activeOrgId;
  const meId = base().actorId(req);
  const header = parseOrgHeader(raw);
  const { exportId } = header.manifest;
  const index = await readIndex(orgId, exportId);
  if (index.runs.some((r) => r.status === "running" && r.userId === meId)) throw fail("ITK_ALREADY_RUNNING", 409);
  if (index.runs.some((r) => r.status === "committed") && confirmDuplicate !== true) throw fail("ITK_DUPLICATE", 409);

  const m = mapping && typeof mapping === "object" ? mapping : {};
  const [people, teams, org] = await Promise.all([orgPeople(orgId), svc.getTeams(orgId), orgSvc.getOrgById(orgId)]);
  // An import brings people in as members, and nobody joins the system org that way. Refused here
  // rather than left to addMembership's slug check, which the "" fallback below would slip past.
  if (orgSvc.isSystemOrg(org)) {
    const e = new Error("errors.org.system_org"); e.statusCode = 403; e.errorCode = "SYSTEM_ORG"; throw e;
  }
  const memberIds = new Set(people.map((p) => p.userId));
  const teamIds = new Set(teams.filter((x) => x.orgId === orgId).map((x) => x.id));

  // Only what the importer confirmed, as with a project: a person not sent stays unmatched.
  const choice = new Map();
  for (const u of header.users) {
    const chosen = own(m.users, u.ref) && typeof m.users[u.ref] === "string" ? m.users[u.ref] : "";
    if (chosen === CREATE) { choice.set(u.ref, u.email ? CREATE : ""); continue; }
    if (chosen && chosen !== meId && !memberIds.has(chosen)) throw fail("ITK_MAPPING_INVALID", 400, `users.${u.ref}`);
    choice.set(u.ref, chosen);
  }
  for (const x of header.teams) {
    const chosen = own(m.teams, x.ref) && typeof m.teams[x.ref] === "string" ? m.teams[x.ref] : "";
    if (chosen && !teamIds.has(chosen)) throw fail("ITK_MAPPING_INVALID", 400, `teams.${x.ref}`);
  }

  // A run that stopped for time comes back here with the same file, and every step below finds what
  // it already made.
  const orgImportId = derivedId(orgId, `${exportId}:${index.runs.filter((r) => r.status !== "running").length}`, meId);
  const importedFrom = { orgImportId, exportId, sourceOrg: header.manifest.source.orgName, importedBy: meId };
  try {
    const teamMap = {};
    const createdTeams = [];
    for (const x of header.teams) {
      const chosen = own(m.teams, x.ref) && typeof m.teams[x.ref] === "string" ? m.teams[x.ref] : "";
      if (chosen) { teamMap[x.ref] = chosen; continue; }
      const id = derivedId(orgId, `${orgImportId}:team`, x.ref);
      if (!(await svc.getTeam(id))) {
        inTime();
        await getRepos().orgRepo.createTeam({ id, name: x.name, color: x.color || "", orgId, createdAt: nowIso(), importedFrom });
      }
      teamMap[x.ref] = id;
      createdTeams.push(id);
    }

    const userMap = {};
    const created = { accounts: [], memberships: [] };
    for (const u of header.users) {
      const chosen = choice.get(u.ref);
      if (chosen !== CREATE) { userMap[u.ref] = chosen || ""; continue; }
      inTime();
      const r = await bringInArchived(orgId, org?.slug || "", u, u.teamRef ? teamMap[u.teamRef] : null, importedFrom);
      userMap[u.ref] = r.userId;
      if (r.created) created.accounts.push(r.userId);
      if (r.addedMembership) created.memberships.push(r.userId);
    }
    const added = await addMissingConfig(orgId, header.config, inTime);

    const prior = await readJson(jobKey(orgId, orgImportId));
    // An earlier, timed-out call made some of these; what it made is still this import's.
    const merge = (a, b) => [...new Set([...(a || []), ...b])];
    const job = {
      orgImportId, exportId, fingerprint: header.fingerprint, sourceOrg: header.manifest.source.orgName, userId: meId, status: "running", createdAt: prior?.createdAt || nowIso(),
      userMap, teamMap,
      createdTeams: merge(prior?.createdTeams, createdTeams),
      createdAccounts: merge(prior?.createdAccounts, created.accounts),
      createdMemberships: merge(prior?.createdMemberships, created.memberships),
      // One entry per project, and `org` for the org's documents.
      parts: Object.fromEntries([
        ...header.projects.map((x) => [x.key, { kind: x.part ? "project" : "empty", ...(x.docsPart ? { docs: true } : {}), status: "pending" }]),
        ...(header.manifest.orgDocsPart ? [["org", { kind: "docs", status: "pending" }]] : []),
      ]),
      // What an empty project is created from; a project part carries its own.
      empty: Object.fromEntries(header.projects.filter((x) => !x.part).map((x) => [x.key, { template: x.template, color: x.color, confidential: x.confidential, teamId: x.teamRef ? teamMap[x.teamRef] || "" : "" }])),
      counts: { users: header.users.length, teams: header.teams.length, projects: header.projects.length },
    };
    await fileSvc.putPrivateJson(jobKey(orgId, orgImportId), job);
    await auditSvc.recordFromReq(req, "org.import_started", {
      strict: true,
      meta: { exportId, fingerprint: header.fingerprint, sourceOrg: header.manifest.source.orgName, users: header.users.length, createdAccounts: job.createdAccounts.length, archivedMemberships: job.createdMemberships.length, createdTeams: job.createdTeams.length, addedOptions: added, projects: header.projects.length },
    });
    const latest = await readIndex(orgId, exportId);
    if (latest.runs.some((r) => r.status === "running" && r.userId === meId)) throw fail("ITK_ALREADY_RUNNING", 409);
    await fileSvc.putPrivateJson(indexKey(orgId, exportId), { runs: [...latest.runs, { orgImportId, userId: meId, status: "running", startedAt: nowIso() }] });
    return { done: true, ...resumeOf(orgId, job), added };
  } catch (e) {
    if (e instanceof OutOfTime) return { done: false };
    throw e;
  }
}

// ── Import: parts ───────────────────────────────────────────────────────────────────────────────

// For a part's begin: the people this org import mapped, archived ones included. Without a token
// it is an ordinary import and archived members stay out of reach.
async function partAllowance(req, token) {
  if (token === undefined || token === null || token === "") return { id: null, members: [] };
  const job = await loadJob(req, token);
  if (job.status !== "running") throw fail("ITK_TOKEN_INVALID", 400);
  return { id: job.orgImportId, members: [...new Set(Object.values(job.userMap || {}).filter((v) => typeof v === "string" && v))] };
}

// Records a part as in. Taken from the part's own committed import, not from the client: a part
// whose finish answered but whose record here did not is found again on the next visit. Answers
// `marked: false` while the part is not in yet.
async function markPart(req, { token, key, exportId, skipped }) {
  assertOrgAdmin(req);
  const orgId = req.activeOrgId;
  const job = await loadJob(req, token);
  if (job.status !== "running") throw fail("ITK_ALREADY_USED", 409);
  const part = typeof key === "string" && own(job.parts, key) ? job.parts[key] : null;
  if (!part) throw fail("ITK_INVALID", 400, "key");
  if (part.status !== "pending") return { marked: true, parts: job.parts };
  if (skipped === true) {
    job.parts[key] = { ...part, status: "skipped", at: nowIso() };
  } else {
    const empty = part.kind === "empty" ? derivedId(orgId, `${job.orgImportId}:project`, key) : null;
    if (empty && !(await svc.getProject(empty))) return { marked: false, parts: job.parts };
    let projectId = empty;
    if (!empty || part.docs) {
      const id = typeof exportId === "string" && exportId.length <= 200 ? exportId : "";
      const wanted = empty || (key === "org" ? "org" : null);
      const rows = id ? (await getRepos().itkImportRepo.listCommittedByExport(orgId, id)).filter((r) => r.userId === job.userId && String(r.updatedAt || "") >= job.createdAt && (wanted ? r.projectId === wanted : r.kind === "project")) : [];
      if (!rows.length) return { marked: false, parts: job.parts };
      projectId = rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0].projectId;
    }
    job.parts[key] = { ...part, status: "done", projectId, at: nowIso() };
  }
  await fileSvc.putPrivateJson(jobKey(orgId, job.orgImportId), job);
  return { marked: true, parts: job.parts };
}

const PREFIX_RE = /^[A-Za-z][A-Za-z0-9]{0,19}$/;

// A project that had no issues at the source: there is no project file for it, so it is made here,
// under an id derived from the import, which is what makes the call safe to repeat.
async function createEmptyProject(req, { token, key, name: rawName, prefix: rawPrefix }) {
  assertOrgAdmin(req);
  const orgId = req.activeOrgId;
  const job = await loadJob(req, token);
  if (job.status !== "running") throw fail("ITK_ALREADY_USED", 409);
  const spec = typeof key === "string" && own(job.empty, key) ? job.empty[key] : null;
  if (!spec) throw fail("ITK_INVALID", 400, "key");
  const id = derivedId(orgId, `${job.orgImportId}:project`, key);
  if (await svc.getProject(id)) return { projectId: id };
  const name = String(rawName || "").trim();
  const prefix = String(rawPrefix || "").trim().toUpperCase();
  if (!name || name.length > 100 || !PREFIX_RE.test(prefix)) throw fail("ITK_INVALID", 400, "target");
  const projects = await svc.getProjects(orgId);
  if (projects.some((p) => String(p.prefix).toUpperCase() === prefix)) throw fail("ITK_PREFIX_TAKEN", 409, prefix);
  if (projects.some((p) => p.name === name)) throw fail("ITK_NAME_TAKEN", 409, name);
  const release = await svc.reserveProjectPrefix(orgId, prefix, () => fail("ITK_PREFIX_TAKEN", 409, prefix), id);
  try {
    await svc.createProject({
      id, name, prefix, color: spec.color || "#336dfc", teamId: spec.teamId || "", webhookUrl: "", maxFileSizeMb: 3,
      isPublicReadable: false, confidential: spec.confidential === true, template: spec.template, orgId,
      createdBy: base().actorId(req), createdByName: base().actorName(req),
    });
  } catch (e) {
    await release();
    throw e;
  }
  return { projectId: id };
}

async function setRunStatus(orgId, job, status) {
  const index = await readIndex(orgId, job.exportId);
  const runs = index.runs.map((r) => (r.orgImportId === job.orgImportId ? { ...r, status, [status === "committed" ? "importedAt" : "endedAt"]: nowIso() } : r));
  await fileSvc.putPrivateJson(indexKey(orgId, job.exportId), { runs });
}

async function finishImport(req, { token }) {
  assertOrgAdmin(req);
  const orgId = req.activeOrgId;
  const job = await loadJob(req, token);
  if (job.status === "committed") return { done: true };
  if (job.status !== "running") throw fail("ITK_ALREADY_USED", 409);
  const parts = Object.values(job.parts);
  if (parts.some((p) => p.status === "pending")) throw fail("ITK_OUT_OF_ORDER", 409);
  await auditSvc.recordFromReq(req, "org.imported", {
    strict: true,
    meta: {
      exportId: job.exportId, fingerprint: job.fingerprint, sourceOrg: job.sourceOrg, ...job.counts,
      createdAccounts: job.createdAccounts.length, archivedMemberships: job.createdMemberships.length, createdTeams: job.createdTeams.length,
      partsDone: parts.filter((p) => p.status === "done").length, partsSkipped: parts.filter((p) => p.status === "skipped").length,
    },
  });
  await setRunStatus(orgId, job, "committed");
  // The job names people by id; nothing needs it once the import is on record.
  await fileSvc.deleteKeysOneByOne([jobKey(orgId, job.orgImportId)]).catch((e) => console.error("itk org job delete failed:", e?.message || e));
  return { done: true };
}

// ── Import: abort ───────────────────────────────────────────────────────────────────────────────

// Stops the import. The parts already in stay — each is a project of its own, removed like any
// other. What begin created goes only while nothing uses it: a team no project or member is on, a
// membership or account with no work recorded against it.
async function abortImport(req, { token }) {
  assertOrgAdmin(req);
  const orgId = req.activeOrgId;
  const job = await loadJob(req, token);
  if (job.status !== "running") throw fail("ITK_ALREADY_USED", 409);
  const kept = { teams: 0, people: 0 };
  const projects = await svc.getProjects(orgId);
  const allUsers = await getRepos().userRepo.listUsers();
  for (const id of job.createdTeams) {
    const used = projects.some((p) => p.teamId === id) || allUsers.some((u) => (u.memberships || []).some((x) => x && x.orgId === orgId && x.teamId === id && !job.createdMemberships.includes(u.UserID)));
    if (used) { kept.teams++; continue; }
    await svc.deleteTeam(id).catch((e) => console.error("itk org team delete failed:", e?.message || e));
  }
  for (const userId of job.createdMemberships) {
    const user = await authSvc.findUserById(userId);
    if (!user) continue;
    const footprint = await svc.getUserFootprint({ userId, name: user.name, orgId: null });
    if (footprint.total > 0) { kept.people++; continue; }
    const others = (user.memberships || []).filter((x) => x && x.orgId !== orgId);
    if (job.createdAccounts.includes(userId) && !others.length) await authSvc.deleteUser(userId);
    else await orgSvc.removeMembership(userId, orgId);
  }
  job.status = "aborted";
  await setRunStatus(orgId, job, "aborted");
  await fileSvc.deleteKeysOneByOne([jobKey(orgId, job.orgImportId)]).catch(() => {});
  await auditSvc.recordFromReq(req, "org.import_aborted", { meta: { exportId: job.exportId, keptTeams: kept.teams, keptPeople: kept.people } });
  return { done: true, kept };
}

module.exports = { exportOrgHeader, importContext, beginImport, partAllowance, markPart, createEmptyProject, finishImport, abortImport, CREATE, derivedId };
