const test = require("node:test");
const assert = require("node:assert/strict");

const {
  generateProjectStagedIntegrated,
} = require("../src/generation/stages/stagedGenerationAdapter");
const generationService = require("../src/services/projectGenerationService");
const { orchestrateStagedIntegration } = require("../src/generation/stages/stagedIntegrationOrchestrator");
const { createSharedFiles } = require("../src/generation/templates/sharedFileTemplates");
const { buildFrontendStageSelection } = require("../src/generation/stages/frontendStage");
const { buildBackendStageSelection } = require("../src/generation/stages/backendStage");
const { buildGenerationPlan } = require("../src/generation/planning/generationPlan");

function contract({ frontend = [], server = [] } = {}) {
  return {
    version: 1,
    capabilities: [],
    endpoints: [],
    models: [],
    environment: { frontend, server },
    unresolved: [],
  };
}

function manifest() {
  return {
    schemaVersion: 1,
    project: { name: "Adapter Fixture", summary: "A staged adapter fixture.", stack: ["React", "Express"] },
    designProfiles: [],
    visualSpecification: { pages: [] },
    files: [
      { path: "frontend/package.json", language: "json", purpose: "Frontend package", dependencies: [], assetIds: [] },
      { path: "frontend/index.html", language: "html", purpose: "Frontend document", dependencies: [], assetIds: [] },
      { path: "frontend/src/main.jsx", language: "jsx", purpose: "Frontend entrypoint", dependencies: [], assetIds: [] },
      { path: "frontend/src/App.jsx", language: "jsx", purpose: "Frontend application", dependencies: [], assetIds: [] },
      { path: "backend/package.json", language: "json", purpose: "Backend package", dependencies: [], assetIds: [] },
      { path: "backend/src/server.js", language: "javascript", purpose: "Backend server", dependencies: [], assetIds: [] },
      { path: "backend/src/app.js", language: "javascript", purpose: "Backend application", dependencies: [], assetIds: [] },
    ],
  };
}

