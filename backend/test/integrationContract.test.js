const assert = require("node:assert/strict");
const test = require("node:test");

const {
  INTEGRATION_CONTRACT_VERSION,
  MAX_SECRET_SCAN_DEPTH,
  MAX_SECRET_SCAN_NODES,
  buildOptionalIntegrationContract,
  normalizeIntegrationContract,
  validateIntegrationContract,
} = require("../src/generation/contracts/integrationContract");

function field(name, type = "string", required = true) {
  return { name, type, required };
}

function endpoint(overrides = {}) {
  return {
    id: "contact-submit",
    path: "/api/contact",
    method: "POST",
    auth: "public",
    request: { contentType: "application/json", fields: [field("email"), field("message")] },
    success: { status: 201, fields: [field("id")] },
    errors: [{ status: 400, fields: [field("message")] }],
    frontendConsumers: ["frontend/src/pages/Contact.jsx"],
    backendFiles: ["backend/src/routes/contactRoutes.js"],
    sourceFeature: "Contact form",
    ...overrides,
  };
}

function contract(overrides = {}) {
  return {
    version: INTEGRATION_CONTRACT_VERSION,
    capabilities: [{ id: "contact-form", status: "required", sourceFeature: "Contact form" }],
    endpoints: [endpoint()],
    models: [{ id: "contact-submission", fields: [field("email"), field("message")] }],
    environment: {
      frontend: [{ name: "VITE_API_URL", required: true }],
      server: [{ name: "MONGO_URI", required: true }],
    },
    unresolved: [],
    ...overrides,
  };
}

function codes(result) {
  return result.diagnostics.map((diagnostic) => diagnostic.code);
}

test("normalizes a valid contact-form contract without changing its meaning", () => {
  const source = contract({
    endpoints: [endpoint({ id: " contact-submit ", path: " /api/contact " })],
  });
  const result = normalizeIntegrationContract(source);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.contract.endpoints[0].id, "contact-submit");
  assert.equal(result.contract.endpoints[0].path, "/api/contact");
  assert.equal(result.contract.environment.server[0].name, "MONGO_URI");
  assert.equal(validateIntegrationContract(result.contract).valid, true);
});

test("accepts an empty contract for a project with no backend API", () => {
  const result = normalizeIntegrationContract({
    version: 1,
    capabilities: [],
    endpoints: [],
    models: [],
    environment: { frontend: [], server: [] },
    unresolved: [],
  });
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.contract.endpoints, []);
});

test("builds only unresolved capability entries from recognized backend hints", () => {
  const result = buildOptionalIntegrationContract({
    backendCapabilities: [
      { name: "authentication", sourceFeature: "Login", status: "known" },
      { name: "search", sourceFeature: "Search", status: "known" },
      { name: "custom", sourceFeature: "Custom feature", status: "unknown" },
    ],
  });
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.contract.capabilities, [
    { id: "authentication", status: "unresolved", sourceFeature: "Login" },
    { id: "search", status: "unresolved", sourceFeature: "Search" },
  ]);
  assert.equal(result.contract.endpoints.length, 0);
  assert.equal(result.contract.models.length, 0);
  assert.deepEqual(result.contract.environment, { frontend: [], server: [] });
  assert.deepEqual(result.contract.unresolved.map((item) => item.id), ["authentication", "search"]);
});

test("omits the optional contract when no valid recognized backend hints exist", () => {
  assert.equal(buildOptionalIntegrationContract({ backendCapabilities: [] }).contract, null);
  assert.equal(buildOptionalIntegrationContract({ backendCapabilities: [{ name: "search", sourceFeature: "bad", status: "unknown" }] }).contract, null);
  assert.equal(buildOptionalIntegrationContract({ backendCapabilities: [{ name: "search", sourceFeature: "apiKey=secret", status: "known" }] }).contract, null);
  assert.equal(buildOptionalIntegrationContract({ backendCapabilities: null }).contract, null);
});

