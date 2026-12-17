const { validateGeneratedPath } = require("../generation/validators/pathValidator");

function safeLabel(value, fallback) {
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(value) ? value : fallback;
}

function sanitizeIssueCodes(values) {
  return [...new Set((Array.isArray(values) ? values : [])
    .filter((value) => typeof value === "string" && /^[A-Z0-9_]{1,64}$/.test(value)))].slice(0, 20);
}

function sanitizeDiagnosticPath(value) {
  if (typeof value !== "string") return null;
  const checked = validateGeneratedPath(value.replace(/\\/g, "/"));
  return checked.valid ? checked.normalizedPath : null;
}

function sanitizeAffectedFiles(values) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map(sanitizeDiagnosticPath)
    .filter(Boolean))].slice(0, 20);
}

function sanitizeAssetDiagnosticId(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(normalized) ? normalized : null;
}

function sanitizeAssetDiagnosticFilename(value) {
  if (typeof value !== "string") return null;
  const normalized = value
    .split(/[\r\n]/, 1)[0]
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized ? normalized.slice(0, 120) : null;
}

const ASSET_VALIDATION_CODES = new Set([
  "ASSET_OWNERSHIP_UNRESOLVED",
  "ASSET_NOT_USED",
  "ASSET_VALIDATION_FAILED",
]);

function sanitizeAssetValidationCode(value) {
  return typeof value === "string" && ASSET_VALIDATION_CODES.has(value) ? value : null;
}

function sanitizeAssetUsageDiagnostics(values) {
  return (Array.isArray(values) ? values : []).slice(0, 20).map((value) => {
    const validationCode = sanitizeAssetValidationCode(value?.validationCode);
    return {
      assetId: sanitizeAssetDiagnosticId(value?.assetId),
      filename: sanitizeAssetDiagnosticFilename(value?.filename),
      manifestAssigned: typeof value?.manifestAssigned === "boolean" ? value.manifestAssigned : null,
      assignedFiles: sanitizeAffectedFiles(value?.assignedFiles).slice(0, 12),
      assignedBatches: [...new Set((Array.isArray(value?.assignedBatches) ? value.assignedBatches : [])
        .filter((batch) => Number.isInteger(batch) && batch >= 1 && batch <= 1000))].slice(0, 12),
      attachedBatches: [...new Set((Array.isArray(value?.attachedBatches) ? value.attachedBatches : [])
        .filter((batch) => Number.isInteger(batch) && batch >= 1 && batch <= 1000))].slice(0, 12),
      imageInputAttached: typeof value?.imageInputAttached === "boolean" ? value.imageInputAttached : null,
      sourceRecognized: typeof value?.sourceRecognized === "boolean" ? value.sourceRecognized : null,
      result: ["recognized", "not-recognized", "unassigned"].includes(value?.result) ? value.result : "unknown",
      ...(validationCode ? { validationCode } : {}),
    };
  }).filter((value) => value.assetId || value.filename);
}

