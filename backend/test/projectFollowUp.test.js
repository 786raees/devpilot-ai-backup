const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");

const controllerPath = path.resolve(__dirname, "../src/controllers/projectController.js");
const projectId = "507f1f77bcf86cd799439011";
const projectStore = {
  _id: projectId,
  user: "user-a",
  projectName: "Existing project",
  prompt: "Build a test app",
  requirements: { projectType: "website", devices: ["Tablet", "Mobile"] },
  inspirations: [{ source: "devpilot", inspirationId: "minimal" }],
  generationStatus: "completed",
  generatedFiles: [{ path: "frontend/src/App.jsx", content: "old output", language: "javascript" }],
  layoutIslands: null,
  designArtifact: {
    version: 1,
    source: "whole-project-design-profiles",
    designProfiles: [{
      referenceId: "ref-1", purpose: "design-reference", placement: "ai", placementDetails: "Whole interface", customPurpose: "", instructions: "Keep the editorial rhythm",
      palette: ["ink", "paper"], contrast: "High contrast", typography: "Editorial type", navigation: "Shared navigation", composition: "Split sections", spacing: "Generous rhythm", components: "Framed cards", imageTreatment: "Contained media", mood: "Warm", distinctiveFeatures: ["Thin rules"],
    }],
  },
  conversation: [],
};
let userType = "non-technical";
let generationMode = "success";
let contextOptions;
let contextProject;
let contextPhaseOptions;
let generationOptions;
let commitFilter;
let commitUpdate;
let failureFilter;
let failureOptions;
let generationRunStartCalls;
let generationRunTerminalCalls;
let generationRunEvents;
let diagnosticEvents;
let claimUpdate;
let deliveryStatusObservedDuringGeneration;
let terminalDiagnosticPersistenceMode;
let terminalDiagnosticPersistenceStarted;
let releaseTerminalDiagnosticPersistence;
let verificationCalls;
let verificationScheduleMode;
let buildabilityCalls;
let buildabilityMode;

function cloneProject() {
  return { ...projectStore, generatedFiles: [...projectStore.generatedFiles], designArtifact: projectStore.designArtifact ? JSON.parse(JSON.stringify(projectStore.designArtifact)) : null, conversation: [...projectStore.conversation] };
}

const mockProject = {
  async findOne(query) {
    if (query.user !== "user-a" || query._id !== projectId) return null;
    return cloneProject();
  },
  async findOneAndUpdate(query, update) {
    if (query.generationClientRequestId) {
      if (query.user !== "user-a" || query.generationClientRequestId !== projectStore.generationClientRequestId || projectStore.generationStatus !== "generating") return null;
      Object.assign(projectStore, update.$set);
      return cloneProject();
    }
    if (query.generationRunId) {
      commitFilter = query;
      commitUpdate = update;
      if (query.generationRunId !== projectStore.generationRunId) return null;
      if (generationMode === "persistence-failure") throw new Error("conversation update conflict");
      Object.assign(projectStore, update.$set);
      if (update.$push?.conversation) projectStore.conversation.push(update.$push.conversation);
      return cloneProject();
    }
    if (query.generationStatus?.$in && !query.generationStatus.$in.includes(projectStore.generationStatus)) return null;
    claimUpdate = update;
    if (generationMode === "message-persistence-failure") throw new Error("message persistence unavailable");
    Object.assign(projectStore, update.$set);
    projectStore.conversation.push(update.$push.conversation);
    return cloneProject();
  },
  async updateOne(_query, update, options = {}) {
    failureFilter = _query;
    failureOptions = options;
    if (_query.generationRunId && _query.generationRunId !== projectStore.generationRunId) return;
    Object.assign(projectStore, update.$set);
    const arrayFilter = options.arrayFilters?.[0] || {};
    const matches = (message) => Object.entries(arrayFilter).every(([key, expected]) => {
      const field = key.replace(/^message\./, "");
      if (expected && typeof expected === "object" && "$ne" in expected) return message[field] !== expected.$ne;
      return message[field] === expected;
    });
    projectStore.conversation = projectStore.conversation.map((message) => matches(message)
      ? { ...message, status: update.$set["conversation.$[message].status"] || message.status, deliveryStatus: update.$set["conversation.$[message].deliveryStatus"] || message.deliveryStatus, error: update.$set["conversation.$[message].error"] || message.error }
      : message);
  },
};

