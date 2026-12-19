const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");

const GenerationRun = require("../src/models/GenerationRun");
const {
  MAX_DOCUMENT_BYTES,
  MAX_EVENTS,
  createGenerationRunCollector,
  persistGenerationRunTerminal,
  sanitizeEvent,
} = require("../src/services/generationRunService");
const {
  appendFeatureObligationEvidence,
  assertGenerationBudget,
  assertProviderBudget,
  ProjectGenerationError,
  runGenerationPhase,
} = require("../src/services/projectGenerationService");

test("generation-run events are bounded and sensitive provider data is excluded", () => {
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "unknown" });
  for (let index = 0; index < MAX_EVENTS + 20; index += 1) {
    collector.record({
      kind: "provider",
      phase: "staged-file-generation",
      event: "end",
      outcome: "success",
      files: ["frontend/src/App.jsx", "C:\\private\\secret.js", "../prompt.txt"],
      providerCallCount: index + 1,
      prompt: "do not store this prompt",
      response: "generated source must not be stored",
      normalizedErrorCategory: "unrecognized-provider-text",
    });
  }
  collector.record({
    kind: "validation",
    phase: "candidate-validation",
    event: "end",
    outcome: "failure",
    issueCodes: ["UNDECLARED_FRONTEND_DEPENDENCY"],
    files: ["frontend/src/App.jsx"],
  });
  const snapshot = collector.snapshot({
    status: "failed",
    endedAt: new Date(2000),
    finalOutcome: {
      errorCode: "INVALID_GENERATED_PROJECT",
      issueCodes: ["UNDECLARED_FRONTEND_DEPENDENCY"],
      affectedFiles: ["frontend/src/App.jsx", "backend/src/server.js"],
    },
  });
  assert.equal(snapshot.finalOutcome.errorCode, "INVALID_GENERATED_PROJECT");
  assert.equal(snapshot.finalOutcome.phase, null);
  assert.ok(snapshot.events.length <= MAX_EVENTS);
  assert.ok(snapshot.summary.droppedEventCount > 0);
  assert.ok(snapshot.events.some((event) => event.kind === "validation"));
  const serialized = JSON.stringify(snapshot);
  assert.equal(serialized.includes("do not store this prompt"), false);
  assert.equal(serialized.includes("generated source must not be stored"), false);
  assert.equal(serialized.includes("secret.js"), false);
  assert.equal(serialized.includes("unrecognized-provider-text"), false);
  assert.ok(serialized.length <= MAX_DOCUMENT_BYTES);
});

test("generation scope is retained as a bounded run-level diagnostic", async () => {
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "staged" });
  collector.setGenerationScope("frontend-only");
  collector.setGenerationScope("not-a-supported-scope");
  const projectId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  let terminalUpdate;
  const previousUpdateOne = GenerationRun.updateOne;
  GenerationRun.updateOne = async (_filter, update) => {
    terminalUpdate = update.$set;
    return { acknowledged: true };
  };
  try {
    assert.equal(await persistGenerationRunTerminal({
      collector,
      generationId: "scope-diagnostic-run",
      projectId,
      userId,
      kind: "initial",
      model: "gpt-4.1-mini",
      status: "completed",
      endedAt: new Date(2000),
    }), true);
  } finally {
    GenerationRun.updateOne = previousUpdateOne;
  }
  const run = new GenerationRun({
    generationId: "scope-diagnostic-run",
    projectId,
    userId,
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(1000),
    ...terminalUpdate,
  });
  assert.equal(run.validateSync(), undefined);
  assert.equal(run.generationScope, "frontend-only");
  assert.equal(collector.snapshot().metadata.generationScope, "frontend-only");

  const legacyRun = new GenerationRun({
    generationId: "legacy-scope-diagnostic-run",
    projectId,
    userId,
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(1000),
    status: "failed",
    expiresAt: new Date(3000),
  });
  assert.equal(legacyRun.validateSync(), undefined);
  assert.equal(legacyRun.generationScope, "unknown");
});

test("simple-staged is a bounded persisted GenerationRun strategy without changing legacy values", () => {
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "unknown" });
  collector.setStrategy("simple-staged");
  const snapshot = collector.snapshot({ status: "completed", endedAt: new Date(2000) });
  assert.equal(snapshot.metadata.strategy, "simple-staged");
  assert.deepEqual(GenerationRun.schema.path("strategy").options.enum, ["whole-project", "staged", "simple-staged", "unknown"]);
});

test("phase wrappers retain the actual failing phase for terminal attribution", async () => {
  await assert.rejects(
    runGenerationPhase({
      generationId: "phase-attribution-run",
      phase: "feature-obligation-evidence",
      deadlineAt: Date.now() + 1000,
    }, async () => {
      throw new ProjectGenerationError("feature evidence failed", "FEATURE_OBLIGATION_NOT_PROVEN");
    }),
    (error) => error.phase === "feature-obligation-evidence",
  );
});

test("provider categories and finish reasons are normalized to safe values", () => {
  assert.equal(sanitizeEvent({ kind: "provider", normalizedErrorCategory: "timeout", finishReason: "length" }).normalizedErrorCategory, "timeout");
  assert.equal(sanitizeEvent({ kind: "provider", providerFinishReason: "length" }).finishReason, "length");
  assert.equal(sanitizeEvent({ kind: "provider", normalizedErrorCategory: "provider-controlled-secret", finishReason: "provider-private-text" }).normalizedErrorCategory, null);
  assert.equal(sanitizeEvent({ kind: "provider", normalizedErrorCategory: "timeout", finishReason: "provider-private-text" }).finishReason, "unknown");
});

test("sensitive-content diagnostics persist only bounded file, line and rule metadata", () => {
  const event = sanitizeEvent({
    kind: "validation",
    phase: "candidate-validation",
    event: "end",
    outcome: "failure",
    files: [".env.example"],
    issueCodes: ["SENSITIVE_CONTENT"],
    validationDiagnostics: [{
      code: "SENSITIVE_CONTENT",
      file: ".env.example",
      line: 4,
      column: 0,
      detectionRule: "credential-assignment",
      message: "Generated file contains a prohibited secret or private key.",
      rawValue: "do-not-persist-this-value",
    }, {
      code: "SENSITIVE_CONTENT",
      file: "frontend/src/App.jsx",
      line: 2,
      detectionRule: "not-an-allowed-rule",
      message: "safe diagnostic",
    }],
  });
  assert.deepEqual(event.validationDiagnostics, [{
    code: "SENSITIVE_CONTENT",
    file: ".env.example",
    line: 4,
    column: 0,
    message: null,
    detectionRule: "credential-assignment",
  }, {
    code: "SENSITIVE_CONTENT",
    file: "frontend/src/App.jsx",
    line: 2,
    column: null,
    message: "safe diagnostic",
  }]);
  assert.doesNotMatch(JSON.stringify(event), /do-not-persist-this-value|rawValue/);

  const run = new GenerationRun({
    generationId: "sensitive-diagnostic-compatibility",
    projectId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(1000),
    status: "failed",
    expiresAt: new Date(3000),
    diagnostics: { events: [event] },
  });
  assert.equal(run.validateSync(), undefined);
  const persisted = run.toObject().diagnostics.events[0].validationDiagnostics;
  assert.equal(persisted[0].file, ".env.example");
  assert.equal(persisted[0].line, 4);
  assert.equal(persisted[0].detectionRule, "credential-assignment");
  assert.equal(persisted[1].detectionRule, null);
  assert.doesNotMatch(JSON.stringify(persisted), /do-not-persist-this-value|rawValue/);
});

