const test = require("node:test");
const assert = require("node:assert/strict");

const { evaluateFinalIntegration } = require("../src/generation/contracts/finalIntegration");
const { buildGenerationPlan } = require("../src/generation/planning/generationPlan");

function contract({ endpoints = [], capabilities = [], unresolved = [], models = [], environment } = {}) {
  return {
    version: 1,
    capabilities,
    endpoints,
    models,
    environment: environment || { frontend: [], server: [] },
    unresolved,
  };
}

function endpoint({ id = "contact.create", path = "/api/contact", method = "POST", auth = "public", request, success, errors = [] } = {}) {
  return {
    id,
    path,
    method,
    auth,
    request: request || { contentType: "application/json", fields: [{ name: "email", type: "string", required: true }] },
    success: success || { status: 201, fields: [{ name: "id", type: "string", required: true }] },
    errors,
    frontendConsumers: ["frontend/src/pages/Contact.jsx"],
    backendFiles: ["backend/src/routes/contact.js"],
    sourceFeature: "contact form",
  };
}

function frontendResult(integrationContract, options = {}) {
  return {
    status: options.status || "success",
    contractRole: "frontend-expectations",
    integrationContract,
    files: options.files || [{ path: "frontend/src/App.jsx" }],
    validation: {
      integrationContract: {
        valid: options.contractValid !== false,
        explicit: options.explicit !== false,
      },
    },
  };
}

function backendResult(implementationContract, options = {}) {
  return {
    status: options.status || "success",
    contractRole: "backend-implementation",
    implementationContract,
    files: options.files || [{ path: "backend/src/app.js" }],
    validation: {
      implementationContract: {
        valid: options.contractValid !== false,
        status: options.contractStatus || "verified",
        unresolvedClaims: options.unresolvedClaims || [],
      },
    },
  };
}

function candidate(valid = true) {
  return { valid, diagnostics: valid ? [] : [{ code: "CANDIDATE_INVALID", path: "candidate" }] };
}

function shared(files = [{ path: "package.json" }], valid = true) {
  return { valid, files, diagnostics: valid ? [] : [{ code: "SHARED_FILE_MISSING", path: "sharedFiles" }] };
}

function evaluate(frontend, backend, options = {}) {
  return evaluateFinalIntegration({
    frontendStageResult: frontend,
    backendStageResult: backend,
    candidateValidation: options.candidateValidation === undefined ? candidate() : options.candidateValidation,
    sharedFiles: options.sharedFiles === undefined ? shared() : options.sharedFiles,
    candidateContext: options.candidateContext || {},
  });
}

function backendPlan(prompt) {
  return buildGenerationPlan({
    project: { prompt },
    requirements: {
      projectType: "Application",
      targetAudience: "Users",
      pages: ["Home"],
      features: [],
      devices: ["Desktop"],
    },
  });
}

test("allows server-only backend capability evidence without a frontend request", () => {
  const plan = backendPlan("Build a server-side webhook integration.");
  const result = evaluate(
    frontendResult(contract()),
    backendResult(contract({
      capabilities: [{ id: "server-integration", status: "required", sourceFeature: "Server-side integration" }],
      endpoints: [endpoint({ id: "webhook.receive", method: "POST", path: "/api/webhook" })],
    }), { contractStatus: "verified" }),
    { candidateContext: { generationPlan: plan } },
  );
  assert.equal(result.status, "passed");
  assert.deepEqual(result.comparison.diagnostics, []);
});

test("blocks a required capability when its implementation evidence remains unresolved", () => {
  const plan = backendPlan("Build a server-side API with persistent data.");
  const result = evaluate(
    frontendResult(contract()),
    backendResult(contract({
      capabilities: [
        { id: "server-integration", status: "required", sourceFeature: "Server-side integration" },
        { id: "data-persistence", status: "required", sourceFeature: "Persistent data" },
      ],
      endpoints: [endpoint({ id: "events.list", method: "GET", path: "/api/events" })],
    }), { contractStatus: "partial" }),
    { candidateContext: { generationPlan: plan } },
  );
  assert.equal(result.status, "blocked");
  assert.ok(result.comparison.diagnostics.some((item) => item.code === "BACKEND_REQUIRED_CAPABILITY_INCONCLUSIVE"));
});

