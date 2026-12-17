const test = require("node:test");
const assert = require("node:assert/strict");

const service = require("../src/services/projectGenerationService");
const { buildBackendStageSelection } = require("../src/generation/stages/backendStage");
const {
  generateBackendStage,
  validateBackendOutput,
  validateSelectionBelongsToManifest,
} = require("../src/generation/stages/backendStageExecutor");

function emptyContract() {
  return {
    version: 1,
    capabilities: [],
    endpoints: [],
    models: [],
    environment: { frontend: [], server: [] },
    unresolved: [],
  };
}

function unresolvedContract() {
  return {
    version: 1,
    capabilities: [{ id: "contact-form", status: "unresolved", sourceFeature: "Contact form" }],
    endpoints: [],
    models: [],
    environment: { frontend: [], server: [] },
    unresolved: [{ id: "contact-form", reason: "No authoritative endpoint contract was supplied." }],
  };
}

function implementationContract() {
  return {
    version: 1,
    capabilities: [],
    endpoints: [{
      id: "contact-submit",
      path: "/api/contact",
      method: "POST",
      auth: "public",
      request: { contentType: null, fields: [] },
      success: { status: 200, fields: [] },
      errors: [],
      frontendConsumers: [],
      backendFiles: ["backend/src/routes/contact.js"],
      sourceFeature: "Contact form",
    }],
    models: [],
    environment: { frontend: [], server: [] },
    unresolved: [],
  };
}

function backendManifest() {
  return {
    project: { name: "Backend fixture", summary: "Offline backend stage fixture" },
    packageConfiguration: { backendDependencies: {}, frontendDependencies: {} },
    files: [
      { path: "frontend/src/App.jsx", language: "jsx", purpose: "Frontend shell", dependencies: [], assetIds: [] },
      { path: "README.md", language: "markdown", purpose: "Project documentation", dependencies: [], assetIds: [] },
      { path: "backend/package.json", language: "json", purpose: "Backend package", dependencies: [], assetIds: [] },
      { path: "backend/src/app.js", language: "javascript", purpose: "Express app", dependencies: ["backend/src/routes/contact.js"], assetIds: [] },
      { path: "backend/src/routes/contact.js", language: "javascript", purpose: "Contact route", dependencies: ["backend/src/services/contactService.js"], assetIds: [] },
      { path: "backend/src/services/contactService.js", language: "javascript", purpose: "Contact service", dependencies: [], assetIds: [] },
      { path: "backend/src/server.js", language: "javascript", purpose: "Backend server", dependencies: ["backend/src/app.js"], assetIds: [] },
    ],
  };
}

function selectionFor(manifest = backendManifest()) {
  return buildBackendStageSelection({ manifest });
}

function sourceFor(path) {
  if (path === "backend/package.json") return JSON.stringify({ name: "backend-fixture", version: "1.0.0", dependencies: {} });
  if (path.endsWith("server.js")) return "const app = require('./app'); module.exports = app;";
  if (path.endsWith("app.js")) return "const contact = require('./routes/contact'); module.exports = { contact };";
  if (path.endsWith("contact.js")) return "const service = require('../services/contactService'); module.exports = service;";
  return "module.exports = function contactService() { return null; };";
}

function generatedFiles(selection, transform = (file) => file) {
  return selection.files.map((file) => transform({
    path: file.path,
    language: file.language,
    content: sourceFor(file.path),
  }));
}

function providerPayload() {
  return {
    model: "gpt-4.1-mini",
    messages: [
      { role: "system", content: "system" },
      { role: "user", content: [{ type: "text", text: "Generate the requested files." }] },
    ],
  };
}

function serviceManifest() {
  return {
    schemaVersion: 1,
    project: {
      name: "Service fixture",
      summary: "Offline backend-stage service fixture",
      stack: ["React", "Vite", "Node.js", "Express", "MongoDB"],
      entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" },
    },
    packageConfiguration: {
      frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
      backendDependencies: { express: "^5.0.0", mongoose: "^8.0.0" },
    },
    designProfiles: [],
    sharedContracts: "Use the declared entrypoints and relative local dependencies.",
    files: [
      { path: "frontend/package.json", language: "json", purpose: "Frontend package", dependencies: [], assetIds: [] },
      { path: "frontend/index.html", language: "html", purpose: "Frontend shell", dependencies: [], assetIds: [] },
      { path: "frontend/src/App.jsx", language: "jsx", purpose: "Frontend app", dependencies: [], assetIds: [] },
      { path: "frontend/src/main.jsx", language: "jsx", purpose: "Frontend entrypoint", dependencies: ["frontend/src/App.jsx"], assetIds: [] },
      { path: "backend/package.json", language: "json", purpose: "Backend package", dependencies: [], assetIds: [] },
      { path: "backend/src/app.js", language: "javascript", purpose: "Backend app", dependencies: [], assetIds: [] },
      { path: "backend/src/server.js", language: "javascript", purpose: "Backend server", dependencies: ["backend/src/app.js"], assetIds: [] },
      { path: "README.md", language: "markdown", purpose: "Project documentation", dependencies: [], assetIds: [] },
      { path: ".gitignore", language: "text", purpose: "Git exclusions", dependencies: [], assetIds: [] },
      { path: ".env.example", language: "text", purpose: "Environment placeholders", dependencies: [], assetIds: [] },
    ],
  };
}

