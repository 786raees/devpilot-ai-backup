const { randomUUID } = require("node:crypto");

const generationService = require("../../services/projectGenerationService");
const {
  generateFrontendStage,
  createFrontendStageResult,
  buildFrontendStageSelection,
} = require("./frontendStage");
const { buildBackendStageSelection, createSkippedBackendStageSelection } = require("./backendStage");
const {
  generateBackendStage,
  createBackendStageResult,
  createSkippedBackendStageResult,
} = require("./backendStageExecutor");
const { createSharedFiles } = require("../templates/sharedFileTemplates");
const { orchestrateStagedIntegration } = require("./stagedIntegrationOrchestrator");
const { authorizeCompletion } = require("../contracts/completionAuthorization");
const { normalizeIntegrationContract } = require("../contracts/integrationContract");
const { evaluateFinalIntegration } = require("../contracts/finalIntegration");
const { generationPlanRequiresBackend } = require("../planning/generationPlan");

const MAX_DIAGNOSTICS = 32;

function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function diagnostic(code, path, reason, details = {}) {
  return { code, path, reason, ...details };
}

function boundedDiagnostics(items) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => isPlainObject(item) && typeof item.code === "string")
    .slice(0, MAX_DIAGNOSTICS)
    .map((item) => ({
      code: item.code.slice(0, 96),
      path: typeof item.path === "string" ? item.path.slice(0, 160) : "staged-generation-adapter",
      reason: typeof item.reason === "string" ? item.reason.slice(0, 240) : "Staged generation could not complete.",
      ...Object.fromEntries([
        "remainingBudgetMs",
        "plannedProviderWorkMs",
        "retryAllowanceMs",
        "remainingDownstreamReserveMs",
        "existingLocalReserveMs",
        "totalRequiredBudgetMs",
        "plannedRequestCount",
      ].filter((key) => Number.isFinite(item[key])).map((key) => [key, item[key]])),
    }));
}

function isCancellationError(error, signal) {
  return Boolean(signal?.aborted)
    || error?.code === "GENERATION_CANCELLED"
    || error?.code === "REQUEST_CANCELLED";
}

function defaultExecutionResources({ context, generationId, deadlineAt, signal, callBudget, limits, downstreamReserve }) {
  const effectiveLimits = limits || generationService.getStagedGenerationLimits(context);
  const effectiveGenerationId = generationId || randomUUID();
  return {
    generationId: effectiveGenerationId,
    deadlineAt: Number.isFinite(deadlineAt)
      ? deadlineAt
      : Date.now() + generationService.getGenerationBudgetMs(),
    signal: signal || null,
    callBudget: callBudget || generationService.createProviderCallBudget(
      effectiveGenerationId,
      effectiveLimits.maxCalls,
    ),
    limits: effectiveLimits,
    downstreamReserve: downstreamReserve || generationService.createDownstreamReservePolicy(context, { mode: "integrated" }),
  };
}

function buildCandidateBase(manifest) {
  return {
    schemaVersion: 1,
    project: manifest.project,
    designProfiles: manifest.designProfiles,
    ...(manifest.visualSpecification ? { visualSpecification: manifest.visualSpecification } : {}),
    ...(Array.isArray(manifest.pageOwnership) ? { pageOwnership: manifest.pageOwnership } : {}),
    ...(Object.prototype.hasOwnProperty.call(manifest, "layoutIslands")
      ? { layoutIslands: manifest.layoutIslands }
      : {}),
  };
}

function stageEnvironmentEntries(result, role, field) {
  if (!isPlainObject(result)
    || result.status !== "success"
    || result.contractRole !== role
    || !isPlainObject(result.validation?.[field])
    || result.validation[field].valid !== true
    || !isPlainObject(result[field])) return null;

  if (field === "implementationContract"
    && result.validation[field].status !== "verified") return null;

  const normalized = normalizeIntegrationContract(result[field]);
  if (!normalized.contract || normalized.diagnostics?.length) return null;
  if (normalized.contract.unresolved.length > 0
    || normalized.contract.capabilities.some((item) => item.status === "unresolved")) return null;
  if (field === "implementationContract"
    && Array.isArray(result.validation[field].unresolvedClaims)
    && result.validation[field].unresolvedClaims.length > 0) return null;

  const environment = normalized.contract.environment;
  const entries = [
    ...(Array.isArray(environment.frontend) ? environment.frontend : []),
    ...(field === "implementationContract" && Array.isArray(environment.server) ? environment.server : []),
  ];
  return entries.map((entry) => ({ name: entry.name, required: entry.required }));
}

