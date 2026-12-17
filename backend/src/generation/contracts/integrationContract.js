const INTEGRATION_CONTRACT_VERSION = 1;

const MAX_CAPABILITIES = 32;
const MAX_ENDPOINTS = 24;
const MAX_MODELS = 24;
const MAX_ENVIRONMENT_VARIABLES = 24;
const MAX_UNRESOLVED = 32;
const MAX_FIELDS = 16;
const MAX_ERROR_RESPONSES = 8;
const MAX_STRING_LENGTH = 240;
const MAX_ID_LENGTH = 80;
const MAX_PATH_LENGTH = 180;
const MAX_DIAGNOSTICS = 48;
const MAX_SECRET_SCAN_DEPTH = 8;
const MAX_SECRET_SCAN_NODES = 2048;

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const AUTH_MODES = new Set(["public", "bearer", "session", "api-key"]);
const FIELD_TYPES = new Set(["string", "number", "integer", "boolean", "object", "array"]);
const CONTENT_TYPES = new Set([
  "application/json",
  "application/x-www-form-urlencoded",
  "multipart/form-data",
]);
const SECRET_KEYS = new Set([
  "value",
  "secretvalue",
  "password",
  "token",
  "apikey",
  "privatekey",
  "connectionstring",
  "credential",
]);

function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function addDiagnostic(diagnostics, code, path, reason) {
  if (diagnostics.length >= MAX_DIAGNOSTICS) return;
  diagnostics.push({ code, path, reason });
}

function addPriorityDiagnostic(diagnostics, code, path, reason) {
  const diagnostic = { code, path, reason };
  if (diagnostics.length >= MAX_DIAGNOSTICS) {
    diagnostics[MAX_DIAGNOSTICS - 1] = diagnostic;
    return;
  }
  diagnostics.push(diagnostic);
}

function hasExactKeys(value, keys) {
  return isPlainObject(value)
    && Object.keys(value).length === keys.length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
    && Object.keys(value).every((key) => keys.includes(key));
}

function validString(value, limit = MAX_STRING_LENGTH) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= limit;
}

function validIdentifier(value, limit = MAX_ID_LENGTH) {
  return validString(value, limit) && /^[A-Za-z][A-Za-z0-9._-]*$/.test(value.trim());
}

function validFieldName(value) {
  return validString(value, 64) && /^[A-Za-z][A-Za-z0-9_-]*$/.test(value.trim());
}

function validFileReference(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_PATH_LENGTH) return false;
  const path = value.trim();
  if (!path || path.includes("\\") || path.includes("\0") || path.includes("%")) return false;
  if (path.startsWith("/") || /^[A-Za-z]:/i.test(path) || /^[A-Za-z][A-Za-z\d+.-]*:\/\//i.test(path)) return false;
  const segments = path.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return false;
  return segments[0] === "frontend" || segments[0] === "backend";
}

function validScopedFileReference(value, root) {
  return validFileReference(value) && value.trim().startsWith(`${root}/`);
}