function campusConnectManifest() {
  const pages = ["Dashboard", "Events", "Resources"];
  const visualSpecification = {
    version: 1,
    siteIdentity: { category: "Campus platform", audience: "Students", visualDirection: "Editorial", designCharacter: "Confident" },
    designSystem: {
      colors: { primary: "ink", secondary: "accent", background: "paper", surface: "white" },
      typography: "Display headings and readable body text",
      spacing: "Generous section rhythm",
      layout: "Fluid responsive composition",
      componentPatterns: ["Editorial cards"],
      visualMotifs: ["Framed content"],
    },
    sharedShell: {
      headerOwner: "frontend/src/App.jsx",
      footerOwner: "frontend/src/App.jsx",
      navigation: "One shared responsive navigation",
      layoutConventions: "Pages render inside the shared shell",
    },
    responsive: {
      navigation: "Collapse into an accessible mobile menu",
      hero: "Stack hero content below tablet width",
      multiColumn: "Reduce columns on narrow screens",
      imagery: "Preserve focal points with bounded crops",
      mobileComposition: "Retain hierarchy while reducing spacing",
    },
    pages: pages.map((page) => ({
      page,
      sections: [{ id: "hero", purpose: `Introduce ${page}`, layout: "Editorial hero", content: "Heading and supporting copy", treatment: "Strong contrast" }],
    })),
    hero: {
      page: "Dashboard",
      layout: "Editorial hero",
      hierarchy: "Heading, proof, and CTA",
      cta: "Primary campus action",
      visualTreatment: "Graphic panel",
      mediaType: "none",
      worksWithoutPhotography: true,
    },
    media: [],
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
  const entry = (path, language, purpose, dependencies = []) => ({ path, language, purpose, dependencies, assetIds: [] });
  const applicationDependencies = [
    "frontend/src/styles.css",
    "frontend/src/components/Header.jsx",
    "frontend/src/components/Footer.jsx",
    "frontend/src/components/Button.jsx",
    "frontend/src/components/Card.jsx",
    "frontend/src/pages/Dashboard.jsx",
    "frontend/src/pages/Events.jsx",
    "frontend/src/pages/Resources.jsx",
  ];
  const files = [
    entry("frontend/package.json", "json", "Frontend package"),
    entry("frontend/index.html", "html", "Frontend document"),
    entry("frontend/src/main.jsx", "jsx", "Frontend entrypoint", ["frontend/src/App.jsx"]),
    entry("frontend/src/App.jsx", "jsx", "Frontend application", applicationDependencies),
    entry("frontend/src/styles.css", "css", "Shared responsive styles"),
    entry("frontend/src/components/Header.jsx", "jsx", "Shared navigation"),
    entry("frontend/src/components/Footer.jsx", "jsx", "Shared footer"),
    entry("frontend/src/components/Button.jsx", "jsx", "Shared button"),
    entry("frontend/src/components/Card.jsx", "jsx", "Shared card"),
    entry("frontend/src/pages/Dashboard.jsx", "jsx", "Dashboard page"),
    entry("frontend/src/pages/Events.jsx", "jsx", "Events page"),
    entry("frontend/src/pages/Resources.jsx", "jsx", "Resources page"),
    entry("backend/package.json", "json", "Backend package"),
    entry("backend/src/server.js", "javascript", "Backend server"),
    entry("backend/src/app.js", "javascript", "Backend application"),
    entry("backend/src/models/Event.js", "javascript", "Event model"),
    entry("backend/src/models/RSVP.js", "javascript", "RSVP model"),
    entry("backend/src/models/Resource.js", "javascript", "Resource model"),
    entry("backend/src/models/Bookmark.js", "javascript", "Bookmark model"),
  ];
  return {
    schemaVersion: 1,
    project: { name: "CampusConnect", summary: "A bounded campus events and resources platform.", stack: ["React", "Express"] },
    designProfiles: [],
    visualSpecification,
    pageOwnership: [
      { path: "frontend/src/App.jsx", role: "shared", pages },
      ...pages.map((page) => ({ path: `frontend/src/pages/${page}.jsx`, role: "page", pages: [page] })),
    ],
    files,
  };
}

function file(path, language, content) {
  return { path, language, content };
}

function frontendStageResult(overrides = {}) {
  return {
    version: 1,
    stage: "frontend",
    status: "success",
    contractRole: "frontend-expectations",
    integrationContract: contract({ frontend: [{ name: "VITE_API_URL", required: false }] }),
    files: [
      file("frontend/package.json", "json", '{"name":"frontend-fixture","version":"1.0.0","dependencies":{}}'),
      file("frontend/src/App.jsx", "jsx", "export default function App() { return null; }"),
    ],
    validation: { integrationContract: { valid: true, explicit: true } },
    diagnostics: [],
    advisories: [],
    ...overrides,
  };
}

function backendStageResult(overrides = {}) {
  return {
    version: 1,
    stage: "backend",
    status: "success",
    contractRole: "backend-implementation",
    implementationContract: contract({ server: [{ name: "MONGO_URI", required: true }] }),
    files: [
      file("backend/package.json", "json", '{"name":"backend-fixture","version":"1.0.0","dependencies":{}}'),
      file("backend/src/app.js", "javascript", "module.exports = {};"),
    ],
    validation: { implementationContract: { valid: true, status: "verified", unresolvedClaims: [] } },
    diagnostics: [],
    advisories: [],
    ...overrides,
  };
}

function plannerResult() {
  const value = manifest();
  return {
    manifest: value,
    manifestCheck: { valid: true, orderedFiles: value.files },
    designSystemArtifact: value.visualSpecification,
    manifestLayoutIslandsProvided: false,
    manifestPhase: "staged-manifest",
    manifestCorrectionIssueCodes: [],
    hasFollowUpSelection: false,
    targetedFollowUp: false,
    stagedBatchSize: 4,
  };
}

function generationPlanFor(features = []) {
  return buildGenerationPlan({
    project: { name: "Adapter Fixture", summary: "A frontend-only staged fixture." },
    requirements: {
      projectType: "Business",
      targetAudience: "Customers",
      pages: ["Home"],
      features,
      devices: ["Desktop"],
    },
  });
}

function frontendOnlyGenerationPlan() {
  return generationPlanFor();
}

function frontendOnlyManifest() {
  const value = manifest();
  return {
    ...value,
    project: { ...value.project, stack: ["React", "Vite"] },
    files: value.files.filter((item) => !item.path.startsWith("backend/")),
  };
}

function orchestrationFor(input) {
  const frontend = input.frontendStageExecutor(input.frontendStageInput);
  return Promise.resolve(frontend).then((frontendStageResult) => {
    if (frontendStageResult.status === "cancelled") {
      return {
        status: "cancelled",
        eligibleForCompletion: false,
        frontendStageResult,
        backendStageResult: { status: "cancelled", diagnostics: [] },
        candidate: null,
        candidateValidation: null,
        finalIntegration: { status: "cancelled", eligibleForCompletion: false, comparison: null, diagnostics: [], advisories: [] },
        diagnostics: [{ code: "GENERATION_CANCELLED" }],
        advisories: [],
      };
    }
    return Promise.resolve(input.backendStageExecutor({ ...input.backendStageInput, frontendStageResult }))
      .then((backendStageResult) => {
        const shared = input.sharedFiles;
        const backendRequired = input.candidateContext?.generationPlan?.backendRequirements
          ?.some((requirement) => requirement.status === "provided") ?? true;
        const complete = frontendStageResult.status === "success"
          && (backendStageResult.status === "success" || (!backendRequired && backendStageResult.status === "skipped"))
          && shared?.status === "success";
        const files = complete
          ? [...frontendStageResult.files, ...backendStageResult.files, ...shared.files]
          : [];
        return {
          status: complete ? "passed" : backendStageResult.status === "failed" || frontendStageResult.status === "failed" ? "failed" : "incomplete",
          eligibleForCompletion: complete,
          frontendStageResult,
          backendStageResult,
          backendRequired,
          candidate: complete ? { ...input.candidateBase, files } : null,
          candidateValidation: complete ? { valid: true, blockingIssues: [], diagnostics: [], advisoryIssues: [] } : null,
          finalIntegration: {
            status: complete ? "passed" : "incomplete",
            eligibleForCompletion: complete,
            comparison: complete ? { status: "passed", valid: true, matches: [], diagnostics: [], advisories: [] } : null,
            diagnostics: [],
            advisories: [],
          },
          diagnostics: [],
          advisories: [],
        };
      });
  });
}

function baseInput(overrides = {}) {
  return {
    context: { requirements: { pages: ["Home"] } },
    providerPayload: { model: "gpt-4.1-mini", messages: [] },
    generationId: "adapter-test",
    deadlineAt: Date.now() + 270_000,
    limits: { maxFiles: 16, maxTotalBytes: 1024 * 1024, maxCalls: 8 },
    callBudget: { calls: 0, maxCalls: 8 },
    downstreamReserve: { remainingMs: 10_000, defer() {}, release() {} },
    ...overrides,
  };
}

function successfulDependencies(overrides = {}) {
  return {
    manifestPlanner: async () => plannerResult(),
    frontendStageExecutor: async () => frontendStageResult(),
    backendStageExecutor: async () => backendStageResult(),
    sharedFileFactory: async () => ({
      status: "success",
      valid: true,
      files: [
        file("README.md", "markdown", "# Adapter Fixture\n"),
        file(".gitignore", "text", "node_modules/\n"),
        file(".env.example", "text", "MONGO_URI=${MONGO_URI}\n"),
      ],
      diagnostics: [],
    }),
    integrationOrchestrator: orchestrationFor,
    ...overrides,
  };
}

test("runs preflight, both stages, typed shared templates, orchestration, and authorization", async () => {
  const calls = { frontend: 0, backend: 0, shared: null, orchestration: null };
  const deps = successfulDependencies({
    frontendStageExecutor: async (input) => {
      calls.frontend += 1;
      assert.deepEqual(input.designSystemArtifact, manifest().visualSpecification);
      assert.equal(input.integrationContract.environment.frontend[0].name, "VITE_API_URL");
      return frontendStageResult();
    },
    backendStageExecutor: async (input) => {
      calls.backend += 1;
      assert.equal(input.selection.valid, true);
      assert.equal(input.frontendStageResult.status, "success");
      return backendStageResult();
    },
    sharedFileFactory: async (input) => {
      calls.shared = input;
      return createSharedFiles(input);
    },
    integrationOrchestrator: async (input) => {
      calls.orchestration = input;
      return orchestrationFor(input);
    },
  });
  const result = await generateProjectStagedIntegrated({
    ...baseInput({ context: { requirements: { pages: ["Home"] }, generationPlan: generationPlanFor(["Authentication"]) } }),
    frontendIntegrationContract: contract({ frontend: [{ name: "VITE_API_URL", required: false }] }),
    ...deps,
  });

  assert.equal(calls.frontend, 1);
  assert.equal(calls.backend, 1);
  assert.deepEqual(calls.shared.environmentMetadata, {
    status: "available",
    entries: [
      { name: "VITE_API_URL", required: false },
      { name: "MONGO_URI", required: true },
    ],
  });
  assert.deepEqual(calls.shared.packageFiles.map((item) => item.path), ["frontend/package.json", "backend/package.json"]);
  assert.equal(calls.orchestration.candidateBase.project.name, "Adapter Fixture");
  assert.equal(result.status, "passed");
  assert.equal(result.authorized, true);
  assert.equal(result.eligibleForCompletion, true);
  assert.equal(result.sharedFiles.files.length, 3);
});

test("frontend-only staged generation skips backend execution and batches", async () => {
  const generationPlan = frontendOnlyGenerationPlan();
  const frontendManifest = frontendOnlyManifest();
  let backendCalls = 0;
  let observedBackendSelection = null;
  const result = await generateProjectStagedIntegrated({
    ...baseInput({
      context: {
        requirements: { pages: ["Home"] },
        generationPlan,
      },
    }),
    ...successfulDependencies(),
    manifestPlanner: async () => ({
      ...plannerResult(),
      manifest: frontendManifest,
      manifestCheck: { valid: true, orderedFiles: frontendManifest.files },
      backendRequired: false,
    }),
    backendStageExecutor: async (input) => {
      backendCalls += 1;
      observedBackendSelection = input.selection;
      return backendStageResult();
    },
  });

  assert.equal(backendCalls, 0);
  assert.equal(result.backendStageResult.status, "skipped");
  assert.equal(result.backendStageResult.validation.selection.skipped, true);
  assert.equal(result.preflight.backendRequired, false);
  assert.equal(result.status, "passed");
  assert.equal(result.authorized, true);
  assert.equal(observedBackendSelection, null);
  assert.equal(result.orchestrationResult.backendRequired, false);
  assert.equal(result.orchestrationResult.candidate.files.some((item) => item.path.startsWith("backend/")), false);
});

test("a failed frontend stage prevents the integrated backend provider stage from starting", async () => {
  const calls = { frontend: 0, backend: 0 };
  const result = await generateProjectStagedIntegrated({
    ...baseInput({ context: { requirements: { pages: ["Home"] }, generationPlan: generationPlanFor(["Authentication"]) } }),
    ...successfulDependencies({
      frontendStageExecutor: async () => {
        calls.frontend += 1;
        return frontendStageResult({
          status: "failed",
          diagnostics: [{ code: "FRONTEND_STAGE_FAILED", path: "frontend-stage", reason: "fixture" }],
        });
      },
      backendStageExecutor: async () => {
        calls.backend += 1;
        return backendStageResult();
      },
      sharedFileFactory: async () => {
        throw new Error("shared files must not be prepared after a failed stage");
      },
    }),
  });

  assert.equal(calls.frontend, 1);
  assert.equal(calls.backend, 0);
  assert.equal(result.frontendStageResult.status, "failed");
  assert.equal(result.backendStageResult.status, "blocked");
  assert.ok(result.backendStageResult.diagnostics.some((issue) => issue.code === "STAGED_INTEGRATION_DOWNSTREAM_BLOCKED"));
  assert.equal(result.authorized, false);
  assert.equal(result.eligibleForCompletion, false);
});

test("integrated reserve phases are released when their downstream work completes", async () => {
  const reserve = generationService.createDownstreamReservePolicy({}, { mode: "integrated" });
  const result = await generateProjectStagedIntegrated({
    ...baseInput({ downstreamReserve: reserve }),
    ...successfulDependencies(),
  });
  assert.equal(result.status, "passed");
  assert.equal(reserve.stages.stagedAssembly, 0);
  assert.equal(reserve.stages.qualityValidation, 0);
  assert.equal(reserve.stages.finalIntegration, 0);
  assert.equal(reserve.stages.completionAuthorization, 0);
  assert.equal(reserve.stages.finalization, 1000);
  assert.equal(reserve.stages.frontendBuildability, 10000);
  assert.equal(reserve.stages.persistence, 5000);
  assert.equal(reserve.remainingMs, 16000);
});

test("completed assembly consumes only its own integrated reserve before final integration", async () => {
  const originalNow = Date.now;
  let now = 0;
  Date.now = () => now;
  try {
    const reserve = generationService.createDownstreamReservePolicy({}, { mode: "integrated" });
    const result = await generateProjectStagedIntegrated({
      ...baseInput({ deadlineAt: 130000, downstreamReserve: reserve }),
      ...successfulDependencies({
        sharedFileFactory: async () => {
          now += 111000;
          return {
            status: "success",
            valid: true,
            files: [
              file("README.md", "markdown", "# Adapter Fixture\n"),
              file(".gitignore", "text", "node_modules/\n"),
              file(".env.example", "text", "MONGO_URI=${MONGO_URI}\n"),
            ],
          };
        },
      }),
    });
    assert.equal(result.status, "passed");
    assert.equal(now, 111000);
    assert.equal(reserve.stages.stagedAssembly, 0);
    assert.equal(reserve.stages.persistence, 5000);
  } finally {
    Date.now = originalNow;
  }
});

test("forwards the original signal and replays completed stages without regenerating them", async () => {
  const controller = new AbortController();
  let receivedSignal;
  let frontendCalls = 0;
  let backendCalls = 0;
  let replayFrontendCalls = 0;
  let replayBackendCalls = 0;
  const result = await generateProjectStagedIntegrated({
    ...baseInput({ signal: controller.signal }),
    ...successfulDependencies({
      frontendStageExecutor: async () => {
        frontendCalls += 1;
        return frontendStageResult();
      },
      backendStageExecutor: async () => {
        backendCalls += 1;
        return backendStageResult();
      },
      integrationOrchestrator: async (input) => {
        receivedSignal = input.signal;
        const replayFrontend = input.frontendStageExecutor;
        const replayBackend = input.backendStageExecutor;
        return orchestrateStagedIntegration({
          ...input,
          frontendStageExecutor: async (...args) => {
            replayFrontendCalls += 1;
            return replayFrontend(...args);
          },
          backendStageExecutor: async (...args) => {
            replayBackendCalls += 1;
            return replayBackend(...args);
          },
        });
      },
      candidateValidator: async () => ({ valid: true, blockingIssues: [], diagnostics: [], advisoryIssues: [] }),
      finalIntegrationEvaluator: () => ({
        version: 1,
        stage: "integration",
        status: "passed",
        eligibleForCompletion: true,
        comparison: { status: "passed", valid: true, matches: [], diagnostics: [], advisories: [] },
        diagnostics: [],
        advisories: [],
      }),
      completionAuthorizer: () => ({
        version: 1,
        stage: "completion-authorization",
        status: "authorized",
        authorized: true,
        eligibleForCompletion: true,
        diagnostics: [],
      }),
    }),
  });

  assert.equal(receivedSignal, controller.signal);
  assert.equal(frontendCalls, 1);
  assert.equal(backendCalls, 1);
  assert.equal(replayFrontendCalls, 1);
  assert.equal(replayBackendCalls, 1);
  assert.equal(result.status, "passed");
  assert.equal(result.authorized, true);
});

test("stops orchestration work after cancellation and skips authorization", async () => {
  const controller = new AbortController();
  let frontendCalls = 0;
  let backendCalls = 0;
  let replayBackendCalls = 0;
  let candidateCalls = 0;
  let evaluationCalls = 0;
  let authorizationCalls = 0;
  const result = await generateProjectStagedIntegrated({
    ...baseInput({ signal: controller.signal }),
    ...successfulDependencies({
      frontendStageExecutor: async () => {
        frontendCalls += 1;
        return frontendStageResult();
      },
      backendStageExecutor: async () => {
        backendCalls += 1;
        return backendStageResult();
      },
      integrationOrchestrator: async (input) => {
        const replayFrontend = input.frontendStageExecutor;
        const replayBackend = input.backendStageExecutor;
        return orchestrateStagedIntegration({
          ...input,
          frontendStageExecutor: async (...args) => {
            const replayed = await replayFrontend(...args);
            controller.abort();
            return replayed;
          },
          backendStageExecutor: async (...args) => {
            replayBackendCalls += 1;
            return replayBackend(...args);
          },
        });
      },
      candidateValidator: async () => {
        candidateCalls += 1;
        return { valid: true, blockingIssues: [], diagnostics: [], advisoryIssues: [] };
      },
      finalIntegrationEvaluator: () => {
        evaluationCalls += 1;
        return { status: "passed", eligibleForCompletion: true };
      },
      completionAuthorizer: () => {
        authorizationCalls += 1;
        return { authorized: true, eligibleForCompletion: true };
      },
    }),
  });

  assert.equal(frontendCalls, 1);
  assert.equal(backendCalls, 1);
  assert.equal(replayBackendCalls, 0);
  assert.equal(candidateCalls, 0);
  assert.equal(evaluationCalls, 0);
  assert.equal(authorizationCalls, 0);
  assert.equal(result.status, "cancelled");
  assert.equal(result.authorized, false);
  assert.equal(result.eligibleForCompletion, false);
  assert.equal(result.orchestrationResult.status, "cancelled");
});

test("does not authorize when typed environment metadata is unavailable", async () => {
  let environmentMetadata;
  const result = await generateProjectStagedIntegrated({
    ...baseInput({ context: { requirements: { pages: [] } } }),
    ...successfulDependencies({
      frontendStageExecutor: async () => frontendStageResult({ integrationContract: null }),
      sharedFileFactory: async (input) => {
        environmentMetadata = input.environmentMetadata;
        return { status: "unavailable", valid: null, files: [], diagnostics: [{ code: "SHARED_ENVIRONMENT_METADATA_UNAVAILABLE" }] };
      },
    }),
  });
  assert.deepEqual(environmentMetadata, { status: "unavailable", entries: [] });
  assert.equal(result.status, "incomplete");
  assert.equal(result.authorized, false);
  assert.equal(result.eligibleForCompletion, false);
});

test("does not trust orchestrator eligibility when completion authorization rejects", async () => {
  const result = await generateProjectStagedIntegrated({
    ...baseInput(),
    ...successfulDependencies({
      integrationOrchestrator: async () => ({
        status: "passed",
        eligibleForCompletion: true,
        frontendStageResult: frontendStageResult(),
        backendStageResult: backendStageResult(),
        candidate: { files: [] },
        candidateValidation: { valid: true, blockingIssues: [] },
        finalIntegration: { status: "passed", eligibleForCompletion: true },
        diagnostics: [],
        advisories: [],
      }),
    }),
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.authorized, false);
  assert.equal(result.eligibleForCompletion, false);
  assert.ok(result.authorization.diagnostics.length > 0);
});

test("uses the existing orchestrator for complete assembly and final evaluation", async () => {
  const result = await generateProjectStagedIntegrated({
    ...baseInput(),
    ...successfulDependencies({
      integrationOrchestrator: undefined,
      sharedFileFactory: createSharedFiles,
      candidateValidator: async () => ({ valid: true, blockingIssues: [], diagnostics: [], advisoryIssues: [] }),
    }),
  });
  assert.equal(result.orchestrationResult.stage, "staged-integration-orchestration");
  assert.equal(result.orchestrationResult.finalIntegration.status, "passed");
  assert.equal(result.status, "passed");
  assert.equal(result.authorized, true);
});

test("blocks backend execution after an ordinary frontend failure", async () => {
  let backendCalls = 0;
  const result = await generateProjectStagedIntegrated({
    ...baseInput(),
    ...successfulDependencies({
      frontendStageExecutor: async () => frontendStageResult({ status: "failed" }),
      backendStageExecutor: async () => {
        backendCalls += 1;
        return backendStageResult();
      },
    }),
  });
  assert.equal(backendCalls, 0);
  assert.equal(result.frontendStageResult.status, "failed");
  assert.equal(result.backendStageResult.status, "blocked");
  assert.ok(result.backendStageResult.diagnostics.some((issue) => issue.code === "STAGED_INTEGRATION_DOWNSTREAM_BLOCKED"));
  assert.equal(result.status, "failed");
  assert.equal(result.authorized, false);
});

test("frontend budget exhaustion is terminal and preserves the original failure", async () => {
  let backendCalls = 0;
  const result = await generateProjectStagedIntegrated({
    ...baseInput({ context: { requirements: { pages: [] } } }),
    ...successfulDependencies({
      frontendStageExecutor: async () => frontendStageResult({
        status: "failed",
        diagnostics: [{ code: "GENERATION_BUDGET_EXHAUSTED", path: "staged-file-generation" }],
      }),
      backendStageExecutor: async () => {
        backendCalls += 1;
        return backendStageResult();
      },
    }),
  });
  assert.equal(backendCalls, 0);
  assert.equal(result.status, "failed");
  assert.equal(result.frontendStageResult.diagnostics[0].code, "GENERATION_BUDGET_EXHAUSTED");
  assert.equal(result.backendStageResult.status, "failed");
  assert.equal(result.authorized, false);
});

test("frontend and backend stages consume one shared provider reservation ledger", async () => {
  let sharedBudget = null;
  let frontendRemaining = null;
  let backendRemaining = null;
  const consumeOne = (budget, reservationScope, requestedFileCount) => {
    const recordId = budget.consume("staged-file-generation", { requestKind: "batch", reservationScope, requestedFileCount });
    budget.complete(recordId);
  };
  const result = await generateProjectStagedIntegrated({
    ...baseInput({ context: { requirements: { pages: [] } } }),
    ...successfulDependencies({
      frontendStageExecutor: async (input) => {
        sharedBudget = input.sharedRequestBudget;
        frontendRemaining = sharedBudget.remainingRequests;
        return frontendStageResult();
      },
      backendStageExecutor: async (input) => {
        assert.strictEqual(input.sharedRequestBudget, sharedBudget);
        backendRemaining = input.sharedRequestBudget.remainingRequests;
        consumeOne(input.sharedRequestBudget, "backend-stage", generationService.planStagedFileBatches(input.selection.files, 4)[0].length);
        return backendStageResult();
      },
    }),
  });
  assert.equal(result.status, "passed");
  assert.equal(frontendRemaining, backendRemaining);
  assert.equal(sharedBudget.remainingRequests, frontendRemaining - 1);
});

test("shared reservations are stage-owned and missing reservations fail closed", () => {
  const backendOnly = generationService.createStagedRequestBudget(
    Date.now() + 60_000,
    "backend-only-reservation",
    [{ kind: "batch", phase: "backend-stage", reservationScope: "backend-stage", fileCount: 2 }],
    { requirePlannedReservation: true },
  );
  assert.throws(
    () => backendOnly.consume("staged-file-generation", { requestKind: "batch", reservationScope: "frontend-stage", requestedFileCount: 2 }),
    (error) => error.code === "GENERATION_BUDGET_EXHAUSTED" && error.admissionReason === "planned-reservation-missing",
  );
  const frontendOnly = generationService.createStagedRequestBudget(
    Date.now() + 60_000,
    "frontend-only-reservation",
    [{ kind: "batch", phase: "frontend-stage", reservationScope: "frontend-stage", fileCount: 2 }],
    { requirePlannedReservation: true },
  );
  assert.throws(
    () => frontendOnly.consume("staged-file-generation", { requestKind: "batch", reservationScope: "backend-stage", requestedFileCount: 2 }),
    (error) => error.code === "GENERATION_BUDGET_EXHAUSTED" && error.admissionReason === "planned-reservation-missing",
  );
  const wrongCount = generationService.createStagedRequestBudget(
    Date.now() + 60_000,
    "wrong-file-count",
    [{ kind: "batch", phase: "frontend-stage", reservationScope: "frontend-stage", fileCount: 2 }],
    { requirePlannedReservation: true },
  );
  assert.throws(
    () => wrongCount.consume("staged-file-generation", { requestKind: "batch", reservationScope: "frontend-stage", requestedFileCount: 3 }),
    (error) => error.code === "GENERATION_BUDGET_EXHAUSTED" && error.admissionReason === "planned-reservation-missing",
  );
  assert.equal(wrongCount.remainingRequests, 1);
  const budget = generationService.createStagedRequestBudget(
    Date.now() + 60_000,
    "stage-owned-reservations",
    [
      { kind: "batch", phase: "frontend-stage", reservationScope: "frontend-stage", fileCount: 2 },
      { kind: "batch", phase: "backend-stage", reservationScope: "backend-stage", fileCount: 2 },
    ],
    { requirePlannedReservation: true },
  );
  const frontendRecord = budget.consume("staged-file-generation", { requestKind: "batch", reservationScope: "frontend-stage", requestedFileCount: 2 });
  budget.complete(frontendRecord);
  const backendRecord = budget.consume("staged-file-generation", { requestKind: "batch", reservationScope: "backend-stage", requestedFileCount: 2 });
  budget.complete(backendRecord);
  assert.equal(budget.remainingRequests, 0);
});

test("frontend reservation retirement preserves in-flight recovery and backend reservations", () => {
  const budget = generationService.createStagedRequestBudget(
    Date.now() + 60_000,
    "retirement-scope",
    [
      { kind: "batch", phase: "frontend-stage", reservationScope: "frontend-stage", fileCount: 2 },
      { kind: "retry", phase: "frontend-stage", reservationScope: "frontend-stage", fileCount: 2 },
      { kind: "batch", phase: "backend-stage", reservationScope: "backend-stage", fileCount: 2 },
    ],
    { requirePlannedReservation: true },
  );
  const recoveryRecord = budget.consume("staged-file-generation", {
    requestKind: "retry",
    reservationScope: "frontend-stage",
    requestedFileCount: 2,
  });
  budget.releaseUnused({ reservationScope: "frontend-stage" });
  assert.equal(budget.remainingRequests, 1);
  budget.complete(recoveryRecord);
  assert.equal(budget.remainingRequests, 1);
  const backendRecord = budget.consume("staged-file-generation", {
    requestKind: "batch",
    reservationScope: "backend-stage",
    requestedFileCount: 2,
  });
  budget.complete(backendRecord);
  assert.equal(budget.remainingRequests, 0);
});

test("insufficient combined stage budget fails before either stage execution", async () => {
  let frontendCalls = 0;
  let backendCalls = 0;
  const result = await generateProjectStagedIntegrated({
    ...baseInput({ deadlineAt: Date.now() + 100 }),
    ...successfulDependencies({
      frontendStageExecutor: async () => {
        frontendCalls += 1;
        return frontendStageResult();
      },
      backendStageExecutor: async () => {
        backendCalls += 1;
        return backendStageResult();
      },
    }),
  });
  assert.equal(frontendCalls, 0);
  assert.equal(backendCalls, 0);
  assert.equal(result.status, "failed");
  assert.equal(result.frontendStageResult, null);
  assert.equal(result.diagnostics[0].code, "STAGED_WORKFLOW_INFEASIBLE");
  assert.ok(result.diagnostics[0].totalRequiredBudgetMs > result.diagnostics[0].remainingBudgetMs);
});

test("CampusConnect-shaped five-batch workload is rejected before file generation when the remaining plan cannot fit", async () => {
  const originalNow = Date.now;
  let now = 0;
  let frontendCalls = 0;
  let backendCalls = 0;
  const events = [];
  Date.now = () => now;
  try {
    const campusManifest = campusConnectManifest();
    const context = { requirements: { pages: ["Dashboard", "Events", "Resources"] } };
    const planned = {
      ...plannerResult(),
      manifest: campusManifest,
      manifestCheck: { valid: true, orderedFiles: campusManifest.files },
      designSystemArtifact: campusManifest.visualSpecification,
    };
    const frontendSelection = buildFrontendStageSelection({
      manifest: campusManifest,
      designSystemArtifact: campusManifest.visualSpecification,
      requestedPages: context.requirements.pages,
    });
    const backendSelection = buildBackendStageSelection({ manifest: campusManifest, maxFiles: 32, maxTotalBytes: 1024 * 1024 });
    assert.equal(frontendSelection.valid, true);
    assert.equal(backendSelection.valid, true);
    const productionBatches = [
      ...generationService.planStagedFileBatches(frontendSelection.files, 4),
      ...generationService.planStagedFileBatches(backendSelection.files, 4),
    ];
    assert.deepEqual(productionBatches.map((batch) => batch.length), [4, 4, 4, 4, 3]);
    const result = await generateProjectStagedIntegrated({
      ...baseInput({
        context,
        deadlineAt: 270_000,
        limits: { maxFiles: 32, maxTotalBytes: 1024 * 1024, maxCalls: 24 },
        callBudget: { calls: 0, maxCalls: 24, diagnosticSink: { record: (event) => events.push(event) } },
        downstreamReserve: generationService.createDownstreamReservePolicy({}, { mode: "integrated" }),
      }),
      manifestPlanner: async () => {
        now += 34_000;
        now += 41_000;
        return planned;
      },
      frontendStageExecutor: async () => {
        frontendCalls += 1;
        return frontendStageResult();
      },
      backendStageExecutor: async () => {
        backendCalls += 1;
        return backendStageResult();
      },
    });
    const forecast = events.find((event) => event.scope === "staged-whole-workflow");
    assert.ok(forecast);
    assert.equal(planned.manifestCheck.orderedFiles.length, 19);
    assert.equal(forecast.plannedRequestCount, 5);
    assert.equal(forecast.requestedFileCount, 19);
    assert.ok(forecast.workloadUnits > 0);
    assert.ok(forecast.workloadCategories.includes("page"));
    assert.ok(forecast.outputTokenLimit > 0);
    assert.equal(forecast.remainingBudgetMs, 195_000);
    assert.equal(forecast.plannedProviderWorkMs, 159_750);
    assert.equal(forecast.retryAllowanceMs, 34_875);
    assert.equal(forecast.decision, "refused");
    assert.equal(forecast.reason, "predicted-whole-workflow-infeasible");
    assert.equal(forecast.remainingDownstreamReserveMs, 20_000);
    assert.equal(forecast.existingLocalReserveMs, 5_000);
    assert.equal(forecast.totalRequiredBudgetMs, 219_625);
    assert.equal(forecast.totalRequiredBudgetMs - forecast.remainingBudgetMs, 24_625);
    assert.equal(frontendCalls, 0);
    assert.equal(backendCalls, 0);
    assert.equal(result.status, "failed");
    assert.equal(result.diagnostics[0].code, "STAGED_WORKFLOW_INFEASIBLE");
  } finally {
    Date.now = originalNow;
  }
});

test("downstream reserve is checked before shared assembly and authorization", async () => {
  const originalNow = Date.now;
  let now = 100_000;
  let sharedCalls = 0;
  Date.now = () => now;
  try {
    const result = await generateProjectStagedIntegrated({
      ...baseInput({ deadlineAt: now + 120_000, downstreamReserve: { remainingMs: 5_000, defer() {}, release() {} } }),
      ...successfulDependencies({
        frontendStageExecutor: async () => {
          now += 116_000;
          return frontendStageResult();
        },
        sharedFileFactory: async () => {
          sharedCalls += 1;
          return { status: "success", valid: true, files: [] };
        },
      }),
    });
    assert.equal(sharedCalls, 0);
    assert.equal(result.status, "failed");
    assert.equal(result.authorized, false);
    assert.equal(result.eligibleForCompletion, false);
    assert.ok(result.sharedFiles.diagnostics.some((item) => item.code === "GENERATION_BUDGET_EXHAUSTED"));
  } finally {
    Date.now = originalNow;
  }
});

test("post-assembly downstream reserve failure skips final integration and authorization", async () => {
  const originalNow = Date.now;
  let now = 100_000;
  let finalIntegrationCalls = 0;
  let authorizationCalls = 0;
  Date.now = () => now;
  try {
    const result = await generateProjectStagedIntegrated({
      ...baseInput({
        deadlineAt: now + 120_000,
        downstreamReserve: { remainingMs: 5_000, defer() {}, release() {} },
      }),
      ...successfulDependencies({
        sharedFileFactory: async () => {
          now += 116_000;
          return { status: "success", valid: true, files: [] };
        },
        finalIntegrationEvaluator: () => {
          finalIntegrationCalls += 1;
          return { status: "passed", eligibleForCompletion: true, comparison: { status: "passed", valid: true, matches: [], diagnostics: [], advisories: [] }, diagnostics: [], advisories: [] };
        },
        completionAuthorizer: () => {
          authorizationCalls += 1;
          return { status: "authorized", authorized: true, eligibleForCompletion: true, diagnostics: [] };
        },
      }),
    });
    assert.equal(result.status, "failed");
    assert.equal(result.orchestrationResult, null);
    assert.equal(result.authorized, false);
    assert.equal(result.eligibleForCompletion, false);
    assert.equal(finalIntegrationCalls, 0);
    assert.equal(authorizationCalls, 0);
    assert.ok(result.sharedFiles.diagnostics.some((item) => item.code === "GENERATION_BUDGET_EXHAUSTED"));
  } finally {
    Date.now = originalNow;
  }
});

test("does not start later work after frontend cancellation", async () => {
  let backendCalls = 0;
  let sharedCalls = 0;
  const result = await generateProjectStagedIntegrated({
    ...baseInput(),
    ...successfulDependencies({
      frontendStageExecutor: async () => frontendStageResult({ status: "cancelled" }),
      backendStageExecutor: async () => {
        backendCalls += 1;
        return backendStageResult();
      },
      sharedFileFactory: async () => {
        sharedCalls += 1;
        return { status: "success", valid: true, files: [] };
      },
    }),
  });
  assert.equal(backendCalls, 0);
  assert.equal(sharedCalls, 0);
  assert.equal(result.status, "cancelled");
  assert.equal(result.eligibleForCompletion, false);
});

test("cancellation before preflight invokes no dependency", async () => {
  const controller = new AbortController();
  controller.abort();
  let plannerCalls = 0;
  const result = await generateProjectStagedIntegrated({
    ...baseInput({ signal: controller.signal }),
    manifestPlanner: async () => {
      plannerCalls += 1;
      return plannerResult();
    },
  });
  assert.equal(plannerCalls, 0);
  assert.equal(result.status, "cancelled");
  assert.equal(result.eligibleForCompletion, false);
});

test("backend cancellation after execution does not validate a candidate", async () => {
  const controller = new AbortController();
  let candidateCalls = 0;
  const result = await generateProjectStagedIntegrated({
    ...baseInput({ signal: controller.signal }),
    ...successfulDependencies({
      backendStageExecutor: async () => {
        controller.abort();
        return backendStageResult();
      },
      candidateValidator: async () => {
        candidateCalls += 1;
        return { valid: true };
      },
    }),
  });
  assert.equal(candidateCalls, 0);
  assert.equal(result.backendStageResult.status, "success");
  assert.equal(result.status, "cancelled");
  assert.equal(result.eligibleForCompletion, false);
});

test("cancellation during shared-file generation skips orchestration and candidate validation", async () => {
  const controller = new AbortController();
  let orchestrationCalls = 0;
  let candidateCalls = 0;
  const result = await generateProjectStagedIntegrated({
    ...baseInput({ signal: controller.signal }),
    ...successfulDependencies({
      sharedFileFactory: async () => {
        controller.abort();
        return { status: "success", valid: true, files: [] };
      },
      integrationOrchestrator: async () => {
        orchestrationCalls += 1;
        return orchestrationFor({
          frontendStageExecutor: async () => frontendStageResult(),
          backendStageExecutor: async () => backendStageResult(),
          sharedFiles: { status: "success", valid: true, files: [] },
          candidateBase: {},
        });
      },
      candidateValidator: async () => {
        candidateCalls += 1;
        return { valid: true };
      },
    }),
  });
  assert.equal(orchestrationCalls, 0);
  assert.equal(candidateCalls, 0);
  assert.equal(result.status, "cancelled");
  assert.equal(result.eligibleForCompletion, false);
});

test("shared-file generation rejection remains a failed adapter result", async () => {
  const result = await generateProjectStagedIntegrated({
    ...baseInput(),
    ...successfulDependencies({
      sharedFileFactory: async () => { throw Object.assign(new Error("template failure"), { code: "SHARED_TEMPLATE_FAILED" }); },
    }),
  });
  assert.equal(result.status, "failed");
  assert.equal(result.sharedFiles.status, "failed");
  assert.equal(result.authorized, false);
});

test("preflight provider failure is returned without normal-generation fallback", async () => {
  let frontendCalls = 0;
  const result = await generateProjectStagedIntegrated({
    ...baseInput(),
    manifestPlanner: async () => { throw Object.assign(new Error("offline"), { code: "PROVIDER_UNAVAILABLE" }); },
    frontendStageExecutor: async () => {
      frontendCalls += 1;
      return frontendStageResult();
    },
  });
  assert.equal(frontendCalls, 0);
  assert.equal(result.status, "failed");
  assert.equal(result.authorized, false);
});

test("initial integrated generation passes strict page-evidence options to candidate validation", async () => {
  const adapterPath = require.resolve("../src/generation/stages/stagedGenerationAdapter");
  const adapter = require(adapterPath);
  const original = adapter.generateProjectStagedIntegrated;
  let captured = null;
  adapter.generateProjectStagedIntegrated = async (options) => {
    captured = options;
    return {
      status: "passed",
      authorized: true,
      eligibleForCompletion: true,
      authorization: { authorized: true, status: "authorized", eligibleForCompletion: true, diagnostics: [] },
      orchestrationResult: {
        candidate: {
          project: { name: "Initial fixture" },
          files: [{ path: "frontend/src/main.jsx", content: "export default function App() {}" }],
        },
      },
    };
  };

  try {
    const result = await generationService.generateProjectStagedIntegratedForInitial({
      providerPayload: { messages: [] },
      callBudget: null,
      limits: null,
      downstreamReserve: { release() {} },
    }, {}, {
      apiKey: "test-only",
      generationId: "strict-initial-options",
      deadlineAt: Date.now() + 60000,
    });

    assert.equal(result.projectName, "Initial fixture");
    assert.deepEqual(captured.candidateValidationOptions, { isFollowUp: false, initialWholeProject: true });
  } finally {
    adapter.generateProjectStagedIntegrated = original;
  }
});