function buildEnvironmentMetadata(frontendStageResult, backendStageResult, backendRequired = true) {
  const frontendEntries = stageEnvironmentEntries(
    frontendStageResult,
    "frontend-expectations",
    "integrationContract",
  );
  if (!frontendEntries) return { status: "unavailable", entries: [] };
  if (!backendRequired) return { status: "available", entries: frontendEntries };
  const backendEntries = stageEnvironmentEntries(
    backendStageResult,
    "backend-implementation",
    "implementationContract",
  );
  if (!backendEntries) return { status: "unavailable", entries: [] };
  return { status: "available", entries: [...frontendEntries, ...backendEntries] };
}

function collectPackageFiles(frontendStageResult, backendStageResult) {
  return [
    ...(Array.isArray(frontendStageResult?.files) ? frontendStageResult.files : []),
    ...(Array.isArray(backendStageResult?.files) ? backendStageResult.files : []),
  ].filter((file) => file?.path === "frontend/package.json" || file?.path === "backend/package.json");
}

function failedFrontendResult(error, signal) {
  return createFrontendStageResult({
    status: isCancellationError(error, signal) ? "cancelled" : "failed",
    diagnostics: [diagnostic(error?.code || "FRONTEND_STAGE_FAILED", "frontend-stage", "Frontend stage execution failed safely.")],
  });
}

function failedBackendResult(error, signal) {
  return createBackendStageResult({
    status: isCancellationError(error, signal) ? "cancelled" : "failed",
    diagnostics: [diagnostic(error?.code || "BACKEND_STAGE_FAILED", "backend-stage", "Backend stage execution failed safely.")],
  });
}

async function executeStage(executor, input, fallback) {
  try {
    return await executor(input);
  } catch (error) {
    return fallback(error, input?.signal);
  }
}

function preflightSummary(plan) {
  return {
    status: "success",
    manifest: plan.manifest,
    manifestCheck: plan.manifestCheck,
    designSystemArtifact: plan.designSystemArtifact,
    manifestLayoutIslandsProvided: plan.manifestLayoutIslandsProvided,
    manifestPhase: plan.manifestPhase,
    manifestCorrectionIssueCodes: plan.manifestCorrectionIssueCodes,
    backendRequired: plan.backendRequired,
    stagedBatchSize: plan.stagedBatchSize,
  };
}

function terminalResult({ status, preflight = null, diagnostics = [], authorization }) {
  return {
    version: 1,
    stage: "staged-generation-adapter",
    status,
    authorized: false,
    eligibleForCompletion: false,
    preflight,
    frontendStageResult: null,
    backendStageResult: null,
    sharedFiles: null,
    orchestrationResult: null,
    authorization,
    diagnostics: boundedDiagnostics(diagnostics),
    advisories: [],
  };
}

function cancelledAfterStages({ preflight, frontendStageResult, backendStageResult, sharedFiles, completionAuthorizer, reason }) {
  return {
    version: 1,
    stage: "staged-generation-adapter",
    status: "cancelled",
    authorized: false,
    eligibleForCompletion: false,
    preflight,
    frontendStageResult,
    backendStageResult,
    sharedFiles,
    orchestrationResult: null,
    authorization: safeAuthorization(completionAuthorizer, null),
    diagnostics: [diagnostic("GENERATION_CANCELLED", "staged-generation", reason)],
    advisories: [],
  };
}

function safeAuthorization(authorizer, result) {
  try {
    return authorizer(result);
  } catch {
    return {
      version: 1,
      stage: "completion-authorization",
      status: "denied",
      authorized: false,
      eligibleForCompletion: false,
      diagnostics: [diagnostic(
        "STAGED_ADAPTER_AUTHORIZATION_FAILED",
        "authorization",
        "Completion authorization failed safely.",
      )],
    };
  }
}

function orchestrationFailure(frontendStageResult, backendStageResult, error) {
  return {
    version: 1,
    stage: "staged-integration-orchestration",
    status: "failed",
    eligibleForCompletion: false,
    frontendStageResult,
    backendStageResult,
    candidate: null,
    candidateValidation: null,
    finalIntegration: {
      version: 1,
      stage: "integration",
      status: "failed",
      eligibleForCompletion: false,
      comparison: { status: "unavailable", valid: null, matches: [], diagnostics: [], advisories: [] },
      diagnostics: [diagnostic(error?.code || "STAGED_INTEGRATION_FAILED", "integration", "Staged integration failed safely.")],
      advisories: [],
    },
    diagnostics: [diagnostic(error?.code || "STAGED_INTEGRATION_FAILED", "integration", "Staged integration failed safely.")],
    advisories: [],
  };
}