function serviceOptions(manifest, requestedFiles) {
  return {
    context: {},
    providerPayload: providerPayload(),
    fileProviderPayload: providerPayload(),
    generationId: "backend-stage-service-test",
    deadlineAt: Date.now() + 60_000,
    signal: new AbortController().signal,
    callBudget: service.createProviderCallBudget("backend-stage-service-test", 6),
    limits: service.getStagedGenerationLimits(),
    downstreamReserve: service.createDownstreamReservePolicy({}),
    stageScope: "backend",
    followUpScope: {
      manifest,
      requestedFiles,
      requiresStageAManifest: false,
    },
  };
}

async function withMockedStagedGeneration(result, callback) {
  const original = service.generateProjectStaged;
  let calls = 0;
  let captured = null;
  service.generateProjectStaged = async (options) => {
    calls += 1;
    captured = options;
    return typeof result === "function" ? result(options) : result;
  };
  try {
    const value = await callback(() => calls, () => captured);
    return value;
  } finally {
    service.generateProjectStaged = original;
  }
}

test("backend executor generates only the approved backend selection and validates the result", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  assert.equal(selection.valid, true);
  const result = await withMockedStagedGeneration(
    { files: generatedFiles(selection) },
    async (calls, captured) => {
      const stageResult = await generateBackendStage({
        context: {},
        manifest,
        selection,
        providerPayload: providerPayload(),
        deadlineAt: Date.now() + 60_000,
        limits: { maxCalls: 6 },
      });
      assert.equal(calls(), 1);
      assert.equal(captured().stageScope, "backend");
      assert.deepEqual(captured().followUpScope.requestedFiles.map((file) => file.path), selection.selectedPaths);
      assert.equal(stageResult.status, "success");
      assert.equal(stageResult.contractRole, "backend-implementation");
      assert.deepEqual(stageResult.files.map((file) => file.path), selection.selectedPaths);
      return stageResult;
    },
  );
  assert.equal(result.validation.syntax.valid, true);
  assert.equal(result.validation.package.valid, true);
});

test("backend executor returns only statically verified implementation facts", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const result = await withMockedStagedGeneration({
    files: generatedFiles(selection, (file) => file.path === "backend/src/routes/contact.js"
      ? { ...file, content: "const express = require('express'); const app = express(); app.post('/api/contact', (req, res) => res.status(200).json({}));" }
      : file),
    backendImplementationContractDeclarations: [implementationContract()],
  }, async () => generateBackendStage({
    manifest,
    selection,
    providerPayload: providerPayload(),
    deadlineAt: Date.now() + 60_000,
  }));
  assert.equal(result.status, "success");
  assert.equal(result.validation.implementationContract.status, "verified");
  assert.equal(result.implementationContract.endpoints[0].id, "contact-submit");
});

test("backend/frontend contract incompatibility fails the backend stage without claiming compatibility", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const frontend = emptyContract();
  frontend.endpoints = [{ ...implementationContract().endpoints[0], method: "GET" }];
  const result = await withMockedStagedGeneration({
    files: generatedFiles(selection, (file) => file.path === "backend/src/routes/contact.js"
      ? { ...file, content: "const express = require('express'); const app = express(); app.post('/api/contact', (req, res) => res.status(200).json({}));" }
      : file),
    backendImplementationContractDeclarations: [implementationContract()],
  }, async () => generateBackendStage({
    manifest,
    selection,
    frontendStageResult: {
      status: "success",
      integrationContract: frontend,
      validation: { integrationContract: { valid: true, explicit: true } },
    },
    providerPayload: providerPayload(),
    deadlineAt: Date.now() + 60_000,
  }));
  assert.equal(result.status, "failed");
  assert.equal(result.validation.implementationContract.comparison.status, "incompatible");
  assert.equal(result.implementationContract.endpoints.length, 1);
});

