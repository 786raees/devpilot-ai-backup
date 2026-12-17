const path = require("path");
const {
  MAX_DIAGNOSTICS,
  normalizeIntegrationContract,
} = require("./integrationContract");
const { compareIntegrationContracts } = require("./integrationContractComparison");
const { validateGeneratedPath } = require("../validators/pathValidator");
const { generationPlanRequiresBackend } = require("../planning/generationPlan");
const { evaluateBackendCapabilityEvidence } = require("./backendImplementationContract");

const FINAL_INTEGRATION_VERSION = 1;
const FINAL_INTEGRATION_STAGE = "integration";
const MAX_UNRESOLVED_CLAIMS = 32;

function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function boundedDiagnostics(items) {
  const result = [];
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    if (!isPlainObject(item) || typeof item.code !== "string") continue;
    const diagnostic = {
      code: item.code.slice(0, 96),
      path: typeof item.path === "string" ? item.path.slice(0, 160) : "integration",
      reason: typeof item.reason === "string"
        ? item.reason.slice(0, 240)
        : "Final integration evidence did not satisfy the required checks.",
    };
    const key = JSON.stringify(diagnostic);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(diagnostic);
    if (result.length >= MAX_DIAGNOSTICS) break;
  }
  return result;
}

function makeDiagnostic(code, path, reason) {
  return { code, path, reason };
}

function safeContractResult(value, path) {
  if (value === null || value === undefined) {
    return { contract: null, diagnostics: [] };
  }
  try {
    const normalized = normalizeIntegrationContract(value);
    return {
      contract: normalized.contract,
      diagnostics: boundedDiagnostics(normalized.diagnostics),
      path,
    };
  } catch {
    return {
      contract: null,
      diagnostics: [makeDiagnostic(
        "FINAL_INTEGRATION_CONTRACT_INVALID",
        path,
        "The supplied integration contract could not be safely validated.",
      )],
      path,
    };
  }
}

function stageStatus(result) {
  return isPlainObject(result) && typeof result.status === "string"
    ? result.status
    : "unavailable";
}

function countDiagnostics(value) {
  return Array.isArray(value) ? Math.min(value.length, MAX_DIAGNOSTICS) : 0;
}

function validUnresolvedClaims(value) {
  if (!Array.isArray(value) || value.length > MAX_UNRESOLVED_CLAIMS) return false;
  const ids = new Set();
  return value.every((item) => {
    if (!isPlainObject(item)
      || Object.keys(item).length !== 2
      || typeof item.id !== "string"
      || !item.id.trim()
      || item.id.length > 80
      || typeof item.reason !== "string"
      || !item.reason.trim()
      || item.reason.length > 240
      || ids.has(item.id)) return false;
    ids.add(item.id);
    return true;
  });
}

function summarizeValidation(value, unavailableStatus = "unavailable") {
  if (!isPlainObject(value)) return { status: unavailableStatus, valid: null, diagnostics: 0, advisories: 0 };
  const valid = typeof value.valid === "boolean" ? value.valid : null;
  return {
    status: valid === true ? "passed" : valid === false ? "failed" : unavailableStatus,
    valid,
    diagnostics: countDiagnostics(value.diagnostics || value.blockingIssues),
    advisories: countDiagnostics(value.advisories || value.advisoryIssues),
  };
}