test("candidate validation phase carries sanitized sensitive-content diagnostics", async () => {
  const events = [];
  await assert.rejects(
    runGenerationPhase({
      generationId: "sensitive-phase-diagnostic",
      phase: "candidate-validation",
      deadlineAt: Date.now() + 1000,
      diagnosticSink: { record: (event) => events.push(event) },
    }, async () => {
      throw new ProjectGenerationError("private generated source", "INVALID_GENERATED_PROJECT", {
        issueCodes: ["SENSITIVE_CONTENT"],
        affectedFiles: [".env.example"],
        validationDiagnostics: [{
          code: "SENSITIVE_CONTENT",
          file: ".env.example",
          line: 3,
          detectionRule: "provider-key-pattern",
          message: "Generated file contains a prohibited secret or private key.",
        }],
      });
    }),
    (error) => error.code === "INVALID_GENERATED_PROJECT",
  );
  const end = sanitizeEvent(events.find((event) => event.phase === "candidate-validation" && event.event === "end"));
  assert.equal(end.outcome, "failure");
  assert.deepEqual(end.validationDiagnostics, [{
    code: "SENSITIVE_CONTENT",
    file: ".env.example",
    line: 3,
    column: null,
    message: null,
    detectionRule: "provider-key-pattern",
  }]);
});

test("provider usage diagnostics accept bounded numeric fields and omit malformed values", () => {
  const valid = sanitizeEvent({
    kind: "provider",
    phase: "staged-file-generation",
    event: "end",
    scope: "provider-attempt",
    model: "gpt-4.1-mini",
    providerUsage: {
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
      cachedPromptTokens: 5,
    },
  });
  assert.equal(valid.model, "gpt-4.1-mini");
  assert.deepEqual(valid.providerUsage, {
    promptTokens: 100,
    completionTokens: 20,
    totalTokens: 120,
    cachedPromptTokens: 5,
  });

  const malformed = sanitizeEvent({
    kind: "provider",
    phase: "staged-file-generation",
    event: "end",
    scope: "provider-attempt",
    providerUsage: {
      promptTokens: -1,
      completionTokens: "20",
      totalTokens: 10000001,
      cachedPromptTokens: 1.5,
    },
  });
  assert.deepEqual(malformed.providerUsage, null);
});

test("generation usage aggregates actual provider attempts without counting request diagnostics twice", () => {
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "staged" });
  const recordAttempt = (batchIndex, attempt, callCount, promptTokens) => collector.record({
    kind: "provider",
    phase: "staged-file-generation",
    event: "end",
    scope: "provider-attempt",
    batchIndex,
    providerAttemptIndex: attempt,
    providerCallCount: callCount,
    providerUsage: { promptTokens, completionTokens: 10, totalTokens: promptTokens + 10, cachedPromptTokens: 0 },
  });
  recordAttempt(1, 1, 1, 100);
  recordAttempt(1, 1, 1, 100); // duplicate diagnostic delivery for the same attempt
  recordAttempt(1, 2, 2, 120); // bounded retry is a separate actual provider request
  recordAttempt(2, 1, 3, 80);
  collector.record({
    kind: "provider",
    phase: "staged-file-generation",
    event: "end",
    scope: "staged-file-request",
    providerUsage: { promptTokens: 999, completionTokens: 999, totalTokens: 1998, cachedPromptTokens: 999 },
  });

  const snapshot = collector.snapshot();
  assert.deepEqual(snapshot.summary.providerUsage, {
    promptTokens: 300,
    completionTokens: 30,
    totalTokens: 330,
    cachedPromptTokens: 0,
    measuredAttemptCount: 3,
  });

  const run = new GenerationRun({
    generationId: "provider-usage-compatibility",
    projectId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(1000),
    status: "completed",
    expiresAt: new Date(3000),
    summary: snapshot.summary,
    diagnostics: { events: snapshot.events },
  });
  assert.equal(run.validateSync(), undefined);
});

test("generic local budget refusals emit bounded structured diagnostics", () => {
  const previousNow = Date.now;
  Date.now = () => 1000;
  try {
    const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "whole-project" });
    assert.throws(
      () => assertGenerationBudget(6000, "quality-validation", "generic-local-budget", 10000, collector),
      (error) => error.code === "GENERATION_BUDGET_EXHAUSTED"
        && error.phase === "quality-validation"
        && error.remainingBudgetMs === 5000
        && error.requiredBudgetMs === 10000
        && error.budgetShortfallMs === 5000,
    );
    const event = collector.snapshot({ status: "failed", endedAt: new Date(2000) }).events[0];
    assert.equal(event.errorCode, "GENERATION_BUDGET_EXHAUSTED");
    assert.equal(event.phase, "quality-validation");
    assert.equal(event.remainingBudgetMs, 5000);
    assert.equal(event.requiredBudgetMs, 10000);
    assert.equal(event.budgetShortfallMs, 5000);
    assert.equal(event.refusalReason, "minimum-phase-reserve-insufficient");
    assert.equal(event.normalizedErrorCategory, "execution_budget_exhausted");

    const expiredCollector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "whole-project" });
    assert.throws(
      () => assertGenerationBudget(900, "generation-finalize", "expired-local-budget", 1000, expiredCollector),
      (error) => error.code === "GENERATION_BUDGET_EXHAUSTED" && error.budgetFailureType === "absolute-deadline-expired",
    );
    const expiredEvent = expiredCollector.snapshot().events[0];
    assert.equal(expiredEvent.budgetFailureType, "absolute-deadline-expired");
    assert.equal(expiredEvent.remainingBudgetMs, 0);
    assert.equal(expiredEvent.requiredBudgetMs, 1000);
    assert.equal(expiredEvent.budgetShortfallMs, 1000);
  } finally {
    Date.now = previousNow;
  }
});

