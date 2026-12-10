// The `.itk` transfer format: what a file may contain and the validation every import goes through.
//
// An `.itk` file is a zip, built and opened in the browser (the bytes never pass through the API, so
// Lambda's 6 MB body limit does not apply to them). Layout:
//
//   manifest.json          format, version, kind, sections, the list of bundled files
//   data/<section>.json    one JSON document per section (`issues`, `people`)
//   files/<id>/<name>      one bundled file per manifest entry
//
// The wire form the API accepts is the same data unzipped: `{ manifest, issues, people }`.
//
// Later stages extend this without a version bump: a new domain is a new `kind` plus new sections
// (`project`, `documents`, `crm`, `users`, `teams`). A reader ignores sections it does not know and
// refuses a `kind` it cannot import. `formatVersion` changes only when an existing field changes
// meaning, because that is the one case an old reader cannot detect by itself.
//
// web/src/utils/itkValidate.ts is the same validator for the preview shown before anything is sent.
// Keep them in step: api/test/fixtures/itk-validation-cases.json runs against both. Only this one is
// a security boundary.
//
// Everything here treats the input as hostile: the file comes from outside and is edited freely.
// Nothing is merged or spread — each accepted field is read by name, so unknown keys (including
// `__proto__`, PK/SK or orgId) never reach a stored record.

const crypto = require("crypto");

const FORMAT = "itk";
const FORMAT_VERSION = 1;
const IMPORTABLE_KINDS = new Set(["issue"]);

const LIMITS = {
  // Below Lambda's 6 MB request/response limit, with room for the envelope.
  PAYLOAD_BYTES: 5 * 1024 * 1024,
  // A DynamoDB item tops out at 400 KB and an issue carries its comments inline.
  ISSUE_BYTES: 380 * 1024,
  // Sized so a commit finishes well inside Lambda's ~29 s.
  ISSUES: 101,
  COMMENTS_PER_ISSUE: 500,
  COMMENTS_TOTAL: 2000,
  PEOPLE: 500,
  FILES: 500,
  FILES_PER_OWNER: 10,
  TAGS: 50,
  LINKS_PER_ISSUE: 100,
  // Every link is a write of its own, and all of them must fit the commit's deadline.
  LINKS_TOTAL: 500,
  CUSTOM_FIELDS: 64,
  DEPTH: 16,
  TITLE: 500,
  DESCRIPTION: 256 * 1024,
  COMMENT: 64 * 1024,
  SHORT_TEXT: 200,
  NOTE: 1000,
  URL: 2048,
};

// A whole project. It travels in pieces, so these bound the file rather than one request: each piece
// is still held to LIMITS (one chunk = at most CHUNK_ISSUES issues and CHUNK_BYTES).
const PROJECT_LIMITS = {
  ISSUES: 20000,
  COMMENTS_TOTAL: 200000,
  PEOPLE: 2000,
  FILES: 20000,
  LINKS_TOTAL: 50000,
  RELEASES: 2000,
  CHUNKS: 2000,
  CHUNK_ISSUES: 150,
  CHUNK_BYTES: 5 * 1024 * 1024,
  CHUNK_FILES: 500,
  LINK_BATCH: 200,
};

// A set of documents. Bodies, versions and comments travel as separate records so one long history
// cannot outgrow a chunk.
const DOCS_LIMITS = {
  DOCS: 5000,
  VERSIONS_PER_DOC: 200,
  VERSIONS_TOTAL: 50000,
  COMMENTS_PER_DOC: 1000,
  COMMENTS_TOTAL: 100000,
  REACTIONS_PER_DOC: 2000,
  PEOPLE: 2000,
  FILES: 20000,
  CHUNKS: 2000,
  CHUNK_DOCS: 150,
  CHUNK_RECORDS: 1000,
  CHUNK_BYTES: 5 * 1024 * 1024,
  CHUNK_FILES: 500,
  // A DynamoDB item tops out at 400 KB, and a document or a version is one item.
  RECORD_BYTES: 380 * 1024,
  SUMMARY: 300,
  COMMENT: 5000,
  TREE_DEPTH: 64,
  ORDER: 1e15,
};

// A CRM project's customers. They travel in the header, which is held to PAYLOAD_BYTES, so these
// stay well under it; the import writes them in batches of BATCH records (an account or a contact).
const CRM_LIMITS = {
  ACCOUNTS: 2000,
  CONTACTS: 10000,
  CONTACTS_PER_ACCOUNT: 500,
  PHONES: 10,
  SERVICE_TYPES: 50,
  BATCH: 200,
};

const PRIORITIES = ["urgent", "critical", "high", "medium", "low"];
// What is kept of a person the importer did not map to a member. Default first.
const PERSONAL_DATA_MODES = ["name_only", "name_email", "anonymize"];
const LINK_RELATIONS = new Set(["blocks", "blocked-by", "duplicates", "duplicated-by", "relates-to"]);

// The excluded names are object members: a reference is used as a key, and these would find something.
const REF_RE = /^(?!(?:__proto__|constructor|prototype)$)[A-Za-z0-9_-]{1,64}$/;
// Option keys are whatever an org configured, Korean included. They are only ever compared against
// the target's own list.
const KEY_RE = /^[\p{L}\p{N}_.-]{1,64}$/u;
const FIELD_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const EMAIL_RE = /^[^\s@]{1,128}@[^\s@]{1,128}$/;
const CONTENT_TYPE_RE = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i;
// The number at the end of an issue code is incremented during an import. Past nine digits it stops
// being a safe integer to count from, and no real tracker gets there.
const UNUSABLE_CODE_RE = /-\d{10,}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
// One directory per bundled file, a single flat name inside it, no way to climb out.
const FILE_PATH_RE = /^files\/[A-Za-z0-9_-]{1,64}\/[^/\\\0]{1,200}$/;
// Tabs and newlines are content; other control characters are only ever an attack or a corrupt file.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

function fail(errorCode, detail, statusCode = 400) {
  return Object.assign(new Error(errorCode), { statusCode, errorCode, detail });
}
const invalid = (detail) => fail("ITK_INVALID", detail);
const tooLarge = (detail) => fail("ITK_TOO_LARGE", detail, 413);

function isObj(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function text(v, max, path, { required = false, fallback = "" } = {}) {
  if (v === undefined || v === null) {
    if (required) throw invalid(`${path}: required`);
    return fallback;
  }
  if (typeof v !== "string") throw invalid(`${path}: must be a string`);
  const s = v.replace(CONTROL_RE, "");
  if (s.length > max) throw tooLarge(`${path}: longer than ${max} characters`);
  if (required && !s.trim()) throw invalid(`${path}: required`);
  return s;
}

function list(v, max, path) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw invalid(`${path}: must be an array`);
  if (v.length > max) throw tooLarge(`${path}: more than ${max} entries`);
  return v;
}

function ref(v, path) {
  if (typeof v !== "string" || !REF_RE.test(v)) throw invalid(`${path}: invalid reference`);
  return v;
}

function optRef(v, path) {
  return v === undefined || v === null || v === "" ? null : ref(v, path);
}

function key(v, path, { required = false } = {}) {
  if (v === undefined || v === null || v === "") {
    if (required) throw invalid(`${path}: required`);
    return "";
  }
  if (typeof v !== "string" || !KEY_RE.test(v)) throw invalid(`${path}: invalid key`);
  return v;
}

// An unusable timestamp is not worth refusing a file over: the record falls back to import time.
function timestamp(v) {
  if (typeof v !== "string" || v.length > 40) return null;
  const ms = Date.parse(v);
  if (!Number.isFinite(ms) || ms > Date.now() + 86400000) return null;
  return new Date(ms).toISOString();
}

