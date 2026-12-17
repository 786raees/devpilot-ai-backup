const { createHash } = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const Project = require("../models/Project");
const { persistGenerationRunDiagnostic } = require("./generationRunService");

const MAX_TRACKED_VERIFICATIONS = 256;
const MAX_VIEWPORT_DIAGNOSTICS = 2;
const seenVerificationKeys = new Map();
const latestVerificationByProject = new Map();
let nextVerificationSequence = 0;

function hashGeneratedFiles(files) {
  const canonicalFiles = (Array.isArray(files) ? files : []).map((file) => ({
    path: typeof file?.path === "string" ? file.path : "",
    language: typeof file?.language === "string" ? file.language : "",
    content: typeof file?.content === "string" ? file.content : "",
  }));
  return createHash("sha256").update(JSON.stringify(canonicalFiles), "utf8").digest("hex");
}

function boundedGenerationId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(value) ? value : "";
}

function boundedProjectId(value) {
  return typeof value === "string" && /^[A-Za-z0-9]{1,80}$/.test(value) ? value : "";
}

function trackVerification(key, sequence, projectId) {
  seenVerificationKeys.set(key, sequence);
  while (seenVerificationKeys.size > MAX_TRACKED_VERIFICATIONS) {
    seenVerificationKeys.delete(seenVerificationKeys.keys().next().value);
  }
  latestVerificationByProject.set(projectId, sequence);
  while (latestVerificationByProject.size > MAX_TRACKED_VERIFICATIONS) {
    latestVerificationByProject.delete(latestVerificationByProject.keys().next().value);
  }
}

function isLatestVerification(projectId, sequence) {
  return latestVerificationByProject.get(projectId) === sequence;
}

function viewportIssueCodes(viewport = {}) {
  const issueCodes = [];
  if (viewport.error) issueCodes.push("BROWSER_VIEWPORT_ERROR");
  if (viewport.horizontalOverflow) issueCodes.push("BROWSER_HORIZONTAL_OVERFLOW");
  if (Number(viewport.failedImageCount) > 0) issueCodes.push("BROWSER_FAILED_IMAGES");
  if (Array.isArray(viewport.layoutBoundViolations) && viewport.layoutBoundViolations.length) issueCodes.push("BROWSER_LAYOUT_BOUNDS");
  if (viewport.navigation && viewport.navigation.status !== "visible") issueCodes.push("BROWSER_NAVIGATION_UNAVAILABLE");
  if (viewport.primaryCta && viewport.primaryCta.status !== "visible") issueCodes.push("BROWSER_PRIMARY_CTA_UNAVAILABLE");
  if (Array.isArray(viewport.runtimeErrors) && viewport.runtimeErrors.length) issueCodes.push("BROWSER_RUNTIME_ERRORS");
  if (Array.isArray(viewport.consoleErrors) && viewport.consoleErrors.length) issueCodes.push("BROWSER_CONSOLE_ERRORS");
  if (Array.isArray(viewport.failedRequests) && viewport.failedRequests.length) issueCodes.push("BROWSER_FAILED_REQUESTS");
  if (Array.isArray(viewport.responseFailures) && viewport.responseFailures.length) issueCodes.push("BROWSER_RESPONSE_FAILURES");
  if (viewport.mounted === false) issueCodes.push("BROWSER_PREVIEW_NOT_MOUNTED");
  return [...new Set(issueCodes)].slice(0, 8);
}

function verificationEvent(result = {}, { generationId = "", generatedFilesHash = "" } = {}) {
  const status = result.outcome === "passed"
    ? "success"
    : result.outcome === "advisory"
      ? "partial"
      : "unknown";
  const issueCodes = [`BROWSER_VERIFICATION_${status.toUpperCase()}`];
  for (const viewport of (Array.isArray(result.viewports) ? result.viewports : []).slice(0, MAX_VIEWPORT_DIAGNOSTICS)) {
    const name = typeof viewport?.name === "string" ? viewport.name.toUpperCase().replace(/[^A-Z0-9]+/g, "_") : "UNKNOWN";
    const viewportOutcome = ["passed", "advisory", "inconclusive"].includes(viewport?.outcome) ? viewport.outcome : "inconclusive";
    issueCodes.push(`BROWSER_VERIFICATION_${name}_${viewportOutcome.toUpperCase()}`);
  }
  return {
    kind: "validation",
    phase: "browser-verification",
    event: "completed",
    scope: "browser-verification",
    outcome: status,
    durationMs: Number.isFinite(result.durationMs) ? result.durationMs : null,
    errorCode: result.error ? "BROWSER_VERIFICATION_ERROR" : null,
    verificationVersion: Number.isFinite(result.verificationVersion) ? result.verificationVersion : 1,
    verificationGenerationId: generationId,
    generatedFilesHash,
    verifiedAt: new Date().toISOString(),
    verificationOutcome: ["passed", "advisory", "inconclusive"].includes(result.outcome) ? result.outcome : "inconclusive",
    verificationViewports: (Array.isArray(result.viewports) ? result.viewports : [])
      .slice(0, MAX_VIEWPORT_DIAGNOSTICS)
      .map((viewport) => ({
        name: typeof viewport?.name === "string" ? viewport.name : "Unknown",
        outcome: ["passed", "advisory", "inconclusive"].includes(viewport?.outcome) ? viewport.outcome : "inconclusive",
        issueCodes: viewportIssueCodes(viewport),
      })),
    issueCodes,
  };
}

