// A container deployment (Docker, Coolify, Railway) on PostgreSQL: no AWS values to invent, and files
// on a local volume through the Standalone's S3-compatible handler (LOCAL_STORAGE_DIR).

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const express = require('express')
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, DeleteObjectsCommand, ListObjectsV2Command } = require('@aws-sdk/client-s3')
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner')

const { validateEnv } = require('../src/config/env')
const localStorage = require('../src/config/localStorage')

const JWT = 'unit-test-secret-that-is-32-bytes-long!'

function withEnv(values, fn) {
  const saved = {}
  for (const k of Object.keys(values)) {
    saved[k] = process.env[k]
    if (values[k] === undefined) delete process.env[k]
    else process.env[k] = values[k]
  }
  try { return fn() } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
}

test('the PostgreSQL backend boots without AWS_REGION or DYNAMODB_TABLE_NAME', () => {
  withEnv({ DB_BACKEND: 'postgres', JWT_SECRET: JWT, AWS_REGION: undefined, DYNAMODB_TABLE_NAME: undefined, STAGE: undefined, NODE_ENV: undefined }, () => {
    assert.doesNotThrow(() => validateEnv())
  })
})

test('the DynamoDB backend still names what it is missing', () => {
  withEnv({ DB_BACKEND: undefined, JWT_SECRET: JWT, AWS_REGION: undefined, DYNAMODB_TABLE_NAME: undefined, STAGE: undefined, NODE_ENV: undefined }, () => {
    assert.throws(() => validateEnv(), /AWS_REGION, DYNAMODB_TABLE_NAME/)
  })
})

test('local storage is off unless LOCAL_STORAGE_DIR is set', () => {
  const env = { JWT_SECRET: JWT, FRONT_URL: 'https://tracker.example.com' }
  assert.equal(localStorage.configure(4000, env), null)
  assert.equal(env.S3_ENDPOINT, undefined)
})

test('local storage points the S3 client at this server and signs links for the public address', () => {
  const env = { LOCAL_STORAGE_DIR: '/data/files', JWT_SECRET: JWT, FRONT_URL: 'https://tracker.example.com/' }
  const storage = localStorage.configure(4000, env)
  assert.equal(env.S3_ENDPOINT, 'http://127.0.0.1:4000/_s3')
  assert.equal(env.S3_PUBLIC_ENDPOINT, 'https://tracker.example.com/_s3')
  assert.equal(env.S3_FORCE_PATH_STYLE, 'true')
  assert.equal(env.UPLOAD_BUCKET, 'uploads')
  assert.equal(storage.dir, '/data/files')
  assert.equal(storage.accessKeyId, 'local-storage')
  assert.match(storage.secretAccessKey, /^[0-9a-f]{64}$/)
  assert.notEqual(storage.secretAccessKey, JWT)

  // The same secret gives the same key pair on the next start, and on another replica.
  const again = localStorage.configure(4000, { LOCAL_STORAGE_DIR: '/data/files', JWT_SECRET: JWT, FRONT_URL: 'https://tracker.example.com' })
  assert.equal(again.secretAccessKey, storage.secretAccessKey)
})

test('local storage keeps a key pair, bucket and public endpoint the deployment chose', () => {
  const env = {
    LOCAL_STORAGE_DIR: '/data/files', JWT_SECRET: JWT,
    AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE', AWS_SECRET_ACCESS_KEY: 'chosen', UPLOAD_BUCKET: 'mine',
    S3_PUBLIC_ENDPOINT: 'https://files.example.com/_s3/',
  }
  const storage = localStorage.configure(3000, env)
  assert.equal(storage.accessKeyId, 'AKIAEXAMPLE')
  assert.equal(storage.secretAccessKey, 'chosen')
  assert.equal(env.UPLOAD_BUCKET, 'mine')
  assert.equal(env.S3_PUBLIC_ENDPOINT, 'https://files.example.com/_s3')
})

test('local storage refuses a setup it could not serve', () => {
  assert.throws(() => localStorage.configure(4000, { LOCAL_STORAGE_DIR: 'files', JWT_SECRET: JWT, FRONT_URL: 'https://t.example.com' }), /absolute path/)
  assert.throws(() => localStorage.configure(4000, { LOCAL_STORAGE_DIR: '/data', JWT_SECRET: JWT }), /FRONT_URL/)
  assert.throws(() => localStorage.configure(4000, { LOCAL_STORAGE_DIR: '/data', JWT_SECRET: JWT, FRONT_URL: 'https://t.example.com', S3_ENDPOINT: 'http://minio:9000' }), /Use one/)
})

function fakeRes() {
  const out = { status: 200, body: null }
  const res = { status: (c) => { out.status = c; return res }, type: () => res, send: (b) => { out.body = b; return res } }
  return { res, out }
}

