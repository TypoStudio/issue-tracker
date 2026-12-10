// How local-s3.js names the file an object key is stored in (Windows cannot hold every key as it is).
"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { keyToRelPath, relPathToKey } = require("../local-s3.js");

const BACKUP_KEY = "org-deletes/org_747a0f324bcf-2026-12-10T07:15:40.065Z.json";

test("Windows stores the characters it refuses in a file name percent-encoded", () => {
  const rel = keyToRelPath(BACKUP_KEY, "win32");
  assert.equal(rel, "org-deletes/org_747a0f324bcf-2026-12-10T07%3A15%3A40.065Z.json");
  assert.doesNotMatch(keyToRelPath('a<b>c:d"e|f?g*h\ti', "win32"), /[<>:"|?*\x00-\x1f]/);
});

test("a stored name decodes back to its key, a literal percent sign included", () => {
  for (const key of [BACKUP_KEY, "upload/a%3Ab.txt", "upload/50%.txt", 'x/<>:"|?*%/y', "plain/key.png"]) {
    assert.equal(relPathToKey(keyToRelPath(key, "win32"), "win32"), key);
  }
  assert.notEqual(keyToRelPath("upload/a%3Ab.txt", "win32"), keyToRelPath("upload/a:b.txt", "win32"));
});

test("keys without those characters keep their path, so files stored before are still found", () => {
  const key = "upload/projects/ab62417b/issues/ad7d401d/ee4f0f77/hello_world-1.txt";
  assert.equal(keyToRelPath(key, "win32"), key);
});

test("other platforms keep the key as the path", () => {
  for (const platform of ["darwin", "linux"]) {
    assert.equal(keyToRelPath(BACKUP_KEY, platform), BACKUP_KEY);
    assert.equal(relPathToKey("upload/a%3Ab.txt", platform), "upload/a%3Ab.txt");
  }
});