// A calendar date, optionally with a time. The date part is checked by round trip, because
// Date.parse rolls an impossible day such as 02-31 over into March instead of refusing it.
function isStrictDate(v) {
  if (typeof v !== "string" || v.length > 40) return false;
  const m = DATE_RE.exec(v);
  if (!m || !Number.isFinite(Date.parse(v))) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function dateOnly(v, path) {
  if (v === undefined || v === null || v === "") return "";
  if (!isStrictDate(v)) throw invalid(`${path}: invalid date`);
  return v;
}

const isEmail = (v) => typeof v === "string" && v.length <= LIMITS.SHORT_TEXT && EMAIL_RE.test(v);
const isOptionKey = (v) => typeof v === "string" && KEY_RE.test(v);
const isFieldKey = (v) => typeof v === "string" && FIELD_KEY_RE.test(v);
const isUsableCode = (v) => !UNUSABLE_CODE_RE.test(String(v || ""));
const isContentType = (v) => typeof v === "string" && CONTENT_TYPE_RE.test(v);
const stripControl = (v) => String(v == null ? "" : v).replace(CONTROL_RE, "");

// One rule for a bundled file's name, wherever it arrives from, since the storage key is derived
// from it at both prepare and commit and the two must agree.
function cleanFileName(v, path) {
  const name = text(v, LIMITS.SHORT_TEXT, path, { required: true });
  if (/[/\\]/.test(name) || name === "." || name === "..") throw invalid(`${path}: not an allowed file name`);
  return name;
}

// An iterative walk, because the next thing done with the payload (JSON.stringify) is recursive and
// a 5 MB document of nested brackets would overflow the stack there.
function assertDepth(root) {
  const stack = [[root, 1]];
  while (stack.length) {
    const [node, depth] = stack.pop();
    if (node === null || typeof node !== "object") continue;
    if (depth > LIMITS.DEPTH) throw tooLarge(`nesting deeper than ${LIMITS.DEPTH}`);
    for (const child of Array.isArray(node) ? node : Object.values(node)) stack.push([child, depth + 1]);
  }
}

// Kinds whose content is not one issue tree with its files listed in the manifest.
const CONTAINER_KINDS = new Set(["project", "docs", "org"]);

function parseManifest(raw, kinds = IMPORTABLE_KINDS) {
  if (!isObj(raw)) throw invalid("manifest: required");
  if (raw.format !== FORMAT) throw invalid("manifest.format: not an .itk file");
  if (!Number.isInteger(raw.formatVersion)) throw invalid("manifest.formatVersion: required");
  if (raw.formatVersion !== FORMAT_VERSION) {
    throw fail("ITK_VERSION_UNSUPPORTED", `${raw.formatVersion}`);
  }
  if (!kinds.has(raw.kind)) {
    throw fail("ITK_KIND_UNSUPPORTED", text(raw.kind, LIMITS.SHORT_TEXT, "manifest.kind"));
  }
  const source = isObj(raw.source) ? raw.source : {};
  return {
    format: FORMAT,
    formatVersion: raw.formatVersion,
    kind: raw.kind,
    exportId: text(raw.exportId, LIMITS.SHORT_TEXT, "manifest.exportId", { required: true }),
    exportedAt: timestamp(raw.exportedAt),
    exportedBy: optRef(raw.exportedBy, "manifest.exportedBy"),
    root: CONTAINER_KINDS.has(raw.kind) ? null : ref(raw.root, "manifest.root"),
    source: {
      orgSlug: text(source.orgSlug, LIMITS.SHORT_TEXT, "manifest.source.orgSlug"),
      orgName: text(source.orgName, LIMITS.SHORT_TEXT, "manifest.source.orgName"),
    },
    files: CONTAINER_KINDS.has(raw.kind) ? [] : list(raw.files, LIMITS.FILES, "manifest.files").map(parseFile),
  };
}

function parseFile(raw, i) {
  const path = `manifest.files[${i}]`;
  if (!isObj(raw)) throw invalid(`${path}: must be an object`);
  const id = ref(raw.id, `${path}.id`);
  const filePath = text(raw.path, LIMITS.SHORT_TEXT + 80, `${path}.path`, { required: true });
  if (!FILE_PATH_RE.test(filePath) || filePath.split("/").includes("..") || !filePath.startsWith(`files/${id}/`)) {
    throw invalid(`${path}.path: not an allowed location`);
  }
  const name = cleanFileName(raw.name, `${path}.name`);
  if (!Number.isSafeInteger(raw.size) || raw.size < 0) throw invalid(`${path}.size: invalid`);
  const contentType = text(raw.contentType, LIMITS.SHORT_TEXT, `${path}.contentType`) || "application/octet-stream";
  if (!CONTENT_TYPE_RE.test(contentType)) throw invalid(`${path}.contentType: invalid`);
  const role = raw.role === "inline" ? "inline" : "attachment";
  const originalUrl = role === "inline" ? text(raw.originalUrl, LIMITS.URL, `${path}.originalUrl`, { required: true }) : "";
  if (role === "inline" && !/^https?:\/\//i.test(originalUrl)) throw invalid(`${path}.originalUrl: invalid`);
  return { id, path: filePath, name, size: raw.size, contentType, role, originalUrl };
}

function parsePerson(raw, i) {
  const path = `people[${i}]`;
  if (!isObj(raw)) throw invalid(`${path}: must be an object`);
  const email = text(raw.email, LIMITS.SHORT_TEXT, `${path}.email`).trim();
  if (email && !EMAIL_RE.test(email)) throw invalid(`${path}.email: invalid`);
  return {
    ref: ref(raw.ref, `${path}.ref`),
    name: text(raw.name, LIMITS.SHORT_TEXT, `${path}.name`).trim(),
    email,
  };
}

function parseCustomFields(raw, path) {
  if (raw === undefined || raw === null) return {};
  if (!isObj(raw)) throw invalid(`${path}: must be an object`);
  const keys = Object.keys(raw);
  if (keys.length > LIMITS.CUSTOM_FIELDS) throw tooLarge(`${path}: more than ${LIMITS.CUSTOM_FIELDS} fields`);
  const out = {};
  for (const k of keys) {
    if (!FIELD_KEY_RE.test(k)) throw invalid(`${path}: invalid field key`);
    const v = raw[k];
    if (typeof v === "string") out[k] = text(v, LIMITS.NOTE, `${path}.${k}`);
    else if (typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (Array.isArray(v) && v.length <= LIMITS.TAGS && v.every((x) => typeof x === "string")) {
      out[k] = v.map((x, j) => text(x, LIMITS.SHORT_TEXT, `${path}.${k}[${j}]`));
    } else if (v !== null) throw invalid(`${path}.${k}: unsupported value`);
  }
  return out;
}

function parseFileRefs(raw, path, fileIds) {
  return list(raw, LIMITS.FILES_PER_OWNER, path).map((f, i) => {
    const id = ref(isObj(f) ? f.file : undefined, `${path}[${i}].file`);
    if (!fileIds.has(id)) throw invalid(`${path}[${i}].file: not in the file list`);
    return id;
  });
}

function parseComment(raw, path, ctx) {
  if (!isObj(raw)) throw invalid(`${path}: must be an object`);
  return {
    ref: ref(raw.ref, `${path}.ref`),
    parentRef: optRef(raw.parentRef, `${path}.parentRef`),
    author: optRef(raw.author, `${path}.author`),
    content: text(raw.content, LIMITS.COMMENT, `${path}.content`),
    createdAt: timestamp(raw.createdAt),
    agentVisible: raw.agentVisible !== false,
    mentions: list(raw.mentions, LIMITS.PEOPLE, `${path}.mentions`).map((m, i) => ref(m, `${path}.mentions[${i}]`)),
    attachments: parseFileRefs(raw.attachments, `${path}.attachments`, ctx.fileIds),
  };
}

function parseLink(raw, path) {
  if (!isObj(raw)) throw invalid(`${path}: must be an object`);
  if (!LINK_RELATIONS.has(raw.relation)) throw invalid(`${path}.relation: unknown`);
  return {
    relation: raw.relation,
    targetRef: optRef(raw.targetRef, `${path}.targetRef`),
    targetCode: text(raw.targetCode, LIMITS.SHORT_TEXT, `${path}.targetCode`),
    targetTitle: text(raw.targetTitle, LIMITS.TITLE, `${path}.targetTitle`),
    url: text(raw.url, LIMITS.URL, `${path}.url`),
    note: text(raw.note, LIMITS.NOTE, `${path}.note`),
  };
}

// A ticket's CRM fields. Taxonomy values are keys, matched against the target org's own lists at
// import; anything not named here is not read.
const CRM_KEY_FIELDS = ["channel", "serviceType", "receptionType", "cause", "resolutionMethod"];
function parseCrmFields(raw, path) {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw)) throw invalid(`${path}: must be an object`);
  const out = {};
  const receivedAt = timestamp(raw.receivedAt);
  if (receivedAt) out.receivedAt = receivedAt;
  for (const k of CRM_KEY_FIELDS) {
    const v = key(raw[k], `${path}.${k}`);
    if (v) out[k] = v;
  }
  if (raw.category !== undefined && raw.category !== null) {
    if (!isObj(raw.category)) throw invalid(`${path}.category: must be an object`);
    const category = {};
    for (const k of ["major", "mid", "request"]) {
      const v = key(raw.category[k], `${path}.category.${k}`);
      if (v) category[k] = v;
    }
    if (Object.keys(category).length) out.category = category;
  }
  const note = text(raw.resolutionNote, LIMITS.NOTE * 5, `${path}.resolutionNote`);
  if (note) out.resolutionNote = note;
  const handler = text(raw.handlerName, LIMITS.SHORT_TEXT, `${path}.handlerName`).trim();
  if (handler) out.handlerName = handler;
  const phone = text(raw.contactPhone, LIMITS.SHORT_TEXT, `${path}.contactPhone`).trim();
  if (phone) out.contactPhone = phone;
  if (raw.misjudgedFault === true) out.misjudgedFault = true;
  return out;
}

// What the statuses of a ticket actually did. Server-owned on the source, so it is carried as a
// record of the past, never as something a client could set on a live ticket.
function parseSla(raw, path) {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw)) throw invalid(`${path}: must be an object`);
  const count = (v, max) => (Number.isSafeInteger(v) && v >= 0 && v <= max ? v : 0);
  return {
    firstRespondedAt: timestamp(raw.firstRespondedAt),
    holdSince: timestamp(raw.holdSince),
    holdMinutes: count(raw.holdMinutes, 10000000),
    reopenCount: count(raw.reopenCount, 100000),
    resolvedAt: timestamp(raw.resolvedAt),
  };
}

