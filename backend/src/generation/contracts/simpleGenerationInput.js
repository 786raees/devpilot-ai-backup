const {
  validateGenerationPlan,
  generationPlanRequiresBackend,
} = require("../planning/generationPlan");
const {
  validateGenerationManifest,
  getStagedGenerationLimits,
} = require("../../services/projectGenerationService");

const SIMPLE_GENERATION_INPUT_VERSION = 1;
const MAX_SIMPLE_GENERATION_INPUT_BYTES = 128 * 1024;
const MAX_SIMPLE_GENERATION_FAILURE_CODES = 12;
const MAX_SIMPLE_GENERATION_REFERENCES = 20;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonicalize(value[key])]),
  );
}

function cloneValue(value) {
  return canonicalize(value);
}

function boundedIssueCodes(values = [], fallback = "SIMPLE_GENERATION_INPUT_INVALID") {
  const codes = [...new Set((Array.isArray(values) ? values : [])
    .filter((value) => typeof value === "string" && /^[A-Z0-9_]{1,80}$/.test(value)))]
    .slice(0, MAX_SIMPLE_GENERATION_FAILURE_CODES);
  return codes.length ? codes : [fallback];
}

function failure(code, issueCodes = []) {
  return {
    valid: false,
    error: {
      code,
      issueCodes: boundedIssueCodes(issueCodes, code),
    },
  };
}

function referenceIdentity(reference, index) {
  const candidate = reference?.assetId || reference?.inspirationId;
  return typeof candidate === "string" && candidate.trim()
    ? candidate.trim().slice(0, 160)
    : `reference-${index + 1}`;
}

function normalizeReferences(references) {
  return (Array.isArray(references) ? references : [])
    .filter((reference) => isPlainObject(reference))
    .map((reference, index) => ({
      id: referenceIdentity(reference, index),
      role: typeof reference.role === "string" ? reference.role.trim().slice(0, 80) : "visual-inspiration",
      purpose: typeof reference.purpose === "string" ? reference.purpose.trim().slice(0, 160) : "design-reference",
      placement: typeof reference.placement === "string" ? reference.placement.trim().slice(0, 160) : "ai",
      ...(typeof reference.placementDetails === "string"
        ? { placementDetails: reference.placementDetails.trim().slice(0, 240) }
        : {}),
      ...(typeof reference.instructions === "string"
        ? { instructions: reference.instructions.trim().slice(0, 240) }
        : {}),
    }))
    .filter((reference) => reference.role === "visual-inspiration")
    .slice(0, MAX_SIMPLE_GENERATION_REFERENCES);
}

function planProjection(plan) {
  return {
    version: plan.version,
    purpose: cloneValue(plan.purpose),
    audience: cloneValue(plan.audience),
    pages: cloneValue(plan.pages),
    navigation: cloneValue(plan.navigation),
    features: cloneValue(plan.features),
    backendRequirements: cloneValue(plan.backendRequirements),
    backendCapabilities: cloneValue(plan.backendCapabilities),
    responsive: cloneValue(plan.responsive),
    assetAssignments: cloneValue(plan.assetAssignments),
    acceptanceCriteria: cloneValue(plan.acceptanceCriteria),
    scope: cloneValue(plan.scope),
  };
}

function requirementsProjection(requirements = {}, plan) {
  return {
    projectType: typeof requirements.projectType === "string" ? requirements.projectType.trim().slice(0, 160) : "",
    pages: plan.pages.map((page) => page.name),
    features: plan.features.map((feature) => feature.name),
    devices: [...plan.responsive.targets],
  };
}

function stageAProjection(manifest, orderedFiles, requiresBackend) {
  const project = {
    name: manifest.project.name,
    summary: manifest.project.summary,
    stack: [...manifest.project.stack],
    entrypoints: { ...manifest.project.entrypoints },
  };
  const packageConfiguration = {
    frontendDependencies: cloneValue(manifest.packageConfiguration.frontendDependencies),
    ...(requiresBackend
      ? { backendDependencies: cloneValue(manifest.packageConfiguration.backendDependencies) }
      : {}),
  };
  return {
    schemaVersion: manifest.schemaVersion,
    project,
    packageConfiguration,
    designProfiles: cloneValue(manifest.designProfiles),
    sharedContracts: manifest.sharedContracts,
    files: manifest.files.map((file) => ({
      path: file.path,
      language: file.language,
      purpose: file.purpose,
      dependencies: [...file.dependencies],
      assetIds: [...file.assetIds],
    })),
    pageOwnership: cloneValue(manifest.pageOwnership),
    visualSpecification: cloneValue(manifest.visualSpecification),
    ...(Object.prototype.hasOwnProperty.call(manifest, "layoutIslands")
      ? { layoutIslands: cloneValue(manifest.layoutIslands) }
      : {}),
    declaredPaths: manifest.files.map((file) => file.path),
    generationOrder: orderedFiles.map((file) => file.path),
  };
}