test("accepts a partial backend contract when required capability evidence is complete", () => {
  const plan = backendPlan("Build a server-side API.");
  const result = evaluate(
    frontendResult(contract()),
    backendResult(contract({
      capabilities: [
        { id: "server-integration", status: "required", sourceFeature: "Server-side integration" },
        { id: "analytics", status: "optional", sourceFeature: "Optional analytics" },
      ],
      endpoints: [endpoint({ id: "events.list", method: "GET", path: "/api/events" })],
      unresolved: [{ id: "optional-analytics", reason: "Optional analytics is not statically verified." }],
    }), { contractStatus: "partial" }),
    { candidateContext: { generationPlan: plan } },
  );
  assert.equal(result.status, "passed");
  assert.ok(result.comparison.advisories.some((item) => item.code === "FINAL_INTEGRATION_BACKEND_PARTIAL"));
});

test("passes exact endpoint compatibility and exposes only bounded readiness data", () => {
  const result = evaluate(
    frontendResult(contract({ endpoints: [endpoint()] })),
    backendResult(contract({ endpoints: [endpoint()] })),
  );
  assert.equal(result.status, "passed");
  assert.equal(result.eligibleForCompletion, true);
  assert.equal(result.comparison.status, "passed");
  assert.deepEqual(result.comparison.matches, [{ frontendIndex: 0, backendIndex: 0, strategy: "id" }]);
  assert.equal("integrationContract" in result, false);
  assert.equal("files" in result, false);
});

test("blocks missing endpoints and method/path incompatibility", () => {
  const missing = evaluate(
    frontendResult(contract({ endpoints: [endpoint()] })),
    backendResult(contract()),
  );
  assert.equal(missing.status, "blocked");
  assert.equal(missing.eligibleForCompletion, false);
  assert.ok(missing.comparison.diagnostics.some((item) => item.code === "INTEGRATION_MISSING_BACKEND_ENDPOINT"));

  const mismatch = evaluate(
    frontendResult(contract({ endpoints: [endpoint()] })),
    backendResult(contract({ endpoints: [endpoint({ method: "PUT", path: "/api/other" })] })),
  );
  assert.equal(mismatch.status, "blocked");
  assert.ok(mismatch.comparison.diagnostics.some((item) => item.code === "INTEGRATION_METHOD_PATH_MISMATCH"));
});

test("blocks authentication, request, response, and error schema mismatches", () => {
  const cases = [
    { name: "auth", backend: endpoint({ auth: "bearer" }), code: "INTEGRATION_AUTH_MISMATCH" },
    { name: "request", backend: endpoint({ request: { contentType: "application/json", fields: [] } }), code: "INTEGRATION_REQUEST_SCHEMA_MISMATCH" },
    { name: "response", backend: endpoint({ success: { status: 200, fields: [] } }), code: "INTEGRATION_RESPONSE_SCHEMA_MISMATCH" },
    { name: "errors", backend: endpoint({ errors: [{ status: 400, fields: [] }] }), code: "INTEGRATION_ERROR_SCHEMA_MISMATCH" },
  ];
  for (const item of cases) {
    const result = evaluate(
      frontendResult(contract({ endpoints: [endpoint()] })),
      backendResult(contract({ endpoints: [item.backend] })),
    );
    assert.equal(result.status, "blocked", item.name);
    assert.ok(result.comparison.diagnostics.some((diagnostic) => diagnostic.code === item.code), item.name);
  }
});

test("keeps extra backend endpoints and unresolved frontend capabilities advisory", () => {
  const result = evaluate(
    frontendResult(contract({
      endpoints: [endpoint()],
      capabilities: [{ id: "notifications", status: "unresolved", sourceFeature: "future notifications" }],
      unresolved: [{ id: "notifications", reason: "The capability is not yet specified." }],
    })),
    backendResult(contract({ endpoints: [endpoint(), endpoint({ id: "health", path: "/health", method: "GET" })] })),
  );
  assert.equal(result.status, "passed");
  assert.ok(result.advisories.some((item) => item.code === "INTEGRATION_EXTRA_BACKEND_ENDPOINT"));
  assert.ok(result.advisories.some((item) => item.code === "INTEGRATION_UNRESOLVED_CAPABILITY"));
});

