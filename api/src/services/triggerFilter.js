// Trigger filter DSL evaluator.
// Applies condition expressions written by operators in trigger settings to event payloads
// and returns whether they match. See design-project-triggers.md §5.
//
// Combinators:    { all: [...] }, { any: [...] }, { none: [...] }
// Simple key-val: { "attachment.mime": "audio/m4a" }  ← AND
// Operator obj:   { "attachment.sizeBytes": { "$lte": 209715200 } }
// Single key cmp: { event: "attachment.added" }  ← matched against payload.type
//
// Nested field access via dot notation within the payload:
//   "issue.code" → payload.data.issue.code
//   "attachment.mime" → payload.data.attachment.mime
//   "event"            → payload.type

const OPERATORS = {
  $eq: (v, target) => v === target,
  $ne: (v, target) => v !== target,
  $in: (v, target) => Array.isArray(target) && target.includes(v),
  $nin: (v, target) => Array.isArray(target) && !target.includes(v),
  $prefix: (v, target) => typeof v === "string" && typeof target === "string" && v.startsWith(target),
  $suffix: (v, target) => typeof v === "string" && typeof target === "string" && v.endsWith(target),
  $regex: (v, target) => {
    if (typeof v !== "string" || typeof target !== "string") return false;
    try { return new RegExp(target).test(v); } catch { return false; }
  },
  $gt: (v, target) => typeof v === "number" && v > target,
  $gte: (v, target) => typeof v === "number" && v >= target,
  $lt: (v, target) => typeof v === "number" && v < target,
  $lte: (v, target) => typeof v === "number" && v <= target,
  $exists: (v, target) => (target ? v !== undefined && v !== null : v === undefined || v === null),
  // Array field contains the value — for enriched list fields such as issue.tags / issue.assigneeIds,
  // where $in (which compares a scalar against a list) cannot help.
  $contains: (v, target) => Array.isArray(v) && v.includes(target),
};

function getPath(payload, path) {
  if (!path) return undefined;
  if (path === "event") return payload?.type;
  if (path === "projectId") return payload?.projectId;
  if (path === "actor") return payload?.actor;
  // try data.* prefix automatically
  const parts = path.split(".");
  let cur = payload?.data;
  for (const p of parts) {
    if (cur == null) return undefined;
    cur = cur[p];
  }
  if (cur !== undefined) return cur;
  // fallback: look up directly on payload
  cur = payload;
  for (const p of parts) {
    if (cur == null) return undefined;
    cur = cur[p];
  }
  return cur;
}

function matchLeaf(payload, key, expected) {
  const actual = getPath(payload, key);
  if (expected && typeof expected === "object" && !Array.isArray(expected)) {
    // operator object — all operators must match (AND)
    const ops = Object.keys(expected);
    if (ops.every(op => op.startsWith("$"))) {
      return ops.every(op => {
        const fn = OPERATORS[op];
        if (!fn) return false;
        return fn(actual, expected[op]);
      });
    }
  }
  // equality check
  return actual === expected;
}

function evalNode(payload, node) {
  if (node == null) return true;
  if (typeof node !== "object" || Array.isArray(node)) return false;

  // combinator handling
  if (Array.isArray(node.all)) {
    return node.all.every(child => evalNode(payload, child));
  }
  if (Array.isArray(node.any)) {
    return node.any.some(child => evalNode(payload, child));
  }
  if (Array.isArray(node.none)) {
    return node.none.every(child => !evalNode(payload, child));
  }

  // key-value pairs are ANDed
  const keys = Object.keys(node);
  if (!keys.length) return true;
  return keys.every(k => matchLeaf(payload, k, node[k]));
}

function matchesFilter(payload, filter) {
  if (!filter) return true;
  try {
    return evalNode(payload, filter);
  } catch (err) {
    console.error("triggerFilter eval failed (ignored):", err?.message || err);
    return false;
  }
}

module.exports = {
  OPERATORS,
  matchesFilter,
  // for tests
  _getPath: getPath,
  _evalNode: evalNode,
};
