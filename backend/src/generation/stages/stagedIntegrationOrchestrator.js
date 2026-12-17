const {
  generateFrontendStage,
  createFrontendStageResult,
} = require("./frontendStage");
const {
  generateBackendStage,
  createBackendStageResult,
} = require("./backendStageExecutor");
const { evaluateFinalIntegration } = require("../contracts/finalIntegration");
const { validateGeneratedPath } = require("../validators/pathValidator");
const {
  validateCandidate,
  appendFrontendBackendIntegrationAdvisories,
  appendFeatureObligationEvidence,
} = require("../../services/projectGenerationService");
const { generationPlanRequiresBackend } = require("../planning/generationPlan");

const MAX_DIAGNOSTICS = 48;
const MAX_FILES = 80;
const MAX_TOTAL_BYTES = 3 * 1024 * 1024;

function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function diagnostic(code, path, reason) {
  return { code, path, reason };
}

function featureObligationUnavailableEvidence(reason) {
  return {
    version: 1,
    source: "generation-plan-v2-feature-obligations",
    complete: false,
    status: "inconclusive",
    features: [],
    ambiguities: [{
      code: "FEATURE_OBLIGATION_EVIDENCE_INCONCLUSIVE",
      reason,
    }],
  };
}

function candidateIntegrationDiagnostics(candidateValidation) {
  return (Array.isArray(candidateValidation?.blockingIssues) ? candidateValidation.blockingIssues : [])
    .filter((issue) => issue?.category === "integration" && typeof issue?.code === "string")
    .map((issue) => diagnostic(
      issue.code,
      typeof issue.path === "string" ? issue.path : "candidate.frontendBackendIntegrationEvidence",
      typeof issue.reason === "string" ? issue.reason : issue.message,
    ));
}

function boundedDiagnostics(items) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => isPlainObject(item) && typeof item.code === "string")
    .slice(0, MAX_DIAGNOSTICS)
    .map((item) => ({
      code: item.code.slice(0, 96),
      path: typeof item.path === "string" ? item.path.slice(0, 160) : "integration",
      reason: typeof item.reason === "string" ? item.reason.slice(0, 240) : "Stage integration validation failed.",
    }));
}

function canonicalPath(value) {
  return value.trim().replace(/\\/g, "/").toLowerCase();
}

function belongsToRoot(value, root) {
  return canonicalPath(value).startsWith(root.toLowerCase());
}

function collectFiles(value, { root = null, shared = false, code }) {
  const diagnostics = [];
  const files = [];
  const seen = new Set();
  let totalBytes = 0;
  if (!Array.isArray(value)) {
    return {
      valid: false,
      files,
      diagnostics: [diagnostic(code, "files", "Stage integration requires an explicit file array.")],
    };
  }
  if (value.length > MAX_FILES) {
    diagnostics.push(diagnostic(code, "files", "Stage integration file evidence exceeds the bounded file limit."));
  }
  for (const file of value) {
    if (!isPlainObject(file) || typeof file.path !== "string" || !file.path.trim()
      || typeof file.language !== "string" || !file.language.trim()
      || typeof file.content !== "string" || !file.content.trim()) {
      diagnostics.push(diagnostic(code, "files", "Stage integration contains a malformed file entry."));
      continue;
    }
    const path = file.path.trim();
    const checked = validateGeneratedPath(path);
    if (!checked.valid) {
      diagnostics.push(diagnostic(code, "files", "Stage integration contains an unsafe file path."));
      continue;
    }
    const normalizedPath = checked.normalizedPath || path;
    if (root && !belongsToRoot(normalizedPath, root)) {
      diagnostics.push(diagnostic(code, "files", "Stage file evidence is outside its owning scope."));
    }
    if (shared && (belongsToRoot(normalizedPath, "frontend/") || belongsToRoot(normalizedPath, "backend/"))) {
      diagnostics.push(diagnostic(code, "files", "Shared-file evidence contains a stage-owned path."));
    }
    const key = canonicalPath(normalizedPath);
    if (seen.has(key)) {
      diagnostics.push(diagnostic("STAGED_INTEGRATION_FILE_CONFLICT", "files", "Stage integration contains duplicate file paths."));
    }
    seen.add(key);
    totalBytes += Buffer.byteLength(file.content, "utf8");
    files.push(file);
  }
  if (totalBytes > MAX_TOTAL_BYTES) {
    diagnostics.push(diagnostic(code, "files", "Stage integration file evidence exceeds the bounded byte limit."));
  }
  return { valid: diagnostics.length === 0, files, diagnostics };
}