test("allows method/path fallback and reports the ID mismatch as advisory", () => {
  const result = evaluate(
    frontendResult(contract({ endpoints: [endpoint({ id: "contact.submit" })] })),
    backendResult(contract({ endpoints: [endpoint({ id: "contact.create" })] })),
  );
  assert.equal(result.status, "passed");
  assert.deepEqual(result.comparison.matches[0].strategy, "method-path");
  assert.ok(result.advisories.some((item) => item.code === "INTEGRATION_ENDPOINT_ID_MISMATCH"));
});

test("keeps unavailable and partial backend evidence distinct", () => {
  const unavailable = evaluate(
    frontendResult(contract({ endpoints: [endpoint()] })),
    backendResult(null),
  );
  assert.equal(unavailable.status, "incomplete");
  assert.equal(unavailable.backend.contractStatus, "unavailable");

  const partial = evaluate(
    frontendResult(contract({ endpoints: [endpoint()] })),
    backendResult(contract({ endpoints: [endpoint()], unresolved: [{ id: "search", reason: "Search implementation is unsupported." }] }), {
      contractStatus: "partial",
      unresolvedClaims: [{ id: "search-claim", reason: "Search implementation remains unresolved." }],
    }),
  );
  assert.equal(partial.status, "passed");
  assert.equal(partial.backend.contractStatus, "partial");
  assert.ok(partial.advisories.some((item) => item.code === "FINAL_INTEGRATION_BACKEND_PARTIAL"));
});

test("blocks contradictory verified backend metadata with unresolved evidence", () => {
  const unresolvedClaims = evaluate(frontendResult(contract()), backendResult(contract(), { unresolvedClaims: [{ code: "UNRESOLVED" }] }));
  assert.equal(unresolvedClaims.status, "blocked");
  assert.equal(unresolvedClaims.backend.contractStatus, "invalid");
  assert.equal(unresolvedClaims.eligibleForCompletion, false);
  assert.ok(unresolvedClaims.diagnostics.some((item) => item.code === "FINAL_INTEGRATION_BACKEND_METADATA_INVALID"));

  const unresolvedDeclarations = evaluate(frontendResult(contract()), backendResult(contract({ unresolved: [{ id: "search", reason: "Search remains unsupported." }] })));
  assert.equal(unresolvedDeclarations.status, "blocked");
  assert.equal(unresolvedDeclarations.backend.contractStatus, "invalid");
  assert.equal(unresolvedDeclarations.eligibleForCompletion, false);

  const complete = evaluate(frontendResult(contract()), backendResult(contract()));
  assert.equal(complete.status, "passed");
  assert.equal(complete.backend.contractStatus, "verified");
  assert.equal(complete.eligibleForCompletion, true);
});

test("rejects malformed backend unresolved-claim metadata", () => {
  for (const unresolvedClaims of ["invalid", {}, 1, [{ id: "duplicate", reason: "one" }, { id: "duplicate", reason: "two" }]]) {
    const result = evaluate(
      frontendResult(contract()),
      backendResult(contract(), { contractStatus: "partial", unresolvedClaims }),
    );
    assert.equal(result.status, "blocked");
    assert.equal(result.backend.contractStatus, "invalid");
    assert.equal(result.eligibleForCompletion, false);
    assert.ok(result.diagnostics.some((item) => item.code === "FINAL_INTEGRATION_BACKEND_METADATA_INVALID"));
  }
});

test("rejects verified metadata with malformed unresolved claims", () => {
  const result = evaluate(
    frontendResult(contract()),
    backendResult(contract(), { unresolvedClaims: "invalid" }),
  );
  assert.equal(result.status, "blocked");
  assert.equal(result.backend.contractStatus, "invalid");
  assert.equal(result.eligibleForCompletion, false);
});

test("blocks invalid frontend or backend contracts", () => {
  const invalidFrontend = evaluate(
    frontendResult({ version: 1, endpoints: [{ id: null }] }),
    backendResult(contract()),
  );
  assert.equal(invalidFrontend.status, "blocked");
  assert.equal(invalidFrontend.eligibleForCompletion, false);

  const invalidBackend = evaluate(
    frontendResult(contract()),
    backendResult({ version: 1, endpoints: [{ id: null }] }),
  );
  assert.equal(invalidBackend.status, "blocked");
  assert.equal(invalidBackend.eligibleForCompletion, false);
});