test("malformed aggregated implementation metadata fails safely", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const result = await withMockedStagedGeneration({
    files: generatedFiles(selection),
    backendImplementationContractDeclarations: [{ version: 1, endpoints: [{ id: "bad" }] }],
  }, async () => generateBackendStage({
    manifest,
    selection,
    providerPayload: providerPayload(),
    deadlineAt: Date.now() + 60_000,
  }));
  assert.equal(result.status, "failed");
  assert.equal(result.implementationContract, null);
  assert.equal(result.validation.implementationContract.valid, false);
  assert.ok(result.diagnostics.some((item) => item.code === "INVALID_INTEGRATION_CONTRACT"));
});

test("selection substitution or incomplete manifest ownership blocks before execution", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const otherManifest = { ...manifest, files: manifest.files.filter((file) => file.path !== "backend/src/routes/contact.js") };
  const check = validateSelectionBelongsToManifest(otherManifest, selection);
  assert.equal(check.valid, false);
  assert.ok(check.diagnostics.some((item) => item.code === "BACKEND_SELECTION_MANIFEST_MISMATCH" || item.code === "BACKEND_SELECTION_INCOMPLETE"));
  const result = await withMockedStagedGeneration({ files: generatedFiles(selection) }, async (calls) => generateBackendStage({
    manifest: otherManifest,
    selection,
    providerPayload: providerPayload(),
    deadlineAt: Date.now() + 60_000,
  }).then((stageResult) => ({ stageResult, calls: calls() })));
  assert.equal(result.stageResult.status, "blocked");
  assert.equal(result.calls, 0);
});

test("invalid explicit frontend expectations block without a staged-generation call", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const result = await withMockedStagedGeneration({ files: generatedFiles(selection) }, async (calls) => generateBackendStage({
    manifest,
    selection,
    frontendStageResult: {
      status: "success",
      integrationContract: { version: 1, endpoints: [{ id: "broken" }] },
      validation: { integrationContract: { valid: true, explicit: true } },
    },
    providerPayload: providerPayload(),
    deadlineAt: Date.now() + 60_000,
  }).then((stageResult) => ({ stageResult, calls: calls() })));
  assert.equal(result.stageResult.status, "blocked");
  assert.equal(result.calls, 0);
  assert.equal(result.stageResult.validation.frontendExpectations.valid, false);
});

test("malformed contract data on a failed frontend result is still blocked safely", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const result = await withMockedStagedGeneration({ files: generatedFiles(selection) }, async (calls) => generateBackendStage({
    manifest,
    selection,
    frontendStageResult: { status: "failed", integrationContract: { version: 1, endpoints: [{ id: "broken" }] } },
    providerPayload: providerPayload(),
    deadlineAt: Date.now() + 60_000,
  }).then((stageResult) => ({ stageResult, calls: calls() })));
  assert.equal(result.stageResult.status, "blocked");
  assert.equal(result.calls, 0);
});

test("valid frontend expectations are bounded and passed as backend context", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const contract = emptyContract();
  const result = await withMockedStagedGeneration({ files: generatedFiles(selection) }, async (calls, captured) => generateBackendStage({
    manifest,
    selection,
    frontendStageResult: {
      status: "success",
      integrationContract: contract,
      validation: { integrationContract: { valid: true, explicit: true, diagnostics: [] } },
    },
    providerPayload: providerPayload(),
    deadlineAt: Date.now() + 60_000,
  }).then((stageResult) => ({ stageResult, calls: calls(), captured: captured() })));
  assert.equal(result.stageResult.status, "success");
  assert.equal(result.calls, 1);
  assert.equal(result.captured.backendFrontendExpectations.status, "available");
  assert.deepEqual(result.captured.backendFrontendExpectations.contract, contract);
});

test("successful frontend stages with implicit unresolved expectations remain non-blocking", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const unresolved = unresolvedContract();
  const result = await withMockedStagedGeneration({ files: generatedFiles(selection) }, async (calls, captured) => generateBackendStage({
    context: { integrationContract: unresolved },
    manifest,
    selection,
    frontendStageResult: {
      status: "success",
      integrationContract: unresolved,
      validation: { integrationContract: { valid: true, explicit: false, diagnostics: [] } },
    },
    providerPayload: providerPayload(),
    deadlineAt: Date.now() + 60_000,
  }).then((stageResult) => ({ stageResult, calls: calls(), captured: captured() })));
  assert.equal(result.stageResult.status, "success");
  assert.equal(result.calls, 1);
  assert.equal(result.captured.backendFrontendExpectations.status, "unresolved");
  assert.deepEqual(result.stageResult.unresolvedFrontendDependencies, unresolved.unresolved);
});