function collectSharedFiles(sharedFiles) {
  if (Array.isArray(sharedFiles)) return collectFiles(sharedFiles, { shared: true, code: "STAGED_INTEGRATION_SHARED_FILES_INVALID" });
  if (!isPlainObject(sharedFiles) || !Array.isArray(sharedFiles.files)) {
    return { valid: false, files: [], diagnostics: [diagnostic(
      "STAGED_INTEGRATION_SHARED_FILES_MISSING",
      "sharedFiles.files",
      "An explicit shared-file array is required for stage integration.",
    )] };
  }
  if (Object.prototype.hasOwnProperty.call(sharedFiles, "valid") && typeof sharedFiles.valid !== "boolean") {
    return { valid: false, files: [], diagnostics: [diagnostic(
      "STAGED_INTEGRATION_SHARED_FILES_INVALID",
      "sharedFiles.valid",
      "Shared-file validation metadata must be boolean when supplied.",
    )] };
  }
  if (sharedFiles.valid === false) {
    return { valid: false, files: [], diagnostics: [diagnostic(
      "STAGED_INTEGRATION_SHARED_FILES_INVALID",
      "sharedFiles",
      "Shared-file evidence is marked invalid.",
    )] };
  }
  return collectFiles(sharedFiles.files, { shared: true, code: "STAGED_INTEGRATION_SHARED_FILES_INVALID" });
}

function failedFrontendResult(error) {
  return createFrontendStageResult({
    status: error?.code === "GENERATION_CANCELLED" ? "cancelled" : "failed",
    diagnostics: [diagnostic(error?.code || "FRONTEND_STAGE_FAILED", "frontend-stage", "Frontend stage execution failed safely.")],
  });
}

function failedBackendResult(error) {
  return createBackendStageResult({
    status: error?.code === "GENERATION_CANCELLED" ? "cancelled" : "failed",
    diagnostics: [diagnostic(error?.code || "BACKEND_STAGE_FAILED", "backend-stage", "Backend stage execution failed safely.")],
  });
}

async function executeStage(executor, input, fallback) {
  try {
    const result = await executor(input || {});
    return result;
  } catch (error) {
    return fallback(error);
  }
}

function cancelledResult() {
  return {
    status: "cancelled",
    eligibleForCompletion: false,
    diagnostics: [diagnostic("GENERATION_CANCELLED", "staged-integration", "Stage integration was cancelled before execution.")],
  };
}

function evaluateFinalIntegrationSafely(finalIntegrationEvaluator, input) {
  try {
    return finalIntegrationEvaluator(input);
  } catch {
    return {
      version: 1,
      stage: "integration",
      status: "failed",
      eligibleForCompletion: false,
      diagnostics: [diagnostic("STAGED_INTEGRATION_EVALUATION_FAILED", "integration", "Final integration evaluation failed safely.")],
      advisories: [],
    };
  }
}

