const { normalizeIntegrationContract } = require("../contracts/integrationContract");
const {
  aggregateBackendImplementationContracts,
  verifyBackendImplementationContract,
} = require("../contracts/backendImplementationContract");
const { compareIntegrationContracts } = require("../contracts/integrationContractComparison");
const {
  buildBackendStageSelection,
  MAX_DIAGNOSTICS,
} = require("./backendStage");
const { validateGeneratedPath } = require("../validators/pathValidator");
const { validatePackageJson } = require("../validators/packageJsonValidator");
const { validateBackendSourceSyntax } = require("../validators/backendSourceSyntaxValidator");
const { generationPlanRequiresBackend } = require("../planning/generationPlan");

const BACKEND_STAGE_VERSION = 1;
const BACKEND_STAGE = "backend";
const CONTRACT_ROLE = "backend-implementation";
const MAX_DIAGNOSTIC_REASON_LENGTH = 240;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safePath(value) {
  return typeof value === "string" ? value.trim().slice(0, 180) : "backend-stage";
}

function addDiagnostic(diagnostics, code, path, reason) {
  if (diagnostics.length >= MAX_DIAGNOSTICS) return;
  diagnostics.push({
    code,
    path: safePath(path),
    reason: typeof reason === "string" ? reason.slice(0, MAX_DIAGNOSTIC_REASON_LENGTH) : "Backend stage validation failed.",
  });
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!isPlainObject(value)) return value;
  return Object.keys(value).sort().reduce((result, key) => {
    result[key] = stableValue(value[key]);
    return result;
  }, {});
}

function sameManifestFile(left, right) {
  return JSON.stringify(stableValue({
    path: left?.path,
    language: left?.language,
    purpose: left?.purpose,
    dependencies: left?.dependencies,
    assetIds: left?.assetIds,
  })) === JSON.stringify(stableValue({
    path: right?.path,
    language: right?.language,
    purpose: right?.purpose,
    dependencies: right?.dependencies,
    assetIds: right?.assetIds,
  }));
}

function validateSelectionBelongsToManifest(manifest, selection) {
  const diagnostics = [];
  if (!isPlainObject(manifest) || !Array.isArray(manifest.files)) {
    addDiagnostic(diagnostics, "BACKEND_MANIFEST_INVALID", "manifest", "Backend execution requires a normalized manifest with files.");
    return { valid: false, diagnostics };
  }
  if (!isPlainObject(selection) || selection.valid !== true || selection.status !== "ready" || !Array.isArray(selection.files)) {
    addDiagnostic(diagnostics, "BACKEND_SELECTION_INVALID", "selection", "Backend execution requires a valid approved backend selection.");
    return { valid: false, diagnostics };
  }

  const manifestByKey = new Map();
  for (const file of manifest.files) {
    if (!isPlainObject(file) || typeof file.path !== "string") {
      addDiagnostic(diagnostics, "BACKEND_MANIFEST_INVALID", "manifest.files", "Manifest file entries must contain safe paths.");
      continue;
    }
    const pathCheck = validateGeneratedPath(file.path);
    if (!pathCheck.valid || pathCheck.normalizedPath !== file.path) {
      addDiagnostic(diagnostics, "BACKEND_MANIFEST_PATH_INVALID", file.path, "Manifest paths must be normalized project-relative paths.");
      continue;
    }
    const key = file.path.toLowerCase();
    if (manifestByKey.has(key)) addDiagnostic(diagnostics, "BACKEND_MANIFEST_PATH_AMBIGUOUS", file.path, "Manifest paths must be unique without case conflicts.");
    else manifestByKey.set(key, file);
  }

  const selectedKeys = new Set();
  for (const file of selection.files) {
    const path = typeof file?.path === "string" ? file.path : "";
    const key = path.toLowerCase();
    if (!path.startsWith("backend/")) addDiagnostic(diagnostics, "BACKEND_SELECTION_SCOPE_INVALID", path, "Backend execution accepts backend-scoped files only.");
    if (selectedKeys.has(key)) addDiagnostic(diagnostics, "BACKEND_SELECTION_DUPLICATE", path, "Backend selection paths must be unique.");
    selectedKeys.add(key);
    const manifestFile = manifestByKey.get(key);
    if (!manifestFile || manifestFile.path !== path || !sameManifestFile(file, manifestFile)) {
      addDiagnostic(diagnostics, "BACKEND_SELECTION_MANIFEST_MISMATCH", path, "The backend selection must belong exactly to the supplied manifest.");
    }
  }

  const manifestBackendKeys = [...manifestByKey.values()]
    .filter((file) => file.path.startsWith("backend/"))
    .map((file) => file.path.toLowerCase());
  if (manifestBackendKeys.length !== selectedKeys.size || manifestBackendKeys.some((key) => !selectedKeys.has(key))) {
    addDiagnostic(diagnostics, "BACKEND_SELECTION_INCOMPLETE", "selection.files", "The approved backend selection must include every backend-owned manifest file.");
  }

  const required = selection.requiredEntrypoints;
  if (!isPlainObject(required)) {
    addDiagnostic(diagnostics, "BACKEND_ENTRYPOINTS_INVALID", "selection.requiredEntrypoints", "Approved backend entrypoint metadata is missing.");
  } else {
    const requiredPaths = [required.package, ...(required.server || []), ...(required.app || [])].filter(Boolean);
    for (const path of requiredPaths) {
      if (!selectedKeys.has(String(path).toLowerCase())) addDiagnostic(diagnostics, "BACKEND_ENTRYPOINT_MISSING", path, "Every required backend entrypoint must be selected.");
    }
  }

  return { valid: diagnostics.length === 0, diagnostics };
}