test("failed or absent frontend stages use unresolved or unavailable context without inventing endpoints", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const unresolved = unresolvedContract();
  const result = await withMockedStagedGeneration({ files: generatedFiles(selection) }, async (calls, captured) => generateBackendStage({
    context: { integrationContract: unresolved },
    manifest,
    selection,
    frontendStageResult: { status: "failed" },
    providerPayload: providerPayload(),
    deadlineAt: Date.now() + 60_000,
  }).then((stageResult) => ({ stageResult, calls: calls(), captured: captured() })));
  assert.equal(result.stageResult.status, "success");
  assert.equal(result.calls, 1);
  assert.equal(result.captured.backendFrontendExpectations.status, "unresolved");
  assert.deepEqual(result.captured.backendFrontendExpectations.contract.endpoints, []);
  assert.ok(result.stageResult.diagnostics.some((item) => item.code === "FRONTEND_EXPECTATIONS_UNAVAILABLE"));

  const unavailable = await withMockedStagedGeneration({ files: generatedFiles(selection) }, async (calls, captured) => generateBackendStage({
    manifest,
    selection,
    providerPayload: providerPayload(),
    deadlineAt: Date.now() + 60_000,
  }).then((stageResult) => ({ stageResult, calls: calls(), captured: captured() })));
  assert.equal(unavailable.stageResult.status, "success");
  assert.equal(unavailable.captured.backendFrontendExpectations.status, "unavailable");
  assert.equal(unavailable.captured.backendFrontendExpectations.contract, null);
});

test("shared cancellation returns cancelled without provider execution", async () => {
  const controller = new AbortController();
  controller.abort();
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const result = await withMockedStagedGeneration({ files: generatedFiles(selection) }, async (calls) => generateBackendStage({
    manifest,
    selection,
    providerPayload: providerPayload(),
    signal: controller.signal,
    deadlineAt: Date.now() + 60_000,
  }).then((stageResult) => ({ stageResult, calls: calls() })));
  assert.equal(result.stageResult.status, "cancelled");
  assert.equal(result.calls, 0);
});

test("provider failures and budget exhaustion remain failed without claiming backend success", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const result = await withMockedStagedGeneration(async () => {
    const error = new Error("bounded provider failure");
    error.code = "GENERATION_BUDGET_EXHAUSTED";
    throw error;
  }, async () => generateBackendStage({
    manifest,
    selection,
    providerPayload: providerPayload(),
    deadlineAt: Date.now() + 60_000,
  }));
  assert.equal(result.status, "failed");
  assert.equal(result.diagnostics[0].code, "GENERATION_BUDGET_EXHAUSTED");
});

test("backend executor rejects a missing exact shared reservation before provider execution", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const sharedRequestBudget = service.createStagedRequestBudget(
    Date.now() + 60_000,
    "backend-executor-reservation-mismatch",
    [{ kind: "batch", phase: "backend-stage", reservationScope: "backend-stage", fileCount: 1 }],
    { requirePlannedReservation: true },
  );
  let providerCalls = 0;
  const result = await withMockedStagedGeneration(async (options) => {
    try {
      options.sharedRequestBudget.consume("staged-file-generation", {
        requestKind: "batch",
        reservationScope: "backend-stage",
        requestedFileCount: options.followUpScope.requestedFiles.length,
      });
      providerCalls += 1;
      return { files: generatedFiles(selection) };
    } catch (error) {
      throw error;
    }
  }, async () => generateBackendStage({
    manifest,
    selection,
    providerPayload: providerPayload(),
    deadlineAt: Date.now() + 60_000,
    sharedRequestBudget,
  }));
  assert.equal(result.status, "failed");
  assert.equal(result.diagnostics[0].code, "GENERATION_BUDGET_EXHAUSTED");
  assert.equal(providerCalls, 0);
  assert.equal(sharedRequestBudget.remainingRequests, 1);
});