const mockUser = { findById: () => ({ select: async () => ({ userType }) }) };
const originalLoad = Module._load;
Module._load = function loadMocks(request, parent, isMain) {
  if (parent?.filename === controllerPath && request === "../models/Project") return mockProject;
  if (parent?.filename === controllerPath && request === "../models/User") return mockUser;
  if (parent?.filename === controllerPath && request === "../services/generationRunService") return {
    createGenerationRunCollector: () => ({
      record(event) { generationRunEvents.push(event); },
      setStrategy() {},
      snapshot() { return { events: generationRunEvents }; },
    }),
    persistGenerationRunStart: async (details) => { generationRunStartCalls.push(details); return true; },
    persistGenerationRunTerminal: async (details) => {
      generationRunTerminalCalls.push(details);
      if (terminalDiagnosticPersistenceMode === "slow") {
        terminalDiagnosticPersistenceStarted = true;
        await new Promise((resolve) => { releaseTerminalDiagnosticPersistence = resolve; });
      }
      if (terminalDiagnosticPersistenceMode === "reject") throw new Error("terminal diagnostic store unavailable");
      return true;
    },
    listGenerationRuns: async () => [],
  };
  if (parent?.filename === controllerPath && request === "../services/previewVerificationService") return {
    hashGeneratedFiles: (files) => JSON.stringify(files),
    schedulePostGenerationVerification: (details) => {
      verificationCalls.push({ ...details, observedStatus: projectStore.generationStatus, observedFiles: projectStore.generatedFiles });
      if (verificationScheduleMode === "pending") return new Promise(() => {});
      return { scheduled: true };
    },
  };
  if (parent?.filename === controllerPath && request === "../services/frontendBuildabilityService") return {
    checkFrontendBuildability: async () => {
      buildabilityCalls += 1;
      if (buildabilityMode === "failure") throw Object.assign(new Error("offline compile failed"), { code: "FRONTEND_BUILD_CHECK_FAILED" });
      return { entrypoint: "frontend/src/main.jsx", outputBytes: 1, dependencyCount: 0 };
    },
  };
  if (parent?.filename === controllerPath && request === "../generation/context/projectGenerationContext") return {
      buildProjectGenerationContext: async (_project, options) => {
        contextProject = _project;
        contextOptions = options;
        if (generationMode === "expired-context") Date.now = () => 2000;
        return options;
      },
  };
  if (parent?.filename === controllerPath && request === "../services/projectGenerationService") return {
    ProjectGenerationError: class MockGenerationError extends Error { constructor(message, code) { super(message); this.code = code; } },
    getGenerationBudgetMs: () => 1000,
    runGenerationPhase: async (_options, operation) => {
      if (_options.phase === "follow-up-context-construction") contextPhaseOptions = _options;
      if (generationMode === "expires-before-follow-up-persistence" && _options.phase === "follow-up-project-persistence") {
        Date.now = () => _options.deadlineAt + 1;
      }
      return operation();
    },
    createFinalizationAccounting: ({ deadlineAt, now = Date.now() } = {}) => ({
      version: 1,
      reserveHypothesisMs: 40000,
      remainingBudgetMs: Number.isFinite(deadlineAt) ? deadlineAt - now : null,
      mandatoryPhases: [
        "candidate-validation-integration",
        "frontend-buildability",
        "lease-cancellation-check",
        "project-persistence",
        "generation-run-terminal-persistence",
        "response-preparation",
      ],
      optionalWorkAllowed: false,
      admissionEnforced: false,
    }),
    logGenerationDiagnostic: (event) => { diagnosticEvents.push(event); },
    async generateProject(_context, options) {
      generationOptions = options;
      deliveryStatusObservedDuringGeneration = projectStore.conversation.at(-1)?.deliveryStatus;
      if (generationMode === "wait-for-cancel") {
        await new Promise((resolve, reject) => {
          options.signal?.addEventListener("abort", () => reject(Object.assign(new Error("cancelled"), { code: "GENERATION_CANCELLED" })), { once: true });
        });
      }
      if (generationMode === "expired-context") throw Object.assign(new Error("generation deadline exhausted"), { code: "GENERATION_BUDGET_EXHAUSTED" });
      if (generationMode === "css-scope-failure") throw Object.assign(new Error("A targeted follow-up changed an unrelated CSS selector."), { code: "FOLLOW_UP_FILE_PRESERVATION_FAILED" });
      if (generationMode === "outcome-failure") throw Object.assign(new Error("The generated change did not satisfy an objectively verifiable request outcome."), { code: "REQUEST_OUTCOME_VERIFICATION_FAILED" });
      if (generationMode === "superseded-failure") {
        projectStore.generationRunId = "newer-run";
        projectStore.generationStatus = "generating";
        throw Object.assign(new Error("provider unavailable"), { code: "PROVIDER_ERROR" });
      }
      if (generationMode === "failure") throw Object.assign(new Error("provider unavailable"), { code: "PROVIDER_ERROR" });
      if (generationMode === "clear-layout") return { projectName: "Updated project", generatedFiles: [{ path: "frontend/src/App.jsx", content: "new output", language: "javascript" }], layoutIslands: { version: 1, islands: [] }, layoutIslandsProvided: true };
      if (generationMode === "verified-success") return { projectName: "Updated project", generatedFiles: [{ path: "frontend/src/App.jsx", content: "new output", language: "javascript" }], requestVerification: { status: "verified", verificationLevel: "full", requestCategory: "css-property-change", findings: [] } };
      if (generationMode === "new-design") return { projectName: "Updated project", generatedFiles: [{ path: "frontend/src/App.jsx", content: "new output", language: "javascript" }], designArtifact: { version: 1, source: "whole-project-design-profiles", designProfiles: [{ referenceId: "ref-2", purpose: "design-reference", placement: "ai", placementDetails: "Updated interface", customPurpose: "", instructions: "Use the new direction", palette: ["navy", "cream"], contrast: "Balanced contrast", typography: "Modern sans-serif", navigation: "Shared navigation", composition: "Layered sections", spacing: "Compact rhythm", components: "Soft cards", imageTreatment: "Framed media", mood: "Calm", distinctiveFeatures: ["Rounded frames"] }] } };
      const content = projectStore.layoutIslands
        ? '<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy">Updated</p></section>'
        : "new output";
      return { projectName: "Updated project", generatedFiles: [{ path: "frontend/src/App.jsx", content, language: "jsx" }] };
    },
  };
  return originalLoad.call(this, request, parent, isMain);
};
const { followUpProject, cancelProjectGeneration } = require(controllerPath);
Module._load = originalLoad;

