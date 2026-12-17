const {
  normalizeDesignSystemArtifact,
  validateDesignSystemArtifact,
} = require("./designSystemArtifact");

const PERSISTED_DESIGN_ARTIFACT_VERSION = 1;
const MAX_PERSISTED_DESIGN_ARTIFACT_BYTES = 16384;
const MAX_PROFILES = 12;
const MAX_PROFILE_STRING_LENGTH = 420;
const MAX_PROFILE_LIST_ITEMS = 24;
const PROFILE_FIELDS = [
  "referenceId",
  "purpose",
  "placement",
  "placementDetails",
  "customPurpose",
  "instructions",
  "palette",
  "contrast",
  "typography",
  "navigation",
  "composition",
  "spacing",
  "components",
  "imageTreatment",
  "mood",
  "distinctiveFeatures",
];
const REQUIRED_PROFILE_FIELDS = [
  "referenceId",
  "purpose",
  "placement",
  "contrast",
  "typography",
  "navigation",
  "composition",
  "spacing",
  "components",
  "imageTreatment",
  "mood",
];

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeText(value, limit = MAX_PROFILE_STRING_LENGTH) {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (normalized.length > limit) return null;
  if (!normalized) return "";
  if (/(?:javascript:|data:|<\/?script\b|\b(?:require|import|fetch|process\.env)\s*\()/i.test(normalized)) return null;
  return normalized;
}

function safeTextList(value) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_PROFILE_LIST_ITEMS) return null;
  const normalized = value.map((item) => safeText(item)).filter(Boolean);
  return normalized.length === value.length ? normalized : null;
}

function normalizeProfile(profile) {
  if (!isPlainObject(profile)) return null;
  const normalized = {};
  for (const key of PROFILE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(profile, key)) continue;
    const value = ["palette", "distinctiveFeatures"].includes(key)
      ? safeTextList(profile[key])
      : safeText(profile[key]);
    if (value === null) return null;
    normalized[key] = value;
  }
  if (REQUIRED_PROFILE_FIELDS.some((key) => typeof normalized[key] !== "string")) return null;
  if (!Array.isArray(normalized.palette) || !normalized.palette.length
    || !Array.isArray(normalized.distinctiveFeatures) || !normalized.distinctiveFeatures.length) return null;
  return normalized;
}

function withinBound(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8") <= MAX_PERSISTED_DESIGN_ARTIFACT_BYTES;
  } catch {
    return false;
  }
}

function validatePersistedDesignArtifact(value) {
  if (!isPlainObject(value) || value.version !== PERSISTED_DESIGN_ARTIFACT_VERSION
    || !["staged-visual-specification", "whole-project-design-profiles"].includes(value.source)
    || !withinBound(value)) return { valid: false };
  const allowedKeys = value.source === "staged-visual-specification"
    ? ["version", "source", "visualSpecification"]
    : ["version", "source", "designProfiles"];
  if (Object.keys(value).some((key) => !allowedKeys.includes(key)) || Object.keys(value).length !== allowedKeys.length) return { valid: false };
  if (value.source === "staged-visual-specification") {
    const result = validateDesignSystemArtifact(value.visualSpecification);
    return { valid: result.valid, diagnostics: result.diagnostics };
  }
  const profiles = Array.isArray(value.designProfiles) ? value.designProfiles : [];
  return {
    valid: profiles.length > 0 && profiles.length <= MAX_PROFILES && profiles.every((profile) => normalizeProfile(profile)),
  };
}

function normalizePersistedDesignArtifact({ value, visualSpecification, designProfiles, context = {} } = {}) {
  const requestedPages = context.requirements?.pages;
  const showcaseMode = context.showcaseMode === true;
  if (value !== undefined) {
    if (!isPlainObject(value)) return null;
    if (value.source === "staged-visual-specification") {
      const normalized = normalizeDesignSystemArtifact({
        visualSpecification: value.visualSpecification,
        generationPlan: context.generationPlan,
        requestedPages,
        showcaseMode,
      }).artifact;
      if (!normalized) return null;
      const candidate = { version: PERSISTED_DESIGN_ARTIFACT_VERSION, source: value.source, visualSpecification: normalized };
      return validatePersistedDesignArtifact(candidate).valid && withinBound(candidate) ? candidate : null;
    }
    if (value.source === "whole-project-design-profiles" && Array.isArray(value.designProfiles)) {
      const profiles = value.designProfiles.slice(0, MAX_PROFILES).map(normalizeProfile);
      const candidate = { version: PERSISTED_DESIGN_ARTIFACT_VERSION, source: value.source, designProfiles: profiles };
      return profiles.length === value.designProfiles.length && profiles.every(Boolean)
        && validatePersistedDesignArtifact(candidate).valid && withinBound(candidate) ? candidate : null;
    }
    return null;
  }

  if (visualSpecification !== undefined && visualSpecification !== null) {
    const normalized = normalizeDesignSystemArtifact({
      visualSpecification,
      generationPlan: context.generationPlan,
      requestedPages,
      showcaseMode,
    }).artifact;
    if (normalized) {
      const candidate = { version: PERSISTED_DESIGN_ARTIFACT_VERSION, source: "staged-visual-specification", visualSpecification: normalized };
      if (validatePersistedDesignArtifact(candidate).valid && withinBound(candidate)) return candidate;
    }
  }

  if (!Array.isArray(designProfiles) || !designProfiles.length || designProfiles.length > MAX_PROFILES) return null;
  const profiles = designProfiles.map(normalizeProfile);
  if (profiles.some((profile) => !profile)) return null;
  const candidate = { version: PERSISTED_DESIGN_ARTIFACT_VERSION, source: "whole-project-design-profiles", designProfiles: profiles };
  return validatePersistedDesignArtifact(candidate).valid && withinBound(candidate) ? candidate : null;
}

module.exports = {
  MAX_PERSISTED_DESIGN_ARTIFACT_BYTES,
  PERSISTED_DESIGN_ARTIFACT_VERSION,
  normalizePersistedDesignArtifact,
  validatePersistedDesignArtifact,
};
