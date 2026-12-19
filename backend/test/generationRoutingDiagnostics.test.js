const assert = require("node:assert/strict");
const test = require("node:test");
const {
  generateProject,
  logGenerationRoutingDiagnostic,
  shouldUseStagedIntegration,
  classifyGenerationMode,
  selectGenerationExecutor,
} = require("../src/services/projectGenerationService");
const { sanitizeEvent } = require("../src/services/generationRunService");
const GenerationRun = require("../src/models/GenerationRun");
const { buildGenerationPlan, generationPlanRequiresBackend } = require("../src/generation/planning/generationPlan");

test("routing diagnostics record the selected executor, reason, fallback, and follow-up state", () => {
  const events = [];
  const sink = { record: (event) => events.push(event) };
  logGenerationRoutingDiagnostic({
    generationId: "generation-1",
    executor: "whole-project",
    selectionReason: "small project",
    isFollowUp: false,
    diagnosticSink: sink,
  });
  logGenerationRoutingDiagnostic({
    generationId: "generation-1",
    executor: "legacy-staged",
    selectionReason: "showcase mode",
    fallbackReason: "missing-required-files",
    isFollowUp: true,
    diagnosticSink: sink,
  });
  logGenerationRoutingDiagnostic({
    generationId: "generation-3",
    executor: "integrated-staged",
    selectionReason: "server-feature-flag",
    diagnosticSink: sink,
  });
  logGenerationRoutingDiagnostic({
    generationId: "generation-4",
    executor: "simple-staged",
    requestedMode: "simple",
    selectionReason: "explicit-simple",
    diagnosticSink: sink,
  });
  assert.deepEqual(events.map((event) => event.executor), ["whole-project", "legacy-staged", "integrated-staged", "simple-staged"]);
  assert.equal(events[1].fallbackReason, "missing-required-files");
  assert.equal(events[1].event, "fallback");
  assert.equal(events[0].event, "selected");
  assert.equal(events[1].isFollowUp, true);
  const persisted = sanitizeEvent(events[1]);
  assert.equal(persisted.executor, "legacy-staged");
  assert.equal(persisted.selectionReason, "showcase mode");
  assert.equal(persisted.fallbackReason, "missing-required-files");
  assert.equal(persisted.isFollowUp, true);
  const simplePersisted = sanitizeEvent(events[3]);
  assert.equal(simplePersisted.executor, "simple-staged");
  assert.equal(simplePersisted.requestedMode, "simple");
  assert.equal(simplePersisted.selectionReason, "explicit-simple");
  assert.equal(simplePersisted.event, "selected");
});

test("generation mode classification is exact and does not trim unknown values into simple mode", () => {
  assert.equal(classifyGenerationMode(undefined), "absent");
  assert.equal(classifyGenerationMode(""), "empty");
  assert.equal(classifyGenerationMode("   "), "empty");
  assert.equal(classifyGenerationMode(" simple "), "unknown");
  assert.equal(classifyGenerationMode("simple"), "simple");
  assert.equal(classifyGenerationMode("legacy"), "unknown");
});

test("selection preserves existing routing when simple mode is absent, empty, whitespace, or unknown", () => {
  const inputs = [undefined, "", "   ", "legacy"];
  for (const generationMode of inputs) {
    assert.deepEqual(selectGenerationExecutor({
      generationMode,
      routing: { strategy: "staged" },
      stagedIntegrationEnabled: false,
      isFollowUp: false,
    }), {
      executor: "legacy-staged",
      requestedMode: generationMode === undefined ? "absent" : generationMode.trim() ? "unknown" : "empty",
      selectionReason: "existing-complexity-routing",
      fallbackReason: null,
      isFollowUp: false,
    });
  }
});

test("exact simple mode selects the future simple executor only for an eligible initial request", () => {
  assert.deepEqual(selectGenerationExecutor({
    generationMode: "simple",
    routing: { strategy: "whole-project" },
    stagedIntegrationEnabled: false,
    isFollowUp: false,
  }), {
    executor: "simple-staged",
    requestedMode: "simple",
    selectionReason: "explicit-simple",
    fallbackReason: null,
    isFollowUp: false,
  });
});

test("follow-up requests ignore simple mode and preserve the existing route", () => {
  assert.deepEqual(selectGenerationExecutor({
    generationMode: "simple",
    routing: { strategy: "staged" },
    stagedIntegrationEnabled: false,
    isFollowUp: true,
  }), {
    executor: "legacy-staged",
    requestedMode: "simple",
    selectionReason: "follow-up-existing-path",
    fallbackReason: null,
    isFollowUp: true,
  });
});

test("existing integrated routing is unchanged when simple mode is not selected", () => {
  assert.deepEqual(selectGenerationExecutor({
    generationMode: undefined,
    routing: { strategy: "whole-project" },
    stagedIntegrationEnabled: true,
    isFollowUp: false,
  }), {
    executor: "integrated-staged",
    requestedMode: "absent",
    selectionReason: "existing-integrated-feature-flag",
    fallbackReason: null,
    isFollowUp: false,
  });
});