function isUnresolvedOnlyContract(contract) {
  return isPlainObject(contract)
    && Array.isArray(contract.endpoints) && contract.endpoints.length === 0
    && Array.isArray(contract.models) && contract.models.length === 0
    && isPlainObject(contract.environment)
    && Array.isArray(contract.environment.frontend) && contract.environment.frontend.length === 0
    && Array.isArray(contract.environment.server) && contract.environment.server.length === 0
    && Array.isArray(contract.capabilities)
    && contract.capabilities.every((capability) => capability?.status === "unresolved");
}

function normalizeContextExpectations(context) {
  if (!context?.integrationContract) {
    return { status: "unavailable", contract: null, diagnostics: [] };
  }
  const normalized = normalizeIntegrationContract(context.integrationContract);
  if (!normalized.contract) {
    return {
      status: "invalid",
      contract: null,
      diagnostics: normalized.diagnostics.slice(0, MAX_DIAGNOSTICS),
    };
  }
  if (!isUnresolvedOnlyContract(normalized.contract)) {
    return {
      status: "unavailable",
      contract: null,
      diagnostics: [{
        code: "FRONTEND_EXPECTATIONS_UNRESOLVED_ONLY",
        path: "context.integrationContract",
        reason: "Only unresolved frontend capability context may be used without a successful frontend stage.",
      }],
    };
  }
  return { status: "unresolved", contract: normalized.contract, diagnostics: [] };
}