function response() {
  return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}

async function cancel(clientRequestId, userId = "user-a") {
  const res = response();
  await cancelProjectGeneration({ params: { id: projectId }, userId, body: { clientRequestId } }, res);
  return res;
}

function reset() {
  projectStore.generationStatus = "completed";
  projectStore.generationStartedAt = null;
  projectStore.generationRunId = "";
  projectStore.generationClientRequestId = "";
  projectStore.generationCancellationRequested = false;
  projectStore.generatedFiles = [{ path: "frontend/src/App.jsx", content: "old output", language: "javascript" }];
  projectStore.layoutIslands = null;
  projectStore.designArtifact = {
    version: 1,
    source: "whole-project-design-profiles",
    designProfiles: [{
      referenceId: "ref-1", purpose: "design-reference", placement: "ai", placementDetails: "Whole interface", customPurpose: "", instructions: "Keep the editorial rhythm",
      palette: ["ink", "paper"], contrast: "High contrast", typography: "Editorial type", navigation: "Shared navigation", composition: "Split sections", spacing: "Generous rhythm", components: "Framed cards", imageTreatment: "Contained media", mood: "Warm", distinctiveFeatures: ["Thin rules"],
    }],
  };
  projectStore.conversation = [];
  contextOptions = null;
  contextProject = null;
  contextPhaseOptions = null;
  generationOptions = null;
  commitFilter = null;
  commitUpdate = null;
  failureFilter = null;
  failureOptions = null;
  generationRunStartCalls = [];
  generationRunTerminalCalls = [];
  generationRunEvents = [];
  diagnosticEvents = [];
  claimUpdate = null;
  deliveryStatusObservedDuringGeneration = null;
  terminalDiagnosticPersistenceMode = null;
  terminalDiagnosticPersistenceStarted = false;
  releaseTerminalDiagnosticPersistence = null;
  verificationCalls = [];
  verificationScheduleMode = null;
  buildabilityCalls = 0;
  buildabilityMode = null;
  generationMode = "success";
}

test("all persisted personas can send follow-ups and client persona overrides are ignored", async () => {
  for (const persistedType of ["non-technical", "designer", "technical"]) {
    reset();
    userType = persistedType;
    const res = response();
    await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Make the buttons rounded", userType: "technical" } }, res);
    assert.equal(res.statusCode, 200, persistedType);
    assert.equal(buildabilityCalls, 1, persistedType);
    assert.equal(contextOptions.userType, persistedType);
    assert.equal(contextOptions.followUpInstruction, "Make the buttons rounded");
    assert.deepEqual(contextProject.requirements.devices, ["Tablet", "Mobile"]);
    assert.equal(projectStore.generatedFiles[0].content, "new output");
    assert.deepEqual(projectStore.conversation.map((message) => message.role), ["user", "assistant"]);
    assert.equal(commitUpdate.$push, undefined);
    assert.equal(Object.keys(commitUpdate.$set).some((key) => key.startsWith("conversation.$")), false);
    assert.equal(projectStore.conversation[0].status, "completed");
  }
});

