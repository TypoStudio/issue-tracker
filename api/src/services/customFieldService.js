// customFieldService — org-scoped custom field definitions.
//
// PK pattern:
//   PK=ORG#<orgId>#CONFIG, SK=CUSTOMFIELD#<key>
//
// DB access is delegated to configRepo; only orchestration such as validation and buildPublic stays here.

"use strict";

const { getRepos } = require("../repositories");

function appError(message, statusCode, errorCode, messageVars) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  err.messageVars = messageVars;
  return err;
}

function buildPublic(item) {
  if (!item) return null;
  return {
    key: item.key,
    label: item.label,
    type: item.type,
    options: item.options || null,
    appliesTo: item.appliesTo || "issue",
    required: !!item.required,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

const ALLOWED_TYPES = new Set(["string", "number", "boolean", "select", "multiselect", "date"]);
const ALLOWED_APPLIES = new Set(["issue", "project", "team"]);

function validateDefinition({ key, label, type, options, appliesTo, required }) {
  if (!key || !/^[a-z][a-z0-9_]{1,32}$/.test(key)) {
    throw appError("errors.customfield.invalid_key", 400, "INVALID_CUSTOMFIELD_KEY");
  }
  if (!label || typeof label !== "string") {
    throw appError("errors.customfield.label_required", 400, "INVALID_CUSTOMFIELD_LABEL");
  }
  if (!ALLOWED_TYPES.has(type)) {
    throw appError("errors.customfield.invalid_type", 400, "INVALID_CUSTOMFIELD_TYPE", { types: [...ALLOWED_TYPES].join("/") });
  }
  if ((type === "select" || type === "multiselect") && !Array.isArray(options)) {
    throw appError("errors.customfield.options_required", 400, "INVALID_CUSTOMFIELD_OPTIONS");
  }
  if (appliesTo && !ALLOWED_APPLIES.has(appliesTo)) {
    throw appError("errors.customfield.invalid_applies", 400, "INVALID_CUSTOMFIELD_APPLIES", { applies: [...ALLOWED_APPLIES].join("/") });
  }
  if (required !== undefined && typeof required !== "boolean") {
    throw appError("errors.customfield.required_boolean", 400, "INVALID_CUSTOMFIELD_REQUIRED");
  }
}

async function putCustomField(orgId, definition) {
  validateDefinition(definition);
  const now = new Date().toISOString();
  // Preserve createdAt: keep the existing record's value when there is one.
  const prev = await getRepos().configRepo.getCustomField(orgId, definition.key);
  const domainItem = {
    orgId,
    key: definition.key,
    label: definition.label,
    type: definition.type,
    options: definition.options || null,
    appliesTo: definition.appliesTo || "issue",
    required: !!definition.required,
    createdAt: prev?.createdAt || now,
    updatedAt: now,
  };
  const saved = await getRepos().configRepo.putCustomField(orgId, domainItem);
  return buildPublic(saved);
}

async function listCustomFields(orgId) {
  const items = await getRepos().configRepo.listCustomFields(orgId);
  return items.map(buildPublic);
}

async function deleteCustomField(orgId, key) {
  return getRepos().configRepo.deleteCustomField(orgId, key);
}

const FIELD_ERROR_MESSAGES = {
  REQUIRED: "errors.customField.required",
  NOT_NUMBER: "errors.customField.expects_number",
  NOT_BOOLEAN: "errors.customField.expects_boolean",
  NOT_STRING: "errors.customField.expects_string",
  NOT_IN_OPTIONS: "errors.customField.invalid_option",
  INVALID_DATE: "errors.customField.expects_iso_date",
  UNKNOWN_FIELD: "errors.customField.undefined_key",
};

const isMap = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const isBlank = (v) => v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && v.length === 0);
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// What the controllers used to store instead of the values: [] or [{ key, code }].
const isLegacyErrorList = (v) => Array.isArray(v) && v.every((e) => isMap(e) && typeof e.key === "string" && typeof e.code === "string");

// Type check against definitions already in hand.
function checkValues(defs, values) {
  const errors = [];
  for (const def of defs) {
    const v = has(values, def.key) ? values[def.key] : undefined;
    if (isBlank(v)) {
      if (def.required) errors.push({ key: def.key, code: "REQUIRED" });
      continue;
    }
    const options = def.options || [];
    switch (def.type) {
      case "number":
        if (typeof v === "number" ? !Number.isFinite(v) : typeof v !== "string" || !/^-?\d+(\.\d+)?$/.test(v)) {
          errors.push({ key: def.key, code: "NOT_NUMBER" });
        }
        break;
      case "boolean":
        if (typeof v !== "boolean") errors.push({ key: def.key, code: "NOT_BOOLEAN" });
        break;
      case "select":
        if (!options.includes(v)) errors.push({ key: def.key, code: "NOT_IN_OPTIONS" });
        break;
      case "multiselect":
        if (!Array.isArray(v) || v.some((x) => !options.includes(x))) {
          errors.push({ key: def.key, code: "NOT_IN_OPTIONS" });
        }
        break;
      case "date":
        if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(v) || isNaN(Date.parse(v))) {
          errors.push({ key: def.key, code: "INVALID_DATE" });
        }
        break;
      case "string":
        if (typeof v !== "string") errors.push({ key: def.key, code: "NOT_STRING" });
        break;
    }
  }
  return errors;
}