function summarizeFrontendEvidence(result) {
  const executionStatus = stageStatus(result);
  if (!isPlainObject(result)) {
    return { executionStatus, contractStatus: "unavailable", contract: null, filesValid: null, diagnostics: [] };
  }

  const metadata = result.validation?.integrationContract;
  const normalized = safeContractResult(result.integrationContract, "frontendContract");
  const fileEvidence = Array.isArray(result.files)
    ? collectFileEntries(result.files, "FINAL_INTEGRATION_FRONTEND_FILE_INVALID", "frontend/")
    : {
      valid: false,
      diagnostics: [makeDiagnostic(
        "FINAL_INTEGRATION_FRONTEND_FILES_MISSING",
        "frontendStageResult.files",
        "Frontend stage file evidence must be an explicit array.",
      )],
    };
  const diagnostics = [...normalized.diagnostics, ...fileEvidence.diagnostics];
  if (result.contractRole !== "frontend-expectations") {
    diagnostics.push(makeDiagnostic(
      "FINAL_INTEGRATION_FRONTEND_ROLE_INVALID",
      "frontendStageResult.contractRole",
      "The frontend stage result does not identify frontend expectations.",
    ));
    return { executionStatus, contractStatus: "invalid", contract: null, filesValid: fileEvidence.valid, diagnostics };
  }
  if (result.integrationContract !== null && result.integrationContract !== undefined) {
    if (!isPlainObject(metadata)
      || metadata.valid !== true
      || typeof metadata.explicit !== "boolean"
      || !normalized.contract) {
      diagnostics.push(makeDiagnostic(
        "FINAL_INTEGRATION_FRONTEND_METADATA_INVALID",
        "frontendStageResult.validation.integrationContract",
        "Frontend contract validation metadata is missing or inconsistent.",
      ));
      return { executionStatus, contractStatus: "invalid", contract: null, filesValid: fileEvidence.valid, diagnostics };
    }
    return {
      executionStatus,
      contractStatus: metadata.explicit ? "explicit" : "unresolved",
      contract: normalized.contract,
      filesValid: fileEvidence.valid,
      diagnostics,
    };
  }
  if (metadata?.valid === false || metadata?.explicit === true) {
    diagnostics.push(makeDiagnostic(
      "FINAL_INTEGRATION_FRONTEND_METADATA_INVALID",
      "frontendStageResult.validation.integrationContract",
      "Frontend contract metadata claims evidence that is absent or invalid.",
    ));
    return { executionStatus, contractStatus: "invalid", contract: null, filesValid: fileEvidence.valid, diagnostics };
  }
  return {
    executionStatus,
    contractStatus: metadata?.explicit === false ? "unresolved" : "unavailable",
    contract: null,
    filesValid: fileEvidence.valid,
    diagnostics,
  };
}

function summarizeBackendEvidence(result, { backendRequired = true } = {}) {
  const executionStatus = stageStatus(result);
  if (!backendRequired && isPlainObject(result)
    && result.status === "skipped"
    && result.contractRole === "backend-implementation"
    && Array.isArray(result.files)
    && result.files.length === 0) {
    return { executionStatus, contractStatus: "not-required", contract: null, filesValid: true, diagnostics: [] };
  }
  if (!isPlainObject(result)) {
    return { executionStatus, contractStatus: "unavailable", contract: null, filesValid: null, diagnostics: [] };
  }

  const metadata = result.validation?.implementationContract;
  const normalized = safeContractResult(result.implementationContract, "backendContract");
  const fileEvidence = Array.isArray(result.files)
    ? collectFileEntries(result.files, "FINAL_INTEGRATION_BACKEND_FILE_INVALID", "backend/")
    : {
      valid: false,
      diagnostics: [makeDiagnostic(
        "FINAL_INTEGRATION_BACKEND_FILES_MISSING",
        "backendStageResult.files",
        "Backend stage file evidence must be an explicit array.",
      )],
    };
  const diagnostics = [...normalized.diagnostics, ...fileEvidence.diagnostics];
  if (result.contractRole !== "backend-implementation") {
    diagnostics.push(makeDiagnostic(
      "FINAL_INTEGRATION_BACKEND_ROLE_INVALID",
      "backendStageResult.contractRole",
      "The backend stage result does not identify backend implementation facts.",
    ));
    return { executionStatus, contractStatus: "invalid", contract: null, filesValid: fileEvidence.valid, diagnostics };
  }
  if (result.implementationContract === null || result.implementationContract === undefined) {
    if (metadata?.valid === false || metadata?.status === "invalid") {
      diagnostics.push(makeDiagnostic(
        "FINAL_INTEGRATION_BACKEND_METADATA_INVALID",
        "backendStageResult.validation.implementationContract",
        "Backend implementation metadata is invalid or unavailable for integration.",
      ));
      return { executionStatus, contractStatus: "invalid", contract: null, filesValid: fileEvidence.valid, diagnostics };
    }
    return { executionStatus, contractStatus: "unavailable", contract: null, filesValid: fileEvidence.valid, diagnostics };
  }
  if (!isPlainObject(metadata) || metadata.valid !== true || !normalized.contract) {
    diagnostics.push(makeDiagnostic(
      "FINAL_INTEGRATION_BACKEND_METADATA_INVALID",
      "backendStageResult.validation.implementationContract",
      "Backend implementation contract validation metadata is missing or inconsistent.",
    ));
    return { executionStatus, contractStatus: "invalid", contract: null, filesValid: fileEvidence.valid, diagnostics };
  }
  if (Object.prototype.hasOwnProperty.call(metadata, "unresolvedClaims")
    && !validUnresolvedClaims(metadata.unresolvedClaims)) {
    diagnostics.push(makeDiagnostic(
      "FINAL_INTEGRATION_BACKEND_METADATA_INVALID",
      "backendStageResult.validation.implementationContract.unresolvedClaims",
      "Backend implementation unresolved-claim metadata is malformed or exceeds its bounds.",
    ));
    return { executionStatus, contractStatus: "invalid", contract: null, filesValid: fileEvidence.valid, diagnostics };
  }
  const status = metadata.status === "verified" || metadata.status === "partial"
    ? metadata.status
    : "declared";
  const hasUnresolvedClaims = Array.isArray(metadata.unresolvedClaims)
    ? metadata.unresolvedClaims.length > 0
    : metadata.unresolvedClaims !== undefined && metadata.unresolvedClaims !== null;
  const hasUnresolvedDeclarations = normalized.contract.unresolved.length > 0;
  if (status === "verified" && (hasUnresolvedClaims || hasUnresolvedDeclarations)) {
    diagnostics.push(makeDiagnostic(
      "FINAL_INTEGRATION_BACKEND_METADATA_INVALID",
      "backendStageResult.validation.implementationContract",
      "Backend implementation metadata claims complete verification while unresolved evidence remains.",
    ));
    return { executionStatus, contractStatus: "invalid", contract: null, filesValid: fileEvidence.valid, diagnostics };
  }
  return {
    executionStatus,
    contractStatus: status,
    contract: normalized.contract,
    filesValid: fileEvidence.valid,
    diagnostics,
    unresolvedClaims: countDiagnostics(metadata.unresolvedClaims),
  };
}