test("the user message is durably marked sent before provider work begins", async () => {
  reset();
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero", clientMessageId: "local-test-1" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(claimUpdate.$push.conversation.deliveryStatus, "sent");
  assert.equal(claimUpdate.$push.conversation.clientMessageId, "local-test-1");
  assert.equal(deliveryStatusObservedDuringGeneration, "sent");
  assert.equal(res.body.deliveryStatus, "sent");
});

test("follow-up completion reports source outcome verification honestly", async () => {
  reset();
  generationMode = "verified-success";
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the homepage background to white" } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.verification, { status: "verified", level: "full", category: "css-property-change", findingCodes: [] });
  assert.match(res.body.message.content, /verified the supported request outcome from the generated source/);
});

test("frontend buildability failure preserves the previous follow-up files", async () => {
  reset();
  buildabilityMode = "failure";
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, res);
  assert.equal(res.statusCode, 422);
  assert.equal(res.body.code, "FRONTEND_BUILD_CHECK_FAILED");
  assert.equal(projectStore.generatedFiles[0].content, "old output");
});

test("stopping a follow-up aborts the active run and preserves the previous files", async () => {
  reset();
  generationMode = "wait-for-cancel";
  const pending = followUpProject({
    params: { id: projectId },
    userId: "user-a",
    body: { message: "Change the hero", clientMessageId: "follow-up-stop-1" },
  }, response());
  await new Promise((resolve) => setImmediate(resolve));
  const cancelResponse = await cancel("follow-up-stop-1");
  assert.equal(cancelResponse.statusCode, 202);
  const result = await pending;
  assert.equal(result.statusCode, 499);
  assert.equal(result.body.code, "GENERATION_CANCELLED");
  assert.equal(result.body.deliveryStatus, "sent");
  assert.equal(result.body.taskStatus, "cancelled");
  assert.equal(projectStore.generatedFiles[0].content, "old output");
  assert.equal(projectStore.conversation[0].deliveryStatus, "sent");
  assert.equal(projectStore.conversation[0].status, "failed");
  const accountingEvents = diagnosticEvents.filter((event) => event.phase === "finalization-accounting");
  assert.equal(accountingEvents.length, 1);
  assert.equal(accountingEvents[0].outcome, "cancelled");
  assert.equal(accountingEvents[0].finalizationCandidateAvailable, false);
});

test("a generation failure keeps delivery sent while the task fails", async () => {
  reset();
  generationMode = "failure";
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, res);
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.deliveryStatus, "sent");
  assert.equal(res.body.taskStatus, "failed");
  assert.equal(projectStore.conversation[0].status, "failed");
  assert.equal(projectStore.conversation[0].deliveryStatus, "sent");
  const accountingEvents = diagnosticEvents.filter((event) => event.phase === "finalization-accounting");
  assert.equal(accountingEvents.length, 1);
  assert.equal(accountingEvents[0].outcome, "failure");
  assert.equal(accountingEvents[0].finalizationCandidateAvailable, false);
  assert.equal(accountingEvents[0].finalizationFailedPhase, "follow-up-generation");
  for (const phase of ["failure-status-persistence", "failure-response-preparation"]) {
    const phaseEvents = diagnosticEvents.filter((event) => event.phase === phase);
    assert.deepEqual(phaseEvents.map((event) => event.event), ["start", "end"], phase);
    assert.equal(phaseEvents[1].outcome, "success", phase);
  }
});

test("a rejected targeted CSS candidate preserves the previous project files", async () => {
  reset();
  generationMode = "css-scope-failure";
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Improve the Contact section" } }, res);
  assert.equal(res.statusCode, 422);
  assert.equal(projectStore.generationStatus, "failed");
  assert.deepEqual(projectStore.generatedFiles, [{ path: "frontend/src/App.jsx", content: "old output", language: "javascript" }]);
  assert.equal(projectStore.conversation[0].deliveryStatus, "sent");
  assert.equal(projectStore.conversation[0].status, "failed");
});

test("a rejected request outcome preserves the previous project files", async () => {
  reset();
  generationMode = "outcome-failure";
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the homepage background to white" } }, res);
  assert.equal(res.statusCode, 422);
  assert.equal(res.body.code, "REQUEST_OUTCOME_VERIFICATION_FAILED");
  assert.deepEqual(projectStore.generatedFiles, [{ path: "frontend/src/App.jsx", content: "old output", language: "javascript" }]);
  assert.equal(projectStore.conversation[0].deliveryStatus, "sent");
  assert.equal(projectStore.conversation[0].status, "failed");
});

