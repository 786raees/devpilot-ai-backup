const test = require("node:test");
const assert = require("node:assert/strict");

const { orchestrateStagedIntegration } = require("../src/generation/stages/stagedIntegrationOrchestrator");
const { buildGenerationPlan } = require("../src/generation/planning/generationPlan");

function contract(overrides = {}) {
  return {
    version: 1,
    capabilities: [],
    endpoints: [],
    models: [],
    environment: { frontend: [], server: [] },
    unresolved: [],
    ...overrides,
  };
}

function frontendResult(overrides = {}) {
  return {
    version: 1,
    stage: "frontend",
    status: "success",
    contractRole: "frontend-expectations",
    integrationContract: contract(),
    files: [{ path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() {}" }],
    validation: { integrationContract: { valid: true, explicit: true } },
    ...overrides,
  };
}

function backendResult(overrides = {}) {
  return {
    version: 1,
    stage: "backend",
    status: "success",
    contractRole: "backend-implementation",
    implementationContract: contract(),
    files: [{ path: "backend/src/app.js", language: "javascript", content: "module.exports = {};" }],
    validation: { implementationContract: { valid: true, status: "verified", unresolvedClaims: [] } },
    ...overrides,
  };
}

function sharedFiles(overrides = {}) {
  return {
    valid: true,
    files: [{ path: "package.json", language: "json", content: "{}" }],
    ...overrides,
  };
}

async function run({ frontend = frontendResult(), backend = backendResult(), shared = sharedFiles(), candidateValid = true, onCandidate = null } = {}) {
  let frontendCalls = 0;
  let backendCalls = 0;
  const result = await orchestrateStagedIntegration({
    frontendStageInput: { marker: "frontend" },
    backendStageInput: { marker: "backend" },
    sharedFiles: shared,
    candidateBase: { schemaVersion: 1, project: { name: "test" } },
    frontendStageExecutor: async () => {
      frontendCalls += 1;
      return frontend;
    },
    backendStageExecutor: async (input) => {
      backendCalls += 1;
      if (onCandidate) onCandidate(input.frontendStageResult);
      return backend;
    },
    candidateValidator: (candidate) => {
      if (onCandidate) onCandidate(candidate);
      return { valid: candidateValid, blockingIssues: candidateValid ? [] : [{ code: "CANDIDATE_INVALID" }] };
    },
  });
  return { result, frontendCalls, backendCalls };
}

test("assembles two successful stages and validates the complete candidate", async () => {
  let candidateFilePaths = null;
  const { result, frontendCalls, backendCalls } = await run({
    onCandidate: (value) => {
      if (value?.files) candidateFilePaths = value.files.map((file) => file.path);
    },
  });
  assert.equal(frontendCalls, 1);
  assert.equal(backendCalls, 1);
  assert.equal(result.status, "passed");
  assert.equal(result.eligibleForCompletion, true);
  assert.deepEqual(candidateFilePaths, ["frontend/src/App.jsx", "backend/src/app.js", "package.json"]);
  assert.deepEqual(result.candidate.files.map((file) => file.path), candidateFilePaths);
  assert.equal(result.finalIntegration.status, "passed");
});

test("validated frontend-only plans skip backend orchestration and still authorize completion", async () => {
  const generationPlan = buildGenerationPlan({
    project: { name: "Frontend Only", summary: "A static frontend fixture.", prompt: "Build a frontend-only static website with no backend." },
    requirements: {
      projectType: "Business",
      targetAudience: "Customers",
      pages: ["Home"],
      features: [],
      devices: ["Desktop"],
    },
  });
  let backendCalls = 0;
  const result = await orchestrateStagedIntegration({
    candidateContext: { generationPlan },
    sharedFiles: sharedFiles(),
    candidateBase: { schemaVersion: 1, project: { name: "Frontend Only" } },
    frontendStageExecutor: async () => frontendResult(),
    backendStageExecutor: async () => {
      backendCalls += 1;
      throw new Error("backend must not execute");
    },
    candidateValidator: () => ({ valid: true, blockingIssues: [] }),
  });

  assert.equal(backendCalls, 0);
  assert.equal(result.backendRequired, false);
  assert.equal(result.backendStageResult.status, "skipped");
  assert.equal(result.status, "passed");
  assert.equal(result.eligibleForCompletion, true);
});

test("integrated initial completion retains an explicit warning when feature evidence is not proven", async () => {
  const generationPlan = buildGenerationPlan({
    project: { name: "Frontend Only", prompt: "Build a frontend-only contact form website with no backend or database." },
    requirements: {
      projectType: "Website",
      targetAudience: "Visitors",
      pages: ["Contact"],
      features: ["Contact form"],
      devices: ["Desktop"],
    },
  });
  const result = await orchestrateStagedIntegration({
    candidateContext: { generationPlan },
    sharedFiles: sharedFiles(),
    candidateBase: { schemaVersion: 1, project: { name: "Frontend Only" } },
    frontendStageExecutor: async () => frontendResult(),
    backendStageExecutor: async () => { throw new Error("backend must not execute"); },
    candidateValidator: (candidate) => ({
      valid: true,
      blockingIssues: [],
      advisoryIssues: [],
      value: {
        project: { entrypoints: { frontend: "frontend/src/App.jsx" } },
        files: candidate.files,
      },
    }),
  });

  assert.equal(result.backendRequired, false);
  assert.equal(result.backendStageResult.status, "skipped");
  assert.equal(result.status, "passed");
  assert.equal(result.eligibleForCompletion, true);
  assert.equal(result.candidateValidation.blockingIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_NOT_PROVEN"), false);
  assert.ok(result.candidateValidation.advisoryIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_NOT_PROVEN"
    && issue.verificationStatus === "unverified"));
  assert.equal(result.finalIntegration.eligibleForCompletion, true);
});

test("feature-evidence collection failure remains an unverified advisory at integrated completion", async () => {
  const generationPlan = buildGenerationPlan({
    project: { name: "Frontend Only", prompt: "Build a frontend-only contact form website with no backend or database." },
    requirements: {
      projectType: "Website",
      targetAudience: "Visitors",
      pages: ["Contact"],
      features: ["Contact form"],
      devices: ["Desktop"],
    },
  });
  const result = await orchestrateStagedIntegration({
    candidateContext: { generationPlan },
    sharedFiles: sharedFiles(),
    candidateBase: { schemaVersion: 1, project: { name: "Frontend Only" } },
    frontendStageExecutor: async () => frontendResult(),
    backendStageExecutor: async () => { throw new Error("backend must not execute"); },
    candidateValidator: (candidate) => ({
      valid: true,
      blockingIssues: [],
      advisoryIssues: [],
      value: {
        project: { entrypoints: { frontend: "frontend/src/App.jsx" } },
        files: candidate.files,
      },
    }),
    featureObligationAppender: () => { throw new Error("feature analyzer unavailable"); },
  });

  assert.equal(result.status, "passed");
  assert.equal(result.eligibleForCompletion, true);
  assert.equal(result.candidateValidation.featureObligationEvidence.status, "inconclusive");
  assert.ok(result.candidateValidation.advisoryIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_EVIDENCE_UNAVAILABLE"
    && issue.verificationStatus === "unverified"));
});

test("integrated initial backend integration evidence blocks mismatches and admits a match", async () => {
  const generationPlan = buildGenerationPlan({
    project: { name: "Search", prompt: "Build a website with a server-side API and persistent data." },
    requirements: {
      projectType: "Application",
      targetAudience: "Users",
      pages: ["Search"],
      features: [],
      devices: ["Desktop"],
    },
  });
  const runCase = async (backendPath, response = "res.json({ results: [] })") => orchestrateStagedIntegration({
    candidateContext: { generationPlan },
    sharedFiles: sharedFiles(),
    candidateBase: {
      schemaVersion: 1,
      project: {
        name: "Search",
        summary: "Search application",
        stack: ["React", "Vite", "Node.js", "Express", "MongoDB"],
        entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" },
      },
    },
    frontendStageExecutor: async () => frontendResult({
      files: [
        { path: "frontend/src/main.jsx", language: "jsx", content: 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; createRoot(document.getElementById("root")).render(<App />);' },
        { path: "frontend/src/App.jsx", language: "jsx", content: 'export default function App(){ const search = () => fetch("/api/events"); return <button onClick={search}>Search</button>; }' },
      ],
    }),
    backendStageExecutor: async () => backendResult({
      implementationContract: contract({
        capabilities: [
          { id: "data-persistence", status: "required", sourceFeature: "Persistent data" },
          { id: "server-integration", status: "required", sourceFeature: "Server-side integration" },
        ],
        models: [{ id: "Event", fields: [] }],
      }),
      files: [
        { path: "backend/src/server.js", language: "javascript", content: 'const express = require("express"); const routes = require("./routes/events"); const app = express(); app.use("/api", routes); module.exports = app;' },
        { path: "backend/src/app.js", language: "javascript", content: 'module.exports = require("express")();' },
        { path: "backend/src/routes/events.js", language: "javascript", content: `const express = require("express"); const router = express.Router(); router.get(${JSON.stringify(backendPath)}, (req, res) => ${response}); module.exports = router;` },
      ],
    }),
    candidateValidator: (candidate) => ({
      valid: true,
      blockingIssues: [],
      advisoryIssues: [],
      frontendRenderedCompositionEvidence: {
        complete: true,
        pageAssociations: [{ pageId: generationPlan.pages[0].id, confidence: "proven", filePaths: ["frontend/src/App.jsx"], components: [] }],
      },
      value: {
        project: { entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" } },
        files: candidate.files,
      },
    }),
  });

  const matched = await runCase("/events");
  assert.equal(matched.status, "passed");
  assert.equal(matched.candidateValidation.blockingIssues.some((issue) => issue.category === "integration"), false);

  const placeholder = await runCase("/events", "res.status(200).json({})");
  assert.equal(placeholder.status, "failed");
  assert.ok(placeholder.candidateValidation.blockingIssues.some((issue) => issue.code === "FRONTEND_BACKEND_INTEGRATION_INCONCLUSIVE"));
  assert.equal(placeholder.eligibleForCompletion, false);

  const mismatch = await runCase("/search");
  assert.equal(mismatch.status, "failed");
  assert.ok(mismatch.candidateValidation.blockingIssues.some((issue) => issue.code === "FRONTEND_BACKEND_ROUTE_MISSING"));
  assert.ok(mismatch.diagnostics.some((issue) => issue.code === "FRONTEND_BACKEND_ROUTE_MISSING"));
  assert.equal(mismatch.eligibleForCompletion, false);
});

test("frontend failure blocks downstream backend execution", async () => {
  const observed = [];
  const { result, frontendCalls, backendCalls } = await run({
    frontend: frontendResult({ status: "failed" }),
    onCandidate: (value) => {
      if (value?.status) observed.push(value.status);
    },
  });
  assert.equal(frontendCalls, 1);
  assert.equal(backendCalls, 0);
  assert.deepEqual(observed, []);
  assert.equal(result.frontendStageResult.status, "failed");
  assert.equal(result.backendStageResult.status, "blocked");
  assert.ok(result.backendStageResult.diagnostics.some((issue) => issue.code === "STAGED_INTEGRATION_DOWNSTREAM_BLOCKED"));
  assert.equal(result.status, "failed");
  assert.equal(result.eligibleForCompletion, false);
});

test("a blocked stage cannot start Stage C or authorize completion", async () => {
  let finalIntegrationCalls = 0;
  const result = await orchestrateStagedIntegration({
    frontendStageExecutor: async () => frontendResult({ status: "blocked" }),
    backendStageExecutor: async () => backendResult(),
    finalIntegrationEvaluator: () => {
      finalIntegrationCalls += 1;
      return { status: "passed", eligibleForCompletion: true, diagnostics: [], advisories: [] };
    },
    sharedFiles: sharedFiles(),
  });

  assert.equal(finalIntegrationCalls, 0);
  assert.equal(result.frontendStageResult.status, "blocked");
  assert.equal(result.backendStageResult.status, "blocked");
  assert.equal(result.finalIntegration.status, "blocked");
  assert.ok(result.finalIntegration.diagnostics.some((issue) => issue.code === "STAGED_INTEGRATION_DOWNSTREAM_BLOCKED"));
  assert.equal(result.status, "blocked");
  assert.equal(result.eligibleForCompletion, false);
});

test("frontend cancellation prevents backend execution and preserves the frontend result", async () => {
  let backendCalls = 0;
  const frontend = frontendResult({ status: "cancelled" });
  const result = await orchestrateStagedIntegration({
    frontendStageExecutor: async () => frontend,
    backendStageExecutor: async () => { backendCalls += 1; return backendResult(); },
    sharedFiles: sharedFiles(),
  });
  assert.equal(backendCalls, 0);
  assert.equal(result.frontendStageResult, frontend);
  assert.equal(result.backendStageResult.status, "cancelled");
  assert.equal(result.status, "cancelled");
  assert.equal(result.eligibleForCompletion, false);
});

test("an abort raised during frontend execution prevents backend execution", async () => {
  const controller = new AbortController();
  let backendCalls = 0;
  let frontendSignal = null;
  const result = await orchestrateStagedIntegration({
    signal: controller.signal,
    frontendStageExecutor: async (input) => {
      frontendSignal = input.signal;
      controller.abort();
      return frontendResult();
    },
    backendStageExecutor: async () => { backendCalls += 1; return backendResult(); },
    sharedFiles: sharedFiles(),
  });
  assert.equal(frontendSignal, controller.signal);
  assert.equal(backendCalls, 0);
  assert.equal(result.status, "cancelled");
  assert.equal(result.backendStageResult.status, "cancelled");
  assert.equal(result.eligibleForCompletion, false);
});

test("backend cancellation after execution prevents candidate validation and preserves stage results", async () => {
  const controller = new AbortController();
  let candidateCalls = 0;
  const frontend = frontendResult();
  const backend = backendResult();
  const result = await orchestrateStagedIntegration({
    signal: controller.signal,
    frontendStageExecutor: async () => frontend,
    backendStageExecutor: async (input) => {
      assert.equal(input.signal, controller.signal);
      controller.abort();
      return backend;
    },
    candidateValidator: () => {
      candidateCalls += 1;
      return { valid: true };
    },
    sharedFiles: sharedFiles(),
  });
  assert.equal(result.frontendStageResult, frontend);
  assert.equal(result.backendStageResult, backend);
  assert.equal(candidateCalls, 0);
  assert.equal(result.status, "cancelled");
  assert.equal(result.eligibleForCompletion, false);
  assert.ok(result.diagnostics.some((item) => item.code === "GENERATION_CANCELLED"));
});

test("frontend cancellation remains structured when final evaluation throws", async () => {
  const frontend = frontendResult({ status: "cancelled" });
  const result = await orchestrateStagedIntegration({
    frontendStageExecutor: async () => frontend,
    backendStageExecutor: async () => {
      throw new Error("backend must not execute");
    },
    finalIntegrationEvaluator: () => {
      throw new Error("evaluation failed");
    },
    sharedFiles: sharedFiles(),
  });
  assert.equal(result.status, "cancelled");
  assert.equal(result.eligibleForCompletion, false);
  assert.equal(result.frontendStageResult, frontend);
  assert.equal(result.backendStageResult.status, "cancelled");
  assert.equal(result.finalIntegration.status, "failed");
  assert.equal(result.finalIntegration.eligibleForCompletion, false);
  assert.ok(result.diagnostics.some((item) => item.code === "STAGED_INTEGRATION_EVALUATION_FAILED"));
});

test("backend failure does not suppress independent frontend execution", async () => {
  const { result, frontendCalls, backendCalls } = await run({
    backend: backendResult({ status: "failed" }),
  });
  assert.equal(frontendCalls, 1);
  assert.equal(backendCalls, 1);
  assert.equal(result.frontendStageResult.status, "success");
  assert.equal(result.backendStageResult.status, "failed");
  assert.equal(result.status, "failed");
  assert.equal(result.eligibleForCompletion, false);
});

test("both stage failures remain visible", async () => {
  const { result } = await run({
    frontend: frontendResult({ status: "failed" }),
    backend: backendResult({ status: "failed" }),
  });
  assert.equal(result.status, "failed");
  assert.equal(result.frontendStageResult.status, "failed");
  assert.equal(result.backendStageResult.status, "blocked");
  assert.ok(result.backendStageResult.diagnostics.some((issue) => issue.code === "STAGED_INTEGRATION_DOWNSTREAM_BLOCKED"));
  assert.equal(result.eligibleForCompletion, false);
});

test("missing or malformed shared evidence prevents candidate validation and completion", async () => {
  let candidateCalls = 0;
  const missing = await orchestrateStagedIntegration({
    frontendStageExecutor: async () => frontendResult(),
    backendStageExecutor: async () => backendResult(),
    candidateValidator: () => { candidateCalls += 1; return { valid: true }; },
  });
  assert.equal(missing.status, "blocked");
  assert.equal(missing.eligibleForCompletion, false);
  assert.equal(candidateCalls, 0);

  const malformed = await run({ shared: { valid: "yes", files: sharedFiles().files } });
  assert.equal(malformed.result.status, "blocked");
  assert.equal(malformed.result.eligibleForCompletion, false);
});

test("duplicate and incorrectly owned files fail closed", async () => {
  const duplicate = await run({
    frontend: frontendResult({ files: [
      { path: "frontend/src/App.jsx", content: "one" },
      { path: "frontend/src/app.jsx", content: "two" },
    ] }),
  });
  assert.equal(duplicate.result.status, "blocked");
  assert.equal(duplicate.result.eligibleForCompletion, false);

  const wrongOwner = await run({
    backend: backendResult({ files: [{ path: "frontend/src/server.js", content: "module.exports = {};" }] }),
  });
  assert.equal(wrongOwner.result.status, "blocked");
  assert.equal(wrongOwner.result.eligibleForCompletion, false);

  const sharedStagePath = await run({
    shared: { valid: true, files: [{ path: "frontend/src/shared.js", content: "export {};" }] },
  });
  assert.equal(sharedStagePath.result.status, "blocked");
  assert.equal(sharedStagePath.result.eligibleForCompletion, false);
});

test("candidate validation runs only after complete assembly and controls eligibility", async () => {
  let calls = 0;
  const complete = await orchestrateStagedIntegration({
    sharedFiles: sharedFiles(),
    candidateBase: { schemaVersion: 1, project: { name: "test" } },
    frontendStageExecutor: async () => frontendResult(),
    backendStageExecutor: async () => backendResult(),
    candidateValidator: (candidate) => {
      calls += 1;
      assert.equal(candidate.files.length, 3);
      return { valid: false, blockingIssues: [{ code: "CANDIDATE_INVALID" }] };
    },
  });
  assert.equal(calls, 1);
  assert.equal(complete.status, "failed");
  assert.equal(complete.eligibleForCompletion, false);
});

test("final integration blocking remains distinct from stage execution failure", async () => {
  const required = {
    id: "contact.create",
    path: "/api/contact",
    method: "POST",
    auth: "public",
    request: { contentType: "application/json", fields: [] },
    success: { status: 200, fields: [] },
    errors: [],
    frontendConsumers: [],
    backendFiles: [],
    sourceFeature: "contact form",
  };
  const result = await run({
    frontend: frontendResult({ integrationContract: contract({ endpoints: [required] }) }),
  });
  assert.equal(result.result.status, "blocked");
  assert.equal(result.result.finalIntegration.status, "blocked");
  assert.equal(result.result.eligibleForCompletion, false);
});

test("shared cancellation prevents both stage executions", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const result = await orchestrateStagedIntegration({
    signal: controller.signal,
    frontendStageExecutor: async () => { calls += 1; return frontendResult(); },
    backendStageExecutor: async () => { calls += 1; return backendResult(); },
  });
  assert.equal(calls, 0);
  assert.equal(result.status, "cancelled");
  assert.equal(result.eligibleForCompletion, false);
});

test("ownership checks reject case and separator variants", async () => {
  const upperFrontend = await run({
    frontend: frontendResult({ files: [{ path: "Frontend/src/App.jsx", language: "jsx", content: "export {};" }] }),
  });
  assert.equal(upperFrontend.result.status, "blocked");

  const backslashBackend = await run({
    backend: backendResult({ files: [{ path: "backend\\src\\app.js", language: "javascript", content: "module.exports = {};" }] }),
  });
  assert.equal(backslashBackend.result.status, "blocked");

  const upperShared = await run({
    shared: { valid: true, files: [{ path: "FRONTEND/src/shared.js", language: "javascript", content: "export {};" }] },
  });
  assert.equal(upperShared.result.status, "blocked");

  const backslashShared = await run({
    shared: { valid: true, files: [{ path: "backend\\shared.js", language: "javascript", content: "module.exports = {};" }] },
  });
  assert.equal(backslashShared.result.status, "blocked");
});

test("malformed stage results fail safely without candidate validation", async () => {
  let candidateCalls = 0;
  const result = await orchestrateStagedIntegration({
    sharedFiles: sharedFiles(),
    frontendStageExecutor: async () => ({ status: "success", files: null }),
    backendStageExecutor: async () => backendResult(),
    candidateValidator: () => { candidateCalls += 1; return { valid: true }; },
  });
  assert.equal(candidateCalls, 0);
  assert.equal(result.status, "blocked");
  assert.equal(result.eligibleForCompletion, false);
  assert.ok(result.diagnostics.length > 0);
});
