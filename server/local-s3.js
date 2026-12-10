// IST-86-1 spike: a tiny S3-compatible endpoint backed by the local disk, mounted in the same
// Node process as the api. The api keeps using @aws-sdk/client-s3 unchanged — it is simply
// pointed here with S3_ENDPOINT / S3_PUBLIC_ENDPOINT = http://127.0.0.1:<port>/_s3.
//
// Covered: path-style PutObject, GetObject (+ response-content-* overrides), HeadObject,
// DeleteObject, DeleteObjects (POST ?delete) and ListObjectsV2 — the calls fileService,
// pluginService, orgService and authService make. Every request must carry a valid SigV4
// signature (presigned query or Authorization header) for the configured key pair, except
// unsigned GETs under upload/editor-images/ (the AWS bucket policy makes that prefix public-read).
//
// Not covered (spike scope): aws-chunked streaming uploads, multipart uploads, versioning.
//
// A server deployment mounts this too (api/src/config/localStorage.js), reachable from the
// internet. So nothing here may trust a request before its signature: the body is read only after
// the signature holds, a key cannot step out of its prefix with "..", and an unsigned read cannot
// choose its own Content-Type.
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

const PUBLIC_READ_PREFIX = "upload/editor-images/";

// Windows refuses < > : " | ? * and control characters in a file name, and an S3 key may hold any
// of them: the org-delete backup's key ends in an ISO time, colons included. There they are stored
// percent-encoded ("%" too, so a file name decodes back to exactly one key for ListObjectsV2).
// Every other platform keeps the key as the path, as data folders written so far have it.
const WINDOWS_UNSAFE = /[<>:"|?*%\x00-\x1f]/g;
function keyToRelPath(key, platform = process.platform) {
  if (platform !== "win32") return key;
  return key.replace(WINDOWS_UNSAFE, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
}
function relPathToKey(rel, platform = process.platform) {
  if (platform !== "win32") return rel;
  return rel.replace(/%([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function createLocalS3({ root, accessKeyId, secretAccessKey, region, apiRequire }) {
  const { SignatureV4 } = apiRequire("@smithy/signature-v4");
  const { Hash } = apiRequire("@smithy/hash-node");
  const signer = new SignatureV4({
    credentials: { accessKeyId, secretAccessKey },
    region,
    service: "s3",
    sha256: Hash.bind(null, "sha256"),
    uriEscapePath: false, // S3 signs the already-encoded path as-is
    applyChecksum: false,
  });

  const objectsRoot = path.join(root, "objects");
  const metaRoot = path.join(root, "meta");

  // A bucket is one path segment, and neither it nor a key may hold a "." or ".." segment: the
  // public-read test below looks at the key's prefix, and "upload/editor-images/../../x" would
  // pass it and then resolve to a private object. Backslashes count as separators (Windows).
  const dotSegment = (name) => name.split(/[\\/]/).some((seg) => seg === "." || seg === "..");
  const validBucket = (bucket) => !!bucket && !/[\\/\x00]/.test(bucket) && !dotSegment(bucket);
  const validKey = (key) => !key.includes("\x00") && !dotSegment(key);

  // Resolve bucket/key to a path inside root; refuse anything that escapes it.
  function filePaths(bucket, key) {
    if (!validBucket(bucket) || !validKey(key)) return null;
    const rel = keyToRelPath(key);
    const obj = path.resolve(objectsRoot, bucket, rel);
    const meta = path.resolve(metaRoot, bucket, rel + ".json");
    if (!obj.startsWith(path.resolve(objectsRoot) + path.sep) || !meta.startsWith(path.resolve(metaRoot) + path.sep)) {
      return null;
    }
    return { obj, meta };
  }

  function sendError(res, status, code, message) {
    res.status(status).type("application/xml").send(
      `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message || code}</Message></Error>`
    );
  }

  function parseAmzDate(s) {
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(s || "");
    return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : null;
  }

  // Rebuild the request the SDK signed and compare signatures (constant time). Needs no body: a
  // header-signed request carries the hash of its body in a signed header, which is returned for
  // the caller to hold the body to once it has read it. Null when the signature does not hold.
  async function verify(req, rawPath, query) {
    const host = req.headers.host || "";

    if (query["X-Amz-Signature"]) {
      const given = query["X-Amz-Signature"];
      const date = parseAmzDate(query["X-Amz-Date"]);
      const expires = Number(query["X-Amz-Expires"]);
      if (!date || !expires) return null;
      if (Date.now() > date.getTime() + expires * 1000) return null;
      if (!String(query["X-Amz-Credential"] || "").startsWith(accessKeyId + "/")) return null;
      const signedHeaders = String(query["X-Amz-SignedHeaders"] || "host").split(";");
      const headers = {};
      for (const h of signedHeaders) headers[h] = h === "host" ? host : req.headers[h];
      // The presigner signs with this header and then hoists it into the query, keeping its casing;
      // the payload hash in the canonical request is read from it.
      headers["X-Amz-Content-Sha256"] = query["X-Amz-Content-Sha256"] || "UNSIGNED-PAYLOAD";
      const unsignedQuery = { ...query };
      delete unsignedQuery["X-Amz-Signature"];
      const signed = await signer.presign(
        { method: req.method, protocol: "http:", hostname: host.split(":")[0], path: rawPath, query: unsignedQuery, headers },
        { signingDate: date, expiresIn: expires }
      );
      return safeEqual(signed.query["X-Amz-Signature"], given) ? { payloadHash: null } : null;
    }

    const auth = req.headers.authorization || "";
    const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/[^,]+, ?SignedHeaders=([^,]+), ?Signature=([0-9a-f]+)$/.exec(auth);
    if (!m || m[1] !== accessKeyId) return null;
    const date = parseAmzDate(req.headers["x-amz-date"]);
    if (!date || Math.abs(Date.now() - date.getTime()) > 15 * 60 * 1000) return null;
    const payloadHash = req.headers["x-amz-content-sha256"];
    if (!payloadHash || payloadHash.startsWith("STREAMING-")) return null;
    // The hash only binds the body if it is itself under the signature.
    if (!m[2].split(";").includes("x-amz-content-sha256")) return null;
    const headers = {};
    for (const h of m[2].split(";")) headers[h] = h === "host" ? host : req.headers[h];
    const signed = await signer.sign(
      { method: req.method, protocol: "http:", hostname: host.split(":")[0], path: rawPath, query, headers },
      { signingDate: date }
    );
    const sig = /Signature=([0-9a-f]+)/.exec(signed.headers.authorization || "");
    if (!sig || !safeEqual(sig[1], m[3])) return null;
    return { payloadHash: payloadHash === "UNSIGNED-PAYLOAD" ? null : payloadHash };
  }

  function safeEqual(a, b) {
    const x = Buffer.from(String(a || ""));
    const y = Buffer.from(String(b || ""));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });
  }

  async function listKeys(dir, prefix, out) {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await listKeys(path.join(dir, e.name), rel, out);
      else out.push(relPathToKey(rel));
    }
  }

  const xmlEscape = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]));

  // Express handler, mounted at /_s3.
  return async function localS3(req, res) {
    try {
      const rawPath = req.originalUrl.split("?")[0];
      // One reading of the query for both the signature and the handling below: a repeated
      // parameter must not verify as one value and act as another.
      const query = {};
      for (const [k, v] of new URLSearchParams(req.originalUrl.split("?")[1] || "")) query[k] = v;
      const rel = req.path.replace(/^\/+/, "");
      const slash = rel.indexOf("/");
      let bucket, key;
      try {
        bucket = decodeURIComponent(slash < 0 ? rel : rel.slice(0, slash));
        key = slash < 0 ? "" : decodeURIComponent(rel.slice(slash + 1));
      } catch {
        return sendError(res, 400, "InvalidURI");
      }
      if (!validBucket(bucket)) return sendError(res, 400, "InvalidBucketName");
      if (!validKey(key)) return sendError(res, 400, "InvalidKey");

      const publicRead = (req.method === "GET" || req.method === "HEAD") && key.startsWith(PUBLIC_READ_PREFIX)
        && !query["X-Amz-Signature"] && !req.headers.authorization;
      // The signature first, the body after: an unsigned request is turned away without this
      // process holding a byte of what it sends.
      let payloadHash = null;
      if (!publicRead) {
        const checked = await verify(req, rawPath, query);
        if (!checked) return sendError(res, 403, "SignatureDoesNotMatch");
        payloadHash = checked.payloadHash;
      }
      const needsBody = req.method === "PUT" || req.method === "POST";
      const body = needsBody ? await readBody(req) : null;
      if (payloadHash) {
        const actual = crypto.createHash("sha256").update(body || Buffer.alloc(0)).digest("hex");
        if (actual !== payloadHash) return sendError(res, 403, "XAmzContentSHA256Mismatch");
      }

      // Bucket-level calls.
      if (!key) {
        if (req.method === "GET" && query["list-type"] === "2") {
          const prefix = String(query.prefix || "");
          const all = [];
          await listKeys(path.join(objectsRoot, bucket), "", all);
          const keys = all.filter((k) => k.startsWith(prefix)).sort();
          const max = Math.min(Number(query["max-keys"] || 1000), 1000);
          const start = query["continuation-token"] ? keys.indexOf(String(query["continuation-token"])) : 0;
          const page = keys.slice(Math.max(start, 0), Math.max(start, 0) + max);
          const next = keys[Math.max(start, 0) + max];
          const contents = await Promise.all(page.map(async (k) => {
            const st = await fsp.stat(path.join(objectsRoot, bucket, keyToRelPath(k)));
            return `<Contents><Key>${xmlEscape(k)}</Key><Size>${st.size}</Size><LastModified>${st.mtime.toISOString()}</LastModified></Contents>`;
          }));
          return res.type("application/xml").send(
            `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${xmlEscape(bucket)}</Name><Prefix>${xmlEscape(prefix)}</Prefix>` +
            `<KeyCount>${page.length}</KeyCount><MaxKeys>${max}</MaxKeys><IsTruncated>${next ? "true" : "false"}</IsTruncated>` +
            (next ? `<NextContinuationToken>${xmlEscape(next)}</NextContinuationToken>` : "") +
            `${contents.join("")}</ListBucketResult>`
          );
        }
        if (req.method === "POST" && "delete" in query) {
          const keys = [...body.toString("utf8").matchAll(/<Key>([\s\S]*?)<\/Key>/g)].map((m) => m[1]
            .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&"));
          for (const k of keys) {
            const p = filePaths(bucket, k);
            if (p) { await fsp.rm(p.obj, { force: true }); await fsp.rm(p.meta, { force: true }); }
          }
          return res.type("application/xml").send(
            `<?xml version="1.0" encoding="UTF-8"?><DeleteResult>${keys.map((k) => `<Deleted><Key>${xmlEscape(k)}</Key></Deleted>`).join("")}</DeleteResult>`
          );
        }
        return sendError(res, 501, "NotImplemented");
      }

      const p = filePaths(bucket, key);
      if (!p) return sendError(res, 400, "InvalidKey");

      if (req.method === "PUT") {
        await fsp.mkdir(path.dirname(p.obj), { recursive: true });
        await fsp.mkdir(path.dirname(p.meta), { recursive: true });
        await fsp.writeFile(p.obj, body);
        const etag = crypto.createHash("md5").update(body).digest("hex");
        await fsp.writeFile(p.meta, JSON.stringify({ contentType: req.headers["content-type"] || "application/octet-stream", etag }));
        res.set("ETag", `"${etag}"`);
        return res.status(200).end();
      }

      if (req.method === "GET" || req.method === "HEAD") {
        // Open first and stat the handle, so a concurrent delete cannot fail the stream mid-response.
        let fh;
        try { fh = await fsp.open(p.obj, "r"); } catch { return sendError(res, 404, "NoSuchKey"); }
        const st = await fh.stat();
        let meta = {};
        try { meta = JSON.parse(await fsp.readFile(p.meta, "utf8")); } catch { /* no sidecar */ }
        // The response-* overrides are the signer's to choose. An unsigned (public) read gets the
        // stored type only, or anyone could have an uploaded image served as text/html here.
        const overrides = publicRead ? {} : query;
        res.set("Content-Type", String(overrides["response-content-type"] || meta.contentType || "application/octet-stream"));
        if (overrides["response-content-disposition"]) res.set("Content-Disposition", String(overrides["response-content-disposition"]));
        res.set("Content-Length", String(st.size));
        res.set("Last-Modified", st.mtime.toUTCString());
        res.set("X-Content-Type-Options", "nosniff");
        if (meta.etag) res.set("ETag", `"${meta.etag}"`);
        if (req.method === "HEAD") { await fh.close(); return res.status(200).end(); }
        return fh.createReadStream().on("error", () => res.destroy()).pipe(res);
      }

      if (req.method === "DELETE") {
        await fsp.rm(p.obj, { force: true });
        await fsp.rm(p.meta, { force: true });
        return res.status(204).end();
      }

      return sendError(res, 405, "MethodNotAllowed");
    } catch (err) {
      console.error("[local-s3]", err);
      return sendError(res, 500, "InternalError", err.message);
    }
  };
}

module.exports = { createLocalS3, keyToRelPath, relPathToKey };