function parseIssue(raw, i, ctx) {
  const path = `issues[${i}]`;
  if (!isObj(raw)) throw invalid(`${path}: must be an object`);
  if (Buffer.byteLength(JSON.stringify(raw), "utf8") > LIMITS.ISSUE_BYTES) throw tooLarge(`${path}: larger than ${LIMITS.ISSUE_BYTES} bytes`);
  const comments = list(raw.comments, LIMITS.COMMENTS_PER_ISSUE, `${path}.comments`)
    .map((c, j) => parseComment(c, `${path}.comments[${j}]`, ctx));
  ctx.commentTotal += comments.length;
  if (ctx.commentTotal > LIMITS.COMMENTS_TOTAL) throw tooLarge(`more than ${LIMITS.COMMENTS_TOTAL} comments`);

  const workMinutes = Number.isFinite(raw.workMinutes) && raw.workMinutes >= 0 && raw.workMinutes <= 10000000 ? raw.workMinutes : null;
  return {
    ref: ref(raw.ref, `${path}.ref`),
    parentRef: optRef(raw.parentRef, `${path}.parentRef`),
    sourceId: text(raw.sourceId, LIMITS.SHORT_TEXT, `${path}.sourceId`),
    code: text(raw.code, LIMITS.SHORT_TEXT, `${path}.code`),
    title: text(raw.title, LIMITS.TITLE, `${path}.title`, { required: true }).trim(),
    description: text(raw.description, LIMITS.DESCRIPTION, `${path}.description`),
    type: key(raw.type, `${path}.type`),
    status: key(raw.status, `${path}.status`),
    priority: key(raw.priority, `${path}.priority`),
    resolution: key(raw.resolution, `${path}.resolution`),
    tags: list(raw.tags, LIMITS.TAGS, `${path}.tags`).map((t, j) => text(t, LIMITS.SHORT_TEXT, `${path}.tags[${j}]`).trim()).filter(Boolean),
    startDate: dateOnly(raw.startDate, `${path}.startDate`),
    endDate: dateOnly(raw.endDate, `${path}.endDate`),
    workMinutes,
    customFields: parseCustomFields(raw.customFields, `${path}.customFields`),
    reporter: optRef(raw.reporter, `${path}.reporter`),
    assignees: list(raw.assignees, LIMITS.PEOPLE, `${path}.assignees`).map((a, j) => ref(a, `${path}.assignees[${j}]`)),
    watchers: list(raw.watchers, LIMITS.PEOPLE, `${path}.watchers`).map((a, j) => ref(a, `${path}.watchers[${j}]`)),
    createdAt: timestamp(raw.createdAt),
    releaseRef: optRef(raw.releaseRef, `${path}.releaseRef`),
    accountRef: optRef(raw.accountRef, `${path}.accountRef`),
    contactRef: optRef(raw.contactRef, `${path}.contactRef`),
    crm: parseCrmFields(raw.crm, `${path}.crm`),
    sla: parseSla(raw.sla, `${path}.sla`),
    attachments: parseFileRefs(raw.attachments, `${path}.attachments`, ctx.fileIds),
    comments,
    links: list(raw.links, LIMITS.LINKS_PER_ISSUE, `${path}.links`).map((l, j) => parseLink(l, `${path}.links[${j}]`)),
  };
}

function assertUnique(values, path) {
  if (new Set(values).size !== values.length) throw invalid(`${path}: duplicate reference`);
}

// Cross-references are what the rest of the import relies on, so a dangling one is a refused file
// rather than something discovered halfway through writing records.
function assertReferences(payload) {
  const { manifest, issues, people } = payload;
  assertUnique(issues.map((x) => x.ref), "issues");
  assertUnique(people.map((x) => x.ref), "people");
  assertUnique(manifest.files.map((x) => x.id), "manifest.files");
  const personRefs = new Set(people.map((x) => x.ref));
  const issueRefs = new Set(issues.map((x) => x.ref));
  const person = (r, path) => { if (r && !personRefs.has(r)) throw invalid(`${path}: unknown person`); };

  person(manifest.exportedBy, "manifest.exportedBy");
  const root = issues.find((x) => x.ref === manifest.root);
  if (!root) throw invalid("manifest.root: not in the file");
  if (root.parentRef) throw invalid("manifest.root: must be a top-level issue");

  const owners = new Map();
  const claim = (fileId, path) => {
    if (owners.has(fileId)) throw invalid(`${path}: file used twice`);
    owners.set(fileId, path);
  };
  for (const issue of issues) {
    const path = `issues[${issue.ref}]`;
    // Sub-issues are one level deep throughout the product, and the root has no parent.
    if (issue.ref !== root.ref && issue.parentRef !== root.ref) throw invalid(`${path}.parentRef: must be the root issue`);
    person(issue.reporter, `${path}.reporter`);
    issue.assignees.forEach((a) => person(a, `${path}.assignees`));
    issue.watchers.forEach((a) => person(a, `${path}.watchers`));
    issue.attachments.forEach((f) => claim(f, `${path}.attachments`));

    assertUnique(issue.comments.map((c) => c.ref), `${path}.comments`);
    const commentRefs = new Map(issue.comments.map((c) => [c.ref, c]));
    for (const c of issue.comments) {
      person(c.author, `${path}.comments[${c.ref}].author`);
      c.mentions.forEach((m) => person(m, `${path}.comments[${c.ref}].mentions`));
      c.attachments.forEach((f) => claim(f, `${path}.comments[${c.ref}].attachments`));
      if (c.parentRef) {
        const parent = commentRefs.get(c.parentRef);
        if (!parent) throw invalid(`${path}.comments[${c.ref}].parentRef: unknown`);
        if (parent.parentRef) throw invalid(`${path}.comments[${c.ref}].parentRef: threads are one level deep`);
      }
    }
    for (const l of issue.links) {
      if (l.targetRef && !issueRefs.has(l.targetRef)) throw invalid(`${path}.links: unknown target`);
    }
  }
}