test("completion updates only the active identical follow-up message", async () => {
  reset();
  projectStore.generationStatus = "generating";
  projectStore.generationStartedAt = new Date(Date.now() - 16 * 60 * 1000);
  projectStore.generationRunId = "expired-run";
  projectStore.generationClientRequestId = "old-request";
  projectStore.conversation = [{ role: "user", content: "Change the hero", status: "pending", deliveryStatus: "sent", clientMessageId: "old-request" }];
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero", clientMessageId: "active-request" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(projectStore.conversation[0].status, "failed");
  assert.equal(projectStore.conversation[0].clientMessageId, "old-request");
  assert.equal(projectStore.conversation[1].status, "completed");
  assert.equal(projectStore.conversation[1].clientMessageId, "active-request");
  assert.equal(projectStore.conversation[2].role, "assistant");
});

test("failure updates only the active identical follow-up message", async () => {
  reset();
  generationMode = "failure";
  projectStore.generationStatus = "generating";
  projectStore.generationStartedAt = new Date(Date.now() - 16 * 60 * 1000);
  projectStore.generationRunId = "expired-run";
  projectStore.generationClientRequestId = "old-request";
  projectStore.conversation = [{ role: "user", content: "Change the hero", status: "pending", deliveryStatus: "sent", clientMessageId: "old-request" }];
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero", clientMessageId: "active-request" } }, res);
  assert.equal(res.statusCode, 502);
  assert.equal(projectStore.conversation[0].status, "failed");
  assert.equal(projectStore.conversation[0].deliveryStatus, "failed");
  assert.equal(projectStore.conversation[1].status, "failed");
  assert.equal(projectStore.conversation[1].deliveryStatus, "sent");
  assert.equal(failureOptions.arrayFilters[0]["message.clientMessageId"], "active-request");
});

test("cancellation updates only the active identical follow-up message", async () => {
  reset();
  generationMode = "wait-for-cancel";
  projectStore.generationStatus = "generating";
  projectStore.generationStartedAt = new Date(Date.now() - 16 * 60 * 1000);
  projectStore.generationRunId = "expired-run";
  projectStore.generationClientRequestId = "old-request";
  projectStore.conversation = [{ role: "user", content: "Change the hero", status: "pending", deliveryStatus: "sent", clientMessageId: "old-request" }];
  const pending = followUpProject({
    params: { id: projectId },
    userId: "user-a",
    body: { message: "Change the hero", clientMessageId: "active-request" },
  }, response());
  await new Promise((resolve) => setImmediate(resolve));
  const cancelResponse = await cancel("active-request");
  assert.equal(cancelResponse.statusCode, 202);
  const result = await pending;
  assert.equal(result.statusCode, 499);
  assert.equal(projectStore.conversation[0].status, "failed");
  assert.equal(projectStore.conversation[0].deliveryStatus, "failed");
  assert.equal(projectStore.conversation[1].status, "failed");
  assert.equal(projectStore.conversation[1].deliveryStatus, "sent");
  assert.equal(failureOptions.arrayFilters[0]["message.clientMessageId"], "active-request");
});

test("legacy pending messages without IDs are not ambiguously updated", async () => {
  reset();
  projectStore.generationStatus = "generating";
  projectStore.generationStartedAt = new Date(Date.now() - 16 * 60 * 1000);
  projectStore.generationRunId = "expired-run";
  projectStore.generationClientRequestId = "";
  projectStore.conversation = [
    { role: "user", content: "Change the hero", status: "pending", deliveryStatus: "sent" },
    { role: "user", content: "Change the hero", status: "pending", deliveryStatus: "sent" },
  ];
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(projectStore.conversation[0].status, "pending");
  assert.equal(projectStore.conversation[1].status, "pending");
  assert.equal(projectStore.conversation[2].status, "completed");
  assert.match(projectStore.conversation[2].clientMessageId, /^follow-up-/);
});

test("a message-claim persistence failure is reported as delivery failure", async () => {
  reset();
  generationMode = "message-persistence-failure";
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.deliveryStatus, "failed");
  assert.equal(res.body.taskStatus, "failed");
  assert.equal(projectStore.conversation.length, 0);
  assert.equal(generationOptions, null);
});

