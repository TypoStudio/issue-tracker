// Uploaded file names keep their Korean (and other non-ASCII) characters: the multipart parser
// reads the filename parameter as UTF-8, the way browsers send it, and still honours the
// RFC 5987 `filename*=UTF-8''…` form some clients use instead.

const test = require("node:test");
const assert = require("node:assert");
const express = require("express");
const { memoryUpload } = require("../src/utils/memoryUpload");

// Posts a hand-built multipart body, so the Content-Disposition bytes are exactly what is tested.
async function namesOf(dispositions) {
  const app = express();
  app.post("/u", memoryUpload({ files: 5 }).array("files", 5), (req, res) => res.json(req.files.map((f) => f.originalname)));
  const server = app.listen(0);
  try {
    const boundary = "----memoryUploadTest";
    const parts = dispositions.map((d) => Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; `),
      Buffer.from(d, "utf8"),
      Buffer.from("\r\nContent-Type: application/octet-stream\r\n\r\nx\r\n"),
    ]));
    const body = Buffer.concat([...parts, Buffer.from(`--${boundary}--\r\n`)]);
    const res = await fetch(`http://127.0.0.1:${server.address().port}/u`, {
      method: "POST",
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      body,
    });
    assert.strictEqual(res.status, 200);
    return await res.json();
  } finally {
    server.close();
  }
}

test("a raw UTF-8 Korean file name arrives as written", async () => {
  const names = await namesOf(['filename="한글 파일.png"', 'filename="日本語 ファイル.pdf"', 'filename="plain.txt"']);
  assert.deepStrictEqual(names, ["한글 파일.png", "日本語 ファイル.pdf", "plain.txt"]);
});

test("an RFC 5987 filename* Korean file name arrives as written", async () => {
  const names = await namesOf([`filename*=UTF-8''${encodeURIComponent("한글 파일.png")}`]);
  assert.deepStrictEqual(names, ["한글 파일.png"]);
});