// Validates and normalises a wire payload. Returns the accepted fields only, plus `fingerprint`,
// which identifies the file for duplicate detection and binds the steps of one import together.
function parseItkPayload(raw) {
  if (!isObj(raw)) throw invalid("payload: required");
  assertDepth(raw);
  const serialized = JSON.stringify(raw);
  if (Buffer.byteLength(serialized, "utf8") > LIMITS.PAYLOAD_BYTES) throw tooLarge(`payload larger than ${LIMITS.PAYLOAD_BYTES} bytes`);

  const manifest = parseManifest(raw.manifest);
  const ctx = { fileIds: new Set(manifest.files.map((f) => f.id)), commentTotal: 0 };
  const people = list(raw.people, LIMITS.PEOPLE, "people").map(parsePerson);
  const rawIssues = list(raw.issues, LIMITS.ISSUES, "issues");
  if (!rawIssues.length) throw invalid("issues: empty");
  const issues = rawIssues.map((x, i) => parseIssue(x, i, ctx));
  if (issues.reduce((n, i) => n + i.links.length, 0) > LIMITS.LINKS_TOTAL) throw tooLarge(`more than ${LIMITS.LINKS_TOTAL} links`);
  const payload = {
    manifest, people, issues,
    fingerprint: crypto.createHash("sha256").update(serialized).digest("hex"),
  };
  assertReferences(payload);
  return payload;
}

// ── Project files: one header, then chunks ──

const PROJECT_KINDS = new Set(["project"]);
const SHA256_RE = /^[0-9a-f]{64}$/;
const RELEASE_CODE_RE = /^[A-Za-z0-9._-]{1,64}$/;
const RELEASE_STATUSES = new Set(["planned", "in_progress", "completed"]);

// The part of a project file the server sees first: what it is, who is in it, and an index of every
// issue, which is enough to plan the import before any content arrives.
function parseProjectHeader(raw) {
  if (!isObj(raw)) throw invalid("payload: required");
  assertDepth(raw);
  const serialized = JSON.stringify(raw);
  if (Buffer.byteLength(serialized, "utf8") > LIMITS.PAYLOAD_BYTES) throw tooLarge(`header larger than ${LIMITS.PAYLOAD_BYTES} bytes`);
  const manifest = parseManifest(raw.manifest, PROJECT_KINDS);
  const m = raw.manifest;
  if (!Number.isInteger(m.chunks) || m.chunks < 1 || m.chunks > PROJECT_LIMITS.CHUNKS) throw invalid("manifest.chunks: invalid");
  manifest.chunks = m.chunks;

  if (!isObj(raw.project)) throw invalid("project: required");
  const project = {
    name: text(raw.project.name, LIMITS.SHORT_TEXT, "project.name", { required: true }).trim(),
    prefix: text(raw.project.prefix, LIMITS.SHORT_TEXT, "project.prefix", { required: true }).trim(),
    color: /^#[0-9a-fA-F]{6}$/.test(raw.project.color || "") ? raw.project.color : "",
    maxFileSizeMb: Number.isInteger(raw.project.maxFileSizeMb) && raw.project.maxFileSizeMb > 0 ? raw.project.maxFileSizeMb : 0,
    confidential: raw.project.confidential === true,
    autoTriage: raw.project.autoTriage === true,
    template: raw.project.template === "crm" ? "crm" : "default",
  };
  // Customers come only with a CRM project: every ticket there names one. Elsewhere the section is
  // one a reader does not know, and is ignored like any other.
  const crm = project.template === "crm" ? parseCrmSection(raw.crm) : null;

  const releases = list(raw.releases, PROJECT_LIMITS.RELEASES, "releases").map((r, i) => {
    const path = `releases[${i}]`;
    if (!isObj(r)) throw invalid(`${path}: must be an object`);
    if (typeof r.code !== "string" || !RELEASE_CODE_RE.test(r.code)) throw invalid(`${path}.code: invalid`);
    return {
      ref: ref(r.ref, `${path}.ref`), code: r.code,
      title: text(r.title, LIMITS.TITLE, `${path}.title`),
      scheduledDate: isStrictDate(r.scheduledDate) ? r.scheduledDate : "",
      status: RELEASE_STATUSES.has(r.status) ? r.status : "planned",
      isPublic: false,
    };
  });
  assertUnique(releases.map((r) => r.ref), "releases");
  assertUnique(releases.map((r) => r.code), "releases.code");

  const people = list(raw.people, PROJECT_LIMITS.PEOPLE, "people").map(parsePerson);
  assertUnique(people.map((p) => p.ref), "people");
  if (manifest.exportedBy && !people.some((p) => p.ref === manifest.exportedBy)) throw invalid("manifest.exportedBy: unknown person");

  const index = list(raw.index, PROJECT_LIMITS.ISSUES, "index").map((e, i) => {
    const path = `index[${i}]`;
    if (!isObj(e)) throw invalid(`${path}: must be an object`);
    if (!Number.isInteger(e.seq) || e.seq < 1 || e.seq > manifest.chunks) throw invalid(`${path}.seq: invalid`);
    const code = text(e.code, LIMITS.SHORT_TEXT, `${path}.code`);
    if (UNUSABLE_CODE_RE.test(code)) throw invalid(`${path}.code: number too large`);
    return { ref: ref(e.ref, `${path}.ref`), parentRef: optRef(e.parentRef, `${path}.parentRef`), code, seq: e.seq };
  });
  if (!index.length) throw invalid("index: empty");
  assertUnique(index.map((e) => e.ref), "index");
  const byRef = new Map(index.map((e) => [e.ref, e]));
  for (const e of index) {
    if (!e.parentRef) continue;
    const parent = byRef.get(e.parentRef);
    if (!parent) throw invalid(`index[${e.ref}].parentRef: unknown`);
    if (parent.parentRef) throw invalid(`index[${e.ref}].parentRef: sub-issues are one level deep`);
    if (parent.seq > e.seq) throw invalid(`index[${e.ref}].parentRef: parent comes later`);
  }

  // The header names the exact content of each chunk, so a resume cannot continue from another file.
  if (!Array.isArray(raw.chunkHashes) || raw.chunkHashes.length !== manifest.chunks || !raw.chunkHashes.every((h) => typeof h === "string" && SHA256_RE.test(h))) throw invalid("chunkHashes: invalid");
  const linkBatches = raw.linkBatches === undefined || raw.linkBatches === null ? 0 : raw.linkBatches;
  if (!Number.isInteger(linkBatches) || linkBatches < 0) throw invalid("linkBatches: invalid");
  if (linkBatches > Math.ceil(PROJECT_LIMITS.LINKS_TOTAL / PROJECT_LIMITS.LINK_BATCH)) throw tooLarge(`more than ${PROJECT_LIMITS.LINKS_TOTAL} links`);

  const linkHashes = raw.linkHashes === undefined || raw.linkHashes === null ? [] : raw.linkHashes;
  if (!Array.isArray(linkHashes) || linkHashes.length !== linkBatches || !linkHashes.every((h) => typeof h === "string" && SHA256_RE.test(h))) throw invalid("linkHashes: invalid");

  // A project file can carry the project's documents as a section of their own.
  const docChunks = m.docChunks === undefined || m.docChunks === null ? 0 : m.docChunks;
  if (!Number.isInteger(docChunks) || docChunks < 0 || docChunks > DOCS_LIMITS.CHUNKS) throw invalid("manifest.docChunks: invalid");
  let docs = null;
  if (docChunks) {
    if (!isObj(raw.docs)) throw invalid("docs: required");
    docs = { index: parseDocIndex(raw.docs.index, docChunks, "docs.index"), chunkHashes: hashList(raw.docs.chunkHashes, docChunks, "docs.chunkHashes") };
    if (!docs.index.length) throw invalid("docs.index: empty");
  }

  return { manifest, project, releases, people, index, chunkHashes: raw.chunkHashes, linkBatches, linkHashes, docs, crm, fingerprint: crypto.createHash("sha256").update(serialized).digest("hex") };
}

