// Multipart uploads kept in memory, with file names read as UTF-8.
//
// Browsers send a picked file's name as raw UTF-8 bytes in Content-Disposition, without the
// RFC 5987 `filename*` form. multer hands busboy `defParamCharset: "latin1"` unless told otherwise,
// which turns "한글.png" into "íê¸.png" before it reaches the attachment record or the S3 key.
const multer = require("multer");

function memoryUpload(limits) {
  return multer({ storage: multer.memoryStorage(), defParamCharset: "utf8", limits });
}

module.exports = { memoryUpload };