function summarizeCandidateValidation(value) {
  return summarizeValidation(value, "unavailable");
}

function canonicalFileKey(value) {
  return path.posix.normalize(value.trim().replace(/\\/g, "/")).toLowerCase();
}

function collectFileEntries(files, diagnosticCode, requiredRoot = null) {
  const diagnostics = [];
  const paths = [];
  if (!Array.isArray(files)) {
    return { valid: false, diagnostics: [makeDiagnostic(
      diagnosticCode,
      "files",
      "File evidence must be a bounded array of file entries.",
    )], paths };
  }
  for (const file of files) {
    if (!isPlainObject(file) || typeof file.path !== "string" || !file.path.trim()) {
      diagnostics.push(makeDiagnostic(
        diagnosticCode,
        "files",
        "File evidence contains a malformed entry.",
      ));
      continue;
    }
    const normalizedPath = file.path.trim();
    paths.push(normalizedPath);
    const checked = validateGeneratedPath(normalizedPath);
    if (!checked.valid) {
      diagnostics.push(makeDiagnostic(
        diagnosticCode,
        "files",
        "File evidence contains an unsafe or invalid path.",
      ));
      continue;
    }
    if (requiredRoot && !normalizedPath.startsWith(requiredRoot)) {
      diagnostics.push(makeDiagnostic(
        diagnosticCode,
        "files",
        "File evidence is outside the owning stage scope.",
      ));
    }
  }
  return { valid: diagnostics.length === 0, diagnostics, paths };
}