test("sequential follow-ups retain the original project brief and receive earlier decisions plus current files", async () => {
  reset();
  const first = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Use black and gold" } }, first);
  assert.equal(first.statusCode, 200);
  assert.equal(contextProject.prompt, "Build a test app");
  assert.deepEqual(contextOptions.existingGeneratedFiles, [{ path: "frontend/src/App.jsx", content: "old output", language: "javascript" }]);

  const second = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Add a showreel section" } }, second);
  assert.equal(second.statusCode, 200);
  assert.equal(contextProject.prompt, "Build a test app");
  assert.equal(contextOptions.followUpInstruction, "Add a showreel section");
  assert.equal(contextOptions.existingGeneratedFiles[0].content, "new output");
  assert.deepEqual(contextOptions.conversation.map((message) => message.content), [
    "Use black and gold",
    contextOptions.conversation[1].content,
    "Add a showreel section",
  ]);
  assert.match(contextOptions.conversation[1].content, /Applied your requested changes/);
  assert.equal(projectStore.prompt, "Build a test app");
  assert.equal(projectStore.generatedFiles[0].content, "new output");
});

test("follow-up receives the persisted design artifact and preserves it when no replacement is accepted", async () => {
  reset();
  const original = JSON.parse(JSON.stringify(projectStore.designArtifact));
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Preserve the visual direction" } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(contextOptions.designArtifact, original);
  assert.deepEqual(projectStore.designArtifact, original);
  assert.equal(Object.prototype.hasOwnProperty.call(commitUpdate.$set, "designArtifact"), false);
});

test("a successful follow-up can replace the persisted design artifact", async () => {
  reset();
  generationMode = "new-design";
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Refresh the visual direction" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(projectStore.designArtifact.designProfiles[0].referenceId, "ref-2");
  assert.equal(commitUpdate.$set.designArtifact.designProfiles[0].referenceId, "ref-2");
});

test("follow-up editing remains separate from new project generation", async () => {
  reset();
  projectStore.generationStatus = "ready";
  projectStore.generatedFiles = [];
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Start a different website" } }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(projectStore.prompt, "Build a test app");
  assert.equal(projectStore.conversation.length, 0);
  assert.equal(generationOptions, null);
});

test("follow-up diagnostics retain the owning project, user, and follow-up kind", async () => {
  reset();
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(generationRunStartCalls.length, 1);
  assert.equal(generationRunStartCalls[0].projectId, projectId);
  assert.equal(generationRunStartCalls[0].userId, "user-a");
  assert.equal(generationRunStartCalls[0].kind, "follow-up");
  assert.equal(generationRunTerminalCalls[0].status, "completed");
});

test("slow terminal diagnostic persistence does not delay successful follow-up generation", async () => {
  reset();
  terminalDiagnosticPersistenceMode = "slow";
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(terminalDiagnosticPersistenceStarted, true);
  assert.equal(projectStore.generatedFiles[0].content, "new output");
  releaseTerminalDiagnosticPersistence?.();
});

test("rejected terminal diagnostic persistence is isolated from follow-up generation", async () => {
  reset();
  terminalDiagnosticPersistenceMode = "reject";
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(projectStore.generationStatus, "completed");
  assert.equal(projectStore.generatedFiles[0].content, "new output");
});

test("successful follow-up schedules advisory verification after guarded persistence", async () => {
  reset();
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, res);
  assert.equal(res.statusCode, 200);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(verificationCalls.length, 1);
  assert.equal(verificationCalls[0].projectId, projectId);
  assert.equal(verificationCalls[0].userId, "user-a");
  assert.equal(typeof verificationCalls[0].generationId, "string");
  assert.equal(verificationCalls[0].generatedFilesHash, JSON.stringify(projectStore.generatedFiles));
  assert.equal(verificationCalls[0].observedStatus, "completed");
});

test("follow-up response does not wait for advisory verification", async () => {
  reset();
  verificationScheduleMode = "pending";
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, res);
  assert.equal(res.statusCode, 200);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(verificationCalls.length, 1);
});

test("failed, cancelled, and superseded follow-ups do not schedule advisory verification", async () => {
  for (const mode of ["failure", "superseded-failure"]) {
    reset();
    generationMode = mode;
    const res = response();
    await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, res);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(verificationCalls.length, 0, mode);
  }

  reset();
  generationMode = "wait-for-cancel";
  const pending = followUpProject({
    params: { id: projectId },
    userId: "user-a",
    body: { message: "Change the hero", clientMessageId: "follow-up-verification-cancel" },
  }, response());
  await new Promise((resolve) => setImmediate(resolve));
  await cancel("follow-up-verification-cancel");
  await pending;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(verificationCalls.length, 0, "cancelled");
});