// Companies and their contacts. Contact details are personal data in full: they are what a CRM
// import is for, so they arrive as written and are only cleaned of control characters.
function parseCrmSection(raw) {
  if (!isObj(raw)) throw invalid("crm: required");
  let contactTotal = 0;
  const names = new Set();
  const refs = new Set();
  const unique = (r, path) => { if (refs.has(r)) throw invalid(`${path}: duplicate reference`); refs.add(r); return r; };
  const accounts = list(raw.accounts, CRM_LIMITS.ACCOUNTS, "crm.accounts").map((a, i) => {
    const path = `crm.accounts[${i}]`;
    if (!isObj(a)) throw invalid(`${path}: must be an object`);
    const name = text(a.name, LIMITS.SHORT_TEXT, `${path}.name`, { required: true }).trim();
    // Names are unique within an org, so they are what matching an existing company goes by.
    if (names.has(name.toLowerCase())) throw invalid(`${path}.name: duplicate`);
    names.add(name.toLowerCase());
    const contacts = list(a.contacts, CRM_LIMITS.CONTACTS_PER_ACCOUNT, `${path}.contacts`).map((c, j) => {
      const cp = `${path}.contacts[${j}]`;
      if (!isObj(c)) throw invalid(`${cp}: must be an object`);
      const email = text(c.email, LIMITS.SHORT_TEXT, `${cp}.email`).trim();
      if (email && !EMAIL_RE.test(email)) throw invalid(`${cp}.email: invalid`);
      return {
        ref: unique(ref(c.ref, `${cp}.ref`), `${cp}.ref`),
        name: text(c.name, LIMITS.SHORT_TEXT, `${cp}.name`, { required: true }).trim(),
        phones: [...new Set(list(c.phones, CRM_LIMITS.PHONES, `${cp}.phones`).map((p, n) => text(p, LIMITS.SHORT_TEXT, `${cp}.phones[${n}]`).trim()).filter(Boolean))],
        email,
        memo: text(c.memo, LIMITS.NOTE, `${cp}.memo`),
      };
    });
    contactTotal += contacts.length;
    if (contactTotal > CRM_LIMITS.CONTACTS) throw tooLarge(`more than ${CRM_LIMITS.CONTACTS} contacts`);
    return {
      ref: unique(ref(a.ref, `${path}.ref`), `${path}.ref`),
      name,
      memo: text(a.memo, LIMITS.NOTE, `${path}.memo`),
      serviceTypes: [...new Set(list(a.serviceTypes, CRM_LIMITS.SERVICE_TYPES, `${path}.serviceTypes`).map((s, n) => key(s, `${path}.serviceTypes[${n}]`)).filter(Boolean))],
      contacts,
    };
  });
  return { accounts };
}

// Which contacts belong to which company, for checking a ticket's references.
function crmRefsOf(crm) {
  return new Map((crm?.accounts || []).map((a) => [a.ref, new Set(a.contacts.map((c) => c.ref))]));
}

// What a chunk's hash covers: the two fields as sent, in a fixed order.
function hashChunk(issues, files) {
  return crypto.createHash("sha256").update(JSON.stringify({ issues, files })).digest("hex");
}

function hashLinkBatch(links) {
  return crypto.createHash("sha256").update(JSON.stringify({ links })).digest("hex");
}

// One chunk of issues, checked against what the header declared.
function parseIssueChunk(raw, { seq, personRefs, issueIndex, releaseRefs, crmRefs = null }) {
  if (!isObj(raw)) throw invalid("chunk: required");
  assertDepth(raw);
  if (Buffer.byteLength(JSON.stringify(raw), "utf8") > PROJECT_LIMITS.CHUNK_BYTES) throw tooLarge(`chunk larger than ${PROJECT_LIMITS.CHUNK_BYTES} bytes`);
  const files = list(raw.files, PROJECT_LIMITS.CHUNK_FILES, "files").map(parseFile);
  assertUnique(files.map((f) => f.id), "files");
  const rawIssues = list(raw.issues, PROJECT_LIMITS.CHUNK_ISSUES, "issues");
  if (!rawIssues.length) throw invalid("issues: empty");
  const ctx = { fileIds: new Set(files.map((f) => f.id)), commentTotal: 0 };
  const issues = rawIssues.map((x, i) => parseIssue(x, i, ctx));
  assertUnique(issues.map((x) => x.ref), "issues");

  const person = (r, path) => { if (r && !personRefs.has(r)) throw invalid(`${path}: unknown person`); };
  const owners = new Set();
  const claim = (f, path) => { if (owners.has(f)) throw invalid(`${path}: file used twice`); owners.add(f); };
  for (const issue of issues) {
    const path = `issues[${issue.ref}]`;
    const entry = issueIndex.get(issue.ref);
    if (!entry || entry.seq !== seq) throw invalid(`${path}: not in this chunk`);
    if ((entry.parentRef || null) !== issue.parentRef) throw invalid(`${path}.parentRef: does not match the index`);
    if (issue.releaseRef && !releaseRefs.has(issue.releaseRef)) throw invalid(`${path}.releaseRef: unknown`);
    // A CRM ticket cannot exist without its company; outside CRM the fields mean nothing.
    if (crmRefs) {
      if (!issue.accountRef || !crmRefs.has(issue.accountRef)) throw invalid(`${path}.accountRef: unknown`);
      if (issue.contactRef && !crmRefs.get(issue.accountRef).has(issue.contactRef)) throw invalid(`${path}.contactRef: unknown`);
    } else {
      issue.accountRef = null;
      issue.contactRef = null;
      issue.crm = null;
      issue.sla = null;
    }
    person(issue.reporter, `${path}.reporter`);
    issue.assignees.forEach((a) => person(a, `${path}.assignees`));
    issue.watchers.forEach((a) => person(a, `${path}.watchers`));
    issue.attachments.forEach((f) => claim(f, `${path}.attachments`));
    assertUnique(issue.comments.map((c) => c.ref), `${path}.comments`);
    const commentRefs = new Map(issue.comments.map((c) => [c.ref, c]));
    for (const c of issue.comments) {
      person(c.author, `${path}.comments[${c.ref}].author`);
      c.mentions.forEach((m) => person(m, `${path}.comments[${c.ref}].mentions`));
      c.attachments.forEach((f) => claim(f, `${path}.comments[${c.ref}].attachments`));
      if (c.parentRef) {
        const parent = commentRefs.get(c.parentRef);
        if (!parent) throw invalid(`${path}.comments[${c.ref}].parentRef: unknown`);
        if (parent.parentRef) throw invalid(`${path}.comments[${c.ref}].parentRef: threads are one level deep`);
      }
    }
  }
  return { files, issues };
}

