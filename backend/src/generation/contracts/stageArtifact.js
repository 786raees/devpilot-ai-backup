const { createHash } = require("node:crypto");
const { hashGeneratedFiles } = require("./generatedFilesHash");

const STAGE_ARTIFACT_VERSION = 1;
const MAX_DIAGNOSTICS = 20;
const MAX_DIAGNOSTIC_CODE_LENGTH = 96;
const MAX_DIAGNOSTIC_PATH_LENGTH = 240;
const MAX_DIAGNOSTIC_REASON_LENGTH = 240;
const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_COMPLETION_CRITERIA_BYTES = 8192;
const MAX_SCHEMA_FINGERPRINT_LENGTH = 160;
const OUTPUT_HASH_STRATEGY_GENERATED_FILES = "generated-files-v1";
const ALLOWED_OUTPUT_HASH_STRATEGIES = new Set([OUTPUT_HASH_STRATEGY_GENERATED_FILES]);

function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function normalizeForHash(value, seen = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return `${value}n`;
  if (value === undefined) return null;
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) throw new TypeError("Stage artifact content must not contain cycles.");
  seen.add(value);
  let normalized;
  if (Array.isArray(value)) {
    normalized = value.map((item) => normalizeForHash(item, seen));
  } else if (value instanceof Date) {
    normalized = value.toISOString();
  } else {
    normalized = {};
    Object.keys(value).sort().forEach((key) => {
      const item = value[key];
      if (item !== undefined && typeof item !== "function" && typeof item !== "symbol") {
        normalized[key] = normalizeForHash(item, seen);
      }
    });
  }
  seen.delete(value);
  return normalized;
}

function normalizedJson(value) {
  const serialized = JSON.stringify(normalizeForHash(value));
  if (serialized === undefined) throw new TypeError("Stage artifact content must be serializable.");
  return serialized;
}

function serializedByteLength(value) {
  return Buffer.byteLength(normalizedJson(value), "utf8");
}

function hashNormalized(value) {
  return createHash("sha256").update(normalizedJson(value), "utf8").digest("hex");
}

function outputHashFor(value, strategy) {
  if (strategy === undefined) return hashNormalized(value);
  if (!ALLOWED_OUTPUT_HASH_STRATEGIES.has(strategy)) {
    throw new TypeError("outputHashStrategy is not supported.");
  }
  return hashGeneratedFiles(value);
}

function boundedIdentity(value, label) {
  if (typeof value !== "string" || !value.trim() || value.length > 160 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError(`${label} must be a bounded non-empty string.`);
  }
  return value.trim();
}

function boundedSchemaFingerprint(value) {
  if (typeof value !== "string" || !value.trim() || value.length > MAX_SCHEMA_FINGERPRINT_LENGTH || !/^[A-Za-z0-9._:-]+$/.test(value.trim())) {
    throw new TypeError("schemaFingerprint must be a bounded safe identifier.");
  }
  return value.trim();
}

function boundedOutputHashStrategy(value) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !ALLOWED_OUTPUT_HASH_STRATEGIES.has(value)) {
    throw new TypeError("outputHashStrategy must be an allowlisted value.");
  }
  return value;
}