function planManifestAlignment(plan, manifest, requiresBackend) {
  const issues = [];
  const expectedPages = new Set(plan.pages.map((page) => page.name.toLowerCase()));
  const plannedPages = new Set((manifest.visualSpecification?.pages || [])
    .map((page) => typeof page?.page === "string" ? page.page.trim().toLowerCase() : "")
    .filter(Boolean));
  if (expectedPages.size !== plannedPages.size || [...expectedPages].some((page) => !plannedPages.has(page))) {
    issues.push("PLAN_MANIFEST_PAGE_COVERAGE_MISMATCH");
  }
  const manifestRequiresBackend = Object.prototype.hasOwnProperty.call(manifest.project.entrypoints || {}, "backend");
  if (manifestRequiresBackend !== requiresBackend) issues.push("PLAN_MANIFEST_BACKEND_SCOPE_MISMATCH");
  const declaredPaths = new Set(manifest.files.map((file) => file.path));
  for (const entrypoint of Object.values(manifest.project.entrypoints || {})) {
    if (!declaredPaths.has(entrypoint)) issues.push("PLAN_MANIFEST_ENTRYPOINT_MISMATCH");
  }
  return [...new Set(issues)];
}

/**
 * Converts already validated semantic planning and Stage A physical planning
 * into the bounded input contract reserved for the future simple executor.
 * This adapter never calls a provider and never produces source files.
 */
function createSimpleGenerationInput({
  generationPlan,
  stageAManifest,
  context = {},
  limits = null,
  maxSerializedBytes = MAX_SIMPLE_GENERATION_INPUT_BYTES,
} = {}) {
  try {
    const planCheck = validateGenerationPlan(generationPlan);
    if (!planCheck.valid) return failure("INVALID_GENERATION_PLAN", planCheck.issues);
    if (!isPlainObject(stageAManifest)) return failure("INVALID_STAGE_A_MANIFEST");

    const requiresBackend = generationPlanRequiresBackend(generationPlan);
    if (typeof requiresBackend !== "boolean") return failure("INVALID_GENERATION_PLAN");

    const visualReferences = normalizeReferences(context.visualReferences);
    if (!visualReferences.length) return failure("MISSING_MANDATORY_INSPIRATION");

    const validationContext = { ...context, generationPlan };
    const effectiveLimits = limits || getStagedGenerationLimits(validationContext);
    const manifestCheck = validateGenerationManifest(
      stageAManifest,
      validationContext,
      effectiveLimits,
      {
        requireDesignPlan: true,
        rejectUnexpectedBackendScope: !requiresBackend,
      },
    );
    if (!manifestCheck.valid) return failure("INVALID_STAGE_A_MANIFEST", manifestCheck.issues);
    if (!Array.isArray(manifestCheck.orderedFiles)
      || manifestCheck.orderedFiles.length !== stageAManifest.files.length) {
      return failure("INCOMPLETE_STAGE_A_ORDER");
    }

    const alignmentIssues = planManifestAlignment(generationPlan, stageAManifest, requiresBackend);
    if (alignmentIssues.length) return failure("INCONSISTENT_PLAN_MANIFEST", alignmentIssues);

    const value = canonicalize({
      adapterVersion: SIMPLE_GENERATION_INPUT_VERSION,
      contract: {
        kind: requiresBackend ? "mern" : "frontend-only",
        requiresBackend,
        inspirationRequired: true,
        optionalFeaturesAllowed: true,
        responsiveTargets: [...generationPlan.responsive.targets],
      },
      requirements: requirementsProjection(context.requirements, generationPlan),
      inspiration: {
        required: true,
        references: visualReferences,
      },
      generationPlan: planProjection(generationPlan),
      stageA: stageAProjection(stageAManifest, manifestCheck.orderedFiles, requiresBackend),
    });
    const serialized = JSON.stringify(value);
    const serializedBytes = Buffer.byteLength(serialized, "utf8");
    if (!Number.isInteger(maxSerializedBytes)
      || maxSerializedBytes < 1
      || serializedBytes > maxSerializedBytes) {
      return failure("SIMPLE_GENERATION_INPUT_TOO_LARGE");
    }
    return { valid: true, value };
  } catch {
    return failure("SIMPLE_GENERATION_INPUT_INVALID");
  }
}

module.exports = {
  SIMPLE_GENERATION_INPUT_VERSION,
  MAX_SIMPLE_GENERATION_INPUT_BYTES,
  createSimpleGenerationInput,
};