function refuseValues(defs, errors) {
  const err = appError("errors.customField.values_invalid", 400, "CUSTOM_FIELD_INVALID");
  err.data = { fields: errors };
  const defOf = new Map(defs.map((d) => [d.key, d]));
  err.messageKeys = errors.map((e) => ({
    key: FIELD_ERROR_MESSAGES[e.code],
    vars: { key: defOf.get(e.key)?.label || e.key, options: (defOf.get(e.key)?.options || []).join("/") },
  }));
  return err;
}

// Returns the map to store, or throws a 400 listing each refused field in data.fields.
// `previous` is the record's current map when updating and undefined when creating.
//
// An update merges: a key left out keeps its value, and a blank value clears it. A value the record
// already holds is not checked again, so a client echoing what it read is never refused because a
// definition changed or was deleted after the value was saved. That also keeps the values of a
// deleted field on the record. A key with no definition is refused when it is new or changed.
// `required` covers every definition on create; an update refuses only a required field the request
// itself blanks, so records from before the field existed can still be edited.
async function validateValues(orgId, values, appliesTo = "issue", previous) {
  const stored = isMap(previous) ? previous : {};
  // A client still holding a legacy list sent nothing usable: same as not sending customFields.
  if (values === null || isLegacyErrorList(values)) return stored;
  if (!isMap(values)) {
    const err = appError("errors.customField.values_invalid", 400, "CUSTOM_FIELD_INVALID");
    err.data = { fields: [{ key: "customFields", code: "NOT_OBJECT" }] };
    throw err;
  }

  const defs = (await listCustomFields(orgId)).filter(
    (d) => (d.appliesTo || "issue") === appliesTo
  );
  const changed = Object.fromEntries(
    Object.entries(values).filter(([k, v]) => isBlank(v) || !(has(stored, k) && sameValue(v, stored[k])))
  );
  const known = new Set(defs.map((d) => d.key));
  const checked = previous === undefined ? defs : defs.filter((d) => has(changed, d.key));
  const errors = [
    ...Object.keys(changed).filter((k) => !known.has(k) && !isBlank(changed[k])).map((key) => ({ key, code: "UNKNOWN_FIELD" })),
    ...checkValues(checked, changed),
  ];
  if (errors.length) throw refuseValues(defs, errors);

  const merged = { ...stored, ...values };
  for (const k of Object.keys(merged)) if (isBlank(merged[k])) delete merged[k];
  for (const d of checked) {
    if (d.type === "number" && has(merged, d.key) && has(changed, d.key)) merged[d.key] = Number(merged[d.key]);
  }
  return merged;
}

module.exports = {
  checkValues,
  putCustomField,
  listCustomFields,
  deleteCustomField,
  validateValues,
};