function summarizeSharedFiles(sharedFiles, frontendResult, backendResult) {
  if (sharedFiles === null || sharedFiles === undefined) {
    return { status: "unavailable", valid: null, fileCount: 0, diagnostics: [], paths: [] };
  }
  const diagnostics = [];
  let suppliedFiles;
  if (Array.isArray(sharedFiles)) {
    suppliedFiles = sharedFiles;
  } else if (isPlainObject(sharedFiles) && Array.isArray(sharedFiles.files)) {
    suppliedFiles = sharedFiles.files;
  } else {
    return {
      status: "invalid",
      valid: false,
      fileCount: 0,
      diagnostics: [makeDiagnostic(
        "FINAL_INTEGRATION_SHARED_FILES_MISSING",
        "sharedFiles.files",
        "Shared-file evidence must include an explicit file list.",
      )],
      paths: [],
    };
  }
  if (isPlainObject(sharedFiles)
    && Object.prototype.hasOwnProperty.call(sharedFiles, "valid")
    && typeof sharedFiles.valid !== "boolean") {
    diagnostics.push(makeDiagnostic(
      "FINAL_INTEGRATION_SHARED_FILES_INVALID",
      "sharedFiles.valid",
      "Shared-file validation metadata must be a boolean when supplied.",
    ));
  } else if (isPlainObject(sharedFiles) && sharedFiles.valid === false) {
    diagnostics.push(makeDiagnostic(
      "FINAL_INTEGRATION_SHARED_FILES_INVALID",
      "sharedFiles",
      "Shared-file assembly is incomplete or invalid.",
    ));
  }
  const sharedEntries = collectFileEntries(suppliedFiles, "FINAL_INTEGRATION_SHARED_FILE_INVALID");
  diagnostics.push(...sharedEntries.diagnostics);
  const frontendEntries = Array.isArray(frontendResult?.files)
    ? collectFileEntries(frontendResult.files, "FINAL_INTEGRATION_FRONTEND_FILE_INVALID", "frontend/")
    : { valid: true, diagnostics: [], paths: [] };
  const backendEntries = Array.isArray(backendResult?.files)
    ? collectFileEntries(backendResult.files, "FINAL_INTEGRATION_BACKEND_FILE_INVALID", "backend/")
    : { valid: true, diagnostics: [], paths: [] };
  diagnostics.push(...frontendEntries.diagnostics, ...backendEntries.diagnostics);
  const allPaths = [
    ...frontendEntries.paths,
    ...backendEntries.paths,
    ...sharedEntries.paths,
  ];
  const seen = new Set();
  for (const path of allPaths) {
    const key = canonicalFileKey(path);
    if (seen.has(key)) {
      diagnostics.push(makeDiagnostic(
        "FINAL_INTEGRATION_FILE_COLLISION",
        "files",
        "Frontend, backend, or shared-file assembly contains a duplicate path.",
      ));
      break;
    }
    seen.add(key);
  }
  if (diagnostics.length) {
    return {
      status: "invalid",
      valid: false,
      fileCount: sharedEntries.paths.length,
      diagnostics: boundedDiagnostics(diagnostics),
      paths: [],
    };
  }
  return {
    status: "passed",
    valid: true,
    fileCount: sharedEntries.paths.length,
    diagnostics: [],
    paths: [],
  };
}

function comparisonSummary(frontend, backend, {
  backendRequired = true,
  generationPlan = null,
  backendFiles = [],
  backendEntrypoint = null,
} = {}) {
  if (frontend.contractStatus !== "explicit") {
    return {
      status: "unavailable",
      valid: null,
      matches: [],
      diagnostics: [],
      advisories: [makeDiagnostic(
        "FINAL_INTEGRATION_FRONTEND_EXPECTATIONS_UNAVAILABLE",
        "frontendContract",
        "Authoritative frontend endpoint expectations were not supplied.",
      )],
    };
  }
  if (!backendRequired && backend.contractStatus === "not-required") {
    return { status: "passed", valid: true, matches: [], diagnostics: [], advisories: [] };
  }
  if (backend.contractStatus !== "verified" && backend.contractStatus !== "partial") {
    return {
      status: "unavailable",
      valid: null,
      matches: [],
      diagnostics: [],
      advisories: [makeDiagnostic(
        "FINAL_INTEGRATION_BACKEND_IMPLEMENTATION_UNAVAILABLE",
        "backendContract",
        "Verified backend implementation facts were not supplied.",
      )],
    };
  }
  if (generationPlan !== undefined && generationPlan !== null) {
    const capabilityEvidence = evaluateBackendCapabilityEvidence({
      generationPlan,
      implementationContract: backend.contract,
      files: backendFiles,
      backendEntrypoint,
    });
    if (!capabilityEvidence.valid) {
      return {
        status: "blocked",
        valid: false,
        matches: [],
        diagnostics: boundedDiagnostics(capabilityEvidence.diagnostics),
        advisories: [],
      };
    }
  }
  const comparison = compareIntegrationContracts(frontend.contract, backend.contract);
  const advisories = [...comparison.advisories];
  if (backend.contractStatus === "partial") {
    advisories.push(makeDiagnostic(
      "FINAL_INTEGRATION_BACKEND_PARTIAL",
      "backendContract",
      "Some backend implementation claims remain unresolved; only verified facts were compared.",
    ));
  }
  return {
    status: comparison.valid ? "passed" : "blocked",
    valid: comparison.valid,
    matches: Array.isArray(comparison.matches) ? comparison.matches.slice(0, MAX_DIAGNOSTICS) : [],
    diagnostics: boundedDiagnostics(comparison.diagnostics),
    advisories: boundedDiagnostics(advisories),
  };
}