function hasFrontendBudgetFailure(result) {
  return result?.status === "failed"
    && Array.isArray(result.diagnostics)
    && result.diagnostics.some((item) => item?.code === "GENERATION_BUDGET_EXHAUSTED");
}

function cancelledIntegrationResult() {
  return {
    version: 1,
    stage: "integration",
    status: "cancelled",
    eligibleForCompletion: false,
    comparison: { status: "unavailable", valid: null, matches: [], diagnostics: [], advisories: [] },
    diagnostics: [diagnostic("GENERATION_CANCELLED", "integration", "Final integration was skipped after cancellation.")],
    advisories: [],
  };
}

function statusFor(orchestration, authorization, sharedFiles, signal, forcedStatus = null) {
  if (forcedStatus) return forcedStatus;
  if (signal?.aborted || orchestration?.status === "cancelled") return "cancelled";
  if (orchestration?.status === "failed") return "failed";
  if (orchestration?.status === "blocked") return "blocked";
  if (orchestration?.status === "incomplete" || sharedFiles?.status === "unavailable") return "incomplete";
  if (orchestration?.status === "passed" && authorization?.authorized === true) {
    if (!isPlainObject(sharedFiles) || sharedFiles.status !== "success" || sharedFiles.valid !== true || !Array.isArray(sharedFiles.files)) {
      return "blocked";
    }
    return "passed";
  }
  return "blocked";
}

async function runOrchestration({
  integrationOrchestrator,
  frontendStageInput,
  backendStageInput,
  frontendStageResult,
  backendStageResult,
  sharedFiles,
  candidateBase,
  candidateContext,
  candidateValidationOptions,
  candidateValidator,
  finalIntegrationEvaluator,
  signal,
}) {
  const evaluator = finalIntegrationEvaluator || evaluateFinalIntegration;
  const options = {
    frontendStageInput,
    backendStageInput,
    sharedFiles,
    candidateBase,
    candidateContext,
    candidateValidationOptions,
    // The real stages have already run. Replay their exact results so the
    // existing orchestrator performs assembly and evaluation without another
    // provider call.
    signal: signal?.aborted ? null : signal,
    frontendStageExecutor: async () => frontendStageResult,
    backendStageExecutor: async () => backendStageResult,
    finalIntegrationEvaluator: (input) => signal?.aborted
      ? cancelledIntegrationResult()
      : evaluator(input),
  };
  if (typeof candidateValidator === "function") options.candidateValidator = candidateValidator;
  return integrationOrchestrator(options);
}