test("missing, unexpected, duplicate, and empty backend outputs fail closed", () => {
  const selection = selectionFor();
  const cases = [
    generatedFiles(selection).slice(1),
    generatedFiles(selection).concat({ path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() {}" }),
    generatedFiles(selection).concat(generatedFiles(selection)[0]),
    generatedFiles(selection, (file) => file.path === selection.files[0].path ? { ...file, content: " \n\t" } : file),
  ];
  for (const files of cases) {
    const result = validateBackendOutput(files, selection);
    assert.equal(result.valid, false);
    assert.ok(result.diagnostics.length > 0);
  }
});

test("an incomplete staged candidate cannot be reported as backend success", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const result = await withMockedStagedGeneration({ files: generatedFiles(selection).slice(0, -1) }, async () => generateBackendStage({
    manifest,
    selection,
    providerPayload: providerPayload(),
    deadlineAt: Date.now() + 60_000,
  }));
  assert.equal(result.status, "failed");
  assert.equal(result.validation.stagedGeneration.valid, false);
});

test("syntax and package validation prevent invalid backend success", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const result = await withMockedStagedGeneration({
    files: generatedFiles(selection, (file) => file.path === "backend/package.json"
      ? { ...file, content: "{\"name\":\"bad\"}" }
      : file.path.endsWith("app.js") ? { ...file, content: "const = broken;" } : file),
  }, async () => generateBackendStage({
    manifest,
    selection,
    providerPayload: providerPayload(),
    deadlineAt: Date.now() + 60_000,
  }));
  assert.equal(result.status, "failed");
  assert.equal(result.validation.syntax.valid, false);
  assert.equal(result.validation.package.valid, false);
});

test("backend payload scope excludes frontend design and asset context", () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const backendProviderPayload = providerPayload();
  backendProviderPayload.messages[1].content.push({ type: "image_url", image_url: { url: "data:image/png;base64,not-used" } });
  const payload = service.makeStagedFilePayload(
    backendProviderPayload,
    {
      ...manifest,
      designProfiles: [{ referenceId: "design" }],
      layoutIslands: { version: 1, islands: [{ containerId: "hero" }] },
      visualSpecification: { version: 1, pages: [], media: [] },
    },
    selection.files,
    [],
    new Map(),
    { maxFileBytes: 64 * 1024, maxTotalBytes: 1024 * 1024 },
    false,
    [{ assetId: "asset-1", purpose: "portfolio-media", trustedReference: "https://example.test/image.jpg" }],
    [{ path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() {}" }],
    {
      prompt: "Build the requested application.",
      requirements: { pages: ["Home"], features: ["contact form"] },
      visualReferences: [{ referenceId: "design" }],
      assetManifest: [{ assetId: "asset-1" }],
      stageScope: "backend",
      backendFrontendExpectations: { status: "unavailable", contract: null },
    },
  );
  const serialized = JSON.stringify(payload);
  assert.doesNotMatch(serialized, /designHandoff|designProfiles|layoutIslands|requestedAssets|image_url/);
  assert.match(serialized, /backend-file-generation/);
  assert.match(serialized, /frontendExpectations/);
  assert.deepEqual(payload.response_format.json_schema.schema.required, ["files", "implementationContract"]);
});

test("backend service scope rejects a frontend selection before provider execution", async () => {
  const manifest = serviceManifest();
  const originalFetch = global.fetch;
  let providerCalls = 0;
  global.fetch = async () => {
    providerCalls += 1;
    throw new Error("provider must not be called");
  };
  try {
    await assert.rejects(
      service.generateProjectStaged(serviceOptions(manifest, [manifest.files[2]])),
      (error) => error.code === "BACKEND_STAGE_SCOPE_INVALID",
    );
  } finally {
    global.fetch = originalFetch;
  }
  assert.equal(providerCalls, 0);
});

test("invalid backend manifests return blocked without provider execution", async () => {
  const manifest = backendManifest();
  const selection = selectionFor(manifest);
  const invalidManifest = { ...manifest, packageConfiguration: null };
  const originalFetch = global.fetch;
  let providerCalls = 0;
  global.fetch = async () => {
    providerCalls += 1;
    throw new Error("provider must not be called");
  };
  let result;
  try {
    result = await generateBackendStage({
      manifest: invalidManifest,
      selection,
      providerPayload: providerPayload(),
      deadlineAt: Date.now() + 60_000,
    });
  } finally {
    global.fetch = originalFetch;
  }
  assert.equal(providerCalls, 0);
  assert.equal(result.status, "blocked");
  assert.equal(result.validation.stagedGeneration.valid, false);
  assert.ok(result.diagnostics.some((item) => item.code === "BACKEND_STAGE_MANIFEST_INVALID"));
  assert.ok(result.validation.stagedGeneration.diagnostics.length <= 24);
});