function validStatus(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

function inspectSecretKeys(value, path, diagnostics) {
  const stack = [{ value, path, depth: 0 }];
  const seen = new Set();
  let visitedNodes = 0;

  while (stack.length) {
    const current = stack.pop();
    visitedNodes += 1;
    if (visitedNodes > MAX_SECRET_SCAN_NODES) {
      addPriorityDiagnostic(diagnostics, "INTEGRATION_SECRET_SCAN_NODES_EXCEEDED", path, "The contract exceeded the bounded secret-scan node limit.");
      return;
    }
    if (current.depth > MAX_SECRET_SCAN_DEPTH) {
      addPriorityDiagnostic(diagnostics, "INTEGRATION_SECRET_SCAN_DEPTH_EXCEEDED", current.path, "The contract exceeded the bounded secret-scan depth limit.");
      return;
    }
    if (!current.value || typeof current.value !== "object") continue;
    if (seen.has(current.value)) continue;
    seen.add(current.value);
    if (Array.isArray(current.value)) {
      for (let index = current.value.length - 1; index >= 0; index -= 1) {
        stack.push({ value: current.value[index], path: `${current.path}[${index}]`, depth: current.depth + 1 });
      }
      continue;
    }
    if (!isPlainObject(current.value)) continue;
    for (const [key, child] of Object.entries(current.value)) {
      const normalizedKey = key.toLowerCase().replace(/[_-]/g, "");
      if (SECRET_KEYS.has(normalizedKey)) {
        addDiagnostic(diagnostics, "INTEGRATION_SECRET_VALUE_FORBIDDEN", `${current.path}.${key}`, "Credential material must not be included in the integration contract.");
      }
      stack.push({ value: child, path: `${current.path}.${key}`, depth: current.depth + 1 });
    }
  }
}

function containsEmbeddedCredential(value) {
  if (typeof value !== "string") return false;
  const isPlaceholder = (candidate) => {
    const normalized = candidate.trim().toLowerCase().replace(/[.,;:!?]+$/g, "").replace(/\s+/g, " ");
    return new Set([
      "required",
      "needed",
      "optional",
      "not required",
      "configured",
      "configured externally",
      "provided externally",
      "environment variable",
      "authentication",
      "auth",
      "token",
      "tokens",
      "credential",
      "credentials",
      "none",
      "n/a",
      "tbd",
      "todo",
      "placeholder",
    ]).has(normalized);
  };
  const assignmentPattern = /["']?\b(?:api[\s_-]*key|client[\s_-]*secret|password|access[\s_-]*token|refresh[\s_-]*token|jwt[\s_-]*secret)\b["']?\s*[:=]\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s"',;]+))/gi;
  for (const match of value.matchAll(assignmentPattern)) {
    const candidate = match[1] ?? match[2] ?? match[3] ?? "";
    if (candidate.trim() && !isPlaceholder(candidate)) return true;
  }
  const bearerMatch = value.match(/\bbearer\s+([A-Za-z0-9._~+\/-]+={0,2})(?=$|[\s"'.,;)}\]])/i);
  if (bearerMatch && !isPlaceholder(bearerMatch[1])) return true;
  return /\b(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|redis):\/\/[^\s/:@]+:[^\s/@]+@/i.test(value)
    || /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i.test(value);
}

function validateFreeText(value, path, diagnostics) {
  if (containsEmbeddedCredential(value)) {
    addDiagnostic(diagnostics, "INTEGRATION_SECRET_VALUE_FORBIDDEN", path, "Credential material must not be included in the integration contract.");
  }
}

function validateFieldList(value, path, diagnostics) {
  if (!Array.isArray(value) || value.length > MAX_FIELDS) {
    addDiagnostic(diagnostics, "INVALID_INTEGRATION_FIELDS", path, "Field definitions must be a bounded array.");
    return;
  }
  const names = new Set();
  for (const [index, field] of value.entries()) {
    const fieldPath = `${path}[${index}]`;
    if (!hasExactKeys(field, ["name", "type", "required"])) {
      addDiagnostic(diagnostics, "INVALID_INTEGRATION_FIELD", fieldPath, "Fields require exactly name, type, and required.");
      continue;
    }
    const name = typeof field.name === "string" ? field.name.trim() : "";
    if (!validFieldName(name)) addDiagnostic(diagnostics, "INVALID_INTEGRATION_FIELD_NAME", `${fieldPath}.name`, "Field names must be simple bounded identifiers.");
    const key = name.toLowerCase();
    if (names.has(key)) addDiagnostic(diagnostics, "DUPLICATE_INTEGRATION_FIELD", `${fieldPath}.name`, "Field names must be unique within a definition.");
    names.add(key);
    if (!FIELD_TYPES.has(field.type)) addDiagnostic(diagnostics, "UNSUPPORTED_INTEGRATION_FIELD_TYPE", `${fieldPath}.type`, "The field type is not supported.");
    if (typeof field.required !== "boolean") addDiagnostic(diagnostics, "INVALID_INTEGRATION_FIELD_REQUIRED", `${fieldPath}.required`, "Field required must be boolean.");
  }
}

function validateEnvironmentList(value, path, diagnostics, frontend) {
  if (!Array.isArray(value) || value.length > MAX_ENVIRONMENT_VARIABLES) {
    addDiagnostic(diagnostics, "INVALID_INTEGRATION_ENVIRONMENT", path, "Environment declarations must be a bounded array.");
    return;
  }
  const names = new Set();
  for (const [index, item] of value.entries()) {
    const itemPath = `${path}[${index}]`;
    if (!hasExactKeys(item, ["name", "required"])) {
      addDiagnostic(diagnostics, "INVALID_INTEGRATION_ENVIRONMENT_ENTRY", itemPath, "Environment declarations require exactly name and required.");
      continue;
    }
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const validName = frontend ? /^VITE_[A-Z0-9_]+$/.test(name) : /^[A-Z][A-Z0-9_]*$/.test(name);
    if (!validName) addDiagnostic(diagnostics, "INVALID_INTEGRATION_ENVIRONMENT_NAME", `${itemPath}.name`, "Environment names must use the supported application configuration format.");
    if (names.has(name)) addDiagnostic(diagnostics, "DUPLICATE_INTEGRATION_ENVIRONMENT", `${itemPath}.name`, "Environment names must be unique within their scope.");
    names.add(name);
    if (typeof item.required !== "boolean") addDiagnostic(diagnostics, "INVALID_INTEGRATION_ENVIRONMENT_REQUIRED", `${itemPath}.required`, "Environment required must be boolean.");
  }
}

function validateEndpoint(endpoint, index, diagnostics) {
  const path = `endpoints[${index}]`;
  const keys = ["id", "path", "method", "auth", "request", "success", "errors", "frontendConsumers", "backendFiles", "sourceFeature"];
  if (!hasExactKeys(endpoint, keys)) {
    addDiagnostic(diagnostics, "INVALID_INTEGRATION_ENDPOINT", path, "Endpoints contain an incomplete or unsupported structure.");
    return;
  }
  const endpointId = typeof endpoint.id === "string" ? endpoint.id.trim() : "";
  const endpointPath = typeof endpoint.path === "string" ? endpoint.path.trim() : "";
  if (!validIdentifier(endpointId)) addDiagnostic(diagnostics, "INVALID_INTEGRATION_ENDPOINT_ID", `${path}.id`, "Endpoint IDs must be bounded identifiers.");
  if (!/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/.test(endpointPath) || endpointPath.includes("//") || endpointPath.length > MAX_PATH_LENGTH) {
    addDiagnostic(diagnostics, "INVALID_INTEGRATION_ENDPOINT_PATH", `${path}.path`, "Endpoint paths must be absolute API paths without a host or duplicate separators.");
  }
  if (!METHODS.has(endpoint.method)) addDiagnostic(diagnostics, "UNSUPPORTED_INTEGRATION_METHOD", `${path}.method`, "The HTTP method is not supported.");
  if (!AUTH_MODES.has(endpoint.auth)) addDiagnostic(diagnostics, "UNSUPPORTED_INTEGRATION_AUTH", `${path}.auth`, "The authentication mode is not supported.");

  if (!hasExactKeys(endpoint.request, ["contentType", "fields"])) {
    addDiagnostic(diagnostics, "INVALID_INTEGRATION_REQUEST", `${path}.request`, "Requests require contentType and fields.");
  } else {
    if (endpoint.request.contentType !== null && !CONTENT_TYPES.has(endpoint.request.contentType)) {
      addDiagnostic(diagnostics, "UNSUPPORTED_INTEGRATION_CONTENT_TYPE", `${path}.request.contentType`, "The request content type is not supported.");
    }
    validateFieldList(endpoint.request.fields, `${path}.request.fields`, diagnostics);
  }

  if (!hasExactKeys(endpoint.success, ["status", "fields"])) {
    addDiagnostic(diagnostics, "INVALID_INTEGRATION_SUCCESS", `${path}.success`, "Success responses require status and fields.");
  } else {
    if (!validStatus(endpoint.success.status, 200, 299)) addDiagnostic(diagnostics, "INVALID_INTEGRATION_SUCCESS_STATUS", `${path}.success.status`, "Success status must be a 2xx HTTP status.");
    validateFieldList(endpoint.success.fields, `${path}.success.fields`, diagnostics);
  }

  if (!Array.isArray(endpoint.errors) || endpoint.errors.length > MAX_ERROR_RESPONSES) {
    addDiagnostic(diagnostics, "INVALID_INTEGRATION_ERRORS", `${path}.errors`, "Error responses must be a bounded array.");
  } else {
    const statuses = new Set();
    endpoint.errors.forEach((error, errorIndex) => {
      const errorPath = `${path}.errors[${errorIndex}]`;
      if (!hasExactKeys(error, ["status", "fields"])) {
        addDiagnostic(diagnostics, "INVALID_INTEGRATION_ERROR", errorPath, "Error responses require status and fields.");
        return;
      }
      if (!validStatus(error.status, 400, 599)) addDiagnostic(diagnostics, "INVALID_INTEGRATION_ERROR_STATUS", `${errorPath}.status`, "Error status must be a 4xx or 5xx HTTP status.");
      if (statuses.has(error.status)) addDiagnostic(diagnostics, "DUPLICATE_INTEGRATION_ERROR_STATUS", `${errorPath}.status`, "Error response statuses must be unique.");
      statuses.add(error.status);
      validateFieldList(error.fields, `${errorPath}.fields`, diagnostics);
    });
  }

  for (const [name, value, root] of [["frontendConsumers", endpoint.frontendConsumers, "frontend"], ["backendFiles", endpoint.backendFiles, "backend"]]) {
    if (!Array.isArray(value) || value.length > MAX_ENVIRONMENT_VARIABLES || value.some((file) => !validScopedFileReference(file, root))) {
      addDiagnostic(diagnostics, "INVALID_INTEGRATION_FILE_REFERENCE", `${path}.${name}`, "File references must be bounded project-relative frontend or backend paths.");
    }
  }
  if (endpoint.sourceFeature !== null && !validString(endpoint.sourceFeature)) addDiagnostic(diagnostics, "INVALID_INTEGRATION_SOURCE_FEATURE", `${path}.sourceFeature`, "The source feature must be null or a bounded string.");
  validateFreeText(endpoint.sourceFeature, `${path}.sourceFeature`, diagnostics);
}

function validateIntegrationContract(contract) {
  const diagnostics = [];
  if (!isPlainObject(contract)) {
    addDiagnostic(diagnostics, "INVALID_INTEGRATION_CONTRACT", "contract", "The integration contract must be an object.");
    return { valid: false, diagnostics };
  }
  inspectSecretKeys(contract, "contract", diagnostics);

  const topLevelKeys = ["version", "capabilities", "endpoints", "models", "environment", "unresolved"];
  if (!hasExactKeys(contract, topLevelKeys)) addDiagnostic(diagnostics, "INVALID_INTEGRATION_CONTRACT", "contract", "The contract contains an incomplete or unsupported top-level structure.");
  if (contract.version !== INTEGRATION_CONTRACT_VERSION) addDiagnostic(diagnostics, "INVALID_INTEGRATION_VERSION", "contract.version", "The integration contract version is not supported.");

  if (!Array.isArray(contract.capabilities) || contract.capabilities.length > MAX_CAPABILITIES) {
    addDiagnostic(diagnostics, "INVALID_INTEGRATION_CAPABILITIES", "capabilities", "Capabilities must be a bounded array.");
  } else {
    const ids = new Set();
    contract.capabilities.forEach((capability, index) => {
      const path = `capabilities[${index}]`;
      if (!hasExactKeys(capability, ["id", "status", "sourceFeature"])) {
        addDiagnostic(diagnostics, "INVALID_INTEGRATION_CAPABILITY", path, "Capabilities require exactly id, status, and sourceFeature.");
        return;
      }
      if (!validIdentifier(capability.id)) addDiagnostic(diagnostics, "INVALID_INTEGRATION_CAPABILITY_ID", `${path}.id`, "Capability IDs must be bounded identifiers.");
      const capabilityId = typeof capability.id === "string" ? capability.id.trim() : "";
      if (ids.has(capabilityId)) addDiagnostic(diagnostics, "DUPLICATE_INTEGRATION_CAPABILITY", `${path}.id`, "Capability IDs must be unique.");
      ids.add(capabilityId);
      if (!["required", "optional", "unresolved"].includes(capability.status)) addDiagnostic(diagnostics, "INVALID_INTEGRATION_CAPABILITY_STATUS", `${path}.status`, "Capability status is not supported.");
      if (capability.sourceFeature !== null && !validString(capability.sourceFeature)) addDiagnostic(diagnostics, "INVALID_INTEGRATION_SOURCE_FEATURE", `${path}.sourceFeature`, "The source feature must be null or a bounded string.");
      validateFreeText(capability.sourceFeature, `${path}.sourceFeature`, diagnostics);
    });
  }

  if (!Array.isArray(contract.endpoints) || contract.endpoints.length > MAX_ENDPOINTS) {
    addDiagnostic(diagnostics, "INVALID_INTEGRATION_ENDPOINTS", "endpoints", "Endpoints must be a bounded array.");
  } else {
    const ids = new Set();
    const routes = new Set();
    contract.endpoints.forEach((endpoint, index) => {
      validateEndpoint(endpoint, index, diagnostics);
      if (!isPlainObject(endpoint)) return;
      if (typeof endpoint.id === "string") {
        const endpointId = endpoint.id.trim();
        if (ids.has(endpointId)) addDiagnostic(diagnostics, "DUPLICATE_INTEGRATION_ENDPOINT_ID", `endpoints[${index}].id`, "Endpoint IDs must be unique.");
        ids.add(endpointId);
      }
      if (typeof endpoint.path === "string" && typeof endpoint.method === "string") {
        const route = `${endpoint.method.toUpperCase()} ${endpoint.path.trim()}`;
        if (routes.has(route)) addDiagnostic(diagnostics, "DUPLICATE_INTEGRATION_ROUTE", `endpoints[${index}]`, "Path and method combinations must be unique.");
        routes.add(route);
      }
    });
  }

  if (!Array.isArray(contract.models) || contract.models.length > MAX_MODELS) {
    addDiagnostic(diagnostics, "INVALID_INTEGRATION_MODELS", "models", "Models must be a bounded array.");
  } else {
    const ids = new Set();
    contract.models.forEach((model, index) => {
      const path = `models[${index}]`;
      if (!hasExactKeys(model, ["id", "fields"])) {
        addDiagnostic(diagnostics, "INVALID_INTEGRATION_MODEL", path, "Models require exactly id and fields.");
        return;
      }
      if (!validIdentifier(model.id)) addDiagnostic(diagnostics, "INVALID_INTEGRATION_MODEL_ID", `${path}.id`, "Model IDs must be bounded identifiers.");
      const modelId = typeof model.id === "string" ? model.id.trim() : "";
      if (ids.has(modelId)) addDiagnostic(diagnostics, "DUPLICATE_INTEGRATION_MODEL", `${path}.id`, "Model IDs must be unique.");
      ids.add(modelId);
      validateFieldList(model.fields, `${path}.fields`, diagnostics);
    });
  }

  if (!hasExactKeys(contract.environment, ["frontend", "server"])) {
    addDiagnostic(diagnostics, "INVALID_INTEGRATION_ENVIRONMENT", "environment", "Environment requires frontend and server scopes.");
  } else {
    validateEnvironmentList(contract.environment.frontend, "environment.frontend", diagnostics, true);
    validateEnvironmentList(contract.environment.server, "environment.server", diagnostics, false);
  }

  if (!Array.isArray(contract.unresolved) || contract.unresolved.length > MAX_UNRESOLVED) {
    addDiagnostic(diagnostics, "INVALID_INTEGRATION_UNRESOLVED", "unresolved", "Unresolved capabilities must be a bounded array.");
  } else {
    const ids = new Set();
    contract.unresolved.forEach((item, index) => {
      const path = `unresolved[${index}]`;
      if (!hasExactKeys(item, ["id", "reason"])) {
        addDiagnostic(diagnostics, "INVALID_INTEGRATION_UNRESOLVED_ENTRY", path, "Unresolved entries require exactly id and reason.");
        return;
      }
      if (!validIdentifier(item.id)) addDiagnostic(diagnostics, "INVALID_INTEGRATION_UNRESOLVED_ID", `${path}.id`, "Unresolved IDs must be bounded identifiers.");
      const unresolvedId = typeof item.id === "string" ? item.id.trim() : "";
      if (ids.has(unresolvedId)) addDiagnostic(diagnostics, "DUPLICATE_INTEGRATION_UNRESOLVED", `${path}.id`, "Unresolved IDs must be unique.");
      ids.add(unresolvedId);
      if (!validString(item.reason)) addDiagnostic(diagnostics, "INVALID_INTEGRATION_UNRESOLVED_REASON", `${path}.reason`, "An unresolved capability needs a bounded reason.");
      validateFreeText(item.reason, `${path}.reason`, diagnostics);
    });
  }
  return { valid: diagnostics.length === 0, diagnostics };
}

function trimString(value) {
  return typeof value === "string" ? value.trim() : value;
}

function normalizeFields(fields) {
  return fields.map((field) => ({ name: trimString(field.name), type: field.type, required: field.required }));
}

function normalizeIntegrationContract(contract) {
  const validation = validateIntegrationContract(contract);
  if (!validation.valid) return { contract: null, diagnostics: validation.diagnostics };
  const normalized = {
    version: contract.version,
    capabilities: contract.capabilities.map((item) => ({ id: trimString(item.id), status: item.status, sourceFeature: trimString(item.sourceFeature) })),
    endpoints: contract.endpoints.map((endpoint) => ({
      id: trimString(endpoint.id),
      path: trimString(endpoint.path),
      method: endpoint.method,
      auth: endpoint.auth,
      request: { contentType: endpoint.request.contentType, fields: normalizeFields(endpoint.request.fields) },
      success: { status: endpoint.success.status, fields: normalizeFields(endpoint.success.fields) },
      errors: endpoint.errors.map((error) => ({ status: error.status, fields: normalizeFields(error.fields) })),
      frontendConsumers: endpoint.frontendConsumers.map(trimString),
      backendFiles: endpoint.backendFiles.map(trimString),
      sourceFeature: trimString(endpoint.sourceFeature),
    })),
    models: contract.models.map((model) => ({ id: trimString(model.id), fields: normalizeFields(model.fields) })),
    environment: {
      frontend: contract.environment.frontend.map((item) => ({ name: trimString(item.name), required: item.required })),
      server: contract.environment.server.map((item) => ({ name: trimString(item.name), required: item.required })),
    },
    unresolved: contract.unresolved.map((item) => ({ id: trimString(item.id), reason: trimString(item.reason) })),
  };
  return { contract: normalized, diagnostics: [] };
}

function buildOptionalIntegrationContract({ backendCapabilities = [] } = {}) {
  if (!Array.isArray(backendCapabilities)) return { contract: null, diagnostics: [] };
  const recognized = backendCapabilities.filter((capability) => isPlainObject(capability)
    && capability.status === "known"
    && validIdentifier(capability.name)
    && validString(capability.sourceFeature));
  if (!recognized.length) return { contract: null, diagnostics: [] };

  const unresolved = recognized.map((capability) => ({
    id: capability.name.trim(),
    reason: "The capability is requested, but no authoritative endpoint, model, or environment contract was provided.",
  }));
  return normalizeIntegrationContract({
    version: INTEGRATION_CONTRACT_VERSION,
    capabilities: recognized.map((capability) => ({
      id: capability.name.trim(),
      status: "unresolved",
      sourceFeature: capability.sourceFeature.trim(),
    })),
    endpoints: [],
    models: [],
    environment: { frontend: [], server: [] },
    unresolved,
  });
}

module.exports = {
  AUTH_MODES,
  CONTENT_TYPES,
  FIELD_TYPES,
  INTEGRATION_CONTRACT_VERSION,
  MAX_DIAGNOSTICS,
  MAX_ENDPOINTS,
  MAX_FIELDS,
  MAX_SECRET_SCAN_DEPTH,
  MAX_SECRET_SCAN_NODES,
  METHODS,
  buildOptionalIntegrationContract,
  normalizeIntegrationContract,
  validateIntegrationContract,
};