test("generic provider budget refusals preserve optional context safely through GenerationRun serialization", () => {
  const previousNow = Date.now;
  Date.now = () => 2000;
  try {
    const collector = createGenerationRunCollector({ startedAt: new Date(2000), strategy: "whole-project" });
    assert.throws(
      () => assertProviderBudget(2000 + 1000, "quality-repair", "generic-provider-budget", 2, 5000, collector),
      (error) => error.code === "GENERATION_BUDGET_EXHAUSTED",
    );
    const snapshot = collector.snapshot({ status: "failed", endedAt: new Date(3000) });
    const event = snapshot.events[0];
    assert.equal(event.requiredBudgetMs, 25000);
    assert.equal(event.budgetShortfallMs, 24000);
    assert.equal(event.providerAttemptIndex, null);
    assert.equal(event.configuredAttemptCount, 2);
    assert.equal(event.providerCallCount, null);
    assert.equal(event.files.length, 0);

    const run = new GenerationRun({
      generationId: "generic-provider-budget",
      projectId: new mongoose.Types.ObjectId(),
      userId: new mongoose.Types.ObjectId(),
      kind: "initial",
      model: "gpt-4.1-mini",
      startedAt: new Date(2000),
      status: "failed",
      expiresAt: new Date(3000),
      diagnostics: { events: snapshot.events },
    });
    const persistedEvent = run.toObject().diagnostics.events[0];
    assert.equal(persistedEvent.requiredBudgetMs, 25000);
    assert.equal(persistedEvent.budgetShortfallMs, 24000);
    assert.equal(persistedEvent.budgetFailureType, "protected-reserve-admission-refused");
  } finally {
    Date.now = previousNow;
  }
});

test("large staged budget totals survive bounded sanitization and schema serialization", () => {
  const requiredBudgetMs = 402945;
  const budgetShortfallMs = 401945;
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "staged" });
  collector.record({
    kind: "budget",
    phase: "staged-file-generation",
    event: "budget-refused",
    totalRequiredBudgetMs: requiredBudgetMs,
    budgetShortfallMs,
    errorCode: "GENERATION_BUDGET_EXHAUSTED",
    budgetFailureType: "protected-reserve-admission-refused",
  });
  const event = collector.snapshot().events[0];
  assert.equal(event.requiredBudgetMs, requiredBudgetMs);
  assert.equal(event.budgetShortfallMs, budgetShortfallMs);

  const run = new GenerationRun({
    generationId: "large-staged-budget",
    projectId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(1000),
    status: "failed",
    expiresAt: new Date(3000),
    diagnostics: { events: [event] },
  });
  const persistedEvent = run.toObject().diagnostics.events[0];
  assert.equal(persistedEvent.requiredBudgetMs, requiredBudgetMs);
  assert.equal(persistedEvent.budgetShortfallMs, budgetShortfallMs);
});

test("Stage B workload diagnostics survive sanitization and GenerationRun serialization", () => {
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "staged" });
  const shared = {
    kind: "budget",
    phase: "staged-file-generation",
    event: "budget-check",
    scope: "staged-file-request",
    acceptedManifestFileCount: 17,
    plannedBatchCount: 5,
    manifestSerializedBytes: 18432,
    stageContextSerializedBytes: 8192,
    completedDependencyContextBytes: 4096,
    outputTokenLimit: 16000,
    files: [
      "frontend/src/App.jsx",
      "../prompt.txt",
      "frontend/src/main.jsx",
      "frontend/src/pages/Home.jsx",
      "frontend/src/pages/Features.jsx",
      "frontend/src/pages/Pricing.jsx",
      "frontend/src/pages/Resources.jsx",
      "frontend/src/pages/Contact.jsx",
      "frontend/src/styles/global.css",
      "frontend/src/private-secret.js",
    ],
    prompt: "must not persist",
    source: "generated source must not persist",
    rawProviderPayload: { secret: "must not persist" },
  };

  collector.record({ ...shared, outcome: "success", decision: "admitted", batchIndex: 1 });
  collector.record({
    ...shared,
    outcome: "budget-exhausted",
    decision: "refused",
    batchIndex: 2,
    budgetFailureType: "protected-reserve-admission-refused",
  });

  const snapshot = collector.snapshot({ status: "failed", endedAt: new Date(2000) });
  assert.equal(snapshot.events.length, 2);
  for (const event of snapshot.events) {
    assert.equal(event.acceptedManifestFileCount, 17);
    assert.equal(event.plannedBatchCount, 5);
    assert.equal(event.manifestSerializedBytes, 18432);
    assert.equal(event.stageContextSerializedBytes, 8192);
    assert.equal(event.completedDependencyContextBytes, 4096);
    assert.equal(event.outputTokenLimit, 16000);
    assert.equal(event.files.length, 8);
    assert.equal(event.files.includes("frontend/src/App.jsx"), true);
    assert.equal(event.files.includes("frontend/src/main.jsx"), true);
    assert.equal(event.files.includes("../prompt.txt"), false);
    assert.equal(event.files.includes("frontend/src/private-secret.js"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(event, "prompt"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(event, "source"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(event, "rawProviderPayload"), false);
  }

  const run = new GenerationRun({
    generationId: "staged-workload-diagnostics",
    projectId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(1000),
    status: "failed",
    expiresAt: new Date(3000),
    diagnostics: { events: snapshot.events },
  });
  const persistedEvents = run.toObject().diagnostics.events;
  assert.equal(persistedEvents.length, 2);
  assert.equal(persistedEvents[0].manifestSerializedBytes, 18432);
  assert.equal(persistedEvents[0].stageContextSerializedBytes, 8192);
  assert.equal(persistedEvents[0].completedDependencyContextBytes, 4096);
  assert.equal(persistedEvents[0].outputTokenLimit, 16000);
  assert.equal(persistedEvents[0].acceptedManifestFileCount, 17);
  assert.equal(persistedEvents[0].plannedBatchCount, 5);
  assert.equal(persistedEvents[1].outcome, "budget-exhausted");
  assert.equal(persistedEvents[1].decision, "refused");
  assert.equal(persistedEvents[1].batchIndex, 2);
});

test("malformed Stage B workload diagnostics fail closed and retain bounded paths", () => {
  const event = sanitizeEvent({
    kind: "budget",
    phase: "staged-file-generation",
    event: "budget-check",
    scope: "staged-file-request",
    acceptedManifestFileCount: -1,
    plannedBatchCount: 1001,
    manifestSerializedBytes: "18432",
    stageContextSerializedBytes: Infinity,
    completedDependencyContextBytes: 10000001,
    outputTokenLimit: 100001,
    files: Array.from({ length: 20 }, (_, index) => `frontend/src/File${index}.jsx`),
    rawEvidence: { source: "must not persist" },
  });

  assert.equal(event.acceptedManifestFileCount, null);
  assert.equal(event.plannedBatchCount, null);
  assert.equal(event.manifestSerializedBytes, null);
  assert.equal(event.stageContextSerializedBytes, null);
  assert.equal(event.completedDependencyContextBytes, null);
  assert.equal(event.outputTokenLimit, null);
  assert.equal(event.files.length, 8);
  assert.equal(Object.prototype.hasOwnProperty.call(event, "rawEvidence"), false);
  assert.equal(JSON.stringify(event).includes("must not persist"), false);
});

test("budget forecast components and bounded estimator context survive GenerationRun persistence", () => {
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "staged" });
  collector.record({
    kind: "budget",
    phase: "staged-file-generation",
    event: "budget-check",
    scope: "staged-file-request",
    outcome: "budget-exhausted",
    decision: "refused",
    remainingMs: 190000,
    estimatedCurrentRequestMs: 52000,
    estimatedFutureProviderWorkMs: 156000,
    plannedProviderWorkMs: 208000,
    retryAllowanceMs: 52000,
    existingLocalReserveMs: 5000,
    remainingDownstreamReserveMs: 33000,
    totalRequiredBudgetMs: 284330,
    requestedFileCount: 4,
    workloadUnits: 6.25,
    workloadCategories: ["page", "component", "stylesheet"],
    latencyEstimateSource: "completed-observation",
    stageContextSerializedBytes: 8192,
    outputTokenLimit: 16000,
  });

  const event = collector.snapshot().events[0];
  assert.equal(event.remainingBudgetMs, 190000);
  assert.equal(event.estimatedCurrentRequestMs, 52000);
  assert.equal(event.estimatedFutureProviderWorkMs, 156000);
  assert.equal(event.plannedProviderWorkMs, 208000);
  assert.equal(event.retryAllowanceMs, 52000);
  assert.equal(event.existingLocalReserveMs, 5000);
  assert.equal(event.remainingDownstreamReserveMs, 33000);
  assert.equal(event.totalRequiredBudgetMs, 284330);
  assert.equal(event.requestedFileCount, 4);
  assert.equal(event.workloadUnits, 6.25);
  assert.deepEqual(event.workloadCategories, ["page", "component", "stylesheet"]);
  assert.equal(event.latencyEstimateSource, "completed-observation");
  assert.equal(event.scope, "staged-file-request");
  assert.equal(event.phase, "staged-file-generation");

  const run = new GenerationRun({
    generationId: "budget-forecast-components",
    projectId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(1000),
    status: "failed",
    expiresAt: new Date(3000),
    diagnostics: { events: [event] },
  });
  assert.equal(run.validateSync(), undefined);
  const persistedEvent = run.toObject().diagnostics.events[0];
  assert.equal(persistedEvent.totalRequiredBudgetMs, 284330);
  assert.equal(persistedEvent.workloadUnits, 6.25);
  assert.deepEqual(persistedEvent.workloadCategories, ["page", "component", "stylesheet"]);
  assert.equal(persistedEvent.latencyEstimateSource, "completed-observation");
});