function resolveFrontendExpectations({ context = {}, frontendStageResult = null } = {}) {
  if (frontendStageResult && frontendStageResult.status !== "success"
    && frontendStageResult.integrationContract !== null
    && frontendStageResult.integrationContract !== undefined) {
    const normalizedFailedContract = normalizeIntegrationContract(frontendStageResult.integrationContract);
    if (!normalizedFailedContract.contract) {
      return {
        status: "invalid",
        contract: null,
        diagnostics: normalizedFailedContract.diagnostics.slice(0, MAX_DIAGNOSTICS),
      };
    }
  }
  if (frontendStageResult?.status === "success") {
    const contract = frontendStageResult.integrationContract;
    const metadata = frontendStageResult.validation?.integrationContract;
    if (contract === null || contract === undefined) {
      if (metadata && (metadata.valid === false || metadata.explicit === true)) {
        return {
          status: "invalid",
          contract: null,
          diagnostics: [{ code: "FRONTEND_EXPECTATIONS_METADATA_INVALID", path: "frontendStageResult.validation.integrationContract", reason: "Frontend contract metadata is inconsistent with the stage result." }],
        };
      }
      return normalizeContextExpectations(context);
    }
    const normalized = normalizeIntegrationContract(contract);
    if (!normalized.contract || metadata?.valid !== true || typeof metadata?.explicit !== "boolean") {
      return {
        status: "invalid",
        contract: null,
        diagnostics: normalized.diagnostics.length
          ? normalized.diagnostics.slice(0, MAX_DIAGNOSTICS)
          : [{ code: "FRONTEND_EXPECTATIONS_METADATA_INVALID", path: "frontendStageResult", reason: "A successful frontend stage must provide valid explicit contract metadata." }],
      };
    }
    if (metadata.explicit === false) {
      if (!isUnresolvedOnlyContract(normalized.contract)) {
        return {
          status: "invalid",
          contract: null,
          diagnostics: [{ code: "FRONTEND_EXPECTATIONS_METADATA_INVALID", path: "frontendStageResult.validation.integrationContract", reason: "Implicit frontend expectations must contain unresolved capabilities only." }],
        };
      }
      return { status: "unresolved", contract: normalized.contract, diagnostics: [] };
    }
    return { status: "available", contract: normalized.contract, diagnostics: [] };
  }
  const fallback = normalizeContextExpectations(context);
  if (frontendStageResult && ["failed", "cancelled"].includes(frontendStageResult.status)) {
    return {
      ...fallback,
      diagnostics: [
        {
          code: "FRONTEND_EXPECTATIONS_UNAVAILABLE",
          path: "frontendStageResult",
          reason: "Frontend expectations could not be confirmed because the frontend stage did not complete successfully.",
        },
        ...(fallback.diagnostics || []),
      ].slice(0, MAX_DIAGNOSTICS),
    };
  }
  return fallback;
}

function validateBackendOutput(files, selection) {
  const diagnostics = [];
  if (!Array.isArray(files) || files.length === 0) {
    addDiagnostic(diagnostics, "BACKEND_OUTPUT_EMPTY", "files", "Backend execution returned no files.");
    return { valid: false, diagnostics, files: [] };
  }
  const expected = selection.files;
  const expectedByKey = new Map(expected.map((file) => [file.path.toLowerCase(), file]));
  const seen = new Set();
  const normalized = [];
  for (const file of files) {
    const path = typeof file?.path === "string" ? file.path.trim() : "";
    const key = path.toLowerCase();
    const expectedFile = expectedByKey.get(key);
    if (!path || !expectedFile || expectedFile.path !== path) {
      addDiagnostic(diagnostics, "BACKEND_OUTPUT_UNEXPECTED_FILE", path || "files", "Generated output contains a path that was not selected for the backend stage.");
      continue;
    }
    if (seen.has(key)) {
      addDiagnostic(diagnostics, "BACKEND_OUTPUT_DUPLICATE_FILE", path, "Generated output contains a duplicate backend path.");
      continue;
    }
    seen.add(key);
    if (typeof file.content !== "string" || !file.content.trim()) {
      addDiagnostic(diagnostics, "BACKEND_OUTPUT_CONTENT_INVALID", path, "Every generated backend file must contain non-empty content.");
      continue;
    }
    if (file.language !== expectedFile.language) {
      addDiagnostic(diagnostics, "BACKEND_OUTPUT_LANGUAGE_INVALID", path, "Generated backend language metadata must match the selected manifest file.");
      continue;
    }
    normalized.push({ ...file, path });
  }
  for (const expectedFile of expected) {
    if (!seen.has(expectedFile.path.toLowerCase())) addDiagnostic(diagnostics, "BACKEND_OUTPUT_MISSING_FILE", expectedFile.path, "A selected backend file was not returned.");
  }
  return { valid: diagnostics.length === 0, diagnostics, files: normalized };
}

