const {
  createSimpleGenerationInput,
} = require("../contracts/simpleGenerationInput");
const {
  buildCanonicalCandidate,
  validateSimpleGenerationInputShape,
} = require("../contracts/simpleCandidateAdapter");
const { createStageArtifact } = require("../contracts/stageArtifact");
const { buildPreviewInteractionManifest } = require("../contracts/previewInteractionManifest");
const {
  buildStagedFileResponseFormat,
  getStagedGenerationLimits,
  planStagedFileBatches,
  validateStagedFileResponse,
  validateStagedBatchSource,
  validateCandidate,
} = require("../../services/projectGenerationService");

const MAX_BATCH_DIAGNOSTICS = 32;
const DEFAULT_REQUEST_BYTES = 256 * 1024;
const DEFAULT_RESPONSE_BYTES = 3 * 1024 * 1024;
const SIMPLE_STAGE = "simple-executor-files";
const SIMPLE_SCHEMA = "simple-executor-files-v1";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cloneValue(value) {
  if (Array.isArray(value)) return value.map((item) => cloneValue(item));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, cloneValue(value[key])]));
}

function boundedCodes(values = [], fallback) {
  const codes = [...new Set((Array.isArray(values) ? values : [])
    .map((value) => typeof value === "string" ? value : value?.code)
    .filter((value) => typeof value === "string" && /^[A-Z0-9_]{1,80}$/.test(value)))]
    .slice(0, 12);
  return codes.length ? codes : [fallback];
}

function structuredFailure(stage, code, issueCodes = [], metadata = {}) {
  return {
    success: false,
    stage,
    error: {
      code,
      issueCodes: boundedCodes(issueCodes, code),
    },
    ...metadata,
  };
}

function backendBatch(batch) {
  return Array.isArray(batch) && batch.length > 0 && batch.every((file) => file.path.startsWith("backend/"));
}

function dependencyClosure(batch, filesByPath, completedByPath) {
  const selected = new Set();
  const visit = (path) => {
    const declaration = filesByPath.get(path);
    if (!declaration || selected.has(path)) return;
    selected.add(path);
    for (const dependency of Array.isArray(declaration.dependencies) ? declaration.dependencies : []) {
      if (completedByPath.has(dependency)) visit(dependency);
    }
  };
  batch.forEach((file) => visit(file.path));
  return [...selected]
    .filter((path) => completedByPath.has(path) && !batch.some((file) => file.path === path))
    .map((path) => completedByPath.get(path));
}

function buildSimpleBatchRequest(simpleInput, batch, completedDependencies = [], {
  model = "simple-staged-test",
  temperature = 0,
  maxCompletionTokens = 16000,
  maxRequestBytes = DEFAULT_REQUEST_BYTES,
} = {}) {
  const backendScope = backendBatch(batch);
  const responseFormat = buildStagedFileResponseFormat(batch, { backendScope });
  const requestContext = {
    adapterVersion: simpleInput.adapterVersion,
    contract: cloneValue(simpleInput.contract),
    requirements: cloneValue(simpleInput.requirements),
    generationPlan: cloneValue(simpleInput.generationPlan),
    stageA: {
      project: cloneValue(simpleInput.stageA.project),
      packageConfiguration: cloneValue(simpleInput.stageA.packageConfiguration),
      sharedContracts: simpleInput.stageA.sharedContracts,
      declaredPaths: [...simpleInput.stageA.declaredPaths],
      generationOrder: [...simpleInput.stageA.generationOrder],
      pageOwnership: cloneValue(simpleInput.stageA.pageOwnership),
      designProfiles: cloneValue(simpleInput.stageA.designProfiles),
      visualSpecification: cloneValue(simpleInput.stageA.visualSpecification),
    },
    requestedFiles: batch.map((file) => ({
      path: file.path,
      language: file.language,
      purpose: file.purpose,
      dependencies: [...file.dependencies],
      assetIds: [...file.assetIds],
    })),
    completedDependencyFiles: completedDependencies.map((file) => ({
      path: file.path,
      language: file.language,
      content: file.content,
    })),
  };
  const request = {
    model,
    temperature,
    max_completion_tokens: maxCompletionTokens,
    response_format: responseFormat,
    messages: [
      {
        role: "system",
        content: "Return exactly one strict JSON object matching the supplied file response schema. Emit only the requested files, with complete source and no markdown or prose.",
      },
      {
        role: "user",
        content: `Simple staged file batch context:\n${JSON.stringify(requestContext)}`,
      },
    ],
  };
  const bytes = Buffer.byteLength(JSON.stringify(request), "utf8");
  if (bytes > maxRequestBytes) {
    const error = new Error("Simple staged request exceeded its bounded size.");
    error.code = "REQUEST_SIZE_EXCEEDED";
    throw error;
  }
  return { request, requestContext, backendScope, serializedBytes: bytes };
}

