const assert = require("node:assert/strict");
const test = require("node:test");

const {
  buildFrontendStageSelection,
  createFrontendStageResult,
  validateFrontendStageResult,
  generateFrontendStage,
} = require("../src/generation/stages/frontendStage");

function artifact(media = [
  {
    page: "Home",
    sectionId: "hero",
    needed: true,
    purpose: "Lead project image",
    subject: "Supplied project image",
    placement: "Hero media column",
    aspectRatio: "4:3",
    assetId: "asset-home",
    assetPurpose: "content-image",
    worksWithoutPhotography: false,
  },
  {
    page: "Portfolio",
    sectionId: "hero",
    needed: true,
    purpose: "Portfolio lead image",
    subject: "Supplied portfolio image",
    placement: "Portfolio hero visual",
    aspectRatio: "16:9",
    assetId: "asset-portfolio",
    assetPurpose: "content-image",
    worksWithoutPhotography: false,
  },
]) {
  return {
    version: 1,
    siteIdentity: { category: "Studio", audience: "Clients", visualDirection: "Editorial", designCharacter: "Confident" },
    designSystem: {
      colors: { primary: "ink", secondary: "accent", background: "paper", surface: "white" },
      typography: "Display headings and readable body text",
      spacing: "Generous section rhythm",
      layout: "Fluid responsive composition",
      componentPatterns: ["Editorial cards"],
      visualMotifs: ["Framed media"],
    },
    sharedShell: {
      headerOwner: "frontend/src/App.jsx",
      footerOwner: "frontend/src/App.jsx",
      navigation: "One shared responsive navigation",
      layoutConventions: "Pages render ordered sections inside the shell",
    },
    responsive: {
      navigation: "Collapse into an accessible mobile menu",
      hero: "Stack hero content below tablet width",
      multiColumn: "Reduce columns on narrow screens",
      imagery: "Preserve focal points with bounded crops",
      mobileComposition: "Retain hierarchy while reducing spacing",
    },
    pages: ["Home", "Portfolio"].map((page) => ({
      page,
      sections: [
        { id: "hero", purpose: `Introduce ${page}`, layout: "Editorial hero", content: "Heading and supporting copy", treatment: "Strong contrast" },
        { id: "content", purpose: `Present ${page} details`, layout: "Split content", content: "Proof and details", treatment: "Balanced rhythm" },
      ],
    })),
    hero: {
      page: "Home",
      layout: "Editorial hero",
      hierarchy: "Heading, proof, and CTA",
      cta: "Primary inquiry action",
      visualTreatment: "Framed lead visual",
      mediaType: "photography",
      worksWithoutPhotography: true,
    },
    media,
    motion: {
      hover: "Subtle lift",
      focus: "Visible focus rings",
      transitions: "Short opacity transitions",
      entrance: "Restrained reveals",
      scroll: "No essential scroll interaction",
      navigation: "Clear open and close states",
      interactions: "Immediate control feedback",
      reducedMotion: "Disable substantial motion",
    },
  };
}

