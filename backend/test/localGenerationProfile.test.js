const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const mongoose = require("mongoose");

const generationConfig = require("../src/config/generation");
const generationService = require("../src/services/projectGenerationService");
const { sanitizeEvent } = require("../src/services/generationRunService");
const GenerationRun = require("../src/models/GenerationRun");

const ENV_KEYS = [
  "GENERATION_RUNTIME_PROFILE",
  "GENERATION_TOTAL_TIMEOUT_MS",
  "OPENAI_REQUEST_TIMEOUT_MS",
  "VERCEL",
  "VERCEL_ENV",
];

function withEnvironment(values, callback) {
  const previous = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  try {
    for (const key of ENV_KEYS) {
      if (Object.prototype.hasOwnProperty.call(values, key)) {
        if (values[key] === undefined) delete process.env[key];
        else process.env[key] = String(values[key]);
      }
    }
    return callback();
  } finally {
    for (const key of ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

function withTarget(target, callback) {
  const previous = generationConfig.getGenerationRuntimeTarget();
  generationConfig.setGenerationRuntimeTarget(target);
  try {
    return callback();
  } finally {
    generationConfig.setGenerationRuntimeTarget(previous);
  }
}

test("generation defaults remain 270 seconds and local opt-in accepts exactly 1700 seconds", () => {
  withTarget("unknown", () => withEnvironment({ GENERATION_RUNTIME_PROFILE: undefined, GENERATION_TOTAL_TIMEOUT_MS: undefined }, () => {
    assert.equal(generationConfig.getGenerationBudgetMs(), 270000);
    assert.equal(generationService.getGenerationBudgetMs(), 270000);
  }));

  withTarget("local", () => withEnvironment({
    GENERATION_RUNTIME_PROFILE: "local-extended",
    GENERATION_TOTAL_TIMEOUT_MS: 1700000,
  }, () => {
    assert.equal(generationConfig.getGenerationBudgetMs(), 1700000);
    assert.equal(generationService.getGenerationBudgetMs(), 1700000);
    assert.equal(generationConfig.getGenerationBudgetCeiling(), 1700000);
    assert.equal(generationConfig.getLocalGenerationHttpRequestTimeoutMs(1700000), 1710000);
    assert.ok(generationConfig.getLocalGenerationHttpRequestTimeoutMs(1700000) <= 1710000);
  }));
});

test("unknown and hosted runtimes cannot activate the extended profile", () => {
  const values = {
    GENERATION_RUNTIME_PROFILE: "local-extended",
    GENERATION_TOTAL_TIMEOUT_MS: 1700000,
  };
  withTarget("unknown", () => withEnvironment(values, () => {
    assert.equal(generationConfig.getGenerationBudgetMs(), 270000);
  }));
  withTarget("local", () => withEnvironment({ ...values, VERCEL: "1" }, () => {
    assert.equal(generationConfig.getGenerationBudgetMs(), 270000);
  }));
  withTarget("local", () => withEnvironment({ ...values, VERCEL: undefined, VERCEL_ENV: "preview" }, () => {
    assert.equal(generationConfig.getGenerationBudgetMs(), 270000);
  }));
  withTarget("hosted", () => withEnvironment(values, () => {
    assert.equal(generationConfig.getGenerationBudgetMs(), 270000);
    assert.equal(generationConfig.getLocalGenerationHttpRequestTimeoutMs(generationConfig.getGenerationBudgetMs()), 300000);
  }));
});

test("profile pairing and upper bounds reject unsafe values", () => {
  withTarget("local", () => withEnvironment({
    GENERATION_RUNTIME_PROFILE: "local-extended",
    GENERATION_TOTAL_TIMEOUT_MS: 1700001,
  }, () => assert.equal(generationConfig.getGenerationBudgetMs(), 270000)));

  withTarget("local", () => withEnvironment({
    GENERATION_RUNTIME_PROFILE: undefined,
    GENERATION_TOTAL_TIMEOUT_MS: 1700000,
  }, () => assert.equal(generationConfig.getGenerationBudgetMs(), 270000)));

  withTarget("local", () => withEnvironment({
    GENERATION_RUNTIME_PROFILE: "local-extended",
    GENERATION_TOTAL_TIMEOUT_MS: 300000,
  }, () => assert.equal(generationConfig.getGenerationBudgetMs(), 270000)));
});

test("provider requests remain capped at 240 seconds", () => {
  withEnvironment({ OPENAI_REQUEST_TIMEOUT_MS: 999999 }, () => {
    assert.equal(generationService.getProviderTimeoutMs(), 240000);
  });
});

test("finalization accounting is explicit, bounded, and not an admission override", () => {
  const accounting = generationService.createFinalizationAccounting({ deadlineAt: 270000, now: 230000 });
  assert.equal(accounting.version, 1);
  assert.equal(accounting.reserveHypothesisMs, 40000);
  assert.equal(accounting.remainingBudgetMs, 40000);
  assert.deepEqual(accounting.mandatoryPhases, [
    "candidate-validation-integration",
    "frontend-buildability",
    "lease-cancellation-check",
    "project-persistence",
    "generation-run-terminal-persistence",
    "response-preparation",
  ]);
  assert.deepEqual(accounting.optionalPhases, ["quality-repair", "advisory-review", "post-repair-review"]);
  assert.equal(accounting.optionalWorkAllowed, false);
  assert.equal(accounting.admissionEnforced, false);
  assert.equal(generationService.DEFAULT_GENERATION_BUDGET_MS, generationConfig.DEFAULT_GENERATION_BUDGET_MS);
});

test("timeout lower-bound estimation preserves a 420-second observation", () => {
  withTarget("local", () => withEnvironment({
    GENERATION_RUNTIME_PROFILE: "local-extended",
    GENERATION_TOTAL_TIMEOUT_MS: 1700000,
  }, () => {
    const estimator = generationService.createStagedLatencyEstimator();
    estimator.record({
      durationMs: 420000,
      requestedFileCount: 1,
      workloadProfile: { fileCount: 1, categories: ["other"] },
      outcome: "failure",
      normalizedErrorCategory: "timeout",
      responseReceived: false,
    });
    assert.equal(estimator.samples[0].durationMs, 420000);
    assert.equal(estimator.estimate({ fileCount: 1, categories: ["other"] }), 525000);
  }));
});

test("generation diagnostics and schema preserve 420-second timer values", () => {
  const event = sanitizeEvent({
    kind: "budget",
    phase: "initial-generation",
    event: "budget-refused",
    scope: "whole-project-workflow",
    durationMs: 420000,
    remainingMs: 420000,
    remainingBudgetBeforeMs: 420000,
    remainingBudgetAfterMs: 420000,
    reservationBeforeMs: 420000,
    reservationAfterMs: 420000,
    totalRequiredBudgetMs: 420000,
    configuredBudgetMs: 1700000,
    generationStartedAt: "2026-12-13T00:00:00.000Z",
    hardDeadlineAt: "2026-12-13T00:28:20.000Z",
  });
  assert.equal(event.durationMs, 420000);
  assert.equal(event.remainingBudgetMs, 420000);
  assert.equal(event.remainingBudgetBeforeMs, 420000);
  assert.equal(event.remainingBudgetAfterMs, 420000);
  assert.equal(event.reservationBeforeMs, 420000);
  assert.equal(event.reservationAfterMs, 420000);
  assert.equal(event.configuredBudgetMs, 1700000);
  assert.equal(event.generationStartedAt, "2026-12-13T00:00:00.000Z");
  assert.equal(event.hardDeadlineAt, "2026-12-13T00:28:20.000Z");

  const run = new GenerationRun({
    generationId: "local-extended-diagnostic-test",
    projectId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(),
    status: "failed",
    expiresAt: new Date(Date.now() + 60000),
    diagnostics: { events: [event] },
  });
  assert.equal(run.validateSync(), undefined);
});

test("sanitized timing diagnostics retain bounded timeout and finalization fields only", () => {
  const event = sanitizeEvent({
    kind: "provider",
    phase: "staged-file-generation",
    event: "end",
    scope: "provider-attempt",
    durationMs: 25,
    remainingBudgetMs: 1234,
    effectiveRequestTimeoutMs: 90000,
    finalizationReserveHypothesisMs: 40000,
    finalizationMandatoryPhaseCount: 6,
    optionalWorkAllowed: false,
    prompt: "do not persist this",
    generatedSource: "secret source",
  });
  assert.equal(event.effectiveRequestTimeoutMs, 90000);
  assert.equal(event.finalizationReserveHypothesisMs, 40000);
  assert.equal(event.finalizationMandatoryPhaseCount, 6);
  assert.equal(event.optionalWorkAllowed, false);
  assert.equal(Object.prototype.hasOwnProperty.call(event, "prompt"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(event, "generatedSource"), false);
});

test("local server timeout policy is bounded and Vercel remains at 300 seconds", () => {
  assert.equal(generationConfig.getLocalGenerationHttpRequestTimeoutMs(270000), 300000);
  assert.equal(generationConfig.getLocalGenerationHttpRequestTimeoutMs(420000), 430000);
  assert.equal(generationConfig.getLocalGenerationHttpRequestTimeoutMs(500000), 510000);
  assert.equal(generationConfig.getLocalGenerationHttpRequestTimeoutMs(1700000), 1710000);
  assert.equal(generationConfig.getLocalGenerationHttpRequestTimeoutMs(2000000), 1710000);

  const vercel = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../vercel.json"), "utf8"));
  assert.equal(vercel.functions["api/index.js"].maxDuration, 300);
});