test("preserves multiple endpoints and explicitly unresolved capabilities", () => {
  const source = contract({
    endpoints: [endpoint(), endpoint({ id: "contact-status", path: "/api/contact/status", method: "GET", request: { contentType: null, fields: [] }, success: { status: 200, fields: [field("ready", "boolean")] }, errors: [] })],
    unresolved: [{ id: "search", reason: "The requested search behavior has no authoritative endpoint definition yet." }],
  });
  const result = normalizeIntegrationContract(source);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.contract.endpoints.length, 2);
  assert.equal(result.contract.unresolved[0].id, "search");
});

test("rejects duplicate endpoint IDs and path/method combinations", () => {
  const result = validateIntegrationContract(contract({ endpoints: [endpoint(), endpoint()] }));
  assert.ok(codes(result).includes("DUPLICATE_INTEGRATION_ENDPOINT_ID"));
  assert.ok(codes(result).includes("DUPLICATE_INTEGRATION_ROUTE"));
});

test("rejects unsupported methods and authentication modes", () => {
  const result = validateIntegrationContract(contract({ endpoints: [endpoint({ method: "OPTIONS", auth: "oauth" })] }));
  assert.ok(codes(result).includes("UNSUPPORTED_INTEGRATION_METHOD"));
  assert.ok(codes(result).includes("UNSUPPORTED_INTEGRATION_AUTH"));
});

test("rejects malformed request and response field definitions", () => {
  const result = validateIntegrationContract(contract({
    endpoints: [endpoint({
      request: { contentType: "text/plain", fields: [{ name: "email", type: "file", required: "yes" }, { name: "email", type: "string", required: true }] },
      success: { status: 500, fields: [{ name: "bad.name", type: "string", required: true }] },
      errors: [{ status: 200, fields: [] }, { status: 400, fields: [] }],
    })],
  }));
  assert.ok(codes(result).includes("UNSUPPORTED_INTEGRATION_CONTENT_TYPE"));
  assert.ok(codes(result).includes("UNSUPPORTED_INTEGRATION_FIELD_TYPE"));
  assert.ok(codes(result).includes("INVALID_INTEGRATION_FIELD_REQUIRED"));
  assert.ok(codes(result).includes("DUPLICATE_INTEGRATION_FIELD"));
  assert.ok(codes(result).includes("INVALID_INTEGRATION_SUCCESS_STATUS"));
  assert.ok(codes(result).includes("INVALID_INTEGRATION_ERROR_STATUS"));
});

test("rejects unsafe endpoint paths and file references", () => {
  const result = validateIntegrationContract(contract({
    endpoints: [endpoint({ path: "https://example.com/api", frontendConsumers: ["../secret.txt"], backendFiles: ["C:\\secret.js"] })],
  }));
  assert.ok(codes(result).includes("INVALID_INTEGRATION_ENDPOINT_PATH"));
  assert.ok(codes(result).includes("INVALID_INTEGRATION_FILE_REFERENCE"));
});

test("rejects cross-scope ownership references while accepting valid frontend and backend files", () => {
  const crossScope = validateIntegrationContract(contract({
    endpoints: [endpoint({
      frontendConsumers: ["backend/src/routes/contactRoutes.js"],
      backendFiles: ["frontend/src/pages/Contact.jsx"],
    })],
  }));
  assert.ok(codes(crossScope).includes("INVALID_INTEGRATION_FILE_REFERENCE"));

  const valid = validateIntegrationContract(contract());
  assert.equal(valid.valid, true);
});

test("rejects endpoint, field, and environment collection overflow", () => {
  const tooManyFields = Array.from({ length: 17 }, (_, index) => field(`field${index}`));
  const endpoints = Array.from({ length: 25 }, (_, index) => endpoint({ id: `endpoint-${index}`, path: `/api/items/${index}` }));
  const result = validateIntegrationContract(contract({
    endpoints,
    models: [{ id: "large", fields: tooManyFields }],
    environment: { frontend: Array.from({ length: 25 }, (_, index) => ({ name: `VITE_VAR_${index}`, required: false })), server: [] },
  }));
  assert.ok(codes(result).includes("INVALID_INTEGRATION_ENDPOINTS"));
  assert.ok(codes(result).includes("INVALID_INTEGRATION_FIELDS"));
  assert.ok(codes(result).includes("INVALID_INTEGRATION_ENVIRONMENT"));
});