test("malformed budget forecast values are omitted and workload categories remain bounded", () => {
  const event = sanitizeEvent({
    kind: "budget",
    phase: "staged-file-generation",
    event: "budget-check",
    scope: "staged-file-request",
    remainingMs: -1,
    estimatedCurrentRequestMs: Infinity,
    estimatedFutureProviderWorkMs: -1,
    plannedProviderWorkMs: 1700001,
    retryAllowanceMs: "52000",
    existingLocalReserveMs: NaN,
    remainingDownstreamReserveMs: 1700001,
    totalRequiredBudgetMs: Number.POSITIVE_INFINITY,
    workloadUnits: 10001,
    workloadCategories: [
      "page",
      "invalid-category",
      ...Array.from({ length: 24 }, () => "component"),
    ],
    latencyEstimateSource: "provider-private-text",
  });

  assert.equal(event.remainingBudgetMs, null);
  assert.equal(event.estimatedCurrentRequestMs, null);
  assert.equal(event.estimatedFutureProviderWorkMs, null);
  assert.equal(event.plannedProviderWorkMs, null);
  assert.equal(event.retryAllowanceMs, null);
  assert.equal(event.existingLocalReserveMs, null);
  assert.equal(event.remainingDownstreamReserveMs, null);
  assert.equal(event.totalRequiredBudgetMs, null);
  assert.equal(event.workloadUnits, null);
  assert.deepEqual(event.workloadCategories, ["page", "component"]);
  assert.equal(event.latencyEstimateSource, null);
  assert.equal(JSON.stringify(event).includes("provider-private-text"), false);
});

test("integrated staged admission scope is classified as a budget diagnostic", () => {
  const event = sanitizeEvent({
    phase: "staged-workflow-admission",
    event: "budget-check",
    scope: "staged-whole-workflow",
    remainingMs: 120000,
    totalRequiredBudgetMs: 90000,
    latencyEstimateSource: "cold-start-baseline",
  });

  assert.equal(event.kind, "budget");
  assert.equal(event.remainingBudgetMs, 120000);
  assert.equal(event.totalRequiredBudgetMs, 90000);
  assert.equal(event.latencyEstimateSource, "cold-start-baseline");
  assert.equal(event.scope, "staged-whole-workflow");
  assert.equal(event.phase, "staged-workflow-admission");
});

test("legacy GenerationRun events without budget forecast fields remain valid", () => {
  const run = new GenerationRun({
    generationId: "legacy-budget-diagnostic",
    projectId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(1000),
    status: "failed",
    expiresAt: new Date(3000),
    diagnostics: {
      events: [{
        kind: "budget",
        phase: "staged-file-generation",
        event: "budget-check",
        scope: "staged-file-request",
        remainingBudgetMs: 1000,
        requiredBudgetMs: 2000,
      }],
    },
  });

  assert.equal(run.validateSync(), undefined);
  const persistedEvent = run.toObject().diagnostics.events[0];
  assert.equal(persistedEvent.remainingBudgetMs, 1000);
  assert.equal(persistedEvent.estimatedCurrentRequestMs, null);
  assert.deepEqual(persistedEvent.workloadCategories, []);
});

test("browser verification diagnostics are sanitized before GenerationRun persistence", () => {
  const event = sanitizeEvent({
    kind: "validation",
    phase: "browser-verification",
    event: "completed",
    scope: "browser-verification",
    verificationVersion: 1,
    verificationGenerationId: "generation-safe-2",
    generatedFilesHash: "b".repeat(64),
    verifiedAt: "2026-12-05T12:00:00.000Z",
    verificationOutcome: "advisory",
    verificationViewports: [
      { name: "Desktop", outcome: "advisory", issueCodes: ["BROWSER_RUNTIME_ERRORS", "secret detail"] },
      { name: "Mobile", outcome: "passed", issueCodes: ["BROWSER_FAILED_IMAGES"] },
    ],
    rawRuntimeDetails: "must not persist",
  });

  assert.equal(event.generatedFilesHash, "b".repeat(64));
  assert.equal(event.verificationOutcome, "advisory");
  assert.equal(event.verificationViewports.length, 2);
  assert.deepEqual(event.verificationViewports[0].issueCodes, ["BROWSER_RUNTIME_ERRORS"]);
  assert.equal(Object.prototype.hasOwnProperty.call(event, "rawRuntimeDetails"), false);
});

test("oversized budget diagnostics remain rejected above the 1700-second bound", () => {
  const event = sanitizeEvent({
    kind: "budget",
    phase: "staged-file-generation",
    event: "budget-refused",
    requiredBudgetMs: 1700001,
    budgetShortfallMs: 1700001,
  });
  assert.equal(event.requiredBudgetMs, null);
  assert.equal(event.budgetShortfallMs, null);
});