function manifest({ includeMedia = true, ambiguousOwnership = false, missingDependency = false } = {}) {
  const visualSpecification = artifact(includeMedia ? undefined : []);
  const files = [
    { path: "frontend/package.json", language: "json", purpose: "Frontend dependencies", dependencies: [], assetIds: [] },
    { path: "frontend/index.html", language: "html", purpose: "Frontend document", dependencies: [], assetIds: [] },
    { path: "frontend/src/main.jsx", language: "jsx", purpose: "Frontend entrypoint", dependencies: ["frontend/src/App.jsx"], assetIds: [] },
    { path: "frontend/src/App.jsx", language: "jsx", purpose: "Application shell", dependencies: ["frontend/src/components/Header.jsx", "frontend/src/pages/Home.jsx", "frontend/src/pages/Portfolio.jsx", "frontend/src/styles.css"], assetIds: [] },
    { path: "frontend/src/components/Header.jsx", language: "jsx", purpose: "Shared navigation", dependencies: ["frontend/src/components/Theme.jsx"], assetIds: [] },
    { path: "frontend/src/components/Theme.jsx", language: "jsx", purpose: "Shared theme helper", dependencies: [], assetIds: [] },
    { path: "frontend/src/pages/Home.jsx", language: "jsx", purpose: "Home page", dependencies: missingDependency ? ["frontend/src/pages/Missing.jsx"] : [], assetIds: ["asset-home"] },
    { path: "frontend/src/pages/Portfolio.jsx", language: "jsx", purpose: "Portfolio page", dependencies: [], assetIds: ["asset-portfolio"] },
    { path: "frontend/src/styles.css", language: "css", purpose: "Shared styles", dependencies: [], assetIds: [] },
    { path: "frontend/src/unused/Noise.jsx", language: "jsx", purpose: "Unrelated component", dependencies: [], assetIds: [] },
    { path: "backend/package.json", language: "json", purpose: "Backend dependencies", dependencies: [], assetIds: [] },
    { path: "backend/src/server.js", language: "javascript", purpose: "Backend entrypoint", dependencies: ["backend/src/app.js"], assetIds: [] },
    { path: "backend/src/app.js", language: "javascript", purpose: "Express app", dependencies: [], assetIds: [] },
    { path: "README.md", language: "markdown", purpose: "Project instructions", dependencies: [], assetIds: [] },
    { path: ".gitignore", language: "text", purpose: "Ignored files", dependencies: [], assetIds: [] },
    { path: ".env.example", language: "text", purpose: "Safe environment placeholders", dependencies: [], assetIds: [] },
  ];
  const ownership = [
    { path: "frontend/src/App.jsx", role: "shared", pages: ["Home", "Portfolio"] },
    { path: "frontend/src/components/Header.jsx", role: "shared", pages: ["Home", "Portfolio"] },
    { path: "frontend/src/styles.css", role: "shared", pages: ["Home", "Portfolio"] },
    { path: "frontend/src/pages/Home.jsx", role: "page", pages: ["Home"] },
    { path: "frontend/src/pages/Portfolio.jsx", role: "page", pages: ["Portfolio"] },
  ];
  if (ambiguousOwnership) ownership.push({ path: "frontend/src/pages/Home.jsx", role: "shared", pages: ["Home", "Portfolio"] });
  return {
    schemaVersion: 1,
    project: { name: "Studio", summary: "A studio website.", stack: ["React", "Vite", "Node.js", "Express", "MongoDB"], entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" } },
    packageConfiguration: { frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" }, backendDependencies: { express: "^5.0.0", mongoose: "^8.0.0" } },
    designProfiles: [],
    sharedContracts: "Preserve the shared frontend shell and backend entrypoint.",
    pageOwnership: ownership,
    visualSpecification,
    files,
  };
}

function select(options = {}) {
  const value = manifest(options);
  return buildFrontendStageSelection({
    manifest: value,
    designSystemArtifact: value.visualSpecification,
    requestedPages: ["Home", "Portfolio"],
  });
}

function integrationContract(overrides = {}) {
  return {
    version: 1,
    capabilities: [],
    endpoints: [{
      id: "contact-submit",
      path: "/api/contact",
      method: "POST",
      auth: "public",
      request: {
        contentType: "application/json",
        fields: [{ name: "email", type: "string", required: true }],
      },
      success: {
        status: 201,
        fields: [{ name: "id", type: "string", required: true }],
      },
      errors: [{
        status: 400,
        fields: [{ name: "message", type: "string", required: true }],
      }],
      frontendConsumers: ["frontend/src/pages/Home.jsx"],
      backendFiles: ["backend/src/routes/contactRoutes.js"],
      sourceFeature: "Contact form",
    }],
    models: [],
    environment: { frontend: [], server: [] },
    unresolved: [],
    ...overrides,
  };
}

test("selects ordered frontend files, shared shell, recursive dependencies, and relevant media only", () => {
  const result = select();
  assert.equal(result.valid, true);
  assert.deepEqual(result.pageCoverage.map((page) => page.page), ["Home", "Portfolio"]);
  assert.deepEqual(result.frontendAssetAssignments.map((slot) => slot.assetId), ["asset-home", "asset-portfolio"]);
  const paths = result.files.map((file) => file.path);
  assert.ok(paths.includes("frontend/package.json"));
  assert.ok(paths.includes("frontend/index.html"));
  assert.ok(paths.includes("frontend/src/components/Theme.jsx"));
  assert.ok(paths.includes("frontend/src/styles.css"));
  assert.ok(!paths.includes("frontend/src/unused/Noise.jsx"));
  assert.ok(paths.every((path) => !path.startsWith("backend/") && !["README.md", ".gitignore", ".env.example"].includes(path)));
});

test("rejects missing and ambiguous frontend dependencies or ownership", () => {
  const missing = select({ missingDependency: true });
  assert.equal(missing.valid, false);
  assert.ok(missing.diagnostics.some((item) => item.code === "FRONTEND_DEPENDENCY_UNRESOLVED"));

  const ambiguous = select({ ambiguousOwnership: true });
  assert.equal(ambiguous.valid, false);
  assert.ok(ambiguous.diagnostics.some((item) => item.code === "FRONTEND_OWNERSHIP_AMBIGUOUS"));
});

test("rejects a frontend dependency closure larger than the bounded file limit", () => {
  const value = manifest({ includeMedia: false });
  for (let index = 0; index < 81; index += 1) {
    const path = `frontend/src/sections/Extra${index}.jsx`;
    value.files.push({ path, language: "jsx", purpose: "Required frontend section", dependencies: [], assetIds: [] });
    value.pageOwnership.push({ path, role: "page", pages: ["Home"] });
  }
  const result = buildFrontendStageSelection({
    manifest: value,
    designSystemArtifact: value.visualSpecification,
    requestedPages: ["Home", "Portfolio"],
  });
  assert.equal(result.valid, false);
  assert.deepEqual(result.files, []);
  assert.ok(result.diagnostics.some((item) => item.code === "FRONTEND_FILE_LIMIT_EXCEEDED"));
});

test("preserves the file-limit diagnostic when earlier diagnostics reach the bound", () => {
  const value = manifest({ includeMedia: false });
  for (let index = 0; index < 81; index += 1) {
    const path = `frontend/src/sections/Overflow${index}.jsx`;
    value.files.push({
      path,
      language: "jsx",
      purpose: "Required frontend section",
      dependencies: index < 24 ? [`frontend/src/missing-${index}.jsx`] : [],
      assetIds: [],
    });
    value.pageOwnership.push({ path, role: "page", pages: ["Home"] });
  }
  const result = buildFrontendStageSelection({
    manifest: value,
    designSystemArtifact: value.visualSpecification,
    requestedPages: ["Home", "Portfolio"],
  });
  assert.equal(result.valid, false);
  assert.equal(result.diagnostics.length, 24);
  assert.ok(result.diagnostics.some((item) => item.code === "FRONTEND_FILE_LIMIT_EXCEEDED"));
});

test("preserves page order and authoritative media assignments without inventing assets", () => {
  const value = manifest({ includeMedia: false });
  const source = JSON.parse(JSON.stringify(value.visualSpecification));
  const result = buildFrontendStageSelection({
    manifest: value,
    designSystemArtifact: value.visualSpecification,
    requestedPages: ["Portfolio", "Home"],
  });
  assert.equal(result.valid, true);
  assert.deepEqual(result.pageCoverage.map((page) => page.page), ["Portfolio", "Home"]);
  assert.deepEqual(result.frontendAssetAssignments, []);
  assert.deepEqual(value.visualSpecification, source);
});

test("requires successful results to contain validated output and page coverage", () => {
  const selection = select({ includeMedia: false });
  const generatedFiles = selection.files.map((file) => ({ path: file.path, content: "export default function GeneratedFile() { return null; }" }));

  for (const status of ["success", "failed", "cancelled", "blocked"]) {
    const result = createFrontendStageResult({ status });
    assert.equal(result.status, status);
    assert.equal(validateFrontendStageResult(result).valid, status !== "success");
  }
  const valid = createFrontendStageResult({
    status: "success",
    files: generatedFiles,
    selection,
    validation: { stagedGeneration: { valid: true, diagnostics: [], scope: "frontend-output-and-page-coverage" } },
  });
  assert.equal(validateFrontendStageResult(valid, { expectedFiles: selection.files, expectedPages: ["Home", "Portfolio"] }).valid, true);

  const whitespaceContent = createFrontendStageResult({
    status: "success",
    files: generatedFiles.map((file, index) => index === 0 ? { ...file, content: " \t\n" } : file),
    selection,
    validation: { stagedGeneration: { valid: true, diagnostics: [], scope: "frontend-output-and-page-coverage" } },
  });
  assert.equal(validateFrontendStageResult(whitespaceContent, { expectedFiles: selection.files, expectedPages: ["Home", "Portfolio"] }).valid, false);

  const emptyOwners = createFrontendStageResult({
    status: "success",
    files: generatedFiles,
    selection: { ...selection, pageCoverage: [{ ...selection.pageCoverage[0], ownerFiles: [] }, selection.pageCoverage[1]] },
    validation: { stagedGeneration: { valid: true, diagnostics: [], scope: "frontend-output-and-page-coverage" } },
  });
  assert.equal(validateFrontendStageResult(emptyOwners, { expectedFiles: selection.files, expectedPages: ["Home", "Portfolio"] }).valid, false);

  const missingOwner = createFrontendStageResult({
    status: "success",
    files: generatedFiles,
    selection: { ...selection, pageCoverage: [{ ...selection.pageCoverage[0], ownerFiles: ["frontend/src/pages/Missing.jsx"] }, selection.pageCoverage[1]] },
    validation: { stagedGeneration: { valid: true, diagnostics: [], scope: "frontend-output-and-page-coverage" } },
  });
  assert.equal(validateFrontendStageResult(missingOwner, { expectedFiles: selection.files, expectedPages: ["Home", "Portfolio"] }).valid, false);

  const duplicateOwner = createFrontendStageResult({
    status: "success",
    files: generatedFiles,
    selection: { ...selection, pageCoverage: [{ ...selection.pageCoverage[0], ownerFiles: [selection.pageCoverage[0].ownerFiles[0], selection.pageCoverage[0].ownerFiles[0].replace("App.jsx", "app.jsx")] }, selection.pageCoverage[1]] },
    validation: { stagedGeneration: { valid: true, diagnostics: [], scope: "frontend-output-and-page-coverage" } },
  });
  assert.equal(validateFrontendStageResult(duplicateOwner, { expectedFiles: selection.files, expectedPages: ["Home", "Portfolio"] }).valid, false);

  const validOwners = createFrontendStageResult({
    status: "success",
    files: generatedFiles,
    selection,
    validation: { stagedGeneration: { valid: true, diagnostics: [], scope: "frontend-output-and-page-coverage" } },
  });
  assert.equal(validateFrontendStageResult(validOwners, { expectedFiles: selection.files, expectedPages: ["Home", "Portfolio"] }).valid, true);

  const incompleteCoverage = createFrontendStageResult({
    status: "success",
    files: generatedFiles,
    selection: { ...selection, pageCoverage: [selection.pageCoverage[0]] },
    validation: { stagedGeneration: { valid: true, diagnostics: [], scope: "frontend-output-and-page-coverage" } },
  });
  assert.equal(validateFrontendStageResult(incompleteCoverage, { expectedFiles: selection.files, expectedPages: ["Home", "Portfolio"] }).valid, false);

  const malformed = createFrontendStageResult({ status: "success", files: [{ path: "backend/src/app.js", content: "" }] });
  assert.equal(validateFrontendStageResult(malformed).valid, false);

  const malformedIntegrationContract = integrationContract();
  malformedIntegrationContract.endpoints[0].request.fields[0].type = "unsupported-field-type";
  const malformedContractResult = createFrontendStageResult({
    status: "success",
    files: generatedFiles,
    selection,
    integrationContract: malformedIntegrationContract,
    validation: { stagedGeneration: { valid: true, diagnostics: [], scope: "frontend-output-and-page-coverage" } },
  });
  assert.equal(validateFrontendStageResult(malformedContractResult, { expectedFiles: selection.files, expectedPages: ["Home", "Portfolio"] }).valid, false);

  const contradictoryNullMetadata = {
    ...valid,
    integrationContract: null,
    validation: {
      ...valid.validation,
      integrationContract: { valid: false, explicit: true, diagnostics: [] },
    },
  };
  assert.equal(validateFrontendStageResult(contradictoryNullMetadata, { expectedFiles: selection.files, expectedPages: ["Home", "Portfolio"] }).valid, false);

  const explicitValid = createFrontendStageResult({
    status: "success",
    files: generatedFiles,
    selection,
    integrationContract: integrationContract(),
    integrationContractValidation: { valid: true, explicit: true, diagnostics: [] },
    validation: { stagedGeneration: { valid: true, diagnostics: [], scope: "frontend-output-and-page-coverage" } },
  });
  assert.equal(validateFrontendStageResult(explicitValid, { expectedFiles: selection.files, expectedPages: ["Home", "Portfolio"] }).valid, true);

  const invalidMetadata = {
    ...explicitValid,
    validation: {
      ...explicitValid.validation,
      integrationContract: { ...explicitValid.validation.integrationContract, valid: false },
    },
  };
  assert.equal(validateFrontendStageResult(invalidMetadata, { expectedFiles: selection.files, expectedPages: ["Home", "Portfolio"] }).valid, false);

  const invalidTopLevel = {
    ...explicitValid,
    integrationContract: { version: 1 },
    validation: {
      ...explicitValid.validation,
      integrationContract: { valid: true, explicit: true, diagnostics: [] },
    },
  };
  assert.equal(validateFrontendStageResult(invalidTopLevel, { expectedFiles: selection.files, expectedPages: ["Home", "Portfolio"] }).valid, false);

  const legacyNull = {
    ...valid,
    integrationContract: null,
    validation: { stagedGeneration: valid.validation.stagedGeneration },
  };
  assert.equal(validateFrontendStageResult(legacyNull, { expectedFiles: selection.files, expectedPages: ["Home", "Portfolio"] }).valid, true);

  const legacyAbsent = {
    ...valid,
    validation: { stagedGeneration: valid.validation.stagedGeneration },
  };
  delete legacyAbsent.integrationContract;
  assert.equal(validateFrontendStageResult(legacyAbsent, { expectedFiles: selection.files, expectedPages: ["Home", "Portfolio"] }).valid, true);
});

test("rejects missing, unexpected, duplicate, and empty generated frontend files", async () => {
  const value = manifest({ includeMedia: false });
  const selection = select({ includeMedia: false });
  const completeFiles = selection.files.map((file) => ({ path: file.path, content: "export default function GeneratedFile() { return null; }" }));
  const service = require("../src/services/projectGenerationService");
  const original = service.generateProjectStaged;
  let currentFiles = completeFiles;
  service.generateProjectStaged = async () => ({ files: currentFiles });
  try {
    const cases = [
      { name: "missing", files: completeFiles.slice(0, -1), code: "FRONTEND_STAGE_OUTPUT_MISSING" },
      { name: "unexpected", files: [...completeFiles, { path: "frontend/src/Unexpected.jsx", content: "export default null;" }], code: "FRONTEND_STAGE_OUTPUT_UNEXPECTED" },
      { name: "duplicate", files: [...completeFiles, completeFiles[0]], code: "FRONTEND_STAGE_OUTPUT_DUPLICATE" },
      { name: "empty", files: completeFiles.map((file, index) => index === 0 ? { ...file, content: "" } : file), code: "FRONTEND_STAGE_OUTPUT_EMPTY" },
    ];
    for (const scenario of cases) {
      currentFiles = scenario.files;
      const result = await generateFrontendStage({
        context: { requirements: { pages: ["Home", "Portfolio"] } },
        manifest: value,
        designSystemArtifact: value.visualSpecification,
        providerPayload: { model: "gpt-4.1-mini", messages: [] },
      });
      assert.equal(result.status, "failed", scenario.name);
      assert.ok(result.diagnostics.some((item) => item.code === scenario.code), scenario.name);
      assert.notEqual(result.validation?.stagedGeneration?.valid, true, scenario.name);
    }
  } finally {
    service.generateProjectStaged = original;
  }
});

test("reuses the existing staged generator through an opt-in frontend scope", async () => {
  const value = manifest();
  const selection = select();
  const service = require("../src/services/projectGenerationService");
  const original = service.generateProjectStaged;
  let calls = 0;
  service.generateProjectStaged = async (options) => {
    calls += 1;
    assert.equal(options.followUpScope.requiresStageAManifest, false);
    assert.strictEqual(options.followUpScope.manifest.visualSpecification, value.visualSpecification);
    assert.deepEqual(options.followUpScope.requestedFiles.map((file) => file.path), selection.files.map((file) => file.path));
    return { files: selection.files.map((file) => ({ path: file.path, content: "export default function File() { return null; }" })) };
  };
  try {
    const result = await generateFrontendStage({
      context: { requirements: { pages: ["Home", "Portfolio"] } },
      manifest: value,
      designSystemArtifact: value.visualSpecification,
      providerPayload: { model: "gpt-4.1-mini", messages: [] },
    });
    assert.equal(result.status, "success");
    assert.equal(result.contractRole, "frontend-expectations");
    assert.equal(result.integrationContract, null);
    assert.equal(result.validation.integrationContract.valid, true);
    assert.equal(calls, 1);
    assert.deepEqual(result.pageCoverage.map((page) => page.page), ["Home", "Portfolio"]);
  } finally {
    service.generateProjectStaged = original;
  }
});

test("returns an explicitly supplied normalized frontend contract without changing the stage handoff", async () => {
  const value = manifest({ includeMedia: false });
  const selection = select({ includeMedia: false });
  const service = require("../src/services/projectGenerationService");
  const original = service.generateProjectStaged;
  let calls = 0;
  service.generateProjectStaged = async () => {
    calls += 1;
    return { files: selection.files.map((file) => ({ path: file.path, content: "export default function File() { return null; }" })) };
  };
  const supplied = integrationContract({ endpoints: [integrationContract().endpoints[0]] });
  try {
    const result = await generateFrontendStage({
      context: { requirements: { pages: ["Home", "Portfolio"] } },
      manifest: value,
      designSystemArtifact: value.visualSpecification,
      providerPayload: { model: "gpt-4.1-mini", messages: [] },
      integrationContract: supplied,
    });
    assert.equal(result.status, "success");
    assert.equal(result.contractRole, "frontend-expectations");
    assert.equal(result.validation.integrationContract.valid, true);
    assert.equal(result.validation.integrationContract.explicit, true);
    assert.deepEqual(result.integrationContract, supplied);
    assert.equal(calls, 1);
  } finally {
    service.generateProjectStaged = original;
  }
});

test("preserves unresolved context capabilities without inventing frontend endpoints", async () => {
  const value = manifest({ includeMedia: false });
  const selection = select({ includeMedia: false });
  const service = require("../src/services/projectGenerationService");
  const original = service.generateProjectStaged;
  service.generateProjectStaged = async () => ({
    files: selection.files.map((file) => ({ path: file.path, content: "export default function File() { return null; }" })),
  });
  const contextContract = {
    version: 1,
    capabilities: [{ id: "search", status: "unresolved", sourceFeature: "Search" }],
    endpoints: [],
    models: [],
    environment: { frontend: [], server: [] },
    unresolved: [{ id: "search", reason: "No authoritative endpoint was supplied." }],
  };
  try {
    const result = await generateFrontendStage({
      context: { requirements: { pages: ["Home", "Portfolio"] }, integrationContract: contextContract },
      manifest: value,
      designSystemArtifact: value.visualSpecification,
      providerPayload: { model: "gpt-4.1-mini", messages: [] },
    });
    assert.equal(result.status, "success");
    assert.deepEqual(result.integrationContract.endpoints, []);
    assert.deepEqual(result.integrationContract.unresolved.map((item) => item.id), ["search"]);
    assert.equal(result.validation.integrationContract.explicit, false);
  } finally {
    service.generateProjectStaged = original;
  }
});

test("blocks before staged execution when an explicit frontend contract is invalid", async () => {
  const value = manifest({ includeMedia: false });
  const service = require("../src/services/projectGenerationService");
  const original = service.generateProjectStaged;
  let calls = 0;
  service.generateProjectStaged = async () => {
    calls += 1;
    return { files: [] };
  };
  try {
    const result = await generateFrontendStage({
      context: { requirements: { pages: ["Home", "Portfolio"] } },
      manifest: value,
      designSystemArtifact: value.visualSpecification,
      providerPayload: { model: "gpt-4.1-mini", messages: [] },
      integrationContract: { version: 1, endpoints: [] },
    });
    assert.equal(result.status, "blocked");
    assert.equal(result.contractRole, "frontend-expectations");
    assert.equal(result.integrationContract, null);
    assert.equal(result.validation.integrationContract.valid, false);
    assert.ok(result.diagnostics.some((item) => item.code === "FRONTEND_INTEGRATION_CONTRACT_INVALID"));
    assert.equal(calls, 0);
  } finally {
    service.generateProjectStaged = original;
  }
});

test("blocks before staged execution when the artifact is invalid", async () => {
  const value = manifest();
  const service = require("../src/services/projectGenerationService");
  const original = service.generateProjectStaged;
  let calls = 0;
  service.generateProjectStaged = async () => {
    calls += 1;
    return { files: [] };
  };
  const result = await generateFrontendStage({
    context: { requirements: { pages: ["Home", "Portfolio"] } },
    manifest: value,
    designSystemArtifact: { ...value.visualSpecification, pages: [{ page: "Home", sections: null }, value.visualSpecification.pages[1]] },
    providerPayload: { model: "gpt-4.1-mini", messages: [] },
  });
  try {
    assert.equal(result.status, "blocked");
    assert.equal(calls, 0);
    assert.ok(result.diagnostics.some((item) => item.code === "INVALID_DESIGN_SYSTEM_PAGE"));
    assert.ok(result.diagnostics.some((item) => item.code === "FRONTEND_STAGE_SELECTION_BLOCKED"));
  } finally {
    service.generateProjectStaged = original;
  }
});

test("maps existing generation cancellation and failures to bounded stage statuses", async () => {
  const value = manifest();
  const supplied = integrationContract({ endpoints: [integrationContract().endpoints[0]] });
  const service = require("../src/services/projectGenerationService");
  const original = service.generateProjectStaged;
  try {
    service.generateProjectStaged = async () => {
      const error = new Error("cancelled");
      error.code = "GENERATION_CANCELLED";
      throw error;
    };
    const cancelled = await generateFrontendStage({
      context: { requirements: { pages: ["Home", "Portfolio"] } },
      manifest: value,
      designSystemArtifact: value.visualSpecification,
      providerPayload: { model: "gpt-4.1-mini", messages: [] },
      integrationContract: supplied,
    });
    assert.equal(cancelled.status, "cancelled");
    assert.deepEqual(cancelled.integrationContract, supplied);
    assert.equal(cancelled.validation.integrationContract.valid, true);
    assert.equal(cancelled.validation.integrationContract.explicit, true);

    service.generateProjectStaged = async () => {
      const error = new Error("failed");
      error.code = "STAGED_FILE_INVALID";
      throw error;
    };
    const failed = await generateFrontendStage({
      context: { requirements: { pages: ["Home", "Portfolio"] } },
      manifest: value,
      designSystemArtifact: value.visualSpecification,
      providerPayload: { model: "gpt-4.1-mini", messages: [] },
      integrationContract: supplied,
    });
    assert.equal(failed.status, "failed");
    assert.ok(failed.diagnostics.some((item) => item.code === "STAGED_FILE_INVALID"));
    assert.deepEqual(failed.integrationContract, supplied);
    assert.equal(failed.validation.integrationContract.valid, true);
    assert.equal(failed.validation.integrationContract.explicit, true);
  } finally {
    service.generateProjectStaged = original;
  }
});