test('a body from outside is bounded before the handler buffers it', () => {
  const limit = localStorage.bodyLimit(1000)
  const call = (req) => { const { res, out } = fakeRes(); let passed = false; limit(req, res, () => { passed = true }); return { passed, out } }
  const outside = { remoteAddress: '172.18.0.5' }

  assert.equal(call({ method: 'PUT', headers: { 'content-length': '1000' }, socket: outside }).passed, true)
  assert.equal(call({ method: 'PUT', headers: { 'content-length': '1001' }, socket: outside }).out.status, 413)
  assert.equal(call({ method: 'PUT', headers: {}, socket: outside }).out.status, 411)
  assert.equal(call({ method: 'POST', headers: { 'transfer-encoding': 'chunked' }, socket: outside }).out.status, 411)
  // Reads carry no body, and the api's own writes come over loopback.
  assert.equal(call({ method: 'GET', headers: {}, socket: outside }).passed, true)
  assert.equal(call({ method: 'PUT', headers: { 'content-length': '999999' }, socket: { remoteAddress: '127.0.0.1' } }).passed, true)
})

test('the upload ceiling follows MAX_UPLOAD_MB', () => {
  assert.equal(localStorage.maxBodyBytes({}), 51 * 1024 * 1024)
  assert.equal(localStorage.maxBodyBytes({ MAX_UPLOAD_MB: '200' }), 201 * 1024 * 1024)
  assert.equal(localStorage.maxBodyBytes({ MAX_UPLOAD_MB: '5' }), 28 * 1024 * 1024)
})

