// CRM SLA facts and their evaluation (IST-10).
//
// The point of these is the number a manager reads, not the shape of the object: a ticket parked
// on hold for 90 minutes must not be billed those 90 minutes, a reopened ticket must not count as
// resolved on first call, and a ticket that predates this feature must not be credited with an
// instant first response just because it has no record.

const test = require("node:test");
const assert = require("node:assert");

const { applyStatusTransition, evaluate } = require("../src/services/crmSla");

// The CRM status set as seeded (crmDefaults), plus the category rule the service applies.
const STATUS_OPTIONS = [
  { key: "crm_received", label: "접수", category: "todo" },
  { key: "crm_in_progress", label: "처리중", category: "doing" },
  { key: "crm_hold", label: "보류", category: "doing", pausesSla: true },
  { key: "crm_resolved", label: "해결완료", category: "done" },
];
const categoryOf = (key) => STATUS_OPTIONS.find((s) => s.key === key)?.category || null;
const opts = (overrides = {}) =>
  STATUS_OPTIONS.map((s) => (overrides[s.key] ? { ...s, ...overrides[s.key] } : s));

const T = (hhmm) => `2026-09-19T${hhmm}:00.000Z`;

// Walks a ticket through a list of [status, at] transitions and returns the resulting sla.
function walk(steps, statusOptions = STATUS_OPTIONS) {
  let sla = null;
  let status;
  for (const [next, at] of steps) {
    sla = applyStatusTransition(sla, { oldStatus: status, newStatus: next, statusOptions, categoryOf, at });
    status = next;
  }
  return sla;
}

test("a 90-minute hold is taken out of the handling time", () => {
  // 09:00 received → 09:30 in progress → 10:00 hold → 11:30 in progress → 12:00 resolved.
  const sla = walk([
    ["crm_received", T("09:00")],
    ["crm_in_progress", T("09:30")],
    ["crm_hold", T("10:00")],
    ["crm_in_progress", T("11:30")],
    ["crm_resolved", T("12:00")],
  ]);

  assert.equal(sla.firstRespondedAt, T("09:30"), "first response is the move out of 접수(todo)");
  assert.equal(sla.holdMinutes, 90);
  assert.equal(sla.holdSince, null);
  assert.equal(sla.reopenCount, 0);

  const ticket = { crm: { receivedAt: T("09:00") }, resolvedAt: T("12:00"), sla };
  const ev = evaluate(ticket, null, T("13:00"));
  assert.equal(ev.handlingMinutes, 90, "180 minutes of wall clock minus 90 on hold");
  assert.equal(ev.firstResponseMinutes, 30);
  assert.equal(ev.onHold, false);
});

test("a hold still open counts against the clock up to now", () => {
  const sla = walk([
    ["crm_received", T("09:00")],
    ["crm_in_progress", T("09:30")],
    ["crm_hold", T("10:00")],
  ]);
  assert.equal(sla.holdSince, T("10:00"));
  assert.equal(sla.holdMinutes, 0);

  const ev = evaluate({ crm: { receivedAt: T("09:00") }, sla }, null, T("11:00"));
  assert.equal(ev.onHold, true);
  assert.equal(ev.holdMinutes, 60, "the open span is counted, not just the banked minutes");
  assert.equal(ev.handlingMinutes, 60, "120 minutes since intake, 60 of them paused");
});

test("a status whose pausesSla is false does not pause", () => {
  const sla = walk([
    ["crm_received", T("09:00")],
    ["crm_in_progress", T("09:30")],
    ["crm_hold", T("10:00")],
    ["crm_in_progress", T("11:30")],
  ], opts({ crm_hold: { pausesSla: false } }));

  assert.equal(sla.holdMinutes, 0);
  assert.equal(sla.holdSince, null);
  const ev = evaluate({ crm: { receivedAt: T("09:00") }, resolvedAt: T("12:00"), sla }, null, T("13:00"));
  assert.equal(ev.handlingMinutes, 180, "nothing is deducted when the flag is off");
});

