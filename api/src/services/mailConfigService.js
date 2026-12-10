// Global (platform-wide) mail delivery settings — a single org-independent record. Storage is
// delegated to configRepo (the backend abstraction).
//   dynamo: PK=CONFIG, SK=MAILTRANSPORT#global (unchanged key) / postgres: mail_config table (org_id NULL = global)
// Holds the transport (ses|smtp) and the SMTP connection details. The SMTP password is never
// stored in plaintext: it is encrypted with AES-256-GCM (the key is derived from JWT_SECRET) and
// never included in an outgoing response.
// At send time emailService reads the decrypted settings via getMailConfig(), falling back to env
// when there are none.

const crypto = require("crypto");
const { getRepos } = require("../repositories");

const configRepo = () => getRepos().configRepo;

// Encryption key: sha256 of JWT_SECRET (32 bytes). No extra env var needed.
function encKey() {
  return crypto.createHash("sha256").update(process.env.JWT_SECRET || "dev-only-mail-key").digest();
}

function encrypt(plain) {
  if (plain == null || plain === "") return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

function decrypt(b64) {
  if (!b64) return "";
  try {
    const buf = Buffer.from(b64, "base64");
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const enc = buf.subarray(28);
    const decipher = crypto.createDecipheriv("aes-256-gcm", encKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

// The global (org-independent) mail config row. Delegates to the repo with orgId=null.
async function getRaw() {
  return configRepo().getMailConfig(null);
}

// For emailService to send with — includes the decrypted password. Returns null when no
// transport is configured, which makes the caller fall back to env.
async function getMailConfig() {
  const it = await getRaw();
  if (!it || !it.transport) return null;
  return {
    transport: it.transport,
    smtpHost: it.smtpHost || "",
    smtpPort: it.smtpPort || 587,
    smtpSecure: it.smtpSecure === true,
    smtpUser: it.smtpUser || "",
    smtpPass: decrypt(it.smtpPassEnc),
    mailFrom: it.mailFrom || "",
  };
}

// For the UI and API responses — omits the password and only exposes whether one is set (hasSmtpPass).
async function getMailConfigPublic() {
  const it = await getRaw();
  return {
    transport: it?.transport || "",
    smtpHost: it?.smtpHost || "",
    smtpPort: it?.smtpPort || 587,
    smtpSecure: it?.smtpSecure === true,
    smtpUser: it?.smtpUser || "",
    mailFrom: it?.mailFrom || "",
    hasSmtpPass: !!it?.smtpPassEnc,
  };
}

// Save. An empty or omitted smtpPass keeps the existing ciphertext (password unchanged).
async function putMailConfig(input = {}) {
  const prev = await getRaw();
  let smtpPassEnc = prev?.smtpPassEnc || null;
  if (typeof input.smtpPass === "string" && input.smtpPass.length > 0) {
    smtpPassEnc = encrypt(input.smtpPass);
  }
  const transport = input.transport === "smtp" ? "smtp" : input.transport === "ses" ? "ses" : "";
  const item = {
    transport,
    smtpHost: input.smtpHost || "",
    smtpPort: Number(input.smtpPort) || 587,
    smtpSecure: input.smtpSecure === true,
    smtpUser: input.smtpUser || "",
    smtpPassEnc,
    mailFrom: input.mailFrom || "",
    updatedAt: new Date().toISOString(),
  };
  await configRepo().putMailConfig(null, item);
  return getMailConfigPublic();
}

module.exports = { getMailConfig, getMailConfigPublic, putMailConfig };
