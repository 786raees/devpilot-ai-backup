const STAGED_INTEGRATION_FLAG = "GENERATION_STAGED_INTEGRATION_ENABLED";
const GENERATION_RUNTIME_TARGETS = Object.freeze({
  LOCAL: "local",
  HOSTED: "hosted",
  UNKNOWN: "unknown",
});
const GENERATION_RUNTIME_PROFILE_FLAG = "GENERATION_RUNTIME_PROFILE";
const GENERATION_TOTAL_TIMEOUT_FLAG = "GENERATION_TOTAL_TIMEOUT_MS";
const DEFAULT_GENERATION_BUDGET_MS = 270000;
const MAX_LOCAL_GENERATION_BUDGET_MS = 1700000;
const LOCAL_GENERATION_HTTP_TIMEOUT_MARGIN_MS = 10000;
const MAX_LOCAL_GENERATION_HTTP_TIMEOUT_MS = 1710000;

let generationRuntimeTarget = GENERATION_RUNTIME_TARGETS.UNKNOWN;

function isStagedIntegrationEnabled() {
  return String(process.env[STAGED_INTEGRATION_FLAG] || "").trim().toLowerCase() === "true";
}

function setGenerationRuntimeTarget(target) {
  if (target === GENERATION_RUNTIME_TARGETS.LOCAL || target === GENERATION_RUNTIME_TARGETS.HOSTED) {
    generationRuntimeTarget = target;
  } else {
    generationRuntimeTarget = GENERATION_RUNTIME_TARGETS.UNKNOWN;
  }
}

function isHostedRuntimeMarkerPresent() {
  return Boolean(String(process.env.VERCEL || "").trim() || String(process.env.VERCEL_ENV || "").trim());
}

function getGenerationRuntimeTarget() {
  if (isHostedRuntimeMarkerPresent()) return GENERATION_RUNTIME_TARGETS.HOSTED;
  return generationRuntimeTarget;
}

function isRecognizedLocalRuntime() {
  return getGenerationRuntimeTarget() === GENERATION_RUNTIME_TARGETS.LOCAL;
}

function isLocalExtendedGenerationProfile() {
  return isRecognizedLocalRuntime()
    && String(process.env[GENERATION_RUNTIME_PROFILE_FLAG] || "").trim().toLowerCase() === "local-extended"
    && Number(process.env[GENERATION_TOTAL_TIMEOUT_FLAG]) === MAX_LOCAL_GENERATION_BUDGET_MS;
}

function getGenerationBudgetCeiling() {
  return isLocalExtendedGenerationProfile() ? MAX_LOCAL_GENERATION_BUDGET_MS : DEFAULT_GENERATION_BUDGET_MS;
}

function getGenerationBudgetMs() {
  const value = Number(process.env[GENERATION_TOTAL_TIMEOUT_FLAG]);
  if (!Number.isInteger(value) || value <= 0 || value > MAX_LOCAL_GENERATION_BUDGET_MS) return DEFAULT_GENERATION_BUDGET_MS;
  if (value === MAX_LOCAL_GENERATION_BUDGET_MS) return isLocalExtendedGenerationProfile() ? value : DEFAULT_GENERATION_BUDGET_MS;
  if (String(process.env[GENERATION_RUNTIME_PROFILE_FLAG] || "").trim()) return DEFAULT_GENERATION_BUDGET_MS;
  return value <= DEFAULT_GENERATION_BUDGET_MS ? value : DEFAULT_GENERATION_BUDGET_MS;
}

function getLocalGenerationHttpRequestTimeoutMs(generationBudgetMs = getGenerationBudgetMs()) {
  const budget = Number.isInteger(generationBudgetMs) && generationBudgetMs > 0
    ? generationBudgetMs
    : DEFAULT_GENERATION_BUDGET_MS;
  return Math.min(
    MAX_LOCAL_GENERATION_HTTP_TIMEOUT_MS,
    Math.max(300000, budget + LOCAL_GENERATION_HTTP_TIMEOUT_MARGIN_MS),
  );
}

module.exports = {
  STAGED_INTEGRATION_FLAG,
  isStagedIntegrationEnabled,
  GENERATION_RUNTIME_TARGETS,
  GENERATION_RUNTIME_PROFILE_FLAG,
  GENERATION_TOTAL_TIMEOUT_FLAG,
  DEFAULT_GENERATION_BUDGET_MS,
  MAX_LOCAL_GENERATION_BUDGET_MS,
  LOCAL_GENERATION_HTTP_TIMEOUT_MARGIN_MS,
  MAX_LOCAL_GENERATION_HTTP_TIMEOUT_MS,
  setGenerationRuntimeTarget,
  getGenerationRuntimeTarget,
  isRecognizedLocalRuntime,
  getGenerationBudgetCeiling,
  getGenerationBudgetMs,
  getLocalGenerationHttpRequestTimeoutMs,
};