test("rejects secret-like values and keeps environment declarations value-free", () => {
  const source = contract({
    environment: { frontend: [{ name: "VITE_API_URL", required: true, value: "https://api.example.test" }], server: [] },
    endpoints: [endpoint({ request: { contentType: "application/json", fields: [field("password")] }, secret: "should-not-be-accepted" })],
  });
  const result = validateIntegrationContract(source);
  assert.ok(codes(result).includes("INTEGRATION_SECRET_VALUE_FORBIDDEN"));
  assert.ok(codes(result).includes("INVALID_INTEGRATION_ENVIRONMENT_ENTRY"));
  assert.ok(codes(result).includes("INVALID_INTEGRATION_ENDPOINT"));
});

test("rejects embedded credentials in supported free-text fields without rejecting ordinary descriptions", () => {
  const credentialValues = [
    "api key=sk-example-123456789",
    '"apiKey": "secret-value"',
    '"password" : \'hunter2\'',
    '"clientSecret"= "abc123"',
    "client_secret: secret-value-123",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature",
    "Authorization: Bearer abc123",
    "Authorization: Bearer YWJjZA==",
    "mongodb+srv://user:password@cluster.example/database",
    "password=hunter2",
    "-----BEGIN PRIVATE KEY-----\\nsecret\\n-----END PRIVATE KEY-----",
  ];

  for (const value of credentialValues) {
    const sourceFeature = validateIntegrationContract(contract({
      capabilities: [{ id: "capability", status: "required", sourceFeature: value }],
    }));
    assert.ok(codes(sourceFeature).includes("INTEGRATION_SECRET_VALUE_FORBIDDEN"), value);

    const reason = validateIntegrationContract(contract({
      unresolved: [{ id: "unresolved", reason: value }],
    }));
    assert.ok(codes(reason).includes("INTEGRATION_SECRET_VALUE_FORBIDDEN"), value);

    const endpointSource = validateIntegrationContract(contract({
      endpoints: [endpoint({ sourceFeature: value })],
    }));
    assert.ok(codes(endpointSource).includes("INTEGRATION_SECRET_VALUE_FORBIDDEN"), value);
  }

  const ordinary = validateIntegrationContract(contract({
    capabilities: [{ id: "auth", status: "required", sourceFeature: "Users authenticate with bearer tokens." }],
    unresolved: [{ id: "search", reason: "Requires an API key authentication decision." }, { id: "password", reason: "password: needed" }],
    endpoints: [endpoint({ sourceFeature: "The contact form uses passwordless email confirmation." }), endpoint({ id: "optional", path: "/api/optional", sourceFeature: "client secret: configured externally" })],
  }));
  assert.equal(ordinary.valid, true);
});

test("rejects contracts that exceed the iterative secret-scan depth limit", () => {
  const nested = {};
  let current = nested;
  for (let index = 0; index <= MAX_SECRET_SCAN_DEPTH + 1; index += 1) {
    current.child = {};
    current = current.child;
  }
  const result = validateIntegrationContract(contract({ extra: nested }));
  assert.equal(result.valid, false);
  assert.ok(codes(result).includes("INTEGRATION_SECRET_SCAN_DEPTH_EXCEEDED"));
});

test("rejects contracts that exceed the iterative secret-scan node limit", () => {
  const oversized = Array.from({ length: MAX_SECRET_SCAN_NODES + 1 }, () => ({}));
  const result = validateIntegrationContract(contract({ extra: oversized }));
  assert.equal(result.valid, false);
  assert.ok(codes(result).includes("INTEGRATION_SECRET_SCAN_NODES_EXCEEDED"));
});

test("accepts supported input within scan limits and normalizes idempotently", () => {
  const first = normalizeIntegrationContract(contract());
  assert.deepEqual(first.diagnostics, []);
  const second = normalizeIntegrationContract(first.contract);
  assert.deepEqual(second, first);
});

