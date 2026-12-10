// Standalone smoke test, run against a started server (start.js).
//
//   STANDALONE_TOKEN=<admin JWT> node smoke.mjs http://127.0.0.1:<port>
//
// The token is what the app injects into its window (README "로그인 없음"); scripts/run-package.mjs
// signs one from the ready line. Checks: web + health/ready → org → seeded guide project → create
// issue → attachment via presigned PUT/GET → attachment via server-side multipart → editor image →
// a new org (its creator is owner and master), archived and deleted → negative checks on the local
// S3 endpoint and the Host guard.
// Exits non-zero on the first failed step; prints one line per step.
const BASE = process.argv[2] || "http://127.0.0.1:4310";
let token = process.env.STANDALONE_TOKEN || null;
let orgId = null;
let orgList = [];

function step(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
  if (!ok) process.exit(1);
}

async function api(method, path, body, extra = {}) {
  const headers = { ...(extra.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (orgId) headers["X-Org-Id"] = orgId;
  let payload = body;
  if (body && !(body instanceof FormData)) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  const res = await fetch(BASE + path, { method, headers, body: payload });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

const t = performance.now();

// 0. Same-origin web + health + readiness.
{
  const r = await fetch(BASE + "/");
  const html = await r.text();
  step("GET / serves web/dist index.html", r.status === 200 && html.includes("<div id=\"app\""), `${r.status}`);
  const h = await api("GET", "/health");
  step("GET /health", h.status === 200);
  const ready = await api("GET", "/api/ready");
  step("GET /api/ready checks Postgres, not DynamoDB", ready.status === 200 && ready.json?.data?.checks?.postgres === "ok",
    JSON.stringify(ready.json?.data?.checks));
}

// 1. No login screen: the admin exists, setup is done, and the app's token is accepted.
{
  const s = await api("GET", "/api/auth/setup-status");
  step("setup already done (no signup screen)", s.json?.data?.needsSetup === false, JSON.stringify(s.json?.data));
  step("token provided", !!token);
  const me = await api("GET", "/api/auth/me");
  step("GET /api/auth/me with the app token", me.status === 200, `${me.status} ${me.json?.data?.userId || me.json?.data?.UserID || ""}`);
  const o = await api("GET", "/api/orgs/me");
  const orgs = o.json?.data?.orgs || o.json?.data || [];
  orgList = Array.isArray(orgs) ? orgs : [];
  orgId = (orgList.find((x) => x?.slug !== "_") || orgList[0])?.orgId;
  step("GET /api/orgs/me", o.status === 200 && !!orgId, `orgId=${orgId}`);
}

// 3. Project (seeded GUIDE) + issue.
let projectId;
let issue;
{
  // The server reports ready only after the first-run seed has finished.
  // A new install has the guide in the admin's own org (starter projects); data from 0.1.4–0.1.7
  // has it in the system org ("_"), and data from older packages in its own org again.
  const sys = orgList.find((x) => x?.slug === "_");
  let projects = (await api("GET", "/api/manage/projects")).json?.data || [];
  if (!projects.some((x) => x.prefix === "GUIDE") && sys) {
    orgId = sys.orgId;
    projects = (await api("GET", "/api/manage/projects")).json?.data || [];
  }
  const guide = projects.find((x) => x.prefix === "GUIDE") || projects[0];
  projectId = guide?.id;
  step("seeded project exists", !!projectId, `${projects.length} project(s), using ${guide?.prefix}`);
  const seeded = await api("GET", `/api/manage/issues/project/${projectId}?pageSize=5`);
  step("seeded guide issues listed", seeded.status === 200 && (seeded.json?.data?.total || 0) >= 23, `total=${seeded.json?.data?.total}`);
  const r = await api("POST", "/api/manage/issues", {
    projectId, title: "Standalone smoke issue", description: "created by smoke.mjs",
    type: "task", priority: "medium", status: "backlog",
  });
  issue = r.json?.data;
  step("POST /api/manage/issues", r.status === 201 || r.status === 200, `${r.status} code=${issue?.code}`);
  // Status change runs the DynamoDB-only git hook; it must fail quietly, not break the update.
  const t0 = performance.now();
  const blank = await api("PATCH", `/api/manage/issues/${projectId}/${issue.id}`, { status: "done" });
  step("done without a resolution is refused", blank.status === 400 && blank.json?.error?.code === "RESOLUTION_REQUIRED", `${blank.status}`);
  const done = await api("PATCH", `/api/manage/issues/${projectId}/${issue.id}`, { status: "done", resolution: "done" });
  step("PATCH status → done with a resolution", done.status === 200 && done.json?.data?.status === "done", `${done.status} ${Math.round(performance.now() - t0)} ms`);
}

// 4. Attachment, presigned flow (what the browser does).
const bytes = new TextEncoder().encode("hello standalone 단독버전 " + new Date().toISOString());
let presignedGetUrl;
{
  const r = await api("POST", `/api/manage/issues/${projectId}/${issue.id}/attachments/upload-urls`, {
    files: [{ fileName: "hello.txt", fileSize: bytes.length, contentType: "text/plain" }],
  });
  const up = r.json?.data?.[0];
  step("POST attachments/upload-urls", r.status === 200 && !!up?.uploadUrl, up?.uploadUrl?.split("?")[0]);
  step("upload URL is same-origin", up.uploadUrl.startsWith(BASE + "/_s3/"));
  const put = await fetch(up.uploadUrl, { method: "PUT", body: bytes, headers: { "Content-Type": "text/plain" } });
  step("PUT presigned upload URL", put.status === 200, `${put.status}`);
  const d = await api("GET", `/api/manage/issues/${projectId}/${issue.id}/attachments/${up.id}/url`);
  presignedGetUrl = d.json?.data?.url;
  step("GET attachment download URL", d.status === 200 && !!presignedGetUrl);
  const g = await fetch(presignedGetUrl);
  const back = new Uint8Array(await g.arrayBuffer());
  step("GET presigned download, bytes match", g.status === 200 && Buffer.compare(Buffer.from(back), Buffer.from(bytes)) === 0,
    `${g.status} ${g.headers.get("content-type")} ${back.length}B`);
}

// 5. Attachment, server-side multipart (api → S3 PutObject with a header-signed request).
{
  const fd = new FormData();
  fd.append("files", new Blob([bytes], { type: "application/octet-stream" }), "direct.bin");
  const r = await api("POST", `/api/manage/issues/${projectId}/${issue.id}/attachments`, fd);
  const att = r.json?.data?.[0];
  step("POST attachments (multipart, server PutObject)", r.status === 200 && !!att?.s3Key, `${r.status}`);
  const d = await api("GET", `/api/manage/issues/${projectId}/${issue.id}/attachments/${att.id}/url`);
  const g = await fetch(d.json.data.url);
  step("download multipart attachment", g.status === 200 && (await g.arrayBuffer()).byteLength === bytes.length, `${g.status}`);
  const del = await api("DELETE", `/api/manage/issues/${projectId}/${issue.id}/attachments/${att.id}`);
  // The controller deletes the object fire-and-forget after answering, so poll briefly.
  let gone;
  for (let i = 0; i < 20; i++) {
    gone = await fetch(d.json.data.url);
    if (gone.status === 404) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  step("DELETE attachment (server DeleteObjects) removes the file", del.status === 200 && gone.status === 404, `${del.status} → ${gone.status}`);
}

// 5b. Editor image: presigned PUT, then the unsigned public-read URL stored in issue bodies.
{
  const r = await api("POST", "/api/manage/editor/image-upload", { fileName: "pixel.png", contentType: "image/png" });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const put = await fetch(r.json.data.uploadUrl, { method: "PUT", body: png, headers: { "Content-Type": "image/png" } });
  const view = await fetch(r.json.data.viewUrl);
  step("editor image upload + public view URL", put.status === 200 && view.status === 200 && view.headers.get("content-type") === "image/png",
    `${put.status}/${view.status} ${r.json.data.viewUrl.replace(BASE, "")}`);
}

// 6. Organizations. The person who installed this runs every org on it: the one they create is
// theirs (owner and master, not a stand-in), and they can archive it and then delete it for good.
{
  const slug = `smoke-${Date.now().toString(36)}`;
  const c = await api("POST", "/api/orgs", { slug, name: "Smoke org" });
  const made = c.json?.data;
  step("POST /api/orgs", c.status === 201 && !!made?.id, `${c.status} ${made?.id || ""}`);
  const mine = (await api("GET", "/api/orgs/me")).json?.data;
  const entry = (Array.isArray(mine) ? mine : mine?.orgs || []).find((m) => m.orgId === made.id);
  step("creator is owner and master of the new org",
    entry?.orgRole === "owner" && entry?.userRole === "master" && entry?.standIn !== true,
    `orgRole=${entry?.orgRole} userRole=${entry?.userRole} standIn=${entry?.standIn === true}`);
  const early = await api("POST", `/api/orgs/${made.id}/purge`, {});
  step("delete refused before the org is archived", early.status === 400 && early.json?.error?.code === "ORG_NOT_ARCHIVED", `${early.status}`);
  const a = await api("PATCH", `/api/orgs/${made.id}/archive`, { archived: true });
  step("PATCH /api/orgs/:id/archive", a.status === 200 && a.json?.data?.archived === true, `${a.status}`);
  const preview = await api("GET", `/api/orgs/${made.id}/purge-preview`);
  step("GET /api/orgs/:id/purge-preview", preview.status === 200, `${preview.status}`);
  let cursor = null;
  let done = false;
  for (let i = 0; i < 50 && !done; i++) {
    const p = await api("POST", `/api/orgs/${made.id}/purge`, cursor ? { cursor } : {});
    if (p.status !== 200) step("POST /api/orgs/:id/purge", false, `${p.status} ${JSON.stringify(p.json?.error || {})}`);
    done = p.json?.data?.done === true;
    cursor = p.json?.data?.cursor || null;
  }
  step("POST /api/orgs/:id/purge runs to the end (backup in the local store first)", done);
  const all = (await api("GET", "/api/orgs")).json?.data || [];
  step("the deleted org is gone from the list", !all.some((o) => o.id === made.id), `${all.length} org(s) left`);
  const after = (await api("GET", "/api/orgs/me")).json?.data;
  step("and from the creator's orgs", !(Array.isArray(after) ? after : after?.orgs || []).some((m) => m.orgId === made.id));
}

// 7. The local S3 endpoint refuses unsigned or tampered requests.
{
  const u = new URL(presignedGetUrl);
  const unsigned = await fetch(u.origin + u.pathname);
  step("unsigned GET refused", unsigned.status === 403, `${unsigned.status}`);
  u.searchParams.set("X-Amz-Signature", "0".repeat(64));
  const tampered = await fetch(u);
  step("tampered signature refused", tampered.status === 403, `${tampered.status}`);
  const traversal = await fetch(BASE + "/_s3/standalone/..%2F..%2Fsecrets.json");
  step("path traversal refused", traversal.status === 400 || traversal.status === 403, `${traversal.status}`);
}

// 8. Only the one origin: another Host value (DNS rebinding, localhost alias) is refused.
{
  const port = new URL(BASE).port;
  const http = await import("node:http");
  const status = await new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: "/health", headers: { Host: `evil.example:${port}` } }, (res) => { res.resume(); resolve(res.statusCode); })
      .on("error", reject);
  });
  step("foreign Host header refused", status === 421, `${status}`);
}

console.log(`ALL PASS in ${Math.round(performance.now() - t)} ms`);