test("a reopened ticket counts the reopen and drops out of first-call resolution", () => {
  const sla = walk([
    ["crm_received", T("09:00")],
    ["crm_in_progress", T("09:30")],
    ["crm_resolved", T("10:00")],
    ["crm_in_progress", T("11:00")],
    ["crm_resolved", T("11:30")],
  ]);
  assert.equal(sla.reopenCount, 1);
  assert.equal(sla.firstRespondedAt, T("09:30"), "the first response is not re-recorded on reopen");

  // The FCR rule computeCrmStats applies: resolved, not transferred, never reopened.
  const isFcr = (i) => !!i.crm?.resolutionMethod && i.crm.resolutionMethod !== "transfer" && (i.sla?.reopenCount || 0) === 0;
  assert.equal(isFcr({ crm: { resolutionMethod: "remote" }, sla }), false);
  assert.equal(isFcr({ crm: { resolutionMethod: "remote" }, sla: { ...sla, reopenCount: 0 } }), true);
});

test("targets decide met and breached; an open ticket inside its target is neither", () => {
  const targets = { slaFirstResponseMin: 20, slaResolveMin: 120 };
  const sla = walk([["crm_received", T("09:00")], ["crm_in_progress", T("09:30")]]);

  const open = evaluate({ crm: { receivedAt: T("09:00") }, sla }, targets, T("10:00"));
  assert.equal(open.firstResponse.breached, true, "30 minutes against a 20-minute target");
  assert.equal(open.firstResponse.overdueMin, 10);
  assert.equal(open.resolve.met, false, "nothing is met while the ticket is still open");
  assert.equal(open.resolve.breached, false);
  assert.equal(open.resolve.remainingMin, 60);

  const done = evaluate({ crm: { receivedAt: T("09:00") }, resolvedAt: T("10:30"), sla }, targets, T("12:00"));
  assert.equal(done.resolve.met, true, "90 minutes against a 120-minute target");
  assert.equal(done.resolve.remainingMin, 30);

  // No target configured — nothing to judge against.
  assert.equal(evaluate({ crm: { receivedAt: T("09:00") }, sla }, {}, T("10:00")).resolve, null);
});

test("a ticket with no sla record is excluded from the first-response aggregate", () => {
  // Predates the feature: intake and completion are known, the facts in between are not.
  const legacy = { createdAt: T("09:00"), resolvedAt: T("12:00") };
  const ev = evaluate(legacy, { slaFirstResponseMin: 20 }, T("13:00"));

  assert.equal(ev.hasFacts, false);
  assert.equal(ev.firstResponseMinutes, null, "must not read as answered the instant it arrived");
  assert.equal(ev.firstResponse, null, "no fact, no verdict — it cannot be counted as a breach either");
  assert.equal(ev.handlingMinutes, 180, "with no recorded hold the old figure is unchanged");

  // A cleared record (`sla: null`, what the import and seed scripts write) reads the same way.
  assert.equal(evaluate({ ...legacy, sla: null }, { slaFirstResponseMin: 20 }, T("13:00")).hasFacts, false);

  // What computeCrmStats does with it: no sla object, so it never reaches the SLA counters.
  const counted = [legacy, { createdAt: T("09:00"), sla: { firstRespondedAt: T("09:10") } }]
    .filter((i) => i.sla && evaluate(i, null, T("13:00")).firstResponseMinutes != null);
  assert.equal(counted.length, 1);
});

test("an imported ticket answered after it was resolved is not judged", () => {
  // What an import leaves behind: the row is filed today straight into 해결완료, so the create path
  // records a first response now, and only resolvedAt is back-dated to March.
  const imported = {
    createdAt: T("09:00"),
    crm: { receivedAt: "2026-03-02T09:00:00.000Z" },
    resolvedAt: "2026-03-02T10:00:00.000Z",
    sla: { firstRespondedAt: T("09:00"), holdSince: null, holdMinutes: 0, reopenCount: 0 },
  };
  const ev = evaluate(imported, { slaFirstResponseMin: 30 }, T("13:00"));
  assert.equal(ev.firstResponseMinutes, null, "a response recorded after the ticket closed is an artefact");
  assert.equal(ev.firstResponse, null, "and it must not be counted as a breach");
  assert.equal(ev.handlingMinutes, 60, "the handling window itself is still sound");
});