function parseLinkBatch(raw, issueIndex) {
  const links = list(raw, PROJECT_LIMITS.LINK_BATCH, "links");
  if (!links.length) throw invalid("links: empty");
  return links.map((l, i) => {
    const path = `links[${i}]`;
    const parsed = parseLink(l, path);
    const from = ref(l.from, `${path}.from`);
    if (!issueIndex.has(from)) throw invalid(`${path}.from: unknown issue`);
    if (parsed.targetRef && !issueIndex.has(parsed.targetRef)) throw invalid(`${path}.targetRef: unknown issue`);
    return { from, ...parsed };
  });
}

// ── Document sets ──

const DOCS_KINDS = new Set(["docs"]);
const DOC_VISIBILITIES = new Set(["org", "team", "private"]);
const DOC_FORMATS = new Set(["html", "markdown"]);

const hashList = (raw, count, name) => {
  if (!Array.isArray(raw) || raw.length !== count || !raw.every((h) => typeof h === "string" && SHA256_RE.test(h))) throw invalid(`${name}: invalid`);
  return raw;
};

// The tree must already be in an order the import can write: a parent before its children. That
// also rules out cycles without having to look for them.
function parseDocIndex(rawIndex, chunks, name = "index") {
  const position = new Map();
  const depth = new Map();
  const index = list(rawIndex, DOCS_LIMITS.DOCS, name).map((e, i) => {
    const path = `${name}[${i}]`;
    if (!isObj(e)) throw invalid(`${path}: must be an object`);
    if (!Number.isInteger(e.seq) || e.seq < 1 || e.seq > chunks) throw invalid(`${path}.seq: invalid`);
    if (!DOC_VISIBILITIES.has(e.visibility)) throw invalid(`${path}.visibility: invalid`);
    const code = text(e.code, LIMITS.SHORT_TEXT, `${path}.code`);
    if (UNUSABLE_CODE_RE.test(code)) throw invalid(`${path}.code: number too large`);
    const entry = { ref: ref(e.ref, `${path}.ref`), parentRef: optRef(e.parentRef, `${path}.parentRef`), code, seq: e.seq, visibility: e.visibility };
    if (position.has(entry.ref)) throw invalid(`${name}: duplicate reference`);
    if (entry.parentRef) {
      if (!position.has(entry.parentRef)) throw invalid(`${path}.parentRef: must come before its children`);
      const d = depth.get(entry.parentRef) + 1;
      if (d > DOCS_LIMITS.TREE_DEPTH) throw tooLarge(`${path}: deeper than ${DOCS_LIMITS.TREE_DEPTH} levels`);
      depth.set(entry.ref, d);
    } else depth.set(entry.ref, 1);
    position.set(entry.ref, i);
    return entry;
  });
  const bySeq = new Map(index.map((e) => [e.ref, e]));
  for (const e of index) if (e.parentRef && bySeq.get(e.parentRef).seq > e.seq) throw invalid(`${name}[${e.ref}].parentRef: parent comes later`);
  return index;
}

function parseDocsHeader(raw) {
  if (!isObj(raw)) throw invalid("payload: required");
  assertDepth(raw);
  const serialized = JSON.stringify(raw);
  if (Buffer.byteLength(serialized, "utf8") > LIMITS.PAYLOAD_BYTES) throw tooLarge(`header larger than ${LIMITS.PAYLOAD_BYTES} bytes`);
  const manifest = parseManifest(raw.manifest, DOCS_KINDS);
  const m = raw.manifest;
  if (!Number.isInteger(m.chunks) || m.chunks < 1 || m.chunks > DOCS_LIMITS.CHUNKS) throw invalid("manifest.chunks: invalid");
  manifest.chunks = m.chunks;
  if (!isObj(raw.space)) throw invalid("space: required");
  const space = {
    kind: raw.space.kind === "project" ? "project" : "org",
    name: text(raw.space.name, LIMITS.SHORT_TEXT, "space.name"),
    confidential: raw.space.confidential === true,
  };
  const people = list(raw.people, DOCS_LIMITS.PEOPLE, "people").map(parsePerson);
  assertUnique(people.map((p) => p.ref), "people");
  if (manifest.exportedBy && !people.some((p) => p.ref === manifest.exportedBy)) throw invalid("manifest.exportedBy: unknown person");
  const index = parseDocIndex(raw.index, m.chunks);
  if (!index.length) throw invalid("index: empty");
  const chunkHashes = hashList(raw.chunkHashes, m.chunks, "chunkHashes");
  return { manifest, space, people, index, chunkHashes, fingerprint: crypto.createHash("sha256").update(serialized).digest("hex") };
}

function parseDocFileRefs(raw, path, fileIds, claim) {
  return parseFileRefs(raw, path, fileIds).map((id, i) => { claim(id, `${path}[${i}]`); return id; });
}