test("blocks a malformed frontend contract even when metadata claims it is valid", () => {
  const result = evaluate(
    frontendResult({ version: 1, endpoints: [{ id: null }] }),
    backendResult(contract()),
  );
  assert.equal(result.status, "blocked");
  assert.equal(result.eligibleForCompletion, false);
  assert.equal(result.frontend.contractStatus, "invalid");
  assert.ok(result.frontend.diagnostics.some((item) => item.code === "FINAL_INTEGRATION_FRONTEND_METADATA_INVALID"));
});

test("accepts a valid normalized frontend contract with valid metadata", () => {
  const result = evaluate(
    frontendResult(contract()),
    backendResult(contract()),
  );
  assert.equal(result.status, "passed");
  assert.equal(result.frontend.contractStatus, "explicit");
  assert.equal(result.eligibleForCompletion, true);
});

test("supports explicit empty contracts but not absent frontend expectations", () => {
  const empty = evaluate(
    frontendResult(contract()),
    backendResult(contract()),
  );
  assert.equal(empty.status, "passed");

  const absent = evaluate(
    frontendResult(null, { explicit: false }),
    backendResult(contract()),
  );
  assert.equal(absent.status, "incomplete");
  assert.equal(absent.eligibleForCompletion, false);
});

test("blocks missing or incorrect frontend and backend contract roles", () => {
  const cases = [
    { frontendRole: "backend-implementation", backendRole: "backend-implementation" },
    { frontendRole: undefined, backendRole: "backend-implementation" },
    { frontendRole: "frontend-expectations", backendRole: "frontend-expectations" },
    { frontendRole: "frontend-expectations", backendRole: undefined },
  ];
  for (const item of cases) {
    const frontend = frontendResult(contract());
    const backend = backendResult(contract());
    if (item.frontendRole === undefined) delete frontend.contractRole;
    else frontend.contractRole = item.frontendRole;
    if (item.backendRole === undefined) delete backend.contractRole;
    else backend.contractRole = item.backendRole;
    const result = evaluate(frontend, backend);
    assert.equal(result.status, "blocked");
    assert.equal(result.eligibleForCompletion, false);
  }
});

test("requires explicit frontend and backend file arrays", () => {
  const missingFrontend = frontendResult(contract());
  delete missingFrontend.files;
  const missingBackend = backendResult(contract());
  delete missingBackend.files;
  const cases = [
    [missingFrontend, backendResult(contract())],
    [frontendResult(contract()), missingBackend],
    [{ ...frontendResult(contract()), files: null }, backendResult(contract())],
    [frontendResult(contract()), { ...backendResult(contract()), files: "backend/src/app.js" }],
  ];
  for (const [frontend, backend] of cases) {
    const result = evaluate(frontend, backend);
    assert.equal(result.status, "blocked");
    assert.equal(result.eligibleForCompletion, false);
    assert.ok(result.diagnostics.some((item) => item.code.includes("FILES_MISSING") || item.code.includes("FILE_INVALID")));
  }
});


test("rejects frontend and backend files outside their owning stage scopes", () => {
  const frontendOwned = evaluate(
    frontendResult(contract(), {
      files: [{ path: "frontend/src/App.jsx" }],
    }),
    backendResult(contract(), {
      files: [{ path: "backend/src/app.js" }],
    }),
  );

  assert.equal(frontendOwned.status, "passed");

  const frontendCrossOwned = evaluate(
    frontendResult(contract(), {
      files: [{ path: "backend/src/frontend-owned-test.js" }],
    }),
    backendResult(contract(), {
      files: [{ path: "backend/src/app.js" }],
    }),
  );

  assert.equal(frontendCrossOwned.status, "blocked");
  assert.equal(frontendCrossOwned.eligibleForCompletion, false);
  assert.ok(
    frontendCrossOwned.diagnostics.some(
      (item) => item.code === "FINAL_INTEGRATION_FRONTEND_FILE_INVALID",
    ),
  );

  const backendCrossOwned = evaluate(
    frontendResult(contract(), {
      files: [{ path: "frontend/src/App.jsx" }],
    }),
    backendResult(contract(), {
      files: [{ path: "frontend/src/backend-owned-test.js" }],
    }),
  );

  assert.equal(backendCrossOwned.status, "blocked");
  assert.equal(backendCrossOwned.eligibleForCompletion, false);
  assert.ok(
    backendCrossOwned.diagnostics.some(
      (item) => item.code === "FINAL_INTEGRATION_BACKEND_FILE_INVALID",
    ),
  );
});