test("a resolvedAt corrected to before the intake yields no figure at all", () => {
  const sla = walk([["crm_received", T("09:00")], ["crm_in_progress", T("09:30")]]);
  const backwards = { crm: { receivedAt: T("12:00") }, resolvedAt: T("10:00"), sla };
  const ev = evaluate(backwards, { slaResolveMin: 120 }, T("13:00"));

  assert.equal(ev.handlingMinutes, null, "zero would be averaged in as a perfectly fast ticket");
  assert.equal(ev.resolve, null, "and it must not be scored as met");
});

test("hold longer than the ticket itself cannot drive handling time to zero", () => {
  // Received Monday 09:00, held from 10:00, really finished Tuesday — but resolvedAt was corrected
  // back to Monday 11:00, leaving a banked hold span longer than the whole window.
  const sla = { firstRespondedAt: T("09:30"), holdSince: null, holdMinutes: 1740, reopenCount: 0 };
  const ev = evaluate({ crm: { receivedAt: T("09:00") }, resolvedAt: T("11:00"), sla }, { slaResolveMin: 60 }, T("13:00"));

  assert.equal(ev.holdMinutes, 120, "the deduction is clamped to the window it comes out of");
  assert.equal(ev.handlingMinutes, null, "a self-contradicting record yields no figure, not a fast zero");
  assert.equal(ev.resolve, null, "and so it cannot score as met");
});

test("creation records the facts a ticket already arrives with", () => {
  // Filed straight into 처리중: it was answered on arrival, and there is no reopen to count.
  const working = applyStatusTransition(null, { newStatus: "crm_in_progress", statusOptions: STATUS_OPTIONS, categoryOf, at: T("09:00") });
  assert.deepEqual(working, { firstRespondedAt: T("09:00"), holdSince: null, holdMinutes: 0, reopenCount: 0 });

  // Filed as 접수: still waiting, so no first response yet.
  const received = applyStatusTransition(null, { newStatus: "crm_received", statusOptions: STATUS_OPTIONS, categoryOf, at: T("09:00") });
  assert.equal(received.firstRespondedAt, null);
});

// ─── Service wiring: issue.sla is written by the server, never by the caller ───
// Loaded against in-memory repositories the same way issueNumberSearch.test.js does, so the
// assertion is on what reaches the store rather than on a re-typed copy of the rule.

const path = require("node:path");
const SERVICE = path.join(__dirname, "..", "src", "services", "issueManagerService.js");
const REPOS = path.join(__dirname, "..", "src", "repositories", "index.js");

// projectId → repos, so one harness serves create, update and the KPI aggregate.
// `issues` is the project's stored set (for computeCrmStats); `taxonomies` carries the SLA targets.
const SRC_DIR = path.join(__dirname, "..", "src") + path.sep;
// Every module under src/ is dropped, not just the service: configService and friends capture
// getRepos when they are first required, so a module left in the cache would keep serving an
// earlier test's fakes and silently answer with the wrong data.
function dropSrcModules() {
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(SRC_DIR)) delete require.cache[key];
  }
}

function loadService({ template = "crm", issues = [], taxonomies = [] } = {}) {
  const servicePath = require.resolve(SERVICE);
  const reposPath = require.resolve(REPOS);
  const savedRepos = require.cache[reposPath];
  dropSrcModules();

  const created = [];
  const patches = [];
  const project = { id: "p1", orgIds: ["org1"], template };
  require.cache[reposPath] = {
    id: reposPath, filename: reposPath, loaded: true,
    exports: {
      getRepos: () => ({
        orgRepo: {
          getProject: async () => project,
          getProjects: async () => [project],
          getOrg: async () => ({ id: "org1", emailLang: "ko" }),
        },
        configRepo: {
          listStatuses: async () => STATUS_OPTIONS,
          listResolutions: async () => [],
          listTaxonomies: async () => taxonomies,
          putTaxonomy: async (orgId, item) => item,
        },
        accountRepo: {
          getAccount: async () => ({ id: "acc1", name: "고객사" }),
          listContacts: async () => [],
          listAccounts: async () => [],
        },
        issueRepo: {
          create: async (orgId, projectId, issue) => { created.push(issue); return { ...issue }; },
          syncAssigneeRefs: async () => {},
          addInvolvedRefs: async () => {},
          listAllByProject: async () => issues.map((i) => ({ ...i })),
          getById: async (orgId, projectId, id) => issues.find((i) => i.id === id) || null,
          update: async (orgId, projectId, id, patch) => { patches.push(patch); return { id, ...patch }; },
          updateWithActivity: async (orgId, projectId, id, patch) => { patches.push(patch); return { id, ...patch }; },
        },
        activityRepo: { record: async () => null },
      }),
    },
  };

  const svc = require(servicePath);
  const restore = () => {
    dropSrcModules();
    if (savedRepos) require.cache[reposPath] = savedRepos;
    else delete require.cache[reposPath];
  };
  return { svc, created, patches, restore };
}

