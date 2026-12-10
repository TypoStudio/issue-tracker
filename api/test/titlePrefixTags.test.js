const test = require("node:test");
const assert = require("node:assert");
const { splitTitlePrefixTags } = require("../src/services/issueManagerService");

test("single prefix becomes a tag and leaves the title", () => {
  assert.deepStrictEqual(splitTitlePrefixTags("[버그] 로그인 실패"), { title: "로그인 실패", tags: ["버그"] });
});

test("consecutive prefixes, with or without spaces", () => {
  assert.deepStrictEqual(splitTitlePrefixTags("[버그][긴급] 제목"), { title: "제목", tags: ["버그", "긴급"] });
  assert.deepStrictEqual(splitTitlePrefixTags("  [버그] [ 긴급 ]제목"), { title: "제목", tags: ["버그", "긴급"] });
});

test("brackets later in the title are left alone", () => {
  assert.deepStrictEqual(splitTitlePrefixTags("로그인 [버그] 실패"), { title: "로그인 [버그] 실패", tags: [] });
});

test("a title that is only prefixes is not emptied", () => {
  assert.deepStrictEqual(splitTitlePrefixTags("[버그]"), { title: "[버그]", tags: [] });
  assert.deepStrictEqual(splitTitlePrefixTags("[버그][긴급]  "), { title: "[버그][긴급]  ", tags: [] });
});

test("empty brackets are dropped, non-strings pass through", () => {
  assert.deepStrictEqual(splitTitlePrefixTags("[][버그] 제목"), { title: "제목", tags: ["버그"] });
  assert.deepStrictEqual(splitTitlePrefixTags(undefined), { title: undefined, tags: [] });
});