test("explicit empty frontend and backend file arrays remain valid", () => {
  const result = evaluate(
    frontendResult(contract(), { files: [] }),
    backendResult(contract(), { files: [] }),
  );
  assert.equal(result.status, "passed");
  assert.equal(result.eligibleForCompletion, true);
});

test("malformed stage file entries remain blocking", () => {
  const result = evaluate(
    frontendResult(contract(), { files: [null] }),
    backendResult(contract()),
  );
  assert.equal(result.status, "blocked");
  assert.equal(result.eligibleForCompletion, false);
  assert.ok(result.diagnostics.some((item) => item.code === "FINAL_INTEGRATION_FRONTEND_FILE_INVALID"));
});

test("requires an explicit shared-file list and accepts an explicitly empty list", () => {
  const frontend = frontendResult(contract());
  const backend = backendResult(contract());
  const missing = evaluate(frontend, backend, { sharedFiles: { valid: true } });
  assert.equal(missing.status, "blocked");
  assert.ok(missing.diagnostics.some((item) => item.code === "FINAL_INTEGRATION_SHARED_FILES_MISSING"));

  const empty = evaluate(frontend, backend, { sharedFiles: [] });
  assert.equal(empty.status, "passed");
  assert.equal(empty.validation.sharedFiles.valid, true);
});

test("rejects malformed and unsafe shared-file entries", () => {
  const frontend = frontendResult(contract());
  const backend = backendResult(contract());
  const malformed = evaluate(frontend, backend, { sharedFiles: { valid: true, files: [null] } });
  assert.equal(malformed.status, "blocked");
  assert.ok(malformed.diagnostics.some((item) => item.code === "FINAL_INTEGRATION_SHARED_FILE_INVALID"));

  const unsafe = evaluate(frontend, backend, { sharedFiles: [{ path: "../package.json" }] });
  assert.equal(unsafe.status, "blocked");
  assert.ok(unsafe.diagnostics.some((item) => item.code === "FINAL_INTEGRATION_SHARED_FILE_INVALID"));
});

test("requires boolean shared-file validation metadata when supplied", () => {
  const frontend = frontendResult(contract());
  const backend = backendResult(contract());
  for (const valid of ["yes", 1, null]) {
    const result = evaluate(frontend, backend, { sharedFiles: { valid, files: [] } });
    assert.equal(result.status, "blocked");
    assert.equal(result.eligibleForCompletion, false);
    assert.ok(result.diagnostics.some((item) => item.code === "FINAL_INTEGRATION_SHARED_FILES_INVALID"));
  }
  assert.equal(evaluate(frontend, backend, { sharedFiles: { valid: true, files: [] } }).status, "passed");
  assert.equal(evaluate(frontend, backend, { sharedFiles: { valid: false, files: [] } }).status, "blocked");
  assert.equal(evaluate(frontend, backend, { sharedFiles: [] }).status, "passed");
});

test("preserves failed and cancelled execution semantics", () => {
  assert.equal(
    evaluate(frontendResult(contract(), { status: "failed" }), backendResult(contract())).status,
    "failed",
  );
  assert.equal(
    evaluate(frontendResult(contract()), backendResult(contract(), { status: "failed" })).status,
    "failed",
  );
  assert.equal(
    evaluate(frontendResult(contract(), { status: "cancelled" }), backendResult(contract())).status,
    "cancelled",
  );
  assert.equal(
    evaluate(frontendResult(contract()), backendResult(contract(), { status: "cancelled" })).status,
    "cancelled",
  );
});

test("treats candidate failure as failed and shared-file failures/collisions as blocked", () => {
  const candidateFailure = evaluate(
    frontendResult(contract()),
    backendResult(contract()),
    { candidateValidation: candidate(false) },
  );
  assert.equal(candidateFailure.status, "failed");

  const sharedFailure = evaluate(
    frontendResult(contract()),
    backendResult(contract()),
    { sharedFiles: shared([], false) },
  );
  assert.equal(sharedFailure.status, "blocked");

  const collision = evaluate(
    frontendResult(contract(), { files: [{ path: "frontend/src/App.jsx" }] }),
    backendResult(contract(), { files: [{ path: "frontend/src/app.jsx" }] }),
    { sharedFiles: shared([{ path: "package.json" }]) },
  );
  assert.equal(collision.status, "blocked");
  assert.ok(collision.diagnostics.some((item) => item.code === "FINAL_INTEGRATION_FILE_COLLISION"));
});