test("ineligible simple mode fails closed to the documented existing executor", () => {
  assert.deepEqual(selectGenerationExecutor({
    generationMode: "simple",
    routing: { strategy: "whole-project" },
    stagedIntegrationEnabled: false,
    isFollowUp: false,
    simpleEligible: false,
  }), {
    executor: "whole-project",
    requestedMode: "simple",
    selectionReason: "simple-ineligible-fallback",
    fallbackReason: "simple-ineligible",
    isFollowUp: false,
  });
});

test("routing diagnostics keep mode fields bounded and strip control characters", () => {
  const events = [];
  logGenerationRoutingDiagnostic({
    generationId: "routing-sanitization",
    executor: "simple-staged",
    requestedMode: "simple\nprovider-secret",
    selectionReason: "explicit-simple\nraw-provider-content",
    fallbackReason: "simple-ineligible\rraw-provider-content",
    diagnosticSink: { record: (event) => events.push(event) },
  });
  assert.equal(events.length, 1);
  const persisted = sanitizeEvent(events[0]);
  assert.equal(persisted.executor, "simple-staged");
  assert.equal(persisted.requestedMode, null);
  assert.doesNotMatch(persisted.selectionReason, /[\r\n]/);
  assert.doesNotMatch(persisted.fallbackReason, /[\r\n]/);
});

test("GenerationRun strictly persists the bounded routing diagnostic fields", () => {
  const eventSchema = GenerationRun.schema.path("diagnostics.events").schema;
  assert.deepEqual(eventSchema.path("executor").options.enum, ["whole-project", "legacy-staged", "integrated-staged", "simple-staged"]);
  assert.deepEqual(eventSchema.path("requestedMode").options.enum, ["absent", "empty", "unknown", "simple"]);
  assert.equal(eventSchema.path("selectionReason").options.maxlength, 160);
  assert.equal(eventSchema.path("fallbackReason").options.maxlength, 160);
  assert.equal(eventSchema.path("isFollowUp").instance, "Boolean");
});

test("actual initial generation seam selects simple mode and fails before any provider request", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousMode = process.env.GENERATION_MODE;
  const previousFetch = global.fetch;
  let providerCalls = 0;
  const events = [];
  process.env.OPENAI_API_KEY = "test-only";
  process.env.GENERATION_MODE = "simple";
  global.fetch = async () => {
    providerCalls += 1;
    throw new Error("provider must not be called by the unimplemented simple seam");
  };
  try {
    await assert.rejects(
      generateProject({
        project: { prompt: "Build a one-page portfolio" },
        requirements: { pages: ["Home"], features: [], devices: ["Desktop", "Mobile"] },
        visualReferences: [],
        assetManifest: [],
        attachments: [],
      }, {
        generationId: "simple-selection-seam",
        deadlineAt: Date.now() + 1_700_000,
        diagnosticSink: { record: (event) => events.push(event) },
      }),
      (error) => error.code === "SIMPLE_EXECUTOR_NOT_IMPLEMENTED" && error.phase === "generation-routing",
    );
    assert.equal(providerCalls, 0);
    const selection = events.find((event) => event.phase === "generation-routing" && event.executor === "simple-staged");
    assert.ok(selection);
    assert.equal(selection.requestedMode, "simple");
    assert.equal(selection.selectionReason, "explicit-simple");
    assert.equal(selection.event, "selected");
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousMode === undefined) delete process.env.GENERATION_MODE;
    else process.env.GENERATION_MODE = previousMode;
    global.fetch = previousFetch;
  }
});

test("routing flag remains opt-in and follow-ups remain outside integrated routing", () => {
  const previous = process.env.GENERATION_STAGED_INTEGRATION_ENABLED;
  try {
    process.env.GENERATION_STAGED_INTEGRATION_ENABLED = "true";
    assert.equal(shouldUseStagedIntegration(false), true);
    assert.equal(shouldUseStagedIntegration(true), false);
    process.env.GENERATION_STAGED_INTEGRATION_ENABLED = "false";
    assert.equal(shouldUseStagedIntegration(false), false);
  } finally {
    if (previous === undefined) delete process.env.GENERATION_STAGED_INTEGRATION_ENABLED;
    else process.env.GENERATION_STAGED_INTEGRATION_ENABLED = previous;
  }
});

test("the default project contract is MERN while explicit frontend-only intent stays supported", () => {
  const base = { project: { prompt: "Build a portfolio" }, assetManifest: [], attachments: [], showcaseMode: false };
  const mern = buildGenerationPlan({
    ...base,
    requirements: { projectType: "portfolio", pages: ["Home"], features: [], devices: ["Desktop", "Mobile"] },
  });
  const frontendOnly = buildGenerationPlan({
    ...base,
    project: { prompt: "Build a frontend-only portfolio with no backend." },
    requirements: { projectType: "portfolio", pages: ["Home"], features: [], devices: ["Desktop", "Mobile"] },
  });
  assert.equal(generationPlanRequiresBackend(mern), true);
  assert.equal(generationPlanRequiresBackend(frontendOnly), false);
});