test("follow-up persistence failure preserves files and marks the pending message failed", async () => {
  reset();
  generationMode = "persistence-failure";
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.code, "FOLLOW_UP_PERSISTENCE_FAILED");
  assert.equal(projectStore.generatedFiles[0].content, "old output");
  assert.equal(projectStore.generationStatus, "failed");
  assert.equal(projectStore.conversation[0].status, "failed");
  assert.match(projectStore.conversation[0].error, /could not be saved/i);
  assert.equal(projectStore.conversation.length, 1);
});

test("follow-up deadline expiry before persistence preserves the previous files", async () => {
  const originalNow = Date.now;
  try {
    reset();
    generationMode = "expires-before-follow-up-persistence";
    const res = await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, response());
    assert.equal(res.statusCode, 504);
    assert.equal(res.body.code, "GENERATION_BUDGET_EXHAUSTED");
    assert.deepEqual(projectStore.generatedFiles, [{ path: "frontend/src/App.jsx", content: "old output", language: "javascript" }]);
    assert.equal(projectStore.generationStatus, "failed");
    assert.equal(projectStore.conversation[0].status, "failed");
  } finally {
    Date.now = originalNow;
  }
});

test("follow-up context construction shares the generation deadline", async () => {
  const previousNow = Date.now;
  let now = 1000;
  Date.now = () => now;
  try {
    reset();
    const res = response();
    await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(contextPhaseOptions.phase, "follow-up-context-construction");
    assert.equal(contextPhaseOptions.deadlineAt, 2000);
    assert.equal(generationOptions.deadlineAt, contextPhaseOptions.deadlineAt);
  } finally {
    Date.now = previousNow;
  }
});

test("follow-up records bounded pre-claim, finalization, response, and terminal timing", async () => {
  reset();
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, res);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(res.statusCode, 200);
  for (const phase of [
    "pre-claim-user-load",
    "pre-claim-project-load",
    "project-claim",
    "generation-run-start",
    "response-preparation",
    "generation-run-terminal-persistence",
  ]) {
    const phaseEvents = diagnosticEvents.filter((event) => event.phase === phase);
    assert.deepEqual(phaseEvents.map((event) => event.event), ["start", "end"], phase);
    assert.equal(phaseEvents[1].durationMs >= 0, true, phase);
    assert.equal(typeof phaseEvents[1].remainingBudgetMs, "number", phase);
  }
  const accountingEvents = diagnosticEvents.filter((event) => event.phase === "finalization-accounting");
  assert.equal(accountingEvents.length, 1);
  const accounting = accountingEvents[0];
  assert.ok(accounting);
  assert.equal(accounting.requiredBudgetMs, 40000);
  assert.equal(accounting.optionalWorkAllowed, false);
  assert.equal(accounting.outcome, "success");
  assert.equal(accounting.finalizationCandidateAvailable, true);
  assert.equal(accounting.finalizationCompletedPhaseCount, 5);
  assert.equal(accounting.finalizationRemainingPhaseCount, 1);
});

test("an expired follow-up deadline stops generation after context construction", async () => {
  const previousNow = Date.now;
  Date.now = () => 1000;
  try {
    reset();
    generationMode = "expired-context";
    const res = response();
    await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, res);
    assert.equal(res.statusCode, 504);
    assert.equal(res.body.code, "GENERATION_BUDGET_EXHAUSTED");
    assert.equal(generationOptions.deadlineAt, 2000);
    assert.equal(projectStore.generatedFiles[0].content, "old output");
  } finally {
    Date.now = previousNow;
  }
});

test("a follow-up that omits identity metadata preserves existing validated metadata", async () => {
  reset();
  projectStore.layoutIslands = {
    version: 1,
    islands: [{
      containerId: "hero-section",
      sourceFile: "frontend/src/App.jsx",
      classification: "static-content",
      elements: [{ id: "hero-copy", tag: "p" }],
    }],
  };
  const res = await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the heading" } }, response());
  assert.equal(res.statusCode, 200);
  assert.deepEqual(projectStore.layoutIslands.islands.map((island) => island.containerId), ["hero-section"]);
});

test("an omitted follow-up manifest invalidates only an identity island removed from source", async () => {
  reset();
  projectStore.layoutIslands = {
    version: 1,
    islands: [
      {
        containerId: "hero-section",
        sourceFile: "frontend/src/App.jsx",
        classification: "static-content",
        elements: [{ id: "hero-copy", tag: "p" }],
      },
      {
        containerId: "footer-section",
        sourceFile: "frontend/src/App.jsx",
        classification: "static-content",
        elements: [{ id: "footer-copy", tag: "p" }],
      },
    ],
  };
  const res = await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Remove the footer" } }, response());
  assert.equal(res.statusCode, 200);
  assert.deepEqual(projectStore.layoutIslands.islands.map((island) => island.containerId), ["hero-section"]);
});