function createBackendStageResult({
  status,
  skipped = false,
  selection = null,
  files = [],
  frontendExpectations = { status: "unavailable", contract: null, diagnostics: [] },
  implementationContract = null,
  implementationContractValidation = { valid: true, status: "unavailable", diagnostics: [], unresolvedClaims: [] },
  validation = {},
  diagnostics = [],
  stageArtifact = null,
} = {}) {
  const bounded = diagnostics.slice(0, MAX_DIAGNOSTICS);
  return {
    version: BACKEND_STAGE_VERSION,
    stage: BACKEND_STAGE,
    status,
    skipped,
    contractRole: CONTRACT_ROLE,
    files,
    ...(stageArtifact ? { stageArtifact } : {}),
    selectedPaths: selection?.selectedPaths ? [...selection.selectedPaths] : [],
    requiredEntrypoints: selection?.requiredEntrypoints || { package: null, server: [], app: [] },
    validation: {
      selection: validation.selection || { valid: Boolean(selection?.valid), diagnostics: selection?.diagnostics || [] },
      stagedGeneration: validation.stagedGeneration || { valid: false, diagnostics: [] },
      syntax: validation.syntax || { valid: false, diagnostics: [] },
      package: validation.package || { valid: false, diagnostics: [] },
      implementationContract: validation.implementationContract || implementationContractValidation,
      frontendExpectations: validation.frontendExpectations || {
        valid: frontendExpectations.status !== "invalid",
        status: frontendExpectations.status,
        diagnostics: frontendExpectations.diagnostics || [],
      },
    },
    diagnostics: bounded,
    unresolvedFrontendDependencies: frontendExpectations.status === "unresolved"
      ? (frontendExpectations.contract?.unresolved || []).map((item) => ({ ...item }))
      : [],
    implementationContract,
    counts: {
      selectedFiles: selection?.files?.length || 0,
      generatedFiles: files.length,
      frontendExpectationEndpoints: frontendExpectations.contract?.endpoints?.length || 0,
    },
  };
}

function createSkippedBackendStageResult() {
  return createBackendStageResult({
    status: "skipped",
    skipped: true,
    validation: {
      selection: { valid: true, skipped: true, diagnostics: [] },
      stagedGeneration: { valid: true, skipped: true, diagnostics: [] },
      syntax: { valid: true, skipped: true, diagnostics: [] },
      package: { valid: true, skipped: true, diagnostics: [] },
      implementationContract: { valid: true, status: "not-required", diagnostics: [], unresolvedClaims: [] },
      frontendExpectations: { valid: true, status: "not-required", diagnostics: [] },
    },
    diagnostics: [{ code: "BACKEND_STAGE_SKIPPED", path: "backend-stage", reason: "The validated generation plan does not require backend capability." }],
  });
}

function resolveImplementationContract(candidate, files, selection, frontendExpectations) {
  const aggregated = aggregateBackendImplementationContracts(candidate?.backendImplementationContractDeclarations);
  if (!aggregated.valid) {
    return {
      valid: false,
      status: "invalid",
      contract: null,
      diagnostics: aggregated.diagnostics,
      unresolvedClaims: [],
      comparison: null,
    };
  }
  if (!aggregated.contract) {
    return {
      valid: true,
      status: "unavailable",
      contract: null,
      diagnostics: [],
      unresolvedClaims: [],
      comparison: null,
    };
  }
  const verified = verifyBackendImplementationContract({
    contract: aggregated.contract,
    files,
    selectedPaths: selection.selectedPaths,
  });
  if (!verified.valid) {
    return {
      valid: false,
      status: "invalid",
      contract: null,
      diagnostics: verified.diagnostics,
      unresolvedClaims: verified.unresolvedClaims,
      comparison: null,
    };
  }
  let comparison = null;
  if (frontendExpectations.status === "available" && frontendExpectations.contract && verified.contract) {
    const compared = compareIntegrationContracts(frontendExpectations.contract, verified.contract);
    comparison = {
      valid: compared.valid,
      status: compared.valid ? "compatible" : "incompatible",
      diagnostics: compared.diagnostics,
      advisories: compared.advisories,
      matches: compared.matches,
    };
  } else if (frontendExpectations.status === "unresolved") {
    comparison = {
      valid: null,
      status: "unresolved",
      diagnostics: [],
      advisories: [{
        code: "INTEGRATION_FRONTEND_EXPECTATIONS_UNRESOLVED",
        path: "frontendExpectations",
        reason: "Frontend expectations were not authoritative enough for compatibility comparison.",
      }],
      matches: [],
    };
  }
  return {
    valid: comparison?.valid === false ? false : true,
    status: comparison?.valid === false ? "incompatible" : verified.status,
    contract: verified.contract,
    diagnostics: comparison?.diagnostics || [],
    unresolvedClaims: verified.unresolvedClaims,
    comparison,
  };
}

