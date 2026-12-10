// Phase 6-2: field selection (?fields=id,status,assignee.name)
// Narrows the response envelope's data to a dot-path whitelist.
// Paged responses { items: [...], ... } apply projection only to the items array.

function projectOne(obj, paths) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return obj;
  const out = {};
  for (const path of paths) {
    const segs = path.split(".");
    let cur = obj;
    let ref = out;
    let bad = false;
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      if (cur == null || typeof cur !== "object") { bad = true; break; }
      if (i === segs.length - 1) {
        if (Object.prototype.hasOwnProperty.call(cur, seg)) ref[seg] = cur[seg];
      } else {
        if (cur[seg] == null) { bad = true; break; }
        if (!Object.prototype.hasOwnProperty.call(ref, seg)) ref[seg] = Array.isArray(cur[seg]) ? [] : {};
        ref = ref[seg];
        cur = cur[seg];
      }
    }
  }
  return out;
}

function applyProjection(data, paths) {
  if (Array.isArray(data)) return data.map(d => projectOne(d, paths));
  if (data && Array.isArray(data.items)) {
    return { ...data, items: data.items.map(d => projectOne(d, paths)) };
  }
  return projectOne(data, paths);
}

function fieldsMiddleware(req, res, next) {
  const raw = req.query?.fields;
  if (!raw) return next();
  const paths = String(raw).split(",").map(s => s.trim()).filter(Boolean);
  if (!paths.length) return next();

  const origJson = res.json.bind(res);
  res.json = function (body) {
    try {
      if (body && body.success && body.data !== undefined && body.data !== null) {
        body = { ...body, data: applyProjection(body.data, paths) };
      }
    } catch { /* ignore — pass through original */ }
    return origJson(body);
  };
  next();
}

module.exports = fieldsMiddleware;
module.exports.applyProjection = applyProjection;
module.exports.projectOne = projectOne;