// One chunk of a document set, checked against the index the header declared.
function parseDocChunk(raw, { seq, personRefs, docIndex }) {
  if (!isObj(raw)) throw invalid("chunk: required");
  assertDepth(raw);
  if (Buffer.byteLength(JSON.stringify(raw), "utf8") > DOCS_LIMITS.CHUNK_BYTES) throw tooLarge(`chunk larger than ${DOCS_LIMITS.CHUNK_BYTES} bytes`);
  const files = list(raw.files, DOCS_LIMITS.CHUNK_FILES, "files").map(parseFile);
  assertUnique(files.map((f) => f.id), "files");
  const fileIds = new Set(files.map((f) => f.id));
  const owners = new Set();
  const claim = (f, path) => { if (owners.has(f)) throw invalid(`${path}: file used twice`); owners.add(f); };
  const person = (r, path) => { if (r && !personRefs.has(r)) throw invalid(`${path}: unknown person`); return r; };
  const sized = (r, path) => { if (Buffer.byteLength(JSON.stringify(r), "utf8") > DOCS_LIMITS.RECORD_BYTES) throw tooLarge(`${path}: larger than ${DOCS_LIMITS.RECORD_BYTES} bytes`); };
  const format = (v, path) => { if (v !== undefined && v !== null && !DOC_FORMATS.has(v)) throw invalid(`${path}: invalid`); return v === "markdown" ? "markdown" : "html"; };
  const known = (r, path) => { const e = docIndex.get(r); if (!e || e.seq > seq) throw invalid(`${path}: not a document so far`); return r; };

  const rawDocs = list(raw.docs, DOCS_LIMITS.CHUNK_DOCS, "docs");
  const rawVersions = list(raw.versions, DOCS_LIMITS.CHUNK_RECORDS, "versions");
  const rawComments = list(raw.comments, DOCS_LIMITS.CHUNK_RECORDS, "comments");
  if (!rawDocs.length && !rawVersions.length && !rawComments.length) throw invalid("chunk: empty");

  const docs = rawDocs.map((d, i) => {
    const path = `docs[${i}]`;
    if (!isObj(d)) throw invalid(`${path}: must be an object`);
    sized(d, path);
    const docRef = ref(d.ref, `${path}.ref`);
    const entry = docIndex.get(docRef);
    if (!entry || entry.seq !== seq) throw invalid(`${path}: not in this chunk`);
    if ((optRef(d.parentRef, `${path}.parentRef`) || null) !== entry.parentRef) throw invalid(`${path}.parentRef: does not match the index`);
    if (d.visibility !== entry.visibility) throw invalid(`${path}.visibility: does not match the index`);
    const order = d.order === undefined || d.order === null ? 0 : d.order;
    if (!Number.isFinite(order) || Math.abs(order) > DOCS_LIMITS.ORDER) throw invalid(`${path}.order: invalid`);
    return {
      ref: docRef, parentRef: entry.parentRef, code: entry.code, order, visibility: entry.visibility,
      title: text(d.title, LIMITS.TITLE, `${path}.title`, { required: true }).trim(),
      summary: text(d.summary, DOCS_LIMITS.SUMMARY, `${path}.summary`),
      bodyHtml: text(d.bodyHtml, DOCS_LIMITS.RECORD_BYTES, `${path}.bodyHtml`),
      bodyFormat: format(d.bodyFormat, `${path}.bodyFormat`),
      tags: list(d.tags, LIMITS.TAGS, `${path}.tags`).map((t, j) => text(t, LIMITS.SHORT_TEXT, `${path}.tags[${j}]`).trim()).filter(Boolean),
      createdBy: person(optRef(d.createdBy, `${path}.createdBy`), `${path}.createdBy`),
      updatedBy: person(optRef(d.updatedBy, `${path}.updatedBy`), `${path}.updatedBy`),
      createdAt: timestamp(d.createdAt), updatedAt: timestamp(d.updatedAt),
      attachments: parseDocFileRefs(d.attachments, `${path}.attachments`, fileIds, claim),
      reactions: list(d.reactions, DOCS_LIMITS.REACTIONS_PER_DOC, `${path}.reactions`).map((r, j) => {
        const at = `${path}.reactions[${j}]`;
        if (!isObj(r) || (r.value !== "like" && r.value !== "dislike")) throw invalid(`${at}: invalid`);
        return { person: person(ref(r.person, `${at}.person`), `${at}.person`), value: r.value };
      }),
    };
  });
  assertUnique(docs.map((d) => d.ref), "docs");

  const perDoc = (kind, max) => {
    const counts = new Map();
    return (docRef, path) => { const n = (counts.get(docRef) || 0) + 1; if (n > max) throw tooLarge(`${path}: more than ${max} ${kind} on one document`); counts.set(docRef, n); };
  };
  const countVersion = perDoc("versions", DOCS_LIMITS.VERSIONS_PER_DOC);
  const versions = rawVersions.map((v, i) => {
    const path = `versions[${i}]`;
    if (!isObj(v)) throw invalid(`${path}: must be an object`);
    sized(v, path);
    const doc = known(ref(v.doc, `${path}.doc`), `${path}.doc`);
    countVersion(doc, path);
    const ts = timestamp(v.ts);
    if (!ts) throw invalid(`${path}.ts: invalid`);
    return { doc, ts, title: text(v.title, LIMITS.TITLE, `${path}.title`), bodyHtml: text(v.bodyHtml, DOCS_LIMITS.RECORD_BYTES, `${path}.bodyHtml`), bodyFormat: format(v.bodyFormat, `${path}.bodyFormat`), updatedBy: person(optRef(v.updatedBy, `${path}.updatedBy`), `${path}.updatedBy`) };
  });

  const countComment = perDoc("comments", DOCS_LIMITS.COMMENTS_PER_DOC);
  const comments = rawComments.map((c, i) => {
    const path = `comments[${i}]`;
    if (!isObj(c)) throw invalid(`${path}: must be an object`);
    const doc = known(ref(c.doc, `${path}.doc`), `${path}.doc`);
    countComment(doc, path);
    return { ref: ref(c.ref, `${path}.ref`), doc, author: person(optRef(c.author, `${path}.author`), `${path}.author`), body: text(c.body, DOCS_LIMITS.COMMENT, `${path}.body`), ts: timestamp(c.ts), attachments: parseDocFileRefs(c.attachments, `${path}.attachments`, fileIds, claim) };
  });
  assertUnique(comments.map((c) => c.ref), "comments");
  return { files, docs, versions, comments };
}

function hashDocChunk(body) {
  return crypto.createHash("sha256").update(JSON.stringify({ docs: body.docs, versions: body.versions, comments: body.comments, files: body.files })).digest("hex");
}

// ── Whole org ──
//
// An org file is the org's people, teams and settings, plus one complete project or document file
// per part, stored as is inside it (`parts/<key>.itk`). Each part is imported through its own
// steps exactly as a file of that kind would be, so nothing here repeats what those already check.

const ORG_KINDS = new Set(["org"]);
const ORG_LIMITS = {
  USERS: 5000,
  TEAMS: 500,
  // Every project, and the org's own documents.
  PARTS: 501,
  // A part is opened like any project file, and those are held to this in the browser.
  PART_BYTES: 1024 * 1024 * 1024,
  OPTIONS: 200,
  FIELD_OPTIONS: 200,
  TAXONOMIES: 20,
  TAX_NODES: 5000,
  TAX_DEPTH: 3,
};
const PART_KEY_RE = /^[a-z0-9]{1,16}$/;
const USER_ROLES = new Set(["master", "leader", "user"]);
const CONFIG_KEY_RE = /^[a-z][a-z0-9_]{1,32}$/;
const COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const FIELD_TYPES = new Set(["string", "number", "boolean", "select", "multiselect", "date"]);
const FIELD_APPLIES = new Set(["issue", "project", "team"]);
const SLA_TARGET_KEYS = ["slaFirstResponseMin", "slaResolveMin"];
const MAX_SLA_TARGET_MIN = 525600;

const color = (v) => (typeof v === "string" && COLOR_RE.test(v) ? v : "");
const order = (v) => (Number.isFinite(v) && Math.abs(v) <= 1e9 ? v : 0);

function uniqueKeys(items, path) {
  assertUnique(items.map((x) => x.key), path);
  return items;
}

function parseOption(raw, path, extra = () => ({})) {
  if (!isObj(raw)) throw invalid(`${path}: must be an object`);
  return { key: key(raw.key, `${path}.key`, { required: true }), label: text(raw.label, LIMITS.SHORT_TEXT, `${path}.label`, { required: true }).trim(), color: color(raw.color), order: order(raw.order), ...extra(raw, path) };
}

function parseTaxItems(raw, depth, path, count) {
  const items = list(raw, ORG_LIMITS.TAX_NODES, path);
  if (items.length && depth > ORG_LIMITS.TAX_DEPTH) throw invalid(`${path}: deeper than ${ORG_LIMITS.TAX_DEPTH} levels`);
  const out = items.map((n, i) => {
    const at = `${path}[${i}]`;
    if (!isObj(n)) throw invalid(`${at}: must be an object`);
    if (++count.n > ORG_LIMITS.TAX_NODES) throw tooLarge(`more than ${ORG_LIMITS.TAX_NODES} taxonomy items`);
    const node = { key: key(n.key, `${at}.key`, { required: true }), label: text(n.label, LIMITS.SHORT_TEXT, `${at}.label`, { required: true }).trim() };
    for (const k of SLA_TARGET_KEYS) {
      if (n[k] === undefined || n[k] === null || n[k] === "") continue;
      if (!Number.isFinite(n[k]) || n[k] <= 0 || n[k] > MAX_SLA_TARGET_MIN) throw invalid(`${at}.${k}: invalid`);
      node[k] = Math.round(n[k]);
    }
    const children = parseTaxItems(n.children, depth + 1, `${at}.children`, count);
    if (children.length) node.children = children;
    return node;
  });
  return uniqueKeys(out, path);
}

