// Matching rules for the CRM contact reverse lookup (phone number / name / e-mail).
//
// Pure and shared on purpose: both repository backends and the tests call these, so "the same
// number written differently" means the same thing on dynamo, on postgres and in the assertions.

// Digits only, with a Korean country code folded back to the domestic 0 prefix. That makes
// "010-1234-5678", "010 1234 5678", "+82 10-1234-5678", "0082 10 1234 5678" and "01012345678" all
// normalize alike, so any of them finds a contact stored as any other.
//
// The fold is conditional on the input actually being international, because this same function
// normalizes *partial* queries: an agent reading "8234" off a call log means the middle of
// 010-8234-5678, not the country code, and folding it unconditionally would turn that query into
// "034" and find nothing. So "82" has to be a country code by evidence — a leading + or the 00
// international access prefix — or by length, which a fragment typed into a search box never has.
function normalizePhone(value) {
  const raw = String(value == null ? "" : value).trim();
  let digits = raw.replace(/\D/g, "");
  // The 00 access prefix only counts on a full-length number: "0012" and "0082" are also plain
  // fragments of 010-0012-3456 / 010-0082-3456.
  const accessPrefix = digits.startsWith("0082") && digits.length >= 12;
  const international = raw.startsWith("+") || accessPrefix;
  if (accessPrefix) digits = digits.slice(2);
  if (digits.startsWith("82") && (international || digits.length >= 11)) {
    return `0${digits.slice(2)}`;
  }
  return digits;
}

// A query counts as a phone number only once it carries this many digits. Below it, a name query
// ("kim", or a name with one stray digit) would substring-match arbitrary stored numbers.
const MIN_PHONE_DIGITS = 2;

// Every number a contact holds: the phones list plus the legacy singular phone field.
function contactPhoneList(contact) {
  const phones = Array.isArray(contact && contact.phones) ? contact.phones : [];
  return [...phones, contact && contact.phone].filter(Boolean);
}

// Case-insensitive substring on name and e-mail, normalized substring on every phone number.
function matchesContact(contact, query) {
  const q = String(query == null ? "" : query).trim();
  if (!q || !contact) return false;
  const needle = q.toLowerCase();
  if (String(contact.name || "").toLowerCase().includes(needle)) return true;
  if (String(contact.email || "").toLowerCase().includes(needle)) return true;
  const digits = normalizePhone(q);
  if (digits.length < MIN_PHONE_DIGITS) return false;
  return contactPhoneList(contact).some((p) => normalizePhone(p).includes(digits));
}

module.exports = { normalizePhone, contactPhoneList, matchesContact, MIN_PHONE_DIGITS };