function parseProviderResponse(raw, maxResponseBytes = DEFAULT_RESPONSE_BYTES) {
  let value = raw;
  if (typeof raw === "string") {
    if (Buffer.byteLength(raw, "utf8") > maxResponseBytes) return { valid: false, code: "PROVIDER_RESPONSE_TOO_LARGE" };
    try { value = JSON.parse(raw); } catch { return { valid: false, code: "INVALID_PROVIDER_RESPONSE_JSON" }; }
  } else if (isPlainObject(raw) && Array.isArray(raw.choices)) {
    const content = raw.choices[0]?.message?.content;
    if (typeof content !== "string") return { valid: false, code: "INVALID_PROVIDER_RESPONSE_ENVELOPE" };
    if (Buffer.byteLength(content, "utf8") > maxResponseBytes) return { valid: false, code: "PROVIDER_RESPONSE_TOO_LARGE" };
    try { value = JSON.parse(content); } catch { return { valid: false, code: "INVALID_PROVIDER_RESPONSE_JSON" }; }
  } else if (isPlainObject(raw) && typeof raw.content === "string") {
    if (Buffer.byteLength(raw.content, "utf8") > maxResponseBytes) return { valid: false, code: "PROVIDER_RESPONSE_TOO_LARGE" };
    try { value = JSON.parse(raw.content); } catch { return { valid: false, code: "INVALID_PROVIDER_RESPONSE_JSON" }; }
  }
  let serializedBytes;
  try { serializedBytes = Buffer.byteLength(JSON.stringify(value), "utf8"); } catch { return { valid: false, code: "INVALID_PROVIDER_RESPONSE" }; }
  if (serializedBytes > maxResponseBytes) return { valid: false, code: "PROVIDER_RESPONSE_TOO_LARGE" };
  return { valid: true, value, serializedBytes };
}

async function withTimeout(promise, timeoutMs) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error("provider timeout");
          error.code = "PROVIDER_TIMEOUT";
          reject(error);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function resultValidationSummary(validation) {
  const issues = validation?.blockingIssues || validation?.errors || [];
  return {
    valid: validation?.valid === true,
    issueCodes: boundedCodes(issues, "FINAL_CANDIDATE_VALIDATION_FAILED"),
  };
}

function createSimpleStageArtifact({ simpleInput, candidate, generationId, projectId, batchDiagnostics = [] } = {}) {
  return createStageArtifact({
    stage: SIMPLE_STAGE,
    generationId,
    projectId,
    input: simpleInput,
    output: candidate?.files,
    outputHashStrategy: "generated-files-v1",
    schemaFingerprint: SIMPLE_SCHEMA,
    payload: {
      declaredFileCount: simpleInput?.stageA?.declaredPaths?.length || 0,
      generatedFileCount: Array.isArray(candidate?.files) ? candidate.files.length : 0,
      batchCount: batchDiagnostics.length,
    },
    diagnostics: batchDiagnostics.map((item) => ({
      code: "SIMPLE_BATCH_VALIDATED",
      path: item.requestedPaths?.[0] || "simple-staged",
      reason: `batch-${item.batchIndex + 1}`,
    })),
    completionCriteria: {
      generationPlanValidated: true,
      manifestValidated: true,
      responseEnvelopeValidated: true,
      sourcePreflightValidated: true,
      completeDeclaredSelection: true,
      templateAssemblyValidated: true,
      finalCandidateValidated: true,
    },
  });
}

/**
 * Executes the simple staged file loop with explicit provider and final
 * validation seams. This module is intentionally not connected to production
 * routing; it is a deterministic fake-provider executor core for Step 4.
 */