// The service is chatty with webhooks and triggers on every write; none of that is under test.
function withQuietDispatch(fn) {
  return async () => {
    process.env.DISABLE_LEGACY_WEBHOOK_DISPATCH = "true";
    try { await fn(); } finally { delete process.env.DISABLE_LEGACY_WEBHOOK_DISPATCH; }
  };
}

test("createIssue ignores a client-supplied sla and records its own", withQuietDispatch(async () => {
  const { svc, created, restore } = loadService();
  try {
    await svc.createIssue("p1", {
      title: "청구서 출력이 안 됩니다",
      status: "crm_in_progress",
      accountId: "acc1",
      createdAt: T("09:00"),
      crm: { receivedAt: T("09:00") },
      // What an attacker would send to fake a flawless SLA record.
      sla: { firstRespondedAt: T("08:00"), holdSince: null, holdMinutes: 9999, reopenCount: 0 },
    }, "tester");

    assert.equal(created.length, 1);
    const sla = created[0].sla;
    assert.equal(sla.holdMinutes, 0, "the supplied hold time is thrown away");
    assert.equal(sla.firstRespondedAt, T("09:00"), "the server records intake time, not the supplied one");
    assert.equal(sla.reopenCount, 0);
  } finally {
    restore();
  }
}));

test("a non-CRM project keeps no sla at all", withQuietDispatch(async () => {
  const { svc, created, restore } = loadService({ template: "default" });
  try {
    await svc.createIssue("p1", { title: "일반 이슈", status: "in_progress", sla: { holdMinutes: 5 } }, "tester");
    assert.equal(created.length, 1);
    assert.equal(created[0].sla, undefined);
  } finally {
    restore();
  }
}));

// Drives updateIssue and returns the patch that reached the repository.
async function applyUpdate(svc, patches, oldData, updates) {
  await svc.updateIssue("p1", oldData.id, updates, oldData, "tester", { userId: "u1", type: "human" });
  return patches[patches.length - 1];
}

const TICKET = {
  id: "i1", projectId: "p1", code: "CS-1", title: "티켓", status: "crm_received",
  createdAt: T("09:00"), crm: { receivedAt: T("09:00") },
  sla: { firstRespondedAt: null, holdSince: null, holdMinutes: 0, reopenCount: 0 },
};

test("updateIssue records the facts of the transition and ignores a supplied sla", withQuietDispatch(async () => {
  const { svc, patches, restore } = loadService({ issues: [TICKET] });
  try {
    // 접수 → 처리중: first response recorded, and the forged record in the body is dropped.
    const answered = await applyUpdate(svc, patches, TICKET, {
      status: "crm_in_progress",
      sla: { firstRespondedAt: T("00:00"), holdSince: null, holdMinutes: 9999, reopenCount: 7 },
    });
    assert.equal(answered.sla.holdMinutes, 0, "the supplied hold time never reaches the store");
    assert.equal(answered.sla.reopenCount, 0, "nor the supplied reopen count");
    assert.ok(answered.sla.firstRespondedAt, "the server recorded its own first response");

    // → 보류: the clock stops.
    const working = { ...TICKET, status: "crm_in_progress", sla: answered.sla };
    const held = await applyUpdate(svc, patches, working, { status: "crm_hold" });
    assert.ok(held.sla.holdSince, "entering the pausing status opens a hold span");

    // → 처리중 again: the span is banked. The fake clock is the service's own `now`, so the span
    // is whatever elapsed during the test — what matters is that it is banked and closed.
    const onHold = { ...working, status: "crm_hold", sla: { ...held.sla, holdSince: T("09:00") } };
    const resumed = await applyUpdate(svc, patches, onHold, { status: "crm_in_progress" });
    assert.equal(resumed.sla.holdSince, null, "leaving it closes the span");
    assert.ok(resumed.sla.holdMinutes > 0, "and banks the minutes it lasted");

    // 해결완료 → 처리중: a reopen.
    const done = { ...working, status: "crm_resolved", resolvedAt: T("11:00"), sla: answered.sla };
    const reopened = await applyUpdate(svc, patches, done, { status: "crm_in_progress" });
    assert.equal(reopened.sla.reopenCount, 1);

    // An edit that does not move the status leaves the record alone.
    const renamed = await applyUpdate(svc, patches, working, { title: "제목만 바꿈" });
    assert.equal("sla" in renamed, false);
  } finally {
    restore();
  }
}));