function evaluateFinalIntegration({
  frontendStageResult = null,
  backendStageResult = null,
  candidateValidation = null,
  sharedFiles = null,
  candidateContext = {},
} = {}) {
  const resolvedBackendRequirement = generationPlanRequiresBackend(candidateContext?.generationPlan);
  const backendRequired = resolvedBackendRequirement === null ? true : resolvedBackendRequirement;
  const frontend = summarizeFrontendEvidence(frontendStageResult);
  const backend = summarizeBackendEvidence(backendStageResult, { backendRequired });
  const candidate = summarizeCandidateValidation(candidateValidation);
  const shared = summarizeSharedFiles(sharedFiles, frontendStageResult, backendStageResult);
  const comparison = comparisonSummary(frontend, backend, {
    backendRequired,
    generationPlan: candidateContext?.generationPlan,
    backendFiles: Array.isArray(backendStageResult?.files) ? backendStageResult.files : [],
    backendEntrypoint: candidateValidation?.value?.project?.entrypoints?.backend || null,
  });
  const diagnostics = [
    ...frontend.diagnostics,
    ...backend.diagnostics,
    ...shared.diagnostics,
    ...comparison.diagnostics,
  ];
  const advisories = [...comparison.advisories];
  let status = "incomplete";

  if (frontend.executionStatus === "cancelled" || backend.executionStatus === "cancelled") {
    status = "cancelled";
  } else if (frontend.executionStatus === "failed" || backend.executionStatus === "failed") {
    status = "failed";
  } else if (frontend.contractStatus === "invalid" || backend.contractStatus === "invalid"
    || frontend.filesValid === false || backend.filesValid === false
    || frontend.executionStatus === "blocked" || backend.executionStatus === "blocked"
    || (comparison.status === "blocked" && candidate.valid !== false) || shared.status === "invalid") {
    status = "blocked";
  } else if (candidate.valid === false) {
    status = "failed";
  } else if (frontend.executionStatus !== "success" || (backendRequired && backend.executionStatus !== "success")
    || frontend.contractStatus !== "explicit"
    || (backendRequired && backend.contractStatus !== "verified" && backend.contractStatus !== "partial")
    || comparison.valid !== true
    || candidate.valid !== true
    || shared.valid !== true) {
    status = "incomplete";
  } else {
    status = "passed";
  }

  return {
    version: FINAL_INTEGRATION_VERSION,
    stage: FINAL_INTEGRATION_STAGE,
    status,
    eligibleForCompletion: status === "passed",
    frontend: {
      executionStatus: frontend.executionStatus,
      contractStatus: frontend.contractStatus,
      diagnostics: boundedDiagnostics(frontend.diagnostics),
    },
    backend: {
      executionStatus: backend.executionStatus,
      contractStatus: backend.contractStatus,
      diagnostics: boundedDiagnostics(backend.diagnostics),
    },
    comparison: {
      status: comparison.status,
      valid: comparison.valid,
      matches: comparison.matches,
      diagnostics: boundedDiagnostics(comparison.diagnostics),
      advisories: boundedDiagnostics(comparison.advisories),
    },
    validation: {
      candidate,
      sharedFiles: {
        status: shared.status,
        valid: shared.valid,
        fileCount: shared.fileCount,
        diagnostics: boundedDiagnostics(shared.diagnostics),
      },
    },
    diagnostics: boundedDiagnostics(diagnostics),
    advisories: boundedDiagnostics(advisories),
  };
}

module.exports = {
  FINAL_INTEGRATION_VERSION,
  FINAL_INTEGRATION_STAGE,
  evaluateFinalIntegration,
};