async function runSimpleStagedExecutor({
  simpleInput = null,
  generationPlan = null,
  stageAManifest = null,
  context = {},
  limits = null,
  batchSize = null,
  maxBatches = null,
  maxRequestBytes = DEFAULT_REQUEST_BYTES,
  maxResponseBytes = DEFAULT_RESPONSE_BYTES,
  providerTimeoutMs = 0,
  deadlineAt = null,
  admission = null,
  requestProvider,
  buildRequest = buildSimpleBatchRequest,
  finalValidate = validateCandidate,
  validationContext = context,
  validationOptions = { initialWholeProject: true, isFollowUp: false },
  artifactIdentity = null,
  interactionManifestIdentity = null,
} = {}) {
  const inputResult = simpleInput
    ? (() => {
      const shape = validateSimpleGenerationInputShape(simpleInput);
      return shape.valid ? { valid: true, value: simpleInput } : shape;
    })()
    : createSimpleGenerationInput({ generationPlan, stageAManifest, context, limits });
  if (!inputResult.valid) return structuredFailure("input-adapter", inputResult.error.code, inputResult.error.issueCodes);
  if (typeof requestProvider !== "function") return structuredFailure("executor-input", "PROVIDER_SEAM_REQUIRED");

  const effectiveLimits = limits || getStagedGenerationLimits(context);
  const effectiveBatchSize = Number.isInteger(batchSize) && batchSize > 0 ? batchSize : effectiveLimits.batchSize;
  const effectiveMaxBatches = Number.isInteger(maxBatches) && maxBatches > 0 ? maxBatches : effectiveLimits.maxCalls;
  const input = inputResult.value;
  const filesByPath = new Map(input.stageA.files.map((file) => [file.path, file]));
  const orderedFiles = input.stageA.generationOrder.map((path) => filesByPath.get(path));
  const batches = planStagedFileBatches(orderedFiles, effectiveBatchSize);
  if (!batches.length) return structuredFailure("batch-planning", "NO_FILE_BATCHES");
  if (batches.length > effectiveMaxBatches) return structuredFailure("batch-planning", "BATCH_COUNT_EXCEEDED");

  if (Number.isFinite(deadlineAt) && deadlineAt <= Date.now()) return structuredFailure("admission", "DEADLINE_EXCEEDED");
  if (typeof admission === "function") {
    let decision;
    try { decision = await admission({ input, batches: batches.length, limits: effectiveLimits }); } catch { return structuredFailure("admission", "ADMISSION_FAILED"); }
    if (decision === false || decision?.permitted === false) return structuredFailure("admission", "ADMISSION_REFUSED");
  }

  const generated = [];
  const generatedByPath = new Map();
  const batchDiagnostics = [];
  let totalResponseBytes = 0;
  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    const batch = batches[batchIndex];
    if (Number.isFinite(deadlineAt) && deadlineAt <= Date.now()) {
      return structuredFailure("admission", "DEADLINE_EXCEEDED", [], { completedBatches: batchIndex, batchDiagnostics });
    }
    const completedDependencies = dependencyClosure(batch, filesByPath, generatedByPath);
    let built;
    try {
      built = buildRequest(input, batch, completedDependencies, { maxRequestBytes });
    } catch (error) {
      return structuredFailure("request-construction", error?.code === "REQUEST_SIZE_EXCEEDED" ? error.code : "REQUEST_CONSTRUCTION_FAILED", [], { completedBatches: batchIndex, batchDiagnostics });
    }
    const startedAt = Date.now();
    let rawResponse;
    try {
      rawResponse = await withTimeout(
        requestProvider(built.request, { batchIndex, requestedFiles: batch, completedDependencyFiles: completedDependencies }),
        providerTimeoutMs,
      );
    } catch (error) {
      return structuredFailure("provider", error?.code === "PROVIDER_TIMEOUT" ? error.code : "PROVIDER_FAILURE", [], { completedBatches: batchIndex, batchDiagnostics });
    }
    const parsed = parseProviderResponse(rawResponse, maxResponseBytes);
    if (!parsed.valid) return structuredFailure("response-parsing", parsed.code, [], { completedBatches: batchIndex, batchDiagnostics });
    totalResponseBytes += parsed.serializedBytes;
    if (totalResponseBytes > effectiveLimits.maxTotalBytes) return structuredFailure("response-validation", "TOTAL_SIZE_EXCEEDED", [], { completedBatches: batchIndex, batchDiagnostics });
    const responseValidation = validateStagedFileResponse(
      parsed.value,
      batch,
      effectiveLimits,
      input.stageA.packageConfiguration,
      { allowImplementationContract: built.backendScope },
    );
    if (!responseValidation.valid) {
      return structuredFailure("response-validation", "INVALID_FILE_BATCH", responseValidation.issues, { completedBatches: batchIndex, batchDiagnostics });
    }
    const sourcePreflight = validateStagedBatchSource(responseValidation.files, { stageScope: built.backendScope ? "backend" : "frontend" });
    if (!sourcePreflight.valid) {
      return structuredFailure("source-preflight", "SOURCE_PREFLIGHT_FAILED", sourcePreflight.issues, { completedBatches: batchIndex, batchDiagnostics });
    }
    for (const file of responseValidation.files) {
      generated.push({ path: file.path, language: file.language, content: file.content });
      generatedByPath.set(file.path, file);
    }
    batchDiagnostics.push({
      batchIndex,
      requestedFileCount: batch.length,
      requestedPaths: batch.map((file) => file.path).slice(0, 32),
      requestBytes: built.serializedBytes,
      responseBytes: parsed.serializedBytes,
      providerDurationMs: Math.max(0, Date.now() - startedAt),
      completedDependencyCount: completedDependencies.length,
    });
    if (batchDiagnostics.length > MAX_BATCH_DIAGNOSTICS) return structuredFailure("diagnostics", "DIAGNOSTIC_LIMIT_EXCEEDED");
  }

  const candidateResult = buildCanonicalCandidate(input, generated);
  if (!candidateResult.valid) return structuredFailure("candidate-assembly", "CANDIDATE_ASSEMBLY_FAILED", candidateResult.error.issueCodes, { completedBatches: batches.length, batchDiagnostics });
  let validation;
  try {
    validation = await finalValidate(candidateResult.value, validationContext, validationOptions);
  } catch {
    return structuredFailure("final-validation", "FINAL_CANDIDATE_VALIDATION_FAILED", [], { completedBatches: batches.length, batchDiagnostics });
  }
  if (!validation?.valid) {
    return structuredFailure("final-validation", "FINAL_CANDIDATE_VALIDATION_FAILED", resultValidationSummary(validation).issueCodes, { completedBatches: batches.length, batchDiagnostics });
  }
  let stageArtifact = null;
  let previewInteractionManifest = null;
  if (artifactIdentity !== null) {
    try {
      stageArtifact = createSimpleStageArtifact({
        simpleInput: input,
        candidate: candidateResult.value,
        generationId: artifactIdentity.generationId,
        projectId: artifactIdentity.projectId,
        batchDiagnostics,
      });
    } catch {
      return structuredFailure("artifact", "SIMPLE_STAGE_ARTIFACT_FAILED", [], { completedBatches: batches.length, batchDiagnostics });
    }
  }
  if (stageArtifact && interactionManifestIdentity !== null) {
    const manifestResult = buildPreviewInteractionManifest({
      plan: input.generationPlan,
      candidate: candidateResult.value,
      projectId: interactionManifestIdentity.projectId,
      generationId: interactionManifestIdentity.generationId,
      userId: interactionManifestIdentity.userId,
      generatedFilesHash: stageArtifact.outputHash,
    });
    if (manifestResult.valid) previewInteractionManifest = manifestResult.value;
  }
  return {
    success: true,
    stage: "final-validation",
    candidate: candidateResult.value,
    validation: resultValidationSummary(validation),
    completedBatches: batches.length,
    providerCallCount: batches.length,
    batchDiagnostics: batchDiagnostics.slice(0, MAX_BATCH_DIAGNOSTICS),
    ...(stageArtifact ? { stageArtifact } : {}),
    ...(previewInteractionManifest ? { previewInteractionManifest } : {}),
  };
}

module.exports = {
  DEFAULT_REQUEST_BYTES,
  DEFAULT_RESPONSE_BYTES,
  buildSimpleBatchRequest,
  createSimpleStageArtifact,
  parseProviderResponse,
  planStagedFileBatches,
  runSimpleStagedExecutor,
};
