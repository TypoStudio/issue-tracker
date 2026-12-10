// Files from a quick chat, referenced by the issue the agent is asked to create (IST-17).
//
// Why only a reference: the file never reaches this server. On a relay quick chat the browser
// stages it on the user's computer (end-to-end encrypted), and the model sees it as a local path
// ending in its `att_` id. The intent therefore carries just those ids — the preview echoes them so
// the approval box can list the files, and the browser that approves uploads the bytes to the
// created issue through the ordinary attachment route, which enforces the per-issue limit and the
// project's size cap.

const MAX_ATTACHMENTS = 10; // same as fileService MAX_FILES — the per-issue attachment limit

const ID = /^att_[A-Za-z0-9_-]+$/;

exports.MAX_ATTACHMENTS = MAX_ATTACHMENTS;

exports.schema = {
  type: "array",
  items: { type: "string" },
  maxItems: MAX_ATTACHMENTS,
  description:
    "대화에 첨부된 파일 중 이 이슈에 함께 등록할 것. 첨부 경로 맨 끝의 att_ 로 시작하는 id(경로째 넘겨도 된다). "
    + `승인되면 이슈 첨부파일로 등록된다. 최대 ${MAX_ATTACHMENTS}개`,
};

/**
 * Normalizes `params.attachments` to a de-duplicated list of `att_` ids.
 * A path is reduced to its last segment, so the model may pass the path it was shown.
 *
 * @param {(msg: string) => Error} badRequest
 * @returns {string[] | undefined}
 */
exports.normalize = (value, badRequest) => {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw badRequest("attachments 는 att_ id 배열이어야 합니다");
  const ids = [];
  for (const raw of value) {
    const id = String(raw ?? "").trim().split(/[\\/]/).pop();
    if (!ID.test(id)) throw badRequest(`attachments 항목 '${raw}' 은(는) 대화 첨부의 att_ id 가 아닙니다`);
    if (!ids.includes(id)) ids.push(id);
  }
  if (ids.length > MAX_ATTACHMENTS) {
    throw badRequest(`첨부는 이슈당 최대 ${MAX_ATTACHMENTS}개입니다`);
  }
  return ids.length ? ids : undefined;
};