function request(port, { method = 'GET', pathAndQuery, host, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathAndQuery, headers: { ...(host ? { host } : {}), ...headers } }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

test('files round-trip through /_s3: the SDK over loopback, a browser through the proxy host', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-storage-'))
  // A free port first: the S3 endpoint has to be known before the server listens.
  const probe = http.createServer().listen(0, '127.0.0.1')
  await new Promise((r) => probe.once('listening', r))
  const port = probe.address().port
  await new Promise((r) => probe.close(r))

  const env = { LOCAL_STORAGE_DIR: dir, JWT_SECRET: JWT, FRONT_URL: 'https://tracker.example.com' }
  const storage = localStorage.configure(port, env)

  const api = express()
  api.get('/health', (req, res) => res.json({ ok: true }))
  const server = localStorage.wrap(api, storage).listen(port, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }) })

  const clientConfig = (endpoint) => ({
    region: storage.region, endpoint, forcePathStyle: true,
    credentials: { accessKeyId: storage.accessKeyId, secretAccessKey: storage.secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
  })
  const internal = new S3Client(clientConfig(env.S3_ENDPOINT))
  const presign = new S3Client(clientConfig(env.S3_PUBLIC_ENDPOINT))
  const Bucket = env.UPLOAD_BUCKET

  // The api stores a file itself (a direct upload, an avatar, a backup).
  await internal.send(new PutObjectCommand({ Bucket, Key: 'upload/projects/p1/a.txt', Body: Buffer.from('hello'), ContentType: 'text/plain' }))
  const got = await internal.send(new GetObjectCommand({ Bucket, Key: 'upload/projects/p1/a.txt' }))
  assert.equal(await got.Body.transformToString(), 'hello')
  assert.equal(fs.readFileSync(path.join(dir, 'objects', Bucket, 'upload/projects/p1/a.txt'), 'utf8'), 'hello')

  // A browser uploads and downloads with presigned links. They name the public host; the reverse
  // proxy passes the request on with that Host header, which is what the signature covers.
  const putUrl = new URL(await getSignedUrl(presign, new PutObjectCommand({ Bucket, Key: 'upload/projects/p1/b.bin', ContentType: 'application/octet-stream' }), {
    expiresIn: 300, signableHeaders: new Set(['content-type']),
  }))
  assert.equal(putUrl.origin, 'https://tracker.example.com')
  assert.ok(putUrl.pathname.startsWith('/_s3/uploads/'))
  const put = await request(port, {
    method: 'PUT', pathAndQuery: putUrl.pathname + putUrl.search, host: putUrl.host,
    headers: { 'content-type': 'application/octet-stream', 'content-length': '3' }, body: Buffer.from('abc'),
  })
  assert.equal(put.status, 200)

  const getUrl = new URL(await getSignedUrl(presign, new GetObjectCommand({ Bucket, Key: 'upload/projects/p1/b.bin' }), { expiresIn: 300 }))
  const viaProxy = await request(port, { pathAndQuery: getUrl.pathname + getUrl.search, host: getUrl.host })
  assert.equal(viaProxy.status, 200)
  assert.equal(viaProxy.body.toString(), 'abc')

  // Signed for one host, sent to another: a proxy that rewrites Host breaks every link.
  const rewritten = await request(port, { pathAndQuery: getUrl.pathname + getUrl.search, host: 'api:4000' })
  assert.equal(rewritten.status, 403)

  // No signature, no file. Editor images are the exception, as under the bucket policy on AWS.
  const unsigned = await request(port, { pathAndQuery: '/_s3/uploads/upload/projects/p1/b.bin', host: 'tracker.example.com' })
  assert.equal(unsigned.status, 403)
  await internal.send(new PutObjectCommand({ Bucket, Key: 'upload/editor-images/x.png', Body: Buffer.from('png'), ContentType: 'image/png' }))
  const image = await request(port, { pathAndQuery: '/_s3/uploads/upload/editor-images/x.png', host: 'tracker.example.com' })
  assert.equal(image.status, 200)
  assert.equal(image.headers['content-type'], 'image/png')

  const listed = await internal.send(new ListObjectsV2Command({ Bucket, Prefix: 'upload/projects/' }))
  assert.deepEqual(listed.Contents.map((c) => c.Key).sort(), ['upload/projects/p1/a.txt', 'upload/projects/p1/b.bin'])
  await internal.send(new DeleteObjectCommand({ Bucket, Key: 'upload/projects/p1/a.txt' }))
  assert.equal(fs.existsSync(path.join(dir, 'objects', Bucket, 'upload/projects/p1/a.txt')), false)

  // The public prefix cannot be used to step out to a private object, raw or percent-encoded.
  for (const escape of ['../../upload/projects/p1/b.bin', '..%2F..%2Fupload%2Fprojects%2Fp1%2Fb.bin', '%2E%2E/%2e%2e/upload/projects/p1/b.bin', '..%5C..%5Cupload%5Cprojects%5Cp1%5Cb.bin']) {
    const res = await request(port, { pathAndQuery: `/_s3/uploads/upload/editor-images/${escape}`, host: 'tracker.example.com' })
    assert.equal(res.status, 400, escape)
    assert.doesNotMatch(res.body.toString(), /abc/)
  }
  assert.equal((await request(port, { pathAndQuery: '/_s3/..%2F..%2Fetc/passwd', host: 'tracker.example.com' })).status, 400)

  // An unsigned read cannot pick how the file is served; a signed link can.
  const asHtml = await request(port, { pathAndQuery: '/_s3/uploads/upload/editor-images/x.png?response-content-type=text/html&response-content-disposition=inline', host: 'tracker.example.com' })
  assert.equal(asHtml.status, 200)
  assert.equal(asHtml.headers['content-type'], 'image/png')
  assert.equal(asHtml.headers['content-disposition'], undefined)
  const textUrl = new URL(await getSignedUrl(presign, new GetObjectCommand({ Bucket, Key: 'upload/projects/p1/b.bin', ResponseContentType: 'text/plain; charset=utf-8' }), { expiresIn: 300 }))
  const asText = await request(port, { pathAndQuery: textUrl.pathname + textUrl.search, host: textUrl.host })
  assert.equal(asText.headers['content-type'], 'text/plain; charset=utf-8')
  // The same signed link with a second, different override in front of the signed one.
  const doubled = await request(port, { pathAndQuery: textUrl.pathname + '?response-content-type=text/html&' + textUrl.search.slice(1), host: textUrl.host })
  assert.notEqual(doubled.headers['content-type'], 'text/html')

  // No signature: refused, and nothing is written.
  const unsignedPut = await request(port, {
    method: 'PUT', pathAndQuery: '/_s3/uploads/upload/editor-images/evil.html', host: 'tracker.example.com',
    headers: { 'content-type': 'text/html', 'content-length': '5' }, body: Buffer.from('<p>x>'),
  })
  assert.equal(unsignedPut.status, 403)
  assert.equal(fs.existsSync(path.join(dir, 'objects', Bucket, 'upload/editor-images/evil.html')), false)
  assert.equal((await request(port, { pathAndQuery: '/_s3/uploads?list-type=2', host: 'tracker.example.com' })).status, 403)

  // Several keys at once (what deleting an issue or an org does), signed with the body's hash.
  await internal.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: [{ Key: 'upload/projects/p1/b.bin' }] } }))
  assert.equal(fs.existsSync(path.join(dir, 'objects', Bucket, 'upload/projects/p1/b.bin')), false)

  // Everything else still reaches the api.
  const health = await request(port, { pathAndQuery: '/health' })
  assert.equal(health.status, 200)
  assert.deepEqual(JSON.parse(health.body.toString()), { ok: true })
})

test('MCP discovery names the public web address, not the loopback the tools call', async () => {
  await withEnv({ JWT_SECRET: JWT, AWS_REGION: 'us-east-1', DYNAMODB_TABLE_NAME: 'test-users', FRONT_URL: 'https://tracker.example.com/', IT_SELF_HOST: 'http://127.0.0.1:4000' }, async () => {
    const { handleMcpRequest } = require('../src/mcp/rpcHandler')
    const out = { headers: {} }
    const res = { status: () => res, set: (h) => { Object.assign(out.headers, h); return res }, json: () => res, end: () => res }
    await handleMcpRequest({ headers: {}, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } }, res)
    assert.match(out.headers['WWW-Authenticate'], /resource_metadata="https:\/\/tracker\.example\.com\/\.well-known\/oauth-protected-resource"/)
  })
})
