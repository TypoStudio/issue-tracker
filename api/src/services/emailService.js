// Outbound email with a pluggable transport, selected at call time from env:
//   - MAIL_TRANSPORT=ses                  → AWS SES (deploy / Lambda)
//   - SMTP_HOST set (or MAIL_TRANSPORT=smtp) → SMTP via nodemailer (local MailHog/Mailpit, Gmail, SES-SMTP…)
//   - neither                              → dev fallback: log to console, do not send
//
// Keep payloads small and never log full reset links in production transports.
//
// `to`/`cc` accept a single address or an array. `from` overrides the configured sender
// (used by email triggers, where the operator picks the sender per trigger).

const MAIL_FROM = process.env.MAIL_FROM || "Issue Tracker <no-reply@issue-tracker.local>";
const mailConfigService = require("./mailConfigService");

function resolveTransport() {
  const explicit = (process.env.MAIL_TRANSPORT || "").toLowerCase();
  if (explicit === "ses") return "ses";
  if (explicit === "smtp") return "smtp";
  if (process.env.SMTP_HOST) return "smtp";
  return "dev";
}

// Normalizes a recipient field (string | string[]) to a trimmed address array.
function toList(v) {
  if (!v) return [];
  const arr = Array.isArray(v) ? v : String(v).split(",");
  return arr.map(s => String(s).trim()).filter(Boolean);
}

// cfg: the result of mailConfigService.getMailConfig() (the global DB settings). Used when
// present, otherwise env takes over.
async function sendViaSmtp({ to, cc, subject, html, text, from }, cfg) {
  const nodemailer = require("nodemailer");
  const host = (cfg && cfg.smtpHost) || process.env.SMTP_HOST;
  const port = Number((cfg && cfg.smtpPort) || process.env.SMTP_PORT || 587);
  const secure = cfg ? cfg.smtpSecure : (process.env.SMTP_SECURE === "true" || port === 465);
  const user = (cfg && cfg.smtpUser) || process.env.SMTP_USER;
  const pass = (cfg && cfg.smtpPass) || process.env.SMTP_PASS;
  const sender = from || (cfg && cfg.mailFrom) || MAIL_FROM;
  const ccList = toList(cc);
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    ...(user ? { auth: { user, pass } } : {}),
  });
  const info = await transporter.sendMail({
    from: sender,
    to: toList(to),
    ...(ccList.length ? { cc: ccList } : {}),
    subject,
    html,
    text,
  });
  return { transport: "smtp", messageId: info.messageId, delivered: true };
}

async function sendViaSes({ to, cc, subject, html, text, from }, cfg) {
  const { SESClient, SendEmailCommand } = require("@aws-sdk/client-ses");
  const client = new SESClient({ region: process.env.AWS_REGION || "us-east-1" });
  const ccList = toList(cc);
  const res = await client.send(new SendEmailCommand({
    Source: from || (cfg && cfg.mailFrom) || MAIL_FROM,
    Destination: {
      ToAddresses: toList(to),
      ...(ccList.length ? { CcAddresses: ccList } : {}),
    },
    Message: {
      Subject: { Data: subject, Charset: "UTF-8" },
      Body: {
        ...(html ? { Html: { Data: html, Charset: "UTF-8" } } : {}),
        ...(text ? { Text: { Data: text, Charset: "UTF-8" } } : {}),
      },
    },
  }));
  return { transport: "ses", messageId: res.MessageId, delivered: true };
}

// Returns { transport, delivered, messageId?, devFallback? }. Throws only on a
// real transport failure (SMTP/SES) so the caller can decide how to surface it.
async function sendMail({ to, cc, subject, html, text, from }) {
  // Prefer the global DB settings (saved by a platform admin on the mail settings page), falling
  // back to env when there are none.
  let cfg = null;
  try { cfg = await mailConfigService.getMailConfig(); } catch { cfg = null; }
  const transport = (cfg && cfg.transport) || resolveTransport();
  const args = { to, cc, subject, html, text, from };
  if (transport === "ses") return sendViaSes(args, cfg);
  if (transport === "smtp") return sendViaSmtp(args, cfg);
  // dev fallback — no mail server configured.
  console.log(`[emailService] DEV fallback (no transport). to=${toList(to).join(",")} subject=${subject}`);
  return { transport: "dev", delivered: false, devFallback: true };
}

module.exports = { sendMail, MAIL_FROM };