function sanitizeValidationMessage(value) {
  if (typeof value !== "string") return null;
  const firstLine = value.split(/[\r\n]/, 1)[0];
  if (/\b(?:private|secret|credential|password|prompt)\b|\b(?:generated\s+source|source\s+content)\b|\bnot\s+safe\b/i.test(firstLine)) return null;
  const sanitized = firstLine
    .replace(/\b(?:sk|rk)-[A-Za-z0-9_-]{8,}\b/gi, "[redacted]")
    .replace(/(?:[A-Za-z]:[\\/]|\/)(?:[^\s,)]+[\\/])*[^\s,)]*/g, "[redacted-path]")
    .replace(/(['"`])(?:\\.|(?!\1)[^\r\n])*\1/g, "[redacted]")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return sanitized ? sanitized.slice(0, 240) : null;
}

function sanitizeManifestDependency(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/\\/g, "/");
  if (!normalized || normalized.length > 180 || /[\u0000-\u001f\u007f\s'"`]/.test(normalized)) return null;
  if (normalized.split("/").some((segment) => segment === "." || segment === "..")) return null;
  if (/^(?:[a-z][a-z\d+.-]*:|\/|\\|\.\.?\/)/i.test(normalized)) {
    const checked = validateGeneratedPath(normalized);
    return checked.valid ? checked.normalizedPath : null;
  }
  return /^[A-Za-z0-9@._+/-]+$/.test(normalized) ? normalized : null;
}

const MAX_UNKNOWN_FILE_DEPENDENCY_DIAGNOSTICS = 12;
const MAX_UNKNOWN_FILE_DEPENDENCY_VALUE_LENGTH = 160;

function sanitizeUnknownFileDependencyDiagnostics(values) {
  const seen = new Set();
  return (Array.isArray(values) ? values : [])
    .map((value) => {
      if (value?.code !== undefined && value.code !== "UNKNOWN_FILE_DEPENDENCY") return null;
      const path = sanitizeDiagnosticPath(value?.path);
      const dependency = sanitizeManifestDependency(value?.dependency);
      if (!path || path.length > MAX_UNKNOWN_FILE_DEPENDENCY_VALUE_LENGTH
        || !dependency || dependency.length > MAX_UNKNOWN_FILE_DEPENDENCY_VALUE_LENGTH) return null;
      const key = `${path}\u0000${dependency}`;
      if (seen.has(key)) return null;
      seen.add(key);
      return { path, dependency };
    })
    .filter(Boolean)
    .slice(0, MAX_UNKNOWN_FILE_DEPENDENCY_DIAGNOSTICS);
}

const SAFE_DESIGN_PROFILE_FIELDS = new Set([
  "referenceId", "purpose", "placement", "placementDetails", "customPurpose", "instructions",
  "palette", "contrast", "typography", "navigation", "composition", "spacing", "components",
  "imageTreatment", "mood", "distinctiveFeatures",
]);

function sanitizeDesignProfileFields(value) {
  const values = Array.isArray(value) ? value : [];
  return [...new Set(values.map((item) => typeof item === "string" ? item : item?.field)
    .filter((field) => SAFE_DESIGN_PROFILE_FIELDS.has(field)))].slice(0, 16);
}

function sanitizeSectionIds(value) {
  return [...new Set((Array.isArray(value) ? value : [])
    .filter((sectionId) => typeof sectionId === "string" && /^[A-Za-z][A-Za-z0-9_-]{1,63}$/.test(sectionId.trim()))
    .map((sectionId) => sectionId.trim()))].slice(0, 12);
}

const SENSITIVE_DETECTION_RULES = new Set([
  "private-key",
  "credential-assignment",
  "provider-key-pattern",
]);

function sanitizeValidationDiagnostics(values) {
  return (Array.isArray(values) ? values : []).slice(0, 20).map((value) => {
    const diagnostic = {
      code: sanitizeIssueCodes([value?.code])[0] || null,
      file: sanitizeDiagnosticPath(value?.file),
      line: Number.isInteger(value?.line) && value.line > 0 && value.line <= 100000 ? value.line : null,
      column: Number.isInteger(value?.column) && value.column >= 0 && value.column <= 100000 ? value.column : null,
      message: sanitizeValidationMessage(value?.message),
    };
    const path = sanitizeDiagnosticPath(value?.path);
    const dependency = sanitizeManifestDependency(value?.dependency);
    const reason = sanitizeValidationMessage(value?.reason);
    const referenceId = safeLabel(value?.referenceId, null);
    const profileIssueCode = sanitizeIssueCodes([value?.profileIssueCode])[0];
    const profileFields = sanitizeDesignProfileFields(value?.fields);
    const missingSectionIds = sanitizeSectionIds(value?.missingSectionIds);
    const detectionRule = SENSITIVE_DETECTION_RULES.has(value?.detectionRule) ? value.detectionRule : null;
    if (path) diagnostic.path = path;
    if (dependency) diagnostic.dependency = dependency;
    if (reason) diagnostic.reason = reason;
    if (referenceId) diagnostic.referenceId = referenceId;
    if (profileIssueCode) diagnostic.profileIssueCode = profileIssueCode;
    if (profileFields.length) diagnostic.fields = profileFields;
    if (missingSectionIds.length) diagnostic.missingSectionIds = missingSectionIds;
    if (detectionRule) diagnostic.detectionRule = detectionRule;
    return diagnostic;
  }).filter((value) => value.code || value.file || value.path || value.dependency || value.line !== null || value.column !== null);
}

function sanitizeGenerationMetadata({ issueCodes, affectedFiles, validationDiagnostics } = {}) {
  return {
    issueCodes: sanitizeIssueCodes(issueCodes),
    affectedFiles: sanitizeAffectedFiles(affectedFiles),
    validationDiagnostics: sanitizeValidationDiagnostics(validationDiagnostics),
  };
}

const SAFE_BUDGET_FAILURE_TYPES = new Set([
  "protected-reserve-admission-refused",
  "absolute-deadline-expired",
  "provider-timeout-deadline",
]);

function sanitizeBudgetMetadata(value = {}) {
  const result = {};
  if (SAFE_BUDGET_FAILURE_TYPES.has(value.budgetFailureType)) result.budgetFailureType = value.budgetFailureType;
  for (const [source, target] of [
    ["remainingBudgetMs", "remainingBudgetMs"],
    ["requiredBudgetMs", "requiredBudgetMs"],
    ["budgetShortfallMs", "budgetShortfallMs"],
  ]) {
    if (Number.isFinite(value[source]) && value[source] >= 0 && value[source] <= 1700000) result[target] = Math.round(value[source]);
  }
  if (typeof value.admissionReason === "string" && /^[a-z0-9][a-z0-9-]{0,79}$/.test(value.admissionReason)) {
    result.admissionReason = value.admissionReason;
  }
  return result;
}

function safeStackFrames(stack) {
  if (typeof stack !== "string") return [];
  return stack.split("\n").slice(1, 7)
    .map((line) => line.trim())
    .filter((line) => /^at\s/.test(line))
    .map((line) => line
      .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
      .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted-key]")
      .replace(/https?:\/\/[^\s)]+/gi, "[redacted-url]")
      .replace(/[\r\n\u0000-\u001f]/g, " ")
      .slice(0, 240));
}

function buildGenerationDiagnostic(error, { stage, status, expected = false } = {}) {
  const diagnostic = {
    stage: safeLabel(stage, "unknown"),
    errorType: safeLabel(error?.name, "Error"),
    errorCode: safeLabel(error?.code, "UNKNOWN"),
    httpStatus: Number.isInteger(status) ? status : 500,
    generationId: safeLabel(error?.generationId, "unknown"),
    phase: safeLabel(error?.phase, "unknown"),
    upstreamStatus: Number.isInteger(error?.upstreamStatus) ? error.upstreamStatus : null,
    providerErrorCategory: safeLabel(error?.providerErrorCategory, "unknown"),
    providerMessage: safeProviderMessage(error?.providerMessage),
    ...sanitizeGenerationMetadata(error),
    ...sanitizeBudgetMetadata(error),
  };
  if (!expected) diagnostic.stack = safeStackFrames(error?.stack);
  return diagnostic;
}

function safeProviderMessage(value) {
  const allowed = new Set([
    "The provider request could not be completed.",
    "Provider quota or rate limit reached.",
    "Provider authentication or permission was rejected.",
    "The configured provider model was not found or is unavailable.",
    "The provider request exceeded the model context limit.",
    "The provider reported a server-side failure.",
    "The provider rejected the generation request.",
    "The provider response did not contain generated content.",
    "The provider response content was not valid JSON.",
    "The provider stopped before completing the JSON output because it reached its token limit.",
    "The provider filtered the generated response.",
    "The provider returned an unexpected response format.",
    "The provider request timed out.",
  ]);
  return allowed.has(value) ? value : null;
}

module.exports = {
  buildGenerationDiagnostic,
  safeStackFrames,
  sanitizeAssetUsageDiagnostics,
  sanitizeUnknownFileDependencyDiagnostics,
  sanitizeGenerationMetadata,
  sanitizeBudgetMetadata,
};