// Option lists are added to the target where it lacks a key, never written over, so this only has
// to make them safe to store.
function parseOrgConfig(raw) {
  if (raw === undefined || raw === null) return { statuses: [], types: [], resolutions: [], customFields: [], taxonomies: [] };
  if (!isObj(raw)) throw invalid("config: must be an object");
  const O = ORG_LIMITS;
  const statuses = uniqueKeys(list(raw.statuses, O.OPTIONS, "config.statuses").map((s, i) => parseOption(s, `config.statuses[${i}]`, (r, p) => ({ category: key(r.category, `${p}.category`), pausesSla: r.pausesSla === true }))), "config.statuses");
  const types = uniqueKeys(list(raw.types, O.OPTIONS, "config.types").map((s, i) => parseOption(s, `config.types[${i}]`)), "config.types");
  const resolutions = uniqueKeys(list(raw.resolutions, O.OPTIONS, "config.resolutions").map((s, i) => parseOption(s, `config.resolutions[${i}]`)), "config.resolutions");
  const customFields = uniqueKeys(list(raw.customFields, LIMITS.CUSTOM_FIELDS, "config.customFields").map((f, i) => {
    const path = `config.customFields[${i}]`;
    if (!isObj(f)) throw invalid(`${path}: must be an object`);
    if (typeof f.key !== "string" || !CONFIG_KEY_RE.test(f.key)) throw invalid(`${path}.key: invalid key`);
    if (!FIELD_TYPES.has(f.type)) throw invalid(`${path}.type: invalid`);
    const appliesTo = f.appliesTo === undefined || f.appliesTo === null ? "issue" : f.appliesTo;
    if (!FIELD_APPLIES.has(appliesTo)) throw invalid(`${path}.appliesTo: invalid`);
    const choice = f.type === "select" || f.type === "multiselect";
    const options = choice ? list(f.options, O.FIELD_OPTIONS, `${path}.options`).map((o, j) => text(o, LIMITS.SHORT_TEXT, `${path}.options[${j}]`, { required: true })) : null;
    return { key: f.key, label: text(f.label, LIMITS.SHORT_TEXT, `${path}.label`, { required: true }).trim(), type: f.type, options, appliesTo, required: f.required === true };
  }), "config.customFields");
  const taxCount = { n: 0 };
  const taxonomies = uniqueKeys(list(raw.taxonomies, O.TAXONOMIES, "config.taxonomies").map((x, i) => {
    const path = `config.taxonomies[${i}]`;
    if (!isObj(x)) throw invalid(`${path}: must be an object`);
    if (typeof x.key !== "string" || !CONFIG_KEY_RE.test(x.key)) throw invalid(`${path}.key: invalid key`);
    const levels = Number.isInteger(x.levels) && x.levels >= 1 && x.levels <= O.TAX_DEPTH ? x.levels : 1;
    return { key: x.key, label: text(x.label, LIMITS.SHORT_TEXT, `${path}.label`, { required: true }).trim(), levels, items: parseTaxItems(x.items, 1, `${path}.items`, taxCount) };
  }), "config.taxonomies");
  return { statuses, types, resolutions, customFields, taxonomies };
}

function parseOrgHeader(raw) {
  if (!isObj(raw)) throw invalid("payload: required");
  assertDepth(raw);
  const serialized = JSON.stringify(raw);
  if (Buffer.byteLength(serialized, "utf8") > LIMITS.PAYLOAD_BYTES) throw tooLarge(`header larger than ${LIMITS.PAYLOAD_BYTES} bytes`);
  const manifest = parseManifest(raw.manifest, ORG_KINDS);
  const O = ORG_LIMITS;

  manifest.parts = list(raw.manifest.parts, O.PARTS, "manifest.parts").map((p, i) => {
    const path = `manifest.parts[${i}]`;
    if (!isObj(p)) throw invalid(`${path}: must be an object`);
    if (typeof p.key !== "string" || !PART_KEY_RE.test(p.key)) throw invalid(`${path}.key: invalid`);
    if (p.kind !== "project" && p.kind !== "docs") throw invalid(`${path}.kind: invalid`);
    if (!Number.isSafeInteger(p.size) || p.size < 0) throw invalid(`${path}.size: invalid`);
    if (p.size > O.PART_BYTES) throw tooLarge(`${path}: larger than ${O.PART_BYTES} bytes`);
    return { key: p.key, kind: p.kind, size: p.size };
  });
  assertUnique(manifest.parts.map((p) => p.key), "manifest.parts");

  const teams = list(raw.teams, O.TEAMS, "teams").map((x, i) => {
    const path = `teams[${i}]`;
    if (!isObj(x)) throw invalid(`${path}: must be an object`);
    return { ref: ref(x.ref, `${path}.ref`), name: text(x.name, LIMITS.SHORT_TEXT, `${path}.name`, { required: true }).trim(), color: color(x.color) };
  });
  assertUnique(teams.map((x) => x.ref), "teams");
  const teamRefs = new Set(teams.map((x) => x.ref));
  const team = (v, path) => { const r = optRef(v, path); if (r && !teamRefs.has(r)) throw invalid(`${path}: unknown team`); return r; };

  const emails = new Set();
  const users = list(raw.users, O.USERS, "users").map((u, i) => {
    const path = `users[${i}]`;
    const person = parsePerson(u, i);
    const lower = person.email.toLowerCase();
    // One address is one account, so the file cannot name it twice.
    if (lower && emails.has(lower)) throw invalid(`${path}.email: duplicate`);
    if (lower) emails.add(lower);
    return { ...person, userRole: USER_ROLES.has(u.userRole) ? u.userRole : "user", withdrawn: u.withdrawn === true, teamRef: team(u.teamRef, `${path}.teamRef`) };
  });
  assertUnique(users.map((u) => u.ref), "users");
  if (manifest.exportedBy && !users.some((u) => u.ref === manifest.exportedBy)) throw invalid("manifest.exportedBy: unknown person");

  // Every project, with what the preview needs to place it. A project with issues comes as a project
  // part (its documents inside it); one without issues has nothing a project file could hold, so it
  // is created from this entry, with its documents, if any, as a document part.
  const partKind = new Map(manifest.parts.map((p) => [p.key, p.kind]));
  const used = new Set();
  const use = (k, kind, path) => {
    if (k === undefined || k === null) return null;
    if (partKind.get(k) !== kind) throw invalid(`${path}: not a ${kind} part`);
    if (used.has(k)) throw invalid(`${path}: part used twice`);
    used.add(k);
    return k;
  };
  const projects = list(raw.projects, O.PARTS, "projects").map((x, i) => {
    const path = `projects[${i}]`;
    if (!isObj(x)) throw invalid(`${path}: must be an object`);
    if (typeof x.key !== "string" || !PART_KEY_RE.test(x.key)) throw invalid(`${path}.key: invalid`);
    const part = use(x.part, "project", `${path}.part`);
    const docsPart = part ? null : use(x.docsPart, "docs", `${path}.docsPart`);
    return {
      key: x.key, part, docsPart,
      name: text(x.name, LIMITS.SHORT_TEXT, `${path}.name`, { required: true }).trim(),
      prefix: text(x.prefix, LIMITS.SHORT_TEXT, `${path}.prefix`, { required: true }).trim(),
      template: x.template === "crm" ? "crm" : "default",
      color: color(x.color),
      confidential: x.confidential === true,
      teamRef: team(x.teamRef, `${path}.teamRef`),
    };
  });
  assertUnique(projects.map((x) => x.key), "projects");
  if (projects.some((x) => x.key === "org")) throw invalid("projects: the key org is the org documents'");
  for (const p of manifest.parts) if (p.kind === "project" && !used.has(p.key)) throw invalid(`manifest.parts[${p.key}]: no project entry`);
  // The one document part no project claims is the org's own documents.
  const orgDocs = manifest.parts.filter((p) => p.kind === "docs" && !used.has(p.key));
  if (orgDocs.length > 1) throw invalid("manifest.parts: one org document part at most");
  manifest.orgDocsPart = orgDocs[0]?.key || null;

  return { manifest, users, teams, projects, config: parseOrgConfig(raw.config), fingerprint: crypto.createHash("sha256").update(serialized).digest("hex") };
}

module.exports = { ORG_LIMITS, parseOrgHeader, CRM_LIMITS, crmRefsOf,DOCS_LIMITS, parseDocsHeader, parseDocIndex, parseDocChunk, hashDocChunk, hashList, PROJECT_LIMITS, parseProjectHeader, hashChunk, hashLinkBatch, parseIssueChunk, parseLinkBatch, FORMAT, FORMAT_VERSION, LIMITS, PRIORITIES, PERSONAL_DATA_MODES, LINK_RELATIONS, parseItkPayload, cleanFileName, isStrictDate, isEmail, isOptionKey, isFieldKey, isContentType, isUsableCode, stripControl };