test("an explicit empty follow-up metadata manifest clears stale identity metadata", async () => {
  reset();
  projectStore.layoutIslands = { version: 1, islands: [{
    containerId: "hero-section",
    sourceFile: "frontend/src/App.jsx",
    classification: "static-content",
    elements: [{ id: "hero-copy", tag: "p" }],
  }] };
  generationMode = "clear-layout";
  const res = await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Remove the old hero" } }, response());
  assert.equal(res.statusCode, 200);
  assert.deepEqual(projectStore.layoutIslands, { version: 1, islands: [] });
});

test("a failed follow-up preserves existing identity metadata", async () => {
  reset();
  projectStore.layoutIslands = { version: 1, islands: [{
    containerId: "hero-section",
    sourceFile: "frontend/src/App.jsx",
    classification: "static-content",
    elements: [{ id: "hero-copy", tag: "p" }],
  }] };
  generationMode = "failure";
  const res = await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the hero" } }, response());
  assert.equal(res.statusCode, 502);
  assert.equal(projectStore.layoutIslands.islands[0].containerId, "hero-section");
});

test("failed follow-up preserves files and records the failed user message", async () => {
  reset();
  userType = "designer";
  generationMode = "failure";
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Add an About section" } }, res);
  assert.equal(res.statusCode, 502);
  assert.equal(projectStore.generatedFiles[0].content, "old output");
  assert.equal(projectStore.conversation[0].status, "failed");
  assert.equal(projectStore.generationStatus, "failed");
  assert.equal(generationRunTerminalCalls[0].status, "failed");
  assert.equal(generationRunTerminalCalls[0].kind, "follow-up");
});

test("stale follow-up locks are reclaimed and the new run owns persistence", async () => {
  reset();
  userType = "technical";
  projectStore.generationStatus = "generating";
  projectStore.generationStartedAt = new Date(Date.now() - 16 * 60 * 1000);
  projectStore.generationRunId = "expired-run";
  projectStore.conversation = [{ role: "user", content: "Previous request", status: "pending" }];
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Use a white background" } }, res);
  assert.equal(res.statusCode, 200);
  assert.notEqual(commitFilter.generationRunId, "expired-run");
  assert.equal(projectStore.generationStatus, "completed");
  assert.equal(projectStore.conversation[0].status, "failed");
});

test("an expired request cannot clear a newer run", async () => {
  reset();
  userType = "designer";
  generationMode = "superseded-failure";
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Change the spacing" } }, res);
  assert.equal(res.statusCode, 502);
  assert.equal(projectStore.generationRunId, "newer-run");
  assert.equal(failureFilter.generationRunId !== "newer-run", true);
  assert.equal(projectStore.generationStatus, "generating");
});

test("follow-up file preservation accepts modifications but rejects omissions", () => {
  const { validateFollowUpFilePreservation } = require("../src/controllers/projectController");
  const existing = [{ path: "frontend/src/App.jsx", content: "old" }, { path: "frontend/src/main.jsx", content: "main" }];
  assert.equal(validateFollowUpFilePreservation(existing, [{ path: "frontend/src/App.jsx", content: "changed" }, { path: "frontend/src/main.jsx", content: "main" }]), true);
  assert.throws(() => validateFollowUpFilePreservation(existing, [{ path: "frontend/src/App.jsx", content: "changed" }]), /omitted existing project files/);
});

test("follow-up rejects oversized conversation and file context before generation", async () => {
  reset();
  projectStore.conversation = Array.from({ length: 99 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: `message ${index}`, status: "completed" }));
  let res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "One more change" } }, res);
  assert.equal(res.statusCode, 413);
  assert.equal(res.body.code, "CONVERSATION_LIMIT_EXCEEDED");

  reset();
  projectStore.generatedFiles = [{ path: "frontend/src/App.jsx", language: "javascript", content: "x".repeat(2 * 1024 * 1024) }];
  res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Make a small change" } }, res);
  assert.equal(res.statusCode, 413);
  assert.equal(res.body.code, "FOLLOW_UP_CONTEXT_TOO_LARGE");
});

test("follow-up sends only recent conversation messages to the provider", async () => {
  reset();
  projectStore.conversation = Array.from({ length: 30 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: `message ${index}`, status: "completed" }));
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "user-a", body: { message: "Make a small change" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(contextOptions.conversation.length, 20);
  assert.equal(contextOptions.conversation.at(-1).content, "Make a small change");
});

test("follow-up is owner protected", async () => {
  reset();
  const res = response();
  await followUpProject({ params: { id: projectId }, userId: "different-user", body: { message: "Change the background" } }, res);
  assert.equal(res.statusCode, 404);
});
