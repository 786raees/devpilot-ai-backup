const assert = require("node:assert/strict");
const test = require("node:test");

const { compareIntegrationContracts } = require("../src/generation/contracts/integrationContractComparison");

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
    version: 1,
    capabilities: [],
    endpoints: [endpoint()],
    models: [],
    environment: { frontend: [], server: [] },
    unresolved: [],
    ...overrides,
  };
}

function codes(result) {
  return result.diagnostics.map((diagnostic) => diagnostic.code);
}

test("accepts an exact endpoint match", () => {
  const result = compareIntegrationContracts(contract(), contract());
  assert.equal(result.valid, true);
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.matches, [{ frontendIndex: 0, backendIndex: 0, strategy: "id" }]);
});

test("reports a missing backend endpoint as blocking", () => {
  const result = compareIntegrationContracts(contract(), contract({ endpoints: [] }));
  assert.equal(result.valid, false);
  assert.ok(codes(result).includes("INTEGRATION_MISSING_BACKEND_ENDPOINT"));
});

test("reports extra backend endpoints as advisory only", () => {
  const result = compareIntegrationContracts(
    contract({ endpoints: [] }),
    contract({ endpoints: [endpoint()] }),
  );
  assert.equal(result.valid, true);
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.advisories.some((item) => item.code === "INTEGRATION_EXTRA_BACKEND_ENDPOINT"));
});

test("falls back to an exact method and path match when IDs differ", () => {
  const result = compareIntegrationContracts(
    contract(),
    contract({ endpoints: [endpoint({ id: "contact-create" })] }),
  );
  assert.equal(result.valid, true);
  assert.deepEqual(result.matches, [{ frontendIndex: 0, backendIndex: 0, strategy: "method-path" }]);
  assert.ok(result.advisories.some((item) => item.code === "INTEGRATION_ENDPOINT_ID_MISMATCH"));
});

test("reports stable-ID matches with incompatible method and path", () => {
  const result = compareIntegrationContracts(
    contract(),
    contract({ endpoints: [endpoint({ path: "/api/messages", method: "PUT" })] }),
  );
  assert.equal(result.valid, false);
  assert.ok(codes(result).includes("INTEGRATION_METHOD_PATH_MISMATCH"));
});

test("reports authentication mismatches", () => {
  const result = compareIntegrationContracts(contract(), contract({ endpoints: [endpoint({ auth: "bearer" })] }));
  assert.equal(result.valid, false);
  assert.ok(codes(result).includes("INTEGRATION_AUTH_MISMATCH"));
});

test("reports request schema mismatches", () => {
  const result = compareIntegrationContracts(contract(), contract({ endpoints: [endpoint({
    request: { contentType: "multipart/form-data", fields: [field("email"), field("message", "string", false)] },
  })] }));
  assert.equal(result.valid, false);
  assert.ok(codes(result).includes("INTEGRATION_REQUEST_SCHEMA_MISMATCH"));
});

test("reports success response schema mismatches", () => {
  const result = compareIntegrationContracts(contract(), contract({ endpoints: [endpoint({
    success: { status: 200, fields: [field("accepted", "boolean")] },
  })] }));
  assert.equal(result.valid, false);
  assert.ok(codes(result).includes("INTEGRATION_RESPONSE_SCHEMA_MISMATCH"));
});

test("reports error response schema mismatches", () => {
  const result = compareIntegrationContracts(contract(), contract({ endpoints: [endpoint({
    errors: [{ status: 422, fields: [field("errors", "array")] }],
  })] }));
  assert.equal(result.valid, false);
  assert.ok(codes(result).includes("INTEGRATION_ERROR_SCHEMA_MISMATCH"));
});

test("rejects duplicate or ambiguous endpoint contracts before comparison", () => {
  const duplicate = endpoint({ id: "contact-submit" });
  const result = compareIntegrationContracts(
    contract({ endpoints: [endpoint(), duplicate] }),
    contract(),
  );
  assert.equal(result.valid, false);
  assert.ok(codes(result).includes("INTEGRATION_FRONTEND_CONTRACT_INVALID"));
  assert.ok(result.diagnostics[0].validationCodes.includes("DUPLICATE_INTEGRATION_ENDPOINT_ID"));
});

test("keeps unresolved capability stubs non-blocking", () => {
  const unresolved = {
    version: 1,
    capabilities: [{ id: "search", status: "unresolved", sourceFeature: "Search" }],
    endpoints: [],
    models: [],
    environment: { frontend: [], server: [] },
    unresolved: [{ id: "search", reason: "No authoritative endpoint was provided." }],
  };
  const result = compareIntegrationContracts(unresolved, unresolved);
  assert.equal(result.valid, true);
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.advisories.every((item) => item.code === "INTEGRATION_UNRESOLVED_CAPABILITY"));
});

test("keeps empty endpoint contracts compatible", () => {
  const empty = {
    version: 1,
    capabilities: [],
    endpoints: [],
    models: [],
    environment: { frontend: [], server: [] },
    unresolved: [],
  };
  const result = compareIntegrationContracts(empty, empty);
  assert.equal(result.valid, true);
  assert.deepEqual(result.diagnostics, []);
});

test("fails closed for invalid contracts without exposing source values", () => {
  const secret = "sk-test-secret-value";
  const result = compareIntegrationContracts(
    contract({ endpoints: [endpoint({ sourceFeature: `apiKey=${secret}` })] }),
    contract(),
  );
  assert.equal(result.valid, false);
  assert.ok(codes(result).includes("INTEGRATION_FRONTEND_CONTRACT_INVALID"));
  assert.doesNotMatch(JSON.stringify(result), new RegExp(secret));
});

test("does not mutate either input and returns deterministic diagnostics", () => {
  const frontend = contract({ endpoints: [endpoint({ id: "contact-a", path: "/api/a" }), endpoint({ id: "contact-b", path: "/api/b" })] });
  const backend = contract({ endpoints: [endpoint({ id: "contact-a", path: "/api/a", auth: "bearer" }), endpoint({ id: "contact-b", path: "/api/b", auth: "session" })] });
  const frontendBefore = JSON.parse(JSON.stringify(frontend));
  const backendBefore = JSON.parse(JSON.stringify(backend));
  const first = compareIntegrationContracts(frontend, backend);
  const second = compareIntegrationContracts(frontend, backend);
  assert.deepEqual(frontend, frontendBefore);
  assert.deepEqual(backend, backendBefore);
  assert.deepEqual(first, second);
});