test("detects case, separator, and dot-segment path collisions without authorizing invalid paths", () => {
  const baseFrontend = frontendResult(contract(), { files: [{ path: "frontend/src/App.jsx" }] });
  const backendContract = backendResult(contract(), { files: [{ path: "backend/src/app.js" }] });
  const caseCollision = evaluate(baseFrontend, backendContract, {
    sharedFiles: [{ path: "frontend/src/app.jsx" }],
  });
  assert.equal(caseCollision.status, "blocked");
  assert.ok(caseCollision.diagnostics.some((item) => item.code === "FINAL_INTEGRATION_FILE_COLLISION"));

  const separatorCollision = evaluate(baseFrontend, backendContract, {
    sharedFiles: [{ path: "frontend\\src\\App.jsx" }],
  });
  assert.equal(separatorCollision.status, "blocked");
  assert.ok(separatorCollision.diagnostics.some((item) => item.code === "FINAL_INTEGRATION_SHARED_FILE_INVALID"));
  assert.ok(separatorCollision.diagnostics.some((item) => item.code === "FINAL_INTEGRATION_FILE_COLLISION"));

  const dotCollision = evaluate(baseFrontend, backendContract, {
    sharedFiles: [{ path: "frontend/src/./App.jsx" }],
  });
  assert.equal(dotCollision.status, "blocked");
  assert.ok(dotCollision.diagnostics.some((item) => item.code === "FINAL_INTEGRATION_SHARED_FILE_INVALID"));
  assert.ok(dotCollision.diagnostics.some((item) => item.code === "FINAL_INTEGRATION_FILE_COLLISION"));
});

test("blocks a partial backend contract when a required frontend endpoint is missing", () => {
  const result = evaluate(
    frontendResult(contract({ endpoints: [endpoint()] })),
    backendResult(contract({ unresolved: [{ id: "contact.create", reason: "Implementation is unresolved." }] }), {
      contractStatus: "partial",
      unresolvedClaims: [{ id: "contact-claim", reason: "The contact implementation remains unresolved." }],
    }),
  );
  assert.equal(result.status, "blocked");
  assert.equal(result.backend.contractStatus, "partial");
  assert.ok(result.comparison.diagnostics.some((item) => item.code === "INTEGRATION_MISSING_BACKEND_ENDPOINT"));
  assert.ok(result.diagnostics.some((item) => item.code === "INTEGRATION_MISSING_BACKEND_ENDPOINT"));
});

test("keeps diagnostics bounded and deterministic", () => {
  const frontend = frontendResult(contract({
    endpoints: Array.from({ length: 24 }, (_, index) => endpoint({ id: `required-${index}`, path: `/required-${index}` })),
  }));
  const backend = backendResult(contract({ endpoints: [] }));
  const first = evaluate(frontend, backend);
  const second = evaluate(frontend, backend);
  assert.deepEqual(first, second);
  assert.ok(first.diagnostics.length <= 48);
  assert.ok(first.comparison.diagnostics.length <= 48);
  assert.ok(first.advisories.length <= 48);
});

test("does not mutate stage inputs", () => {
  const frontend = frontendResult(contract({ endpoints: [endpoint()] }));
  const backend = backendResult(contract({ endpoints: [endpoint()] }));
  const beforeFrontend = JSON.parse(JSON.stringify(frontend));
  const beforeBackend = JSON.parse(JSON.stringify(backend));
  evaluate(frontend, backend);
  assert.deepEqual(frontend, beforeFrontend);
  assert.deepEqual(backend, beforeBackend);
});

test("eligibleForCompletion is true exactly for passed results", () => {
  const cases = [
    evaluate(frontendResult(contract()), backendResult(contract())),
    evaluate(frontendResult(null, { explicit: false }), backendResult(contract())),
    evaluate(frontendResult(contract(), { status: "failed" }), backendResult(contract())),
    evaluate(frontendResult(contract(), { status: "cancelled" }), backendResult(contract())),
    evaluate(frontendResult({ version: 1, endpoints: [{ id: null }] }), backendResult(contract())),
  ];
  for (const result of cases) assert.equal(result.eligibleForCompletion, result.status === "passed");
});