test("asset usage diagnostics are bounded and exclude URLs and generated source", () => {
  const trustedReference = "https://res.cloudinary.com/demo/private-image.jpg";
  const event = sanitizeEvent({
    kind: "validation",
    phase: "asset-usage-validation",
    event: "summary",
    scope: "asset-propagation",
    outcome: "failure",
    assetUsage: [{
      assetId: "asset-123",
      filename: "hero.jpg",
      manifestAssigned: true,
      assignedFiles: ["frontend/src/Hero.jsx"],
      assignedBatches: [1],
      attachedBatches: [],
      imageInputAttached: false,
      sourceRecognized: false,
      result: "not-recognized",
      trustedReference,
      generatedSource: "<img src=\"private source\" />",
    }],
  });

  assert.deepEqual(event.assetUsage, [{
    assetId: "asset-123",
    filename: "hero.jpg",
    manifestAssigned: true,
    assignedFiles: ["frontend/src/Hero.jsx"],
    assignedBatches: [1],
    attachedBatches: [],
    imageInputAttached: false,
    sourceRecognized: false,
    result: "not-recognized",
  }]);
  assert.equal(JSON.stringify(event).includes(trustedReference), false);
  assert.equal(JSON.stringify(event).includes("private source"), false);
});

test("feature-obligation summaries survive the real generation-run sanitizer with bounded fields", () => {
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "whole-project" });
  collector.record({
    kind: "validation",
    phase: "feature-obligation-evidence",
    event: "summary",
    scope: "feature-obligations",
    outcome: "partial",
    featureCount: 1000,
    statusCounts: { proven: 1000, partial: 2, inconclusive: 1, unexpected: 999 },
    ambiguityCount: 1000,
    featureStatuses: Array.from({ length: 40 }, (_, index) => ({
      featureId: `feature-${index}`,
      status: index % 2 ? "partial" : "proven",
      backendStatus: "matched",
    })),
    rawEvidence: { requests: ["must not persist"] },
    requests: ["must not persist"],
  });
  const event = collector.snapshot().events[0];

  assert.equal(event.outcome, "partial");
  assert.equal(event.featureCount, 32);
  assert.deepEqual(event.statusCounts, { proven: 32, partial: 2, inconclusive: 1 });
  assert.equal(event.ambiguityCount, 24);
  assert.equal(event.featureStatuses.length, 32);
  assert.deepEqual(event.featureStatuses[0], { featureId: "feature-0", status: "proven", backendStatus: "matched" });
  assert.equal(Object.prototype.hasOwnProperty.call(event, "rawEvidence"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(event, "requests"), false);
  assert.equal(JSON.stringify(event).includes("must not persist"), false);
});

test("appendFeatureObligationEvidence emits its bounded summary through the real collector", () => {
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "whole-project" });
  const validation = {
    valid: true,
    value: {
      project: { entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" } },
      files: [],
    },
  };
  appendFeatureObligationEvidence(validation, {
    generationId: "feature-summary-diagnostic",
    diagnosticSink: collector,
    collectEvidence: () => ({
      version: 1,
      source: "generation-plan-v2-feature-obligations",
      complete: true,
      features: [{ featureId: "feature-search", status: "proven", backend: { status: "matched" } }],
      ambiguities: [],
    }),
  });
  const event = collector.snapshot().events.find((entry) => entry.phase === "feature-obligation-evidence");
  assert.ok(event);
  assert.equal(event.featureCount, 1);
  assert.deepEqual(event.statusCounts, { proven: 1 });
  assert.equal(event.ambiguityCount, 0);
  assert.deepEqual(event.featureStatuses, [{ featureId: "feature-search", status: "proven", backendStatus: "matched" }]);
});

test("invalid feature-obligation summary values are normalized without widening diagnostics", () => {
  const event = sanitizeEvent({
    kind: "validation",
    phase: "feature-obligation-evidence",
    event: "summary",
    featureCount: "32",
    statusCounts: { proven: -4, partial: "not-a-count", inconclusive: Infinity, unexpected: 3 },
    ambiguityCount: -8,
    featureStatuses: [
      { featureId: "feature-valid", status: "proven", backendStatus: "not_required" },
      { featureId: "not a safe id", status: "proven", backendStatus: "matched" },
      { featureId: "feature-invalid-status", status: "unknown", backendStatus: "matched" },
      { featureId: "feature-valid-backend", status: "partial", backendStatus: "unsupported" },
    ],
    rawEvidence: { backend: { routes: ["private"] } },
  });

  assert.equal(event.featureCount, null);
  assert.deepEqual(event.statusCounts, { proven: 0 });
  assert.equal(event.ambiguityCount, 0);
  assert.deepEqual(event.featureStatuses, [
    { featureId: "feature-valid", status: "proven", backendStatus: "not_required" },
    { featureId: "feature-valid-backend", status: "partial", backendStatus: null },
  ]);
  assert.equal(Object.prototype.hasOwnProperty.call(event, "rawEvidence"), false);
});

test("feature resolution issues are bounded and sanitized", () => {
  const event = sanitizeEvent({
    kind: "validation",
    phase: "feature-obligation-evidence",
    event: "summary",
    featureResolutionIssues: [
      {
        featureId: "feature-search",
        featureName: "Search Bearer secret-token https://private.example/path",
        resolutionStatus: "ambiguous",
        unresolvedPaths: ["features.feature-search.ownerPageIds"],
        ambiguityCodes: ["FEATURE_OWNERSHIP_INCONCLUSIVE"],
      },
      { featureId: "feature-invalid-status", featureName: "Ignored", resolutionStatus: "unknown" },
      ...Array.from({ length: 42 }, (_, index) => ({
        featureId: `feature-${index}`,
        featureName: `Feature ${index}`,
        resolutionStatus: "unresolved",
      })),
    ],
  });

  assert.equal(event.featureResolutionIssues.length, 31);
  assert.deepEqual(event.featureResolutionIssues[0], {
    featureId: "feature-search",
    featureName: "Search [redacted] [url]",
    resolutionStatus: "ambiguous",
    unresolvedPaths: ["features.feature-search.ownerPageIds"],
    ambiguityCodes: ["FEATURE_OWNERSHIP_INCONCLUSIVE"],
  });
  assert.equal(event.featureResolutionIssues.some((issue) => issue.resolutionStatus === "unknown"), false);
});