function isBoundedIdentity(value) {
  return typeof value === "string"
    && value.trim().length > 0
    && value.length <= 160
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function safeDiagnosticText(value, fallback) {
  if (typeof value !== "string") return fallback;
  const normalized = value
    .split(/[\r\n]/, 1)[0]
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\b(?:sk|rk)-[A-Za-z0-9_-]{8,}\b/gi, "[redacted]")
    .replace(/\b(?:password|secret|token|credential|api[-_]?key)\s*[:=]\s*[^\s,;]+/gi, "credential=[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  return normalized ? normalized.slice(0, 240) : fallback;
}

function safeDiagnostic(value) {
  if (!isPlainObject(value) || typeof value.code !== "string" || !/^[A-Z0-9_:-]{1,96}$/.test(value.code)
    || value.code.length > MAX_DIAGNOSTIC_CODE_LENGTH) return null;
  const diagnostic = { code: value.code };
  if (value.path !== undefined && (typeof value.path !== "string" || value.path.length > MAX_DIAGNOSTIC_PATH_LENGTH)) return null;
  if (value.file !== undefined && (typeof value.file !== "string" || value.file.length > MAX_DIAGNOSTIC_PATH_LENGTH)) return null;
  if (typeof value.path === "string") diagnostic.path = value.path.replace(/\\/g, "/");
  if (typeof value.file === "string") diagnostic.file = value.file.replace(/\\/g, "/");
  if (Number.isInteger(value.line) && value.line > 0 && value.line <= 100000) diagnostic.line = value.line;
  if (Number.isInteger(value.column) && value.column >= 0 && value.column <= 100000) diagnostic.column = value.column;
  if (value.line !== undefined && !Number.isInteger(value.line)) return null;
  if (value.column !== undefined && !Number.isInteger(value.column)) return null;
  const sourceReason = value.reason || value.message;
  if (sourceReason !== undefined && (typeof sourceReason !== "string" || sourceReason.length > MAX_DIAGNOSTIC_REASON_LENGTH)) return null;
  const reason = safeDiagnosticText(value.reason || value.message, null);
  if (reason) diagnostic.reason = reason;
  return diagnostic;
}

function boundedDiagnostics(values) {
  if (values === undefined) return [];
  if (!Array.isArray(values) || values.length > MAX_DIAGNOSTICS) {
    throw new TypeError("Stage artifact diagnostics exceed the bounded artifact limit.");
  }
  return values.map((value) => {
    const normalized = safeDiagnostic(value);
    if (!normalized) throw new TypeError("Stage artifact diagnostics contain malformed or oversized fields.");
    return normalized;
  });
}

function boundedCriteria(value) {
  if (value === undefined) return {};
  if (!isPlainObject(value)) throw new TypeError("completionCriteria must be a structured object.");
  const normalized = normalizeForHash(value);
  if (serializedByteLength(normalized) > MAX_COMPLETION_CRITERIA_BYTES) {
    throw new TypeError("completionCriteria exceeds the bounded artifact limit.");
  }
  return normalized;
}

function assertStructuredPayload(payload) {
  if (!isPlainObject(payload) && !Array.isArray(payload)) {
    throw new TypeError("Stage artifact payload must be a validated structured object or array.");
  }
  const normalized = normalizeForHash(payload);
  if (serializedByteLength(normalized) > MAX_PAYLOAD_BYTES) {
    throw new TypeError("Stage artifact payload exceeds the bounded artifact limit.");
  }
  return normalized;
}

function artifactIdentity(artifact) {
  const identity = {
    version: artifact.version,
    stage: artifact.stage,
    generationId: artifact.generationId,
    projectId: artifact.projectId,
    inputHash: artifact.inputHash,
    outputHash: artifact.outputHash,
    schemaFingerprint: artifact.schemaFingerprint,
  };
  if (artifact.outputHashStrategy !== undefined) identity.outputHashStrategy = artifact.outputHashStrategy;
  return identity;
}

function calculateArtifactId(artifact) {
  return hashNormalized(artifactIdentity(artifact)).slice(0, 48);
}

function createStageArtifact({
  stage,
  generationId,
  projectId,
  input,
  output,
  schemaFingerprint,
  payload,
  diagnostics = [],
  completionCriteria = {},
  outputHashStrategy,
} = {}) {
  const safeStage = boundedIdentity(stage, "stage");
  const safeGenerationId = boundedIdentity(generationId, "generationId");
  const safeProjectId = boundedIdentity(projectId, "projectId");
  const safeSchemaFingerprint = boundedSchemaFingerprint(schemaFingerprint);
  const safeOutputHashStrategy = boundedOutputHashStrategy(outputHashStrategy);
  const structuredPayload = assertStructuredPayload(payload);
  const artifact = {
    version: STAGE_ARTIFACT_VERSION,
    stage: safeStage,
    generationId: safeGenerationId,
    projectId: safeProjectId,
    inputHash: hashNormalized(input),
    outputHash: outputHashFor(output, safeOutputHashStrategy),
    schemaFingerprint: safeSchemaFingerprint,
    payload: structuredPayload,
    diagnostics: boundedDiagnostics(diagnostics),
    completionCriteria: boundedCriteria(completionCriteria),
  };
  if (safeOutputHashStrategy !== undefined) artifact.outputHashStrategy = safeOutputHashStrategy;
  artifact.artifactId = calculateArtifactId(artifact);
  return artifact;
}

function validateStageArtifact(artifact, {
  stage,
  generationId,
  projectId,
  version = STAGE_ARTIFACT_VERSION,
  input,
  inputHash,
  output,
  outputHash,
  schemaFingerprint,
  outputHashStrategy,
} = {}) {
  const issues = [];
  if (!isPlainObject(artifact)) {
    return { valid: false, issues: ["ARTIFACT_NOT_OBJECT"] };
  }
  if (!isBoundedIdentity(artifact.stage)) issues.push("ARTIFACT_STAGE_INVALID");
  if (!isBoundedIdentity(artifact.generationId)) issues.push("ARTIFACT_GENERATION_ID_INVALID");
  if (!isBoundedIdentity(artifact.projectId)) issues.push("ARTIFACT_PROJECT_ID_INVALID");
  if (typeof artifact.schemaFingerprint !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(artifact.schemaFingerprint)) issues.push("ARTIFACT_SCHEMA_FINGERPRINT_INVALID");
  if (!Number.isInteger(artifact.version) || artifact.version < 1 || artifact.version > 10) issues.push("ARTIFACT_VERSION_INVALID");
  if (artifact.version !== version) issues.push("ARTIFACT_VERSION_MISMATCH");
  if (typeof stage === "string" && artifact.stage !== stage) issues.push("ARTIFACT_STAGE_MISMATCH");
  if (typeof generationId === "string" && artifact.generationId !== generationId) issues.push("ARTIFACT_GENERATION_ID_MISMATCH");
  if (typeof projectId === "string" && artifact.projectId !== projectId) issues.push("ARTIFACT_PROJECT_ID_MISMATCH");
  if (typeof schemaFingerprint === "string" && artifact.schemaFingerprint !== schemaFingerprint) issues.push("ARTIFACT_SCHEMA_FINGERPRINT_MISMATCH");
  if (artifact.outputHashStrategy !== undefined
    && (typeof artifact.outputHashStrategy !== "string" || !ALLOWED_OUTPUT_HASH_STRATEGIES.has(artifact.outputHashStrategy))) {
    issues.push("ARTIFACT_OUTPUT_HASH_STRATEGY_INVALID");
  }
  if (outputHashStrategy !== undefined && artifact.outputHashStrategy !== outputHashStrategy) issues.push("ARTIFACT_OUTPUT_HASH_STRATEGY_MISMATCH");
  if (typeof inputHash === "string" && artifact.inputHash !== inputHash) issues.push("ARTIFACT_INPUT_HASH_MISMATCH");
  if (input !== undefined) {
    try {
      if (artifact.inputHash !== hashNormalized(input)) issues.push("ARTIFACT_INPUT_HASH_INVALID");
    } catch {
      issues.push("ARTIFACT_INPUT_INVALID");
    }
  }
  if (typeof outputHash === "string" && artifact.outputHash !== outputHash) issues.push("ARTIFACT_OUTPUT_HASH_MISMATCH");
  if (output !== undefined) {
    try {
      if (artifact.outputHash !== outputHashFor(output, artifact.outputHashStrategy)) issues.push("ARTIFACT_OUTPUT_HASH_INVALID");
    } catch {
      issues.push("ARTIFACT_OUTPUT_INVALID");
    }
  }
  if (!/^[a-f0-9]{64}$/.test(String(artifact.inputHash || ""))) issues.push("ARTIFACT_INPUT_HASH_INVALID");
  if (!/^[a-f0-9]{64}$/.test(String(artifact.outputHash || ""))) issues.push("ARTIFACT_OUTPUT_HASH_INVALID");
  if (typeof artifact.artifactId !== "string" || !/^[a-f0-9]{48}$/.test(artifact.artifactId)) issues.push("ARTIFACT_ID_INVALID");
  if (typeof artifact.artifactId === "string" && /^[a-f0-9]{48}$/.test(artifact.artifactId)
    && artifact.artifactId !== calculateArtifactId(artifact)) issues.push("ARTIFACT_ID_MISMATCH");
  if (!isPlainObject(artifact.payload) && !Array.isArray(artifact.payload)) {
    issues.push("ARTIFACT_PAYLOAD_INVALID");
  } else {
    try {
      if (serializedByteLength(artifact.payload) > MAX_PAYLOAD_BYTES) issues.push("ARTIFACT_PAYLOAD_TOO_LARGE");
      if (normalizedJson(artifact.payload) !== JSON.stringify(artifact.payload)) issues.push("ARTIFACT_PAYLOAD_NOT_CANONICAL");
    } catch {
      issues.push("ARTIFACT_PAYLOAD_INVALID");
    }
  }
  if (!isPlainObject(artifact.completionCriteria)) {
    issues.push("ARTIFACT_COMPLETION_CRITERIA_INVALID");
  } else {
    try {
      if (serializedByteLength(artifact.completionCriteria) > MAX_COMPLETION_CRITERIA_BYTES) issues.push("ARTIFACT_COMPLETION_CRITERIA_TOO_LARGE");
      if (normalizedJson(artifact.completionCriteria) !== JSON.stringify(artifact.completionCriteria)) issues.push("ARTIFACT_COMPLETION_CRITERIA_NOT_CANONICAL");
    } catch {
      issues.push("ARTIFACT_COMPLETION_CRITERIA_INVALID");
    }
  }
  if (!Array.isArray(artifact.diagnostics) || artifact.diagnostics.length > MAX_DIAGNOSTICS) {
    issues.push("ARTIFACT_DIAGNOSTICS_INVALID");
  } else {
    for (const item of artifact.diagnostics) {
      const normalized = safeDiagnostic(item);
      if (!normalized || normalizedJson(normalized) !== JSON.stringify(item)) {
        issues.push("ARTIFACT_DIAGNOSTIC_INVALID");
        break;
      }
    }
  }
  return { valid: issues.length === 0, issues: [...new Set(issues)] };
}

function assertStageArtifact(artifact, expected = {}) {
  const result = validateStageArtifact(artifact, expected);
  if (!result.valid) {
    const error = new Error(`Stage artifact validation failed: ${result.issues.join(", ")}`);
    error.code = "STAGE_ARTIFACT_INVALID";
    error.issueCodes = result.issues;
    throw error;
  }
  return artifact;
}

module.exports = {
  STAGE_ARTIFACT_VERSION,
  MAX_DIAGNOSTICS,
  MAX_DIAGNOSTIC_CODE_LENGTH,
  MAX_DIAGNOSTIC_PATH_LENGTH,
  MAX_DIAGNOSTIC_REASON_LENGTH,
  MAX_PAYLOAD_BYTES,
  MAX_COMPLETION_CRITERIA_BYTES,
  OUTPUT_HASH_STRATEGY_GENERATED_FILES,
  hashNormalized,
  hashGeneratedFiles,
  createStageArtifact,
  validateStageArtifact,
  assertStageArtifact,
};