// ─── The KPI aggregate, over a fixed ticket set ───

const RECEPTION_TAXONOMY = [{
  key: "reception_type",
  items: [
    { key: "fault", isFault: true, slaFirstResponseMin: 20, slaResolveMin: 120 },
    { key: "inquiry" },
  ],
}, {
  key: "resolution_method",
  items: [{ key: "remote" }, { key: "transfer", isTransfer: true }],
}];

// Everything is received this month so the default month window catches it.
const ym = new Date().toISOString().slice(0, 7);
const D = (day, hhmm) => `${ym}-${String(day).padStart(2, "0")}T${hhmm}:00.000Z`;

const KPI_TICKETS = [
  // 1. held for 60 of its 210 minutes → handling 150 (target 120 breached), answered in 30 (also breached).
  {
    id: "k1", projectId: "p1", status: "crm_resolved", createdAt: D(2, "09:00"),
    crm: { receivedAt: D(2, "09:00"), receptionType: "fault", resolutionMethod: "remote" },
    resolvedAt: D(2, "12:30"),
    sla: { firstRespondedAt: D(2, "09:30"), holdSince: null, holdMinutes: 60, reopenCount: 0 },
  },
  // 2. reopened once — out of first-call resolution, resolved in 60 (target met).
  {
    id: "k2", projectId: "p1", status: "crm_resolved", createdAt: D(3, "09:00"),
    crm: { receivedAt: D(3, "09:00"), receptionType: "fault", resolutionMethod: "remote" },
    resolvedAt: D(3, "10:00"),
    sla: { firstRespondedAt: D(3, "09:10"), holdSince: null, holdMinutes: 0, reopenCount: 1 },
  },
  // 3. legacy: no sla record at all.
  {
    id: "k3", projectId: "p1", status: "crm_resolved", createdAt: D(4, "09:00"),
    crm: { receivedAt: D(4, "09:00"), receptionType: "fault", resolutionMethod: "remote" },
    resolvedAt: D(4, "10:00"),
  },
  // 4. resolvedAt corrected to before intake — no figure.
  {
    id: "k4", projectId: "p1", status: "crm_resolved", createdAt: D(5, "12:00"),
    crm: { receivedAt: D(5, "12:00"), receptionType: "inquiry", resolutionMethod: "remote" },
    resolvedAt: D(5, "10:00"),
    sla: { firstRespondedAt: D(5, "12:10"), holdSince: null, holdMinutes: 0, reopenCount: 0 },
  },
  // 5. imported: answered "after" it was resolved.
  {
    id: "k5", projectId: "p1", status: "crm_resolved", createdAt: D(6, "09:00"),
    crm: { receivedAt: D(6, "09:00"), receptionType: "fault", resolutionMethod: "remote" },
    resolvedAt: D(6, "10:00"),
    sla: { firstRespondedAt: D(28, "09:00"), holdSince: null, holdMinutes: 0, reopenCount: 0 },
  },
];