test("staged design-plan summaries survive sanitization with bounded findings only", () => {
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "staged" });
  collector.record({
    kind: "validation",
    phase: "staged-design-plan",
    event: "summary",
    scope: "staged-design-plan",
    outcome: "partial",
    evaluatorValid: false,
    pageCount: 1000,
    handoffCount: -4,
    blockingFindings: ["INCONSISTENT_BATCH_DESIGN_SYSTEM", ...Array.from({ length: 40 }, () => "UNEXPECTED")],
    advisoryFindings: ["REPETITIVE_PAGE_COMPOSITION"],
    rawEvidence: { visualSpecification: "must not persist" },
    requests: ["must not persist"],
  });
  const event = collector.snapshot().events[0];

  assert.equal(event.evaluatorValid, false);
  assert.equal(event.pageCount, 32);
  assert.equal(event.handoffCount, 0);
  assert.equal(event.blockingFindings.length, 24);
  assert.equal(event.advisoryFindings[0], "REPETITIVE_PAGE_COMPOSITION");
  assert.equal(Object.prototype.hasOwnProperty.call(event, "rawEvidence"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(event, "requests"), false);
  assert.equal(JSON.stringify(event).includes("must not persist"), false);

  const unrelated = sanitizeEvent({
    kind: "validation",
    phase: "candidate-validation",
    event: "summary",
    scope: "candidate-validation",
    pageCount: 99,
    blockingFindings: ["SHOULD_NOT_SURVIVE"],
  });
  assert.equal(Object.prototype.hasOwnProperty.call(unrelated, "pageCount"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(unrelated, "blockingFindings"), false);

  const invalid = sanitizeEvent({
    kind: "validation",
    phase: "staged-design-plan",
    event: "summary",
    scope: "staged-design-plan",
    evaluatorValid: "true",
    pageCount: "32",
    handoffCount: Infinity,
    blockingFindings: [null, { code: "private" }],
    advisoryFindings: ["line\nwith\tunsafe text"],
  });
  assert.equal(invalid.evaluatorValid, null);
  assert.equal(invalid.pageCount, null);
  assert.equal(invalid.handoffCount, null);
  assert.deepEqual(invalid.blockingFindings, []);
  assert.deepEqual(invalid.advisoryFindings, ["line_with_unsafe_text"]);

  const run = new GenerationRun({
    generationId: "staged-design-summary-persistence",
    projectId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(1000),
    status: "completed",
    expiresAt: new Date(3000),
    diagnostics: { events: [event] },
  });
  const persistedEvent = run.toObject().diagnostics.events[0];
  assert.equal(persistedEvent.pageCount, 32);
  assert.equal(persistedEvent.handoffCount, 0);
  assert.deepEqual(persistedEvent.blockingFindings.length, 24);
  assert.deepEqual(persistedEvent.advisoryFindings, ["REPETITIVE_PAGE_COMPOSITION"]);
});

test("Stage A correction summaries survive sanitization and GenerationRun serialization", () => {
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "staged" });
  collector.record({
    kind: "validation",
    phase: "staged-manifest-repair",
    event: "staged-manifest-correction",
    scope: "staged-manifest-validation",
    outcome: "success",
    issueCodes: ["UNKNOWN_FILE_DEPENDENCY"],
    correctionRequired: true,
    correctionAttemptCount: 1,
    correctionRevalidated: true,
    revalidatedIssueCodes: [],
    manifestDisposition: "corrected-accepted",
    correctionIssueSummary: "UNKNOWN_FILE_DEPENDENCY\nprivate provider response https://example.test/secret",
    unknownFileDependencyDiagnostics: [{ path: "frontend/src/App.jsx", dependency: "frontend/src/Missing.jsx" }],
    rawManifest: "must not persist",
    prompt: "must not persist",
  });
  const event = collector.snapshot().events[0];
  assert.equal(event.correctionRequired, true);
  assert.equal(event.correctionAttemptCount, 1);
  assert.equal(event.correctionRevalidated, true);
  assert.deepEqual(event.revalidatedIssueCodes, []);
  assert.equal(event.manifestDisposition, "corrected-accepted");
  assert.equal(event.correctionIssueSummary, "UNKNOWN_FILE_DEPENDENCY");
  assert.deepEqual(event.unknownFileDependencyDiagnostics, [{ path: "frontend/src/App.jsx", dependency: "frontend/src/Missing.jsx" }]);
  assert.deepEqual(event.issueCodes, ["UNKNOWN_FILE_DEPENDENCY"]);
  assert.equal(Object.prototype.hasOwnProperty.call(event, "rawManifest"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(event, "prompt"), false);

  const run = new GenerationRun({
    generationId: "staged-manifest-correction-persistence",
    projectId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(1000),
    status: "completed",
    expiresAt: new Date(3000),
    diagnostics: { events: [event] },
  });
  assert.equal(run.validateSync(), undefined);
  const persistedEvent = run.toObject().diagnostics.events[0];
  assert.equal(persistedEvent.correctionAttemptCount, 1);
  assert.equal(persistedEvent.manifestDisposition, "corrected-accepted");
  assert.equal(persistedEvent.correctionRevalidated, true);
  assert.deepEqual(persistedEvent.unknownFileDependencyDiagnostics, [{ path: "frontend/src/App.jsx", dependency: "frontend/src/Missing.jsx" }]);

  const revalidatedFailureEvent = sanitizeEvent({
    kind: "validation",
    phase: "staged-manifest-repair",
    event: "staged-manifest-correction",
    scope: "staged-manifest-validation",
    issueCodes: ["MISSING_DESIGN_PLAN"],
    correctionRequired: true,
    correctionAttemptCount: 1,
    correctionRevalidated: false,
    revalidatedIssueCodes: ["UNKNOWN_FILE_DEPENDENCY"],
    manifestDisposition: "corrected-invalid",
  });
  const revalidatedFailureRun = new GenerationRun({
    generationId: "staged-manifest-correction-revalidated-failure",
    projectId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(1000),
    status: "failed",
    expiresAt: new Date(3000),
    diagnostics: { events: [revalidatedFailureEvent] },
  });
  assert.equal(revalidatedFailureRun.validateSync(), undefined);
  assert.deepEqual(revalidatedFailureRun.toObject().diagnostics.events[0].revalidatedIssueCodes, ["UNKNOWN_FILE_DEPENDENCY"]);

  const malformed = sanitizeEvent({
    kind: "validation",
    phase: "staged-manifest-repair",
    event: "staged-manifest-correction",
    scope: "staged-manifest-validation",
    correctionRequired: "true",
    correctionAttemptCount: 99,
    correctionRevalidated: 1,
    revalidatedIssueCodes: ["UNKNOWN_FILE_DEPENDENCY", "INVALID_DESIGN_PLAN", "not-an-approved-code"],
    manifestDisposition: "unknown",
    correctionIssueSummary: "\u0000malformed\nsecond-line",
    arbitraryEvidence: { source: "private" },
  });
  assert.equal(malformed.correctionRequired, null);
  assert.equal(malformed.correctionAttemptCount, null);
  assert.equal(malformed.correctionRevalidated, null);
  assert.equal(malformed.revalidatedIssueCodes, null);
  assert.equal(malformed.manifestDisposition, null);
  assert.equal(malformed.correctionIssueSummary, null);
  assert.deepEqual(malformed.unknownFileDependencyDiagnostics, []);
  assert.equal(Object.prototype.hasOwnProperty.call(malformed, "arbitraryEvidence"), false);

  const bounded = sanitizeEvent({
    kind: "validation",
    phase: "staged-manifest-repair",
    event: "staged-manifest-correction",
    scope: "staged-manifest-validation",
    correctionRevalidated: false,
    revalidatedIssueCodes: [
      ...Array.from({ length: 24 }, (_, index) => `ISSUE_${index}`),
      "contains spaces",
    ],
  });
  assert.equal(bounded.revalidatedIssueCodes.length, 20);
  assert.equal(bounded.revalidatedIssueCodes.includes("contains spaces"), false);
});