async function orchestrateStagedIntegration({
  frontendStageInput = {},
  backendStageInput = {},
  sharedFiles = null,
  candidateBase = {},
  candidateContext = frontendStageInput.context || backendStageInput.context || {},
  candidateValidationOptions = {},
  signal = null,
  frontendStageExecutor = generateFrontendStage,
  backendStageExecutor = generateBackendStage,
  candidateValidator = validateCandidate,
  integrationAppender = appendFrontendBackendIntegrationAdvisories,
  featureObligationAppender = appendFeatureObligationEvidence,
  finalIntegrationEvaluator = evaluateFinalIntegration,
} = {}) {
  if (signal?.aborted) {
    const cancellation = cancelledResult();
    return {
      version: 1,
      stage: "staged-integration-orchestration",
      status: "cancelled",
      eligibleForCompletion: false,
      frontendStageResult: cancellation,
      backendStageResult: cancellation,
      candidate: null,
      candidateValidation: null,
      finalIntegration: cancellation,
      diagnostics: cancellation.diagnostics,
      advisories: [],
    };
  }

  const frontendInput = signal ? { ...frontendStageInput, signal } : frontendStageInput;
  const resolvedBackendRequirement = generationPlanRequiresBackend(candidateContext?.generationPlan);
  const backendRequired = resolvedBackendRequirement === null ? true : resolvedBackendRequirement;
  const frontendStageResult = await executeStage(frontendStageExecutor, frontendInput, failedFrontendResult);
  if (signal?.aborted || frontendStageResult?.status === "cancelled") {
    const backendStageResult = createBackendStageResult({
      status: "cancelled",
      diagnostics: [diagnostic("GENERATION_CANCELLED", "backend-stage", "Backend stage was not started after frontend cancellation.")],
    });
    const finalIntegration = evaluateFinalIntegrationSafely(finalIntegrationEvaluator, {
      frontendStageResult,
      backendStageResult,
      candidateValidation: null,
      sharedFiles,
      candidateContext,
    });
    const diagnostics = boundedDiagnostics([
      ...(Array.isArray(finalIntegration.diagnostics) ? finalIntegration.diagnostics : []),
      ...[diagnostic("GENERATION_CANCELLED", "staged-integration", "Stage integration was cancelled after frontend execution.")],
      ...backendStageResult.diagnostics,
    ]);
    return {
      version: 1,
      stage: "staged-integration-orchestration",
      status: "cancelled",
      eligibleForCompletion: false,
      frontendStageResult,
      backendStageResult,
      candidate: null,
      candidateValidation: null,
      finalIntegration,
      diagnostics,
      advisories: boundedDiagnostics(finalIntegration.advisories),
    };
  }
  const backendInput = {
    ...backendStageInput,
    ...(signal ? { signal } : {}),
    frontendStageResult,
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
    : createBackendStageResult({
      status: "skipped",
      validation: {
        selection: { valid: true, status: "skipped", diagnostics: [] },
        stagedGeneration: { valid: true, diagnostics: [] },
      },
    });
  if (signal?.aborted) {
    const finalIntegration = evaluateFinalIntegrationSafely(finalIntegrationEvaluator, {
      frontendStageResult,
      backendStageResult,
      candidateValidation: null,
      sharedFiles,
      candidateContext,
    });
    const diagnostics = boundedDiagnostics([
      ...(Array.isArray(finalIntegration.diagnostics) ? finalIntegration.diagnostics : []),
      diagnostic("GENERATION_CANCELLED", "staged-integration", "Stage integration was cancelled after backend execution."),
      ...(Array.isArray(backendStageResult?.diagnostics) ? backendStageResult.diagnostics : []),
    ]);
    return {
      version: 1,
      stage: "staged-integration-orchestration",
      status: "cancelled",
      eligibleForCompletion: false,
      frontendStageResult,
      backendStageResult,
      candidate: null,
      candidateValidation: null,
      finalIntegration,
      diagnostics,
      advisories: boundedDiagnostics(finalIntegration.advisories),
    };
  }
  const frontendFiles = collectFiles(frontendStageResult?.files, {
    root: "frontend/",
    code: "STAGED_INTEGRATION_FRONTEND_FILES_INVALID",
  });
  const backendFiles = collectFiles(backendStageResult?.files, {
    root: "backend/",
    code: "STAGED_INTEGRATION_BACKEND_FILES_INVALID",
  });
  const shared = collectSharedFiles(sharedFiles);
  const allFiles = [...frontendFiles.files, ...backendFiles.files, ...shared.files];
  const allPaths = new Set();
  const assemblyDiagnostics = [...frontendFiles.diagnostics, ...backendFiles.diagnostics, ...shared.diagnostics];
  let totalBytes = 0;
  if (allFiles.length > MAX_FILES) {
    assemblyDiagnostics.push(diagnostic("STAGED_INTEGRATION_FILE_LIMIT_EXCEEDED", "files", "The complete stage assembly exceeds the bounded file limit."));
  }
  for (const file of allFiles) {
    const key = canonicalPath(file.path);
    if (allPaths.has(key)) {
      assemblyDiagnostics.push(diagnostic("STAGED_INTEGRATION_FILE_CONFLICT", "files", "Stage outputs contain colliding file paths."));
    }
    allPaths.add(key);
    totalBytes += Buffer.byteLength(file.content, "utf8");
  }
  if (totalBytes > MAX_TOTAL_BYTES) {
    assemblyDiagnostics.push(diagnostic("STAGED_INTEGRATION_BYTE_LIMIT_EXCEEDED", "files", "The complete stage assembly exceeds the bounded byte limit."));
  }
  const assemblyValid = assemblyDiagnostics.length === 0
    && frontendStageResult?.status === "success"
    && (backendStageResult?.status === "success" || (!backendRequired && backendStageResult?.status === "skipped"))
    && shared.valid;
  const candidate = assemblyValid && isPlainObject(candidateBase)
    ? { ...candidateBase, files: allFiles }
    : null;
  let candidateValidation = null;
  if (candidate) {
    try {
      candidateValidation = await candidateValidator(candidate, candidateContext, candidateValidationOptions);
    } catch {
      candidateValidation = { valid: false, blockingIssues: [diagnostic("STAGED_INTEGRATION_CANDIDATE_VALIDATION_FAILED", "candidate", "Complete candidate validation failed safely.")] };
    }
    if (candidateValidation?.value && candidateValidationOptions?.isFollowUp !== true) {
      try {
        integrationAppender(candidateValidation, {
          generationPlan: candidateContext?.generationPlan,
          enforceBlocking: generationPlanRequiresBackend(candidateContext?.generationPlan) === true,
          isFollowUp: false,
        });
      } catch {
        candidateValidation.valid = false;
        candidateValidation.blockingIssues = [
          ...(Array.isArray(candidateValidation.blockingIssues) ? candidateValidation.blockingIssues : []),
          diagnostic(
            "FRONTEND_BACKEND_INTEGRATION_UNAVAILABLE",
            "candidate.frontendBackendIntegrationEvidence",
            "Required frontend/backend integration evidence could not be evaluated safely.",
          ),
        ];
      }
      try {
        featureObligationAppender(candidateValidation, {
          generationPlan: candidateContext?.generationPlan,
          isFollowUp: false,
        });
      } catch {
        Object.defineProperty(candidateValidation, "featureObligationEvidence", {
          value: featureObligationUnavailableEvidence("Feature-obligation evidence could not be evaluated safely."),
          enumerable: false,
          configurable: true,
        });
        candidateValidation.advisoryIssues = [
          ...(Array.isArray(candidateValidation.advisoryIssues) ? candidateValidation.advisoryIssues : []),
          {
            ...diagnostic(
              "FEATURE_OBLIGATION_EVIDENCE_UNAVAILABLE",
              "candidate.featureObligationEvidence",
              "Feature-obligation evidence remains unverified because it could not be evaluated safely.",
            ),
            category: "feature-obligation",
            verificationStatus: "unverified",
          },
        ];
      }
    }
  }
  const stagesComplete = frontendStageResult?.status === "success"
    && (backendStageResult?.status === "success" || (!backendRequired && backendStageResult?.status === "skipped"));
  let finalIntegration;
  if (!stagesComplete) {
    finalIntegration = {
      version: 1,
      stage: "integration",
      status: "blocked",
      eligibleForCompletion: false,
      diagnostics: [diagnostic(
        "STAGED_INTEGRATION_DOWNSTREAM_BLOCKED",
        "integration",
        "Stage C was not started because the required generation stages did not complete successfully.",
      )],
      advisories: [],
    };
  } else {
    try {
      finalIntegration = finalIntegrationEvaluator({
        frontendStageResult,
        backendStageResult,
        candidateValidation,
        sharedFiles,
        candidateContext,
      });
    } catch {
      finalIntegration = {
        version: 1,
        stage: "integration",
        status: "failed",
        eligibleForCompletion: false,
        diagnostics: [diagnostic("STAGED_INTEGRATION_EVALUATION_FAILED", "integration", "Final integration evaluation failed safely.")],
        advisories: [],
      };
    }
  }
  const diagnostics = boundedDiagnostics([
    ...assemblyDiagnostics,
    ...candidateIntegrationDiagnostics(candidateValidation),
    ...(finalIntegration.diagnostics || []),
  ]);
  const advisories = boundedDiagnostics(finalIntegration.advisories);
  const status = frontendStageResult?.status === "cancelled" || backendStageResult?.status === "cancelled"
    ? "cancelled"
    : frontendStageResult?.status === "failed" || backendStageResult?.status === "failed"
      ? "failed"
      : !stagesComplete || assemblyDiagnostics.length > 0 || !shared.valid
        ? "blocked"
        : finalIntegration.status;
  return {
    version: 1,
    stage: "staged-integration-orchestration",
    status,
    backendRequired,
    eligibleForCompletion: status === "passed" && finalIntegration.eligibleForCompletion === true,
    frontendStageResult,
    backendStageResult,
    candidate,
    candidateValidation,
    finalIntegration,
    diagnostics,
    advisories,
  };
}

module.exports = {
  orchestrateStagedIntegration,
  collectFiles,
  collectSharedFiles,
};