test("computeCrmStats reads the recorded facts and refuses the unjudgeable ones", withQuietDispatch(async () => {
  const { svc, restore } = loadService({ issues: KPI_TICKETS, taxonomies: RECEPTION_TAXONOMY });
  try {
    const stats = await svc.computeCrmStats("p1", ym, "org1");

    assert.equal(stats.totals.received, 5, "every ticket counts as received, records or not");
    assert.equal(stats.totals.resolved, 5);

    // Averages: #1 150 (210 minus the 60 it spent on hold), #2 60, #3 60, #5 60 — mean 82.5.
    // #4 contributes nothing at all rather than a floored zero.
    assert.equal(stats.avgResolutionMinutes, 83, "hold is out, and the backwards ticket is not averaged in");

    // First response: #1 30 and #2 10. #3 has no record, #4 no figure, #5 is an import artefact.
    assert.equal(stats.avgFirstResponseMinutes, 20, "only the two tickets with a usable record");
    assert.deepEqual(stats.sla.firstResponse, { met: 1, breached: 1, rate: 50 }, "#2 answered in 10, #1 in 30 against a 20-minute target");
    // Resolution: #1 breached (150 > 120), #2 and #5 met. #3 has no facts and #4 no figure, and
    // the 문의 type carries no target anyway.
    assert.deepEqual(stats.sla.resolve, { met: 2, breached: 1, rate: 66.7 });

    // First-call resolution: resolved, not transferred, never reopened — only #2 (reopened) is out.
    assert.equal(stats.firstCallResolution.count, 4);
    assert.deepEqual(stats.reopen, { count: 1, rate: 20 });
  } finally {
    restore();
  }
}));

// ─── The raw write route ───
// PUT /manage/issues/:projectId/:issueId/raw hands the body to the repository unchanged, which is
// what the import scripts need — so the guard against a forged record has to sit in the handler.

test("the raw update route cannot be used to forge sla", withQuietDispatch(async () => {
  const { patches, restore } = loadService({ issues: [TICKET] });
  try {
    const controller = require(path.join(__dirname, "..", "src", "controllers", "issueController.js"));
    const req = {
      params: { projectId: "p1", issueId: "i1" },
      activeOrgId: "org1",
      body: { title: "kept", sla: { firstRespondedAt: T("09:01"), holdSince: null, holdMinutes: 0, reopenCount: 0 } },
    };
    let sent = null;
    await controller.updateIssueRaw(req, { json: (payload) => { sent = payload; } }, (e) => { throw e; });

    assert.ok(sent && sent.success);
    const patch = patches[patches.length - 1];
    assert.equal(patch.title, "kept", "the rest of the body still goes through");
    assert.equal("sla" in patch, false, "the forged record never reaches the store");
    assert.equal("sla" in req.body, true, "the caller's object is left alone — the copy is what is written");
  } finally {
    restore();
  }
}));

test("the service function itself still writes sla, so imports can clear it", withQuietDispatch(async () => {
  const { svc, patches, restore } = loadService({ issues: [TICKET] });
  try {
    // What import-crm-csv.js and seed-crm-samples.js do with a back-dated row.
    await svc.updateIssueRaw("p1", "i1", { resolvedAt: T("11:00"), sla: null });
    const patch = patches[patches.length - 1];
    assert.equal(patch.sla, null, "cleared, so the row reads as 'no data' like a legacy ticket");
  } finally {
    restore();
  }
}));

// ─── Taxonomy SLA targets ───

test("SLA targets are validated and stored as numbers", withQuietDispatch(async () => {
  const { restore } = loadService();
  try {
    const configController = require(path.join(__dirname, "..", "src", "controllers", "configController.js"));
    // validateTaxItems is not exported — it runs inside putTaxonomy, so the handler is driven.
    const save = async (item) => {
      const items = [item];
      let failed = null;
      const req = { activeOrgId: "org1", headers: {}, body: { key: "reception_type", label: { ko: "접수유형" }, items } };
      await configController.putTaxonomy(req, { json: () => {} }, (e) => { failed = e; });
      return { failed, item: items[0] };
    };

    const good = await save({ key: "fault", label: "장애", slaFirstResponseMin: "30", slaResolveMin: 240 });
    assert.equal(good.failed, null);
    assert.equal(good.item.slaFirstResponseMin, 30, "a form's string is stored as a number");
    assert.equal(typeof good.item.slaFirstResponseMin, "number");

    const cleared = await save({ key: "fault", label: "장애", slaResolveMin: "" });
    assert.equal(cleared.failed, null);
    assert.equal("slaResolveMin" in cleared.item, false, "an empty value clears the target");

    // 0 and negatives are not durations, a word is not a number, and one year is the ceiling.
    for (const bad of [0, -5, "abc", 525601]) {
      const res = await save({ key: "fault", label: "장애", slaResolveMin: bad });
      assert.ok(res.failed, `${bad} must be refused`);
      assert.equal(res.failed.statusCode, 400);
    }
  } finally {
    restore();
  }
}));