test("Stage A ownership summaries survive initial and correction diagnostics with bounded metadata", () => {
  const summary = {
    ownershipEntryCount: 4,
    ownershipEntriesTruncated: false,
    roleCounts: { page: 2, shared: 1, invalid: 1 },
    requestedPageCoverage: [
      { page: "Home", pageOwnerCount: 1 },
      { page: "About", pageOwnerCount: 0 },
    ],
    missingRequestedPages: ["About"],
    declaredOwnershipPathCount: 2,
    undeclaredOwnershipPathCount: 1,
    undeclaredOwnershipPaths: ["frontend/src/Missing.jsx", "../private.txt"],
    backendPathCount: 1,
    backendPaths: ["backend/src/app.js"],
    backendEntrypointPresent: true,
    backendDependenciesPresent: true,
    backendDependencyNames: ["express", "dependency with spaces"],
    backendStackDeclarationCount: 2,
    prompt: "must not persist",
    source: "generated source must not persist",
  };
  const eventFor = (phase) => sanitizeEvent({
    kind: "stage",
    phase,
    event: "staged-manifest-response-shape",
    scope: "provider-response",
    outcome: "failure",
    manifestOwnershipSummary: summary,
  });
  const initial = eventFor("staged-manifest");
  const correction = eventFor("staged-manifest-repair");
  for (const event of [initial, correction]) {
    assert.deepEqual(event.manifestOwnershipSummary.requestedPageCoverage, [
      { page: "Home", pageOwnerCount: 1 },
      { page: "About", pageOwnerCount: 0 },
    ]);
    assert.deepEqual(event.manifestOwnershipSummary.missingRequestedPages, ["About"]);
    assert.deepEqual(event.manifestOwnershipSummary.undeclaredOwnershipPaths, ["frontend/src/Missing.jsx"]);
    assert.deepEqual(event.manifestOwnershipSummary.backendPaths, ["backend/src/app.js"]);
    assert.deepEqual(event.manifestOwnershipSummary.backendDependencyNames, ["express"]);
    assert.equal(Object.prototype.hasOwnProperty.call(event, "prompt"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(event, "source"), false);
    assert.equal(JSON.stringify(event).includes("private.txt"), false);
  }

  const run = new GenerationRun({
    generationId: "staged-manifest-ownership-summary",
    projectId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(1000),
    status: "failed",
    expiresAt: new Date(3000),
    diagnostics: { events: [initial, correction] },
  });
  assert.equal(run.validateSync(), undefined);
  const persisted = run.toObject().diagnostics.events;
  assert.equal(persisted.length, 2);
  assert.equal(persisted[0].manifestOwnershipSummary.backendEntrypointPresent, true);
  assert.equal(persisted[1].manifestOwnershipSummary.backendDependenciesPresent, true);
});

test("malformed or oversized Stage A ownership summaries are safely bounded", () => {
  const malformed = sanitizeEvent({
    kind: "stage",
    phase: "staged-manifest",
    event: "staged-manifest-response-shape",
    scope: "provider-response",
    manifestOwnershipSummary: {
      ownershipEntryCount: Infinity,
      roleCounts: { page: -1, shared: "many", invalid: 999999 },
      requestedPageCoverage: Array.from({ length: 40 }, (_, index) => ({ page: `Page ${index}`, pageOwnerCount: index })),
      missingRequestedPages: Array.from({ length: 40 }, (_, index) => `Page ${index}`),
      undeclaredOwnershipPaths: ["../private.txt", "frontend/src/Safe.jsx"],
      backendPaths: ["backend/src/app.js", "C:\\private\\secret.js"],
      backendDependencyNames: ["express", "dependency with spaces"],
      prompt: "private prompt",
    },
  });
  const summary = malformed.manifestOwnershipSummary;
  assert.equal(summary.ownershipEntryCount, null);
  assert.equal(summary.roleCounts.page, null);
  assert.equal(summary.roleCounts.shared, null);
  assert.equal(summary.roleCounts.invalid, null);
  assert.equal(summary.requestedPageCoverage.length, 12);
  assert.equal(summary.missingRequestedPages.length, 12);
  assert.deepEqual(summary.undeclaredOwnershipPaths, ["frontend/src/Safe.jsx"]);
  assert.deepEqual(summary.backendPaths, ["backend/src/app.js"]);
  assert.deepEqual(summary.backendDependencyNames, ["express"]);
  assert.equal(Object.prototype.hasOwnProperty.call(summary, "prompt"), false);
  assert.ok(Buffer.byteLength(JSON.stringify(summary), "utf8") <= 12000);
});

test("Stage A ownership summary independent bounds keep the maximum valid summary below 12 KB", () => {
  const longPage = (prefix, index) => `${prefix}-${"p".repeat(68)}-${index}`;
  const longPath = (prefix, extension, index) => `${prefix}/${"x".repeat(130)}-${index}${extension}`;
  const summary = sanitizeEvent({
    kind: "stage",
    phase: "staged-manifest",
    event: "staged-manifest-response-shape",
    scope: "provider-response",
    manifestOwnershipSummary: {
      ownershipEntryCount: 64,
      ownershipEntriesTruncated: true,
      roleCounts: { page: 64, shared: 64, invalid: 64 },
      requestedPageCoverage: Array.from({ length: 12 }, (_, index) => ({
        page: longPage("Page", index),
        pageOwnerCount: 64,
      })),
      missingRequestedPages: Array.from({ length: 12 }, (_, index) => longPage("Missing", index)),
      declaredOwnershipPathCount: 64,
      undeclaredOwnershipPathCount: 64,
      undeclaredOwnershipPaths: Array.from({ length: 12 }, (_, index) => longPath("frontend/src/Generated", ".jsx", index)),
      backendPathCount: 64,
      backendPaths: Array.from({ length: 12 }, (_, index) => longPath("backend/src/Generated", ".js", index)),
      backendEntrypointPresent: true,
      backendDependenciesPresent: true,
      backendDependencyNames: Array.from({ length: 12 }, (_, index) => `dependency-${"x".repeat(140)}-${index}`),
      backendStackDeclarationCount: 12,
    },
  }).manifestOwnershipSummary;

  assert.equal(summary.summaryTruncated, false);
  assert.ok(Buffer.byteLength(JSON.stringify(summary), "utf8") <= 12000);
  assert.equal(summary.requestedPageCoverage.length, 12);
  assert.equal(summary.missingRequestedPages.length, 12);
  assert.equal(summary.undeclaredOwnershipPaths.length, 12);
  assert.equal(summary.backendPaths.length, 12);
  assert.equal(summary.backendDependencyNames.length, 12);
  assert.ok(summary.undeclaredOwnershipPaths.every((path) => path.length <= 160));
  assert.ok(summary.backendPaths.every((path) => path.length <= 160));
  assert.ok(summary.backendDependencyNames.every((dependency) => dependency.length <= 160));
});

test("Stage A dependency diagnostics are sanitized, deduplicated, and bounded", () => {
  const validEntries = Array.from({ length: 20 }, (_, index) => ({
    path: `frontend/src/Generated${index}.jsx`,
    dependency: `frontend/src/Missing${index}.jsx`,
  }));
  const event = sanitizeEvent({
    kind: "validation",
    phase: "staged-manifest-repair",
    event: "staged-manifest-correction",
    scope: "staged-manifest-validation",
    issueCodes: ["UNKNOWN_FILE_DEPENDENCY"],
    unknownFileDependencyDiagnostics: [
      { path: "frontend\\src\\Header.jsx", dependency: "frontend\\src\\Missing.jsx" },
      { path: "frontend/src/Header.jsx", dependency: "frontend/src/Missing.jsx" },
      { path: "../private.txt", dependency: "../private.txt" },
      { path: "frontend/src/Invalid.jsx", dependency: "dependency with spaces" },
      { path: "frontend/src/TooLong.jsx", dependency: `pkg-${"x".repeat(170)}` },
      ...validEntries,
    ],
  });
  assert.equal(event.unknownFileDependencyDiagnostics.length, 12);
  assert.deepEqual(event.unknownFileDependencyDiagnostics[0], {
    path: "frontend/src/Header.jsx",
    dependency: "frontend/src/Missing.jsx",
  });
  assert.equal(new Set(event.unknownFileDependencyDiagnostics.map((item) => `${item.path}:${item.dependency}`)).size, 12);
  assert.equal(JSON.stringify(event).includes("private.txt"), false);
  assert.equal(JSON.stringify(event).includes("dependency with spaces"), false);
});

test("Stage A dependency diagnostics remain empty when no dependency details are supplied", () => {
  const event = sanitizeEvent({
    kind: "validation",
    phase: "staged-manifest",
    event: "staged-manifest-correction",
    scope: "staged-manifest-validation",
    issueCodes: [],
  });
  assert.deepEqual(event.unknownFileDependencyDiagnostics, []);
});

test("Stage A correction summaries are derived only from sanitized issue codes", () => {
  const correctionEvent = (overrides = {}) => sanitizeEvent({
    kind: "validation",
    phase: "staged-manifest-repair",
    event: "staged-manifest-correction",
    scope: "staged-manifest-validation",
    ...overrides,
  });

  const sameLineSensitive = correctionEvent({
    correctionIssueSummary: "private provider response secret source content",
  });
  assert.equal(sameLineSensitive.correctionIssueSummary, null);

  const arbitraryText = correctionEvent({
    correctionIssueSummary: "This manifest needs a manual correction",
  });
  assert.equal(arbitraryText.correctionIssueSummary, null);

  const validCodes = correctionEvent({
    issueCodes: ["UNKNOWN_FILE_DEPENDENCY", "INVALID_DESIGN_PLAN", "not-an-approved-code"],
    correctionIssueSummary: "private provider response must be ignored",
  });
  assert.deepEqual(validCodes.issueCodes, ["UNKNOWN_FILE_DEPENDENCY", "INVALID_DESIGN_PLAN"]);
  assert.equal(validCodes.correctionIssueSummary, "UNKNOWN_FILE_DEPENDENCY, INVALID_DESIGN_PLAN");

  const malformed = correctionEvent({
    issueCodes: [null, {}, "", "contains spaces", "A".repeat(65)],
    correctionIssueSummary: { text: "UNKNOWN_FILE_DEPENDENCY" },
  });
  assert.deepEqual(malformed.issueCodes, []);
  assert.equal(malformed.correctionIssueSummary, null);
});

test("asset validation codes preserve only known classifications", () => {
  const makeEvent = (validationCode) => sanitizeEvent({
    kind: "validation",
    phase: "asset-usage-validation",
    event: "summary",
    scope: "asset-propagation",
    outcome: "failure",
    assetUsage: [{ assetId: "asset-123", filename: "hero.jpg", validationCode }],
  });

  assert.equal(makeEvent("ASSET_OWNERSHIP_UNRESOLVED").assetUsage[0].validationCode, "ASSET_OWNERSHIP_UNRESOLVED");
  assert.equal(makeEvent("ASSET_NOT_USED").assetUsage[0].validationCode, "ASSET_NOT_USED");
  assert.equal(Object.prototype.hasOwnProperty.call(makeEvent("UNKNOWN_INTERNAL_CODE").assetUsage[0], "validationCode"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(makeEvent({}).assetUsage[0], "validationCode"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(makeEvent(undefined).assetUsage[0], "validationCode"), false);
});

test("manifest attribution diagnostics preserve only bounded counts and safe paths", () => {
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "staged" });
  collector.record({
    kind: "stage",
    phase: "staged-manifest",
    event: "manifest-attribution",
    scope: "staged-manifest",
    outcome: "partial",
    issueCodes: ["MANIFEST_FILE_ATTRIBUTION_INCONCLUSIVE"],
    unattributedFileCount: 900,
    acceptedManifestFileCount: 24,
    files: ["frontend/src/orphans/Orphan.jsx", "../private.txt"],
    rawEvidence: { source: "must not persist" },
  });
  const event = collector.snapshot().events[0];
  assert.equal(event.unattributedFileCount, 900);
  assert.deepEqual(event.files, ["frontend/src/orphans/Orphan.jsx"]);
  assert.equal(Object.prototype.hasOwnProperty.call(event, "rawEvidence"), false);
  const run = new GenerationRun({
    generationId: "manifest-attribution-persistence",
    projectId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(1000),
    status: "completed",
    expiresAt: new Date(3000),
    diagnostics: { events: [event] },
  });
  assert.equal(run.toObject().diagnostics.events[0].unattributedFileCount, 900);
  assert.equal(sanitizeEvent({ unattributedFileCount: 1001 }).unattributedFileCount, null);
});

test("GenerationRun collection and document serialization retain known asset validation codes", () => {
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "staged" });
  collector.record({
    kind: "validation",
    phase: "asset-usage-validation",
    event: "summary",
    scope: "asset-propagation",
    outcome: "failure",
    assetUsage: [{
      assetId: "asset-123",
      filename: "hero.jpg",
      validationCode: "ASSET_OWNERSHIP_UNRESOLVED",
    }],
  });
  const now = new Date(2000);
  const snapshot = collector.snapshot({ status: "failed", endedAt: now });
  assert.equal(snapshot.events[0].assetUsage[0].validationCode, "ASSET_OWNERSHIP_UNRESOLVED");

  const run = new GenerationRun({
    generationId: "validation-code-persistence",
    projectId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    kind: "initial",
    model: "gpt-4.1-mini",
    startedAt: new Date(1000),
    status: "failed",
    expiresAt: new Date(3000),
    diagnostics: { events: snapshot.events },
  });
  assert.equal(run.toObject().diagnostics.events[0].assetUsage[0].validationCode, "ASSET_OWNERSHIP_UNRESOLVED");
});

test("generation-run schema defines bounded retention and ownership indexes", () => {
  const indexes = GenerationRun.schema.indexes();
  assert.ok(indexes.some(([fields]) => fields.generationId === 1));
  assert.ok(indexes.some(([fields]) => fields.projectId === 1 && fields.userId === 1 && fields.startedAt === -1));
  assert.ok(indexes.some(([fields, options]) => fields.expiresAt === 1 && options.expireAfterSeconds === 0));
  assert.equal(GenerationRun.schema.path("status").enumValues.includes("running"), true);
  assert.equal(GenerationRun.schema.path("status").enumValues.includes("superseded"), true);
});