async function generateProjectStagedIntegrated({
  context,
  providerPayload,
  fileProviderPayload = providerPayload,
  apiKey,
  generationId,
  deadlineAt,
  signal = null,
  callBudget = null,
  limits = null,
  downstreamReserve = null,
  followUpScope = null,
  frontendIntegrationContract,
  frontendStageInput = {},
  backendStageInput = {},
  candidateValidationOptions = {},
  manifestPlanner = generationService.planValidatedStagedManifest,
  frontendStageExecutor = generateFrontendStage,
  backendStageExecutor = generateBackendStage,
  sharedFileFactory = createSharedFiles,
  integrationOrchestrator = orchestrateStagedIntegration,
  completionAuthorizer = authorizeCompletion,
  candidateValidator,
  finalIntegrationEvaluator,
} = {}) {
  const resources = defaultExecutionResources({
    context,
    generationId,
    deadlineAt,
    signal,
    callBudget,
    limits,
    downstreamReserve,
  });
  const authorizationForFailure = () => safeAuthorization(completionAuthorizer, null);

  if (!isPlainObject(context) || !isPlainObject(providerPayload) || !Array.isArray(providerPayload.messages)) {
    return terminalResult({
      status: "blocked",
      authorization: authorizationForFailure(),
      diagnostics: [diagnostic(
        "STAGED_ADAPTER_INPUT_INVALID",
        "input",
        "Staged integration requires a context and provider payload with messages.",
      )],
    });
  }
  if (signal?.aborted) {
    return terminalResult({
      status: "cancelled",
      authorization: authorizationForFailure(),
      diagnostics: [diagnostic("GENERATION_CANCELLED", "staged-generation", "Staged generation was cancelled before preflight.")],
    });
  }

  let plan;
  try {
    plan = await manifestPlanner({
      context,
      providerPayload,
      apiKey,
      generationId: resources.generationId,
      deadlineAt: resources.deadlineAt,
      signal: resources.signal,
      callBudget: resources.callBudget,
      limits: resources.limits,
      downstreamReserve: resources.downstreamReserve,
      followUpScope,
    });
  } catch (error) {
    const status = isCancellationError(error, signal) ? "cancelled" : "failed";
    return terminalResult({
      status,
      authorization: authorizationForFailure(),
      diagnostics: [diagnostic(
        error?.code || "STAGED_MANIFEST_PREFLIGHT_FAILED",
        "preflight",
        "Validated staged manifest preflight did not complete.",
      )],
    });
  }

  if (!isPlainObject(plan) || !isPlainObject(plan.manifest) || plan.manifestCheck?.valid !== true) {
    return terminalResult({
      status: "blocked",
      preflight: isPlainObject(plan) ? { status: "invalid" } : null,
      authorization: authorizationForFailure(),
      diagnostics: [diagnostic(
        "STAGED_MANIFEST_PREFLIGHT_INVALID",
        "preflight",
        "Manifest preflight did not return validated manifest evidence.",
      )],
    });
  }
  if (signal?.aborted) {
    return terminalResult({
      status: "cancelled",
      preflight: preflightSummary(plan),
      authorization: authorizationForFailure(),
      diagnostics: [diagnostic("GENERATION_CANCELLED", "staged-generation", "Staged generation was cancelled after preflight.")],
    });
  }

  const manifest = plan.manifest;
  const planBackendRequirement = generationPlanRequiresBackend(context.generationPlan);
  const backendRequired = planBackendRequirement === null ? true : planBackendRequirement;
  const designSystemArtifact = plan.designSystemArtifact || manifest.visualSpecification || null;
  const baseInput = {
    context,
    manifest,
    providerPayload,
    fileProviderPayload,
    apiKey,
    generationId: resources.generationId,
    deadlineAt: resources.deadlineAt,
    signal: resources.signal,
    callBudget: resources.callBudget,
    limits: resources.limits,
    downstreamReserve: resources.downstreamReserve,
  };
  const frontendInput = {
    ...frontendStageInput,
    ...baseInput,
    designSystemArtifact,
    integrationContract: frontendIntegrationContract,
  };
  const selection = backendRequired
    ? buildBackendStageSelection({
      manifest,
      generationPlan: context.generationPlan,
      maxFiles: resources.limits.maxFiles,
      maxTotalBytes: resources.limits.maxTotalBytes,
    })
    : createSkippedBackendStageSelection({
      manifest,
      maxFiles: resources.limits.maxFiles,
      maxTotalBytes: resources.limits.maxTotalBytes,
    });
  const frontendSelection = buildFrontendStageSelection({
    manifest,
    designSystemArtifact,
    requestedPages: context.requirements?.pages,
  });
  const frontendBatches = generationService.planStagedFileBatches(frontendSelection.files || [], plan.stagedBatchSize);
  const backendBatches = backendRequired
    ? generationService.planStagedFileBatches(selection.files || [], plan.stagedBatchSize)
    : [];
  const sharedBatchProfiles = [
    ...frontendBatches.map((batch) => ({
      kind: "batch",
      phase: "frontend-stage",
      reservationScope: "frontend-stage",
      fileCount: batch.length,
      workloadProfile: generationService.createStagedWorkloadProfile(batch, { stage: "frontend-stage" }),
    })),
    ...backendBatches.map((batch) => ({
      kind: "batch",
      phase: "backend-stage",
      reservationScope: "backend-stage",
      fileCount: batch.length,
      workloadProfile: generationService.createStagedWorkloadProfile(batch, { stage: "backend-stage" }),
    })),
  ];
  const sharedRequestBudget = generationService.createStagedRequestBudget(
    resources.deadlineAt,
    resources.generationId,
    sharedBatchProfiles,
    {
      acceptedManifestFileCount: plan.manifestCheck.orderedFiles.length,
      plannedBatchCount: sharedBatchProfiles.length,
      diagnosticSink: resources.callBudget?.diagnosticSink,
      requirePlannedReservation: true,
      latencyEstimator: generationService.createIntegratedStagedLatencyEstimator(),
    },
    resources.downstreamReserve,
  );
  const workflowWorkloadUnits = sharedBatchProfiles.reduce(
    (total, profile) => total + generationService.stagedWorkloadUnits(profile.workloadProfile),
    0,
  );
  const workflowWorkloadCategories = [...new Set(sharedBatchProfiles.flatMap(
    (profile) => profile.workloadProfile?.categories || [],
  ))].slice(0, 12);
  const workflowOutputTokenLimit = sharedBatchProfiles.reduce(
    (maximum, profile) => Math.max(maximum, profile.workloadProfile?.outputTokenLimit || 0),
    0,
  ) || null;
  const workflowForecast = sharedRequestBudget.forecast({ retryAllowanceCount: 1 });
  generationService.logGenerationDiagnostic({
    runId: resources.generationId,
    generationId: resources.generationId,
    phase: "staged-workflow-admission",
    event: "budget-check",
    scope: "staged-whole-workflow",
    outcome: workflowForecast.permitted ? "success" : "budget-exhausted",
    decision: workflowForecast.permitted ? "permitted" : "refused",
    reason: workflowForecast.permitted
      ? "predicted-whole-workflow-feasible"
      : "predicted-whole-workflow-infeasible",
    remainingBudgetMs: workflowForecast.remainingMs,
    requestedFileCount: plan.manifestCheck.orderedFiles.length,
    workloadUnits: workflowWorkloadUnits,
    workloadCategories: workflowWorkloadCategories,
    outputTokenLimit: workflowOutputTokenLimit,
    plannedProviderWorkMs: workflowForecast.plannedProviderWorkMs,
    retryAllowanceMs: workflowForecast.retryAllowanceMs,
    remainingDownstreamReserveMs: workflowForecast.remainingDownstreamReserveMs,
    existingLocalReserveMs: workflowForecast.existingLocalReserveMs,
    totalRequiredBudgetMs: workflowForecast.totalRequiredBudgetMs,
    plannedRequestCount: workflowForecast.plannedRequestCount,
    retryAllowanceCount: workflowForecast.retryAllowanceCount,
    frontendBatchCount: frontendBatches.length,
    backendBatchCount: backendBatches.length,
    latencyEstimateSource: workflowForecast.latencyEstimateSource,
    downstreamStages: resources.downstreamReserve?.stages || {},
  }, resources.callBudget?.diagnosticSink);
  if (!workflowForecast.permitted) {
    return terminalResult({
      status: "failed",
      preflight: preflightSummary(plan),
      authorization: authorizationForFailure(),
      diagnostics: [diagnostic(
        "STAGED_WORKFLOW_INFEASIBLE",
        "staged-workflow-admission",
        "The accepted staged workload cannot fit within the remaining execution deadline while preserving retry and downstream reserves.",
        { ...workflowForecast, remainingBudgetMs: workflowForecast.remainingMs },
      )],
    });
  }
  frontendInput.sharedRequestBudget = sharedRequestBudget;
  const frontendStageResult = await executeStage(frontendStageExecutor, frontendInput, failedFrontendResult);
  if (frontendStageResult?.status === "failed") {
    sharedRequestBudget.releaseUnused({ reservationScope: "frontend-stage" });
  }
  if (hasFrontendBudgetFailure(frontendStageResult)) {
    const backendStageResult = backendRequired
      ? failedBackendResult({ code: "GENERATION_BUDGET_EXHAUSTED" }, signal)
      : createSkippedBackendStageResult();
    const orchestration = orchestrationFailure(
      frontendStageResult,
      backendStageResult,
      { code: "GENERATION_BUDGET_EXHAUSTED" },
    );
    const authorization = safeAuthorization(completionAuthorizer, orchestration);
    return {
      version: 1,
      stage: "staged-generation-adapter",
      status: "failed",
      authorized: false,
      eligibleForCompletion: false,
      preflight: preflightSummary(plan),
      frontendStageResult,
      backendStageResult,
      sharedFiles: null,
      orchestrationResult: orchestration,
      authorization,
      diagnostics: boundedDiagnostics([
        ...frontendStageResult.diagnostics,
        ...(Array.isArray(orchestration?.diagnostics) ? orchestration.diagnostics : []),
        ...(Array.isArray(authorization?.diagnostics) ? authorization.diagnostics : []),
      ]),
      advisories: boundedDiagnostics(orchestration?.advisories),
    };
  }
  if (signal?.aborted || frontendStageResult?.status === "cancelled") {
    const backendStageResult = backendRequired
      ? createBackendStageResult({
        status: "cancelled",
        diagnostics: [diagnostic("GENERATION_CANCELLED", "backend-stage", "Backend stage was not started after frontend cancellation.")],
      })
      : createSkippedBackendStageResult();
    let orchestration;
    try {
      orchestration = await runOrchestration({
        integrationOrchestrator,
        frontendStageInput: frontendInput,
        backendStageInput: { ...backendStageInput, ...baseInput, selection },
        frontendStageResult,
        backendStageResult,
        sharedFiles: null,
        candidateBase: buildCandidateBase(manifest),
        candidateContext: context,
        candidateValidationOptions,
        candidateValidator,
        finalIntegrationEvaluator,
        signal: signal?.aborted ? null : signal,
      });
    } catch (error) {
      orchestration = orchestrationFailure(frontendStageResult, backendStageResult, error);
    }
    const authorization = safeAuthorization(completionAuthorizer, orchestration);
    return {
      version: 1,
      stage: "staged-generation-adapter",
      status: "cancelled",
      authorized: false,
      eligibleForCompletion: false,
      preflight: preflightSummary(plan),
      frontendStageResult,
      backendStageResult,
      sharedFiles: null,
      orchestrationResult: orchestration,
      authorization,
      diagnostics: boundedDiagnostics([
        ...(Array.isArray(orchestration.diagnostics) ? orchestration.diagnostics : []),
        diagnostic("GENERATION_CANCELLED", "staged-generation", "Staged generation was cancelled after frontend execution."),
      ]),
      advisories: boundedDiagnostics(orchestration.advisories),
    };
  }

  const backendInput = {
    ...backendStageInput,
    ...baseInput,
    selection,
    frontendStageResult,
    sharedRequestBudget,
  };
  const backendStageResult = backendRequired
    ? frontendStageResult?.status === "success"
      ? await executeStage(backendStageExecutor, backendInput, failedBackendResult)
      : createBackendStageResult({
        status: "blocked",
        diagnostics: [diagnostic(
          "STAGED_INTEGRATION_DOWNSTREAM_BLOCKED",
          "backend-stage",
          "Backend stage was not started because the frontend stage did not complete successfully.",
        )],
      })
    : createSkippedBackendStageResult();
  if (signal?.aborted) {
    let orchestration;
    try {
      orchestration = await runOrchestration({
        integrationOrchestrator,
        frontendStageInput: frontendInput,
        backendStageInput: backendInput,
        frontendStageResult,
        backendStageResult,
        sharedFiles: null,
        candidateBase: buildCandidateBase(manifest),
        candidateContext: context,
        candidateValidationOptions,
        candidateValidator,
        finalIntegrationEvaluator,
        signal: signal?.aborted ? null : signal,
      });
    } catch (error) {
      orchestration = orchestrationFailure(frontendStageResult, backendStageResult, error);
    }
    const authorization = safeAuthorization(completionAuthorizer, orchestration);
    return {
      version: 1,
      stage: "staged-generation-adapter",
      status: "cancelled",
      authorized: false,
      eligibleForCompletion: false,
      preflight: preflightSummary(plan),
      frontendStageResult,
      backendStageResult,
      sharedFiles: null,
      orchestrationResult: orchestration,
      authorization,
      diagnostics: boundedDiagnostics([
        ...(Array.isArray(orchestration.diagnostics) ? orchestration.diagnostics : []),
        diagnostic("GENERATION_CANCELLED", "staged-generation", "Staged generation was cancelled after backend execution."),
      ]),
      advisories: boundedDiagnostics(orchestration.advisories),
    };
  }

  let sharedFiles = null;
  let sharedFailureStatus = null;
  if (frontendStageResult?.status === "success"
    && (backendStageResult?.status === "success" || (!backendRequired && backendStageResult?.status === "skipped"))) {
    const markDownstreamFailure = (error) => {
      sharedFailureStatus = "failed";
      sharedFiles = {
        status: "failed",
        valid: false,
        files: [],
        diagnostics: [diagnostic(
          error?.code || "STAGED_SHARED_FILES_FAILED",
          "sharedFiles",
          error?.code === "GENERATION_BUDGET_EXHAUSTED"
            ? "The required downstream reserve was unavailable before staged integration could continue."
            : "Shared-file generation failed safely.",
        )],
      };
    };
    try {
      generationService.assertDownstreamReserve(
        resources.deadlineAt,
        "staged-shared-file-assembly",
        resources.generationId,
        resources.downstreamReserve,
        resources.callBudget?.diagnosticSink,
      );
    } catch (error) {
      markDownstreamFailure(error);
    }
    if (!sharedFailureStatus) {
      try {
        sharedFiles = await sharedFileFactory({
          manifest,
          environmentMetadata: buildEnvironmentMetadata(frontendStageResult, backendStageResult, backendRequired),
          packageFiles: collectPackageFiles(frontendStageResult, backendStageResult),
        });
      } catch (error) {
        markDownstreamFailure(error);
      } finally {
        resources.downstreamReserve?.release?.("stagedAssembly");
      }
    }
    if (!sharedFailureStatus) {
      try {
        generationService.assertDownstreamReserve(
          resources.deadlineAt,
          "staged-final-integration",
          resources.generationId,
          resources.downstreamReserve,
          resources.callBudget?.diagnosticSink,
        );
      } catch (error) {
        markDownstreamFailure(error);
      }
    }
  }
  if (signal?.aborted) {
    return cancelledAfterStages({
      preflight: preflightSummary(plan),
      frontendStageResult,
      backendStageResult,
      sharedFiles,
      completionAuthorizer,
      reason: "Staged generation was cancelled during shared-file preparation.",
    });
  }
  if (sharedFailureStatus) {
    const failureDiagnostics = Array.isArray(sharedFiles?.diagnostics) ? sharedFiles.diagnostics : [];
    return {
      version: 1,
      stage: "staged-generation-adapter",
      status: "failed",
      authorized: false,
      eligibleForCompletion: false,
      preflight: preflightSummary(plan),
      frontendStageResult,
      backendStageResult,
      sharedFiles,
      orchestrationResult: null,
      authorization: {
        version: 1,
        stage: "completion-authorization",
        status: "denied",
        authorized: false,
        eligibleForCompletion: false,
        diagnostics: boundedDiagnostics(failureDiagnostics),
      },
      diagnostics: boundedDiagnostics(failureDiagnostics),
      advisories: [],
    };
  }

  let orchestration;
  try {
    orchestration = await runOrchestration({
      integrationOrchestrator,
      frontendStageInput: frontendInput,
      backendStageInput: backendInput,
      frontendStageResult,
      backendStageResult,
      sharedFiles,
      candidateBase: buildCandidateBase(manifest),
      candidateContext: context,
      candidateValidationOptions,
      candidateValidator,
      finalIntegrationEvaluator,
      signal,
    });
  } catch (error) {
    orchestration = orchestrationFailure(frontendStageResult, backendStageResult, error);
  } finally {
    resources.downstreamReserve?.release?.("qualityValidation");
    resources.downstreamReserve?.release?.("finalIntegration");
  }
  const authorization = orchestration?.status === "cancelled" || signal?.aborted
    ? null
    : safeAuthorization(completionAuthorizer, orchestration);
  if (authorization) resources.downstreamReserve?.release?.("completionAuthorization");
  const status = statusFor(orchestration, authorization, sharedFiles, signal, sharedFailureStatus);
  return {
    version: 1,
    stage: "staged-generation-adapter",
    status,
    authorized: status === "passed" && authorization.authorized === true,
    eligibleForCompletion: status === "passed" && authorization.authorized === true,
    preflight: preflightSummary(plan),
    frontendStageResult,
    backendStageResult,
    sharedFiles,
    orchestrationResult: orchestration,
    authorization,
    diagnostics: boundedDiagnostics([
      ...(Array.isArray(orchestration.diagnostics) ? orchestration.diagnostics : []),
      ...(Array.isArray(authorization?.diagnostics) ? authorization.diagnostics : []),
    ]),
    advisories: boundedDiagnostics([
      ...(Array.isArray(orchestration.advisories) ? orchestration.advisories : []),
      ...(Array.isArray(sharedFiles?.advisories) ? sharedFiles.advisories : []),
    ]),
  };
}

module.exports = {
  buildEnvironmentMetadata,
  buildCandidateBase,
  collectPackageFiles,
  generateProjectStagedIntegrated,
};
