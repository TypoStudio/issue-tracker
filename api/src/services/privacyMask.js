// Masking helpers for personal data (CRM contacts: name, phone, email).
//
// Policy: list responses never carry raw personal data. Only a single-record detail lookup
// (getContact) or an explicitly audited reveal returns the original values, so a leak can never
// happen in bulk without an audit trail behind it.
//
// Masking happens on the server, not in the UI — a client-side blur would still ship the raw
// values over the wire and leave them readable through the API or devtools.

const STAR = "*";

// "홍길동" → "홍*동", "김철" → "김*", "A" → "*". The first and last characters survive so a
// support agent can still tell two people apart in a list.
function maskName(value) {
  const s = String(value == null ? "" : value).trim();
  if (!s) return "";
  if (s.length === 1) return STAR;
  if (s.length === 2) return s[0] + STAR;
  return s[0] + STAR.repeat(s.length - 2) + s[s.length - 1];
}

// "010-1234-5678" → "010-****-5678". Only the last four digits survive; separators are kept so
// the shape of the number still reads as a phone number.
function maskPhone(value) {
  const s = String(value == null ? "" : value).trim();
  if (!s) return "";
  const digitCount = (s.match(/\d/g) || []).length;
  if (digitCount <= 4) return s.replace(/\d/g, STAR);
  let seen = 0;
  const keepFrom = digitCount - 4;
  return s.replace(/\d/g, (d) => {
    const masked = seen < keepFrom ? STAR : d;
    seen += 1;
    return masked;
  });
}

// "gildong@example.com" → "gi*****@example.com". The domain survives because it identifies the
// customer company, not the person.
function maskEmail(value) {
  const s = String(value == null ? "" : value).trim();
  if (!s) return "";
  const at = s.lastIndexOf("@");
  if (at <= 0) return maskName(s);
  const local = s.slice(0, at);
  const domain = s.slice(at);
  if (local.length <= 2) return local[0] + STAR + domain;
  return local.slice(0, 2) + STAR.repeat(local.length - 2) + domain;
}

/**
 * Masks one contact record. `masked: true` tells the client the values on screen are not the
 * originals, so it can offer the audited "reveal" action instead of silently showing stars.
 */
function maskContact(contact) {
  if (!contact) return contact;
  return {
    ...contact,
    name: maskName(contact.name),
    phone: maskPhone(contact.phone),
    phones: Array.isArray(contact.phones) ? contact.phones.map(maskPhone) : contact.phones,
    email: maskEmail(contact.email),
    masked: true,
  };
}

function maskContacts(contacts) {
  return Array.isArray(contacts) ? contacts.map(maskContact) : contacts;
}

module.exports = { maskName, maskPhone, maskEmail, maskContact, maskContacts };