function isCancelledError(error, signal) {
  return Boolean(signal?.aborted) || error?.code === "GENERATION_CANCELLED" || error?.code === "REQUEST_CANCELLED";
}

function isBackendStagePreconditionError(error) {
  return ["BACKEND_STAGE_MANIFEST_INVALID", "BACKEND_STAGE_SCOPE_INVALID"].includes(error?.code);
}

async function generateBackendStage({
  context = {},
  manifest,
  selection,
  frontendStageResult = null,
  providerPayload,
  fileProviderPayload = providerPayload,
  apiKey,
  generationId,
  deadlineAt,
  signal = null,
  callBudget = null,
  limits,
  downstreamReserve = null,
  sharedRequestBudget = null,
  onAssetHandoff = null,
} = {}) {
  const generationService = require("../../services/projectGenerationService");
  if (generationPlanRequiresBackend(context?.generationPlan) === false) {
    return createBackendStageResult({
      status: "skipped",
      selection,
      validation: {
        selection: { valid: true, status: "skipped", diagnostics: [] },
        stagedGeneration: { valid: true, diagnostics: [] },
      },
    });
  }
  const selectionCheck = validateSelectionBelongsToManifest(manifest, selection);
  const frontendExpectations = resolveFrontendExpectations({ context, frontendStageResult });
  if (signal?.aborted) {
    return createBackendStageResult({
      status: "cancelled",
      selection,
      frontendExpectations,
      validation: {
        selection: selectionCheck,
        frontendExpectations: { valid: frontendExpectations.status !== "invalid", status: frontendExpectations.status, diagnostics: frontendExpectations.diagnostics },
      },
      diagnostics: [{ code: "GENERATION_CANCELLED", path: "backend-stage", reason: "Backend stage execution was cancelled before provider execution." }],
    });
  }
  if (!selectionCheck.valid || frontendExpectations.status === "invalid") {
    const diagnostics = [
      ...selectionCheck.diagnostics,
      ...(frontendExpectations.status === "invalid"
        ? [{ code: "FRONTEND_EXPECTATIONS_INVALID", path: "frontendExpectations", reason: "Frontend expectations were not valid for backend execution." }]
        : []),
    ];
    return createBackendStageResult({
      status: "blocked",
      selection,
      frontendExpectations,
      validation: {
        selection: selectionCheck,
        frontendExpectations: { valid: false, status: frontendExpectations.status, diagnostics: frontendExpectations.diagnostics },
      },
      diagnostics,
    });
  }
  if (!providerPayload || !Array.isArray(providerPayload.messages)) {
    return createBackendStageResult({
      status: "blocked",
      selection,
      frontendExpectations,
      validation: { selection: selectionCheck },
      diagnostics: [{ code: "BACKEND_PROVIDER_PAYLOAD_MISSING", path: "providerPayload", reason: "Backend execution requires the existing provider payload context." }],
    });
  }

  const backendContext = {
    ...context,
    stageScope: "backend",
    backendFrontendExpectations: frontendExpectations.status === "available"
      ? { status: "available", contract: frontendExpectations.contract }
      : frontendExpectations.status === "unresolved"
        ? { status: "unresolved", contract: frontendExpectations.contract }
        : { status: "unavailable", contract: null },
  };
  try {
    const candidate = await generationService.generateProjectStaged({
      context: backendContext,
      providerPayload,
      fileProviderPayload,
      apiKey,
      generationId,
      deadlineAt,
      signal: signal || new AbortController().signal,
      callBudget: callBudget || generationService.createProviderCallBudget(generationId, limits?.maxCalls || generationService.getStagedGenerationLimits().maxCalls),
      limits: limits || generationService.getStagedGenerationLimits(),
      downstreamReserve: downstreamReserve || generationService.createDownstreamReservePolicy(context),
      sharedRequestBudget,
      reservationScope: "backend-stage",
      stageScope: "backend",
      backendFrontendExpectations: backendContext.backendFrontendExpectations,
      followUpScope: {
        manifest,
        requestedFiles: selection.files,
        requiresStageAManifest: false,
      },
      onAssetHandoff,
    });
    const output = validateBackendOutput(candidate?.files, selection);
    const syntaxDiagnostics = output.valid ? validateBackendSourceSyntax(output.files) : [];
    const packageFile = output.files.find((file) => file.path === "backend/package.json");
    const packageDiagnostics = output.valid && packageFile
      ? validatePackageJson(packageFile.content, packageFile.path)
      : output.valid
        ? [{ code: "BACKEND_PACKAGE_MISSING", path: "backend/package.json", reason: "The backend package file is required." }]
        : [];
    const syntax = { valid: syntaxDiagnostics.length === 0, diagnostics: syntaxDiagnostics.slice(0, MAX_DIAGNOSTICS) };
    const packageValidation = { valid: packageDiagnostics.length === 0, diagnostics: packageDiagnostics.slice(0, MAX_DIAGNOSTICS) };
    const implementation = resolveImplementationContract(candidate, output.files, selection, frontendExpectations);
    const valid = output.valid && syntax.valid && packageValidation.valid && implementation.valid;
    return createBackendStageResult({
      status: valid ? "success" : "failed",
      selection,
      files: output.files,
      stageArtifact: candidate?.stageArtifact || null,
      frontendExpectations,
      implementationContract: implementation.contract,
      implementationContractValidation: {
        valid: implementation.valid,
        status: implementation.status,
        diagnostics: implementation.diagnostics,
        unresolvedClaims: implementation.unresolvedClaims,
        comparison: implementation.comparison,
      },
      validation: {
        selection: selectionCheck,
        stagedGeneration: { valid: output.valid, diagnostics: output.diagnostics },
        syntax,
        package: packageValidation,
        implementationContract: {
          valid: implementation.valid,
          status: implementation.status,
          diagnostics: implementation.diagnostics,
          unresolvedClaims: implementation.unresolvedClaims,
          comparison: implementation.comparison,
        },
      },
      diagnostics: [
        ...frontendExpectations.diagnostics,
        ...implementation.diagnostics,
        ...output.diagnostics,
        ...syntaxDiagnostics,
        ...packageDiagnostics,
      ],
    });
  } catch (error) {
    if (isCancelledError(error, signal)) {
      return createBackendStageResult({
        status: "cancelled",
        selection,
        frontendExpectations,
        validation: { selection: selectionCheck },
        diagnostics: [...frontendExpectations.diagnostics, { code: "GENERATION_CANCELLED", path: "backend-stage", reason: "Backend stage execution was cancelled." }],
      });
    }
    if (isBackendStagePreconditionError(error)) {
      const validationDiagnostics = Array.isArray(error.validationDiagnostics)
        ? error.validationDiagnostics.slice(0, MAX_DIAGNOSTICS)
        : [];
      return createBackendStageResult({
        status: "blocked",
        selection,
        frontendExpectations,
        validation: {
          selection: selectionCheck,
          stagedGeneration: { valid: false, diagnostics: validationDiagnostics },
          frontendExpectations: {
            valid: frontendExpectations.status !== "invalid",
            status: frontendExpectations.status,
            diagnostics: frontendExpectations.diagnostics,
          },
        },
        diagnostics: [
          ...frontendExpectations.diagnostics,
          { code: error.code, path: "backend-stage", reason: "Backend stage preconditions were not satisfied." },
        ],
      });
    }
    return createBackendStageResult({
      status: "failed",
      selection,
      frontendExpectations,
      validation: { selection: selectionCheck },
      diagnostics: [...frontendExpectations.diagnostics, { code: error?.code || "BACKEND_STAGE_FAILED", path: "backend-stage", reason: "Backend stage provider execution failed." }],
    });
  }
}

module.exports = {
  BACKEND_STAGE_VERSION,
  CONTRACT_ROLE,
  createBackendStageResult,
  createSkippedBackendStageResult,
  generateBackendStage,
  isUnresolvedOnlyContract,
  resolveFrontendExpectations,
  validateBackendOutput,
  validateSelectionBelongsToManifest,
};
