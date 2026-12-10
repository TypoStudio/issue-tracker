// Symmetric encryption helper for stored integration secrets and tokens (git and friends) — AES-256-GCM.
//
// Storage format: "enc:v1:<b64 iv>:<b64 tag>:<b64 ct>". A value without the marker is treated as
// legacy plaintext and returned as-is by decrypt, so the migration needs no downtime and existing
// plaintext secrets/tokens keep working.
//
// Key: derived via sha256 (32 bytes) from GIT_ENC_KEY when set, otherwise JWT_SECRET. No separate
// key distribution or rotation is required, but changing the key makes existing ciphertext
// undecryptable — so decrypt warns and returns the original value rather than taking the service down.

const crypto = require("crypto");

const MARKER = "enc:v1:";

function encKey() {
  const src = process.env.GIT_ENC_KEY || process.env.JWT_SECRET || "dev-only-secret-crypto-key";
  return crypto.createHash("sha256").update(String(src)).digest(); // 32 bytes
}

// plaintext → "enc:v1:iv:tag:ct". null and empty strings pass through unchanged, preserving their
// "nothing stored" meaning.
function encrypt(plain) {
  if (plain == null || plain === "") return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encKey(), iv);
  const ct = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${MARKER}${iv.toString("base64")}:${tag.toString("base64")}:${ct.toString("base64")}`;
}

// "enc:v1:..." → plaintext. Without the marker the value is legacy plaintext and is returned
// as-is. On a decryption failure it warns and returns the original.
function decrypt(value) {
  if (value == null || value === "") return value;
  const s = String(value);
  if (!s.startsWith(MARKER)) return value; // legacy plaintext compatibility
  try {
    const [ivB64, tagB64, ctB64] = s.slice(MARKER.length).split(":");
    const iv = Buffer.from(ivB64, "base64");
    const tag = Buffer.from(tagB64, "base64");
    const ct = Buffer.from(ctB64, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", encKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch (e) {
    console.warn("secretCrypto decrypt failed, returning the original value:", e?.message || e);
    return value;
  }
}

module.exports = { encrypt, decrypt };