async function loadVerifier() {
  const verifierPath = path.resolve(__dirname, "../../../frontend/e2e/previewBrowserVerifier.js");
  const verifierModule = await import(pathToFileURL(verifierPath).href);
  return verifierModule.verifyGeneratedPreview;
}

async function readCurrentGeneratedFiles(projectModel, projectId, userId) {
  const query = projectModel.findOne({ _id: projectId, user: userId });
  return typeof query?.select === "function" ? query.select("generatedFiles") : query;
}

async function runPreviewVerification({
  projectId,
  userId,
  generationId,
  generatedFilesHash,
  verifier,
  projectModel = Project,
  persistDiagnostic = persistGenerationRunDiagnostic,
  sequence = null,
} = {}) {
  const safeProjectId = boundedProjectId(projectId);
  const safeGenerationId = boundedGenerationId(generationId);
  if (!safeProjectId || !safeGenerationId || typeof generatedFilesHash !== "string" || !/^[a-f0-9]{64}$/i.test(generatedFilesHash)) {
    return { status: "inconclusive", reason: "invalid-input" };
  }
  if (sequence !== null && !isLatestVerification(safeProjectId, sequence)) return { status: "obsolete" };

  let result;
  try {
    const verify = verifier || await loadVerifier();
    result = await verify({
      projectId: safeProjectId,
      generationId: safeGenerationId,
      generatedFilesHash,
    });
  } catch {
    result = { outcome: "inconclusive", durationMs: null, viewports: [] };
  }

  if (sequence !== null && !isLatestVerification(safeProjectId, sequence)) return { status: "obsolete", result };

  let currentProject;
  try {
    currentProject = await readCurrentGeneratedFiles(projectModel, safeProjectId, userId);
  } catch {
    return { status: "inconclusive", reason: "freshness-check-failed", result };
  }
  if (!currentProject || hashGeneratedFiles(currentProject.generatedFiles) !== generatedFilesHash) {
    return { status: "stale", result };
  }
  if (sequence !== null && !isLatestVerification(safeProjectId, sequence)) return { status: "obsolete", result };

  try {
    await persistDiagnostic({
      generationId: safeGenerationId,
      projectId: safeProjectId,
      userId,
      event: verificationEvent(result, { generationId: safeGenerationId, generatedFilesHash }),
    });
  } catch {
    // Verification diagnostics must never affect generated output or status.
  }
  return { status: result?.outcome || "inconclusive", result };
}

function schedulePostGenerationVerification({
  projectId,
  userId,
  generationId,
  generatedFilesHash,
  verifier,
  projectModel = Project,
  persistDiagnostic = persistGenerationRunDiagnostic,
} = {}) {
  const safeProjectId = boundedProjectId(projectId);
  const safeGenerationId = boundedGenerationId(generationId);
  const key = `${safeProjectId}:${safeGenerationId}`;
  if (!safeProjectId || !safeGenerationId || seenVerificationKeys.has(key)) return { scheduled: false };
  const sequence = ++nextVerificationSequence;
  trackVerification(key, sequence, safeProjectId);
  setImmediate(() => {
    runPreviewVerification({ projectId: safeProjectId, userId, generationId: safeGenerationId, generatedFilesHash, verifier, projectModel, persistDiagnostic, sequence })
      .catch(() => {});
  });
  return { scheduled: true, sequence };
}

module.exports = {
  hashGeneratedFiles,
  runPreviewVerification,
  schedulePostGenerationVerification,
  verificationEvent,
};