test("accepts a structurally valid contract near the supported collection limits within the scan budget", () => {
  const nearLimit = contract({
    capabilities: Array.from({ length: 32 }, (_, index) => ({ id: `capability-${index}`, status: "optional", sourceFeature: null })),
    endpoints: Array.from({ length: 24 }, (_, index) => endpoint({
      id: `endpoint-${index}`,
      path: `/api/items/${index}`,
      request: { contentType: null, fields: [] },
      success: { status: 200, fields: [] },
      errors: [],
      frontendConsumers: [],
      backendFiles: [],
      sourceFeature: null,
    })),
    models: Array.from({ length: 24 }, (_, index) => ({ id: `model-${index}`, fields: [] })),
    environment: {
      frontend: Array.from({ length: 24 }, (_, index) => ({ name: `VITE_VAR_${index}`, required: false })),
      server: Array.from({ length: 24 }, (_, index) => ({ name: `SERVER_VAR_${index}`, required: false })),
    },
    unresolved: Array.from({ length: 32 }, (_, index) => ({ id: `unresolved-${index}`, reason: "Needs a later implementation decision." })),
  });
  const result = validateIntegrationContract(nearLimit);
  assert.equal(result.valid, true);
  assert.equal(result.diagnostics.some((diagnostic) => diagnostic.code.startsWith("INTEGRATION_SECRET_SCAN_")), false);
});

test("rejects root primitives, arrays, and malformed nested structures without throwing", () => {
  for (const input of [null, [], "contract", 42]) {
    assert.doesNotThrow(() => normalizeIntegrationContract(input));
    assert.equal(normalizeIntegrationContract(input).contract, null);
  }

  const malformed = [
    contract({ endpoints: [endpoint({ request: null })] }),
    contract({ endpoints: [endpoint({ success: null })] }),
    contract({ endpoints: [endpoint({ errors: [null] })] }),
    contract({ environment: { frontend: null, server: [] } }),
    contract({ endpoints: [null] }),
  ];
  for (const input of malformed) {
    assert.doesNotThrow(() => normalizeIntegrationContract(input));
    assert.equal(normalizeIntegrationContract(input).contract, null);
  }
});

test("rejects malformed input with bounded actionable diagnostics", () => {
  const result = normalizeIntegrationContract(null);
  assert.equal(result.contract, null);
  assert.deepEqual(result.diagnostics[0], {
    code: "INVALID_INTEGRATION_CONTRACT",
    path: "contract",
    reason: "The integration contract must be an object.",
  });
});

test("does not throw for malformed capability, model, or unresolved IDs", () => {
  for (const id of [null, 42, {}]) {
    for (const [name, value] of [
      ["capabilities", [{ id, status: "required", sourceFeature: null }]],
      ["models", [{ id, fields: [] }]],
      ["unresolved", [{ id, reason: "Needs an explicit endpoint decision." }]],
    ]) {
      const input = contract({ [name]: value });
      assert.doesNotThrow(() => validateIntegrationContract(input), `${name} with ${String(id)} should not throw`);
      assert.equal(validateIntegrationContract(input).valid, false);
    }
  }
});

test("does not mutate input and normalizes deterministically", () => {
  const source = contract({ capabilities: [{ id: " contact-form ", status: "required", sourceFeature: " Contact form " }] });
  const before = JSON.parse(JSON.stringify(source));
  const first = normalizeIntegrationContract(source);
  const second = normalizeIntegrationContract(source);
  assert.deepEqual(source, before);
  assert.deepEqual(first, second);
});

test("rejects malformed environment names and unresolved entries", () => {
  const result = validateIntegrationContract(contract({
    environment: { frontend: [{ name: "API_URL", required: true }], server: [{ name: "mongo-uri", required: true }] },
    unresolved: [{ id: "search", reason: "" }, { id: "search", reason: "duplicate" }],
  }));
  assert.ok(codes(result).includes("INVALID_INTEGRATION_ENVIRONMENT_NAME"));
  assert.ok(codes(result).includes("DUPLICATE_INTEGRATION_UNRESOLVED"));
  assert.ok(codes(result).includes("INVALID_INTEGRATION_UNRESOLVED_REASON"));
});
