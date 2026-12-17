const INDUSTRIES = new Set([
  "Restaurant",
  "Portfolio",
  "SaaS",
  "Healthcare",
  "Education",
  "Ecommerce",
  "Agency",
  "Real Estate",
]);

const STYLES = new Set(["Modern", "Minimal", "Corporate"]);
const PAGES = new Set([
  "Home",
  "About",
  "Services",
  "Pricing",
  "Portfolio",
  "Projects",
  "Blog",
  "FAQ",
  "Contact",
  "Dashboard",
  "Events",
  "Resources",
]);
const FEATURES = new Set([
  "Authentication",
  "CMS",
  "Payment Integration",
  "AI Chat",
  "Admin Panel",
  "Analytics",
  "Notifications",
  "Search",
]);
const DEVICES = new Set(["Desktop", "Tablet", "Mobile"]);
const COLORS = new Map([
  ["Blue", "#2563EB"],
  ["Violet", "#7C3AED"],
  ["Emerald", "#059669"],
  ["Amber", "#D97706"],
  ["Rose", "#E11D48"],
  ["Slate", "#334155"],
  ["Cyan", "#0891B2"],
  ["Orange", "#EA580C"],
]);

const trimString = (value) => typeof value === "string" ? value.trim() : "";

const hasDuplicate = (values) => new Set(values).size !== values.length;

const addIssue = (issues, field, code, message) => {
  issues.push({ field, code, message });
};

const normalizedStringArray = (value) => Array.isArray(value)
  ? value.map((item) => typeof item === "string" ? item.trim() : item)
  : value;

const validateChoiceArray = (issues, field, value, allowed, label, required = true) => {
  if (value === undefined) {
    if (required) addIssue(issues, field, `MISSING_${field.toUpperCase()}`, `Select at least one ${label}.`);
    return;
  }
  if (!Array.isArray(value)) {
    if (!required && value === undefined) return;
    addIssue(issues, field, `INVALID_${field.toUpperCase()}`, `${label} selections must be an array.`);
    return;
  }
  if (value.length === 0) {
    if (!required) return;
    addIssue(issues, field, `MISSING_${field.toUpperCase()}`, `Select at least one ${label}.`);
    return;
  }

  const normalized = normalizedStringArray(value);
  if (normalized.some((item) => typeof item !== "string" || !allowed.has(item))) {
    addIssue(issues, field, `INVALID_${field.toUpperCase()}`, `One or more ${label} selections are not supported.`);
  }
  if (hasDuplicate(normalized)) {
    addIssue(issues, field, `DUPLICATE_${field.toUpperCase()}`, `${label} selections must be unique.`);
  }
};

const parseDesignPreferences = (value) => {
  const preferences = Array.isArray(value)
    ? value.filter((item) => typeof item === "string").map((item) => item.trim())
    : [];
  const fields = {};
  for (const preference of preferences) {
    const match = preference.match(/^(Style|Primary Color|Secondary Color):\s*(.+)$/);
    if (match) fields[match[1]] = match[2].trim();
  }
  return { preferences, fields };
};

const validateDesignPreferences = (issues, value, required = true) => {
  if (value === undefined && !required) return;
  const { preferences, fields } = parseDesignPreferences(value);
  if (!required && (!Array.isArray(value) || value.length === 0)) return;
  if (!Array.isArray(value) || preferences.length !== 3 || new Set(preferences).size !== 3) {
    addIssue(issues, "designPreferences", "INVALID_DESIGN_PREFERENCES", "Style, primary color and secondary color are required.");
    return;
  }

  if (!STYLES.has(fields.Style)) {
    addIssue(issues, "designPreferences", "INVALID_STYLE", "Select a supported design style.");
  }

  for (const field of ["Primary Color", "Secondary Color"]) {
    const match = fields[field]?.match(/^(.+?)\s+\((#[0-9A-Fa-f]{6})\)$/);
    if (!match || COLORS.get(match[1])?.toUpperCase() !== match[2].toUpperCase()) {
      addIssue(issues, "designPreferences", field === "Primary Color" ? "INVALID_PRIMARY_COLOR" : "INVALID_SECONDARY_COLOR", `Select a supported ${field.toLowerCase()}.`);
    }
  }
};

/**
 * Validates the effective persisted project setup against the Requirements UI
 * contract. This intentionally does not apply defaults: missing user choices
 * remain missing and are reported to the caller.
 */
const validateProjectRequirements = (project = {}, {
  allowLegacyEmptyAssets = false,
  allowLegacyEmptyNotes = false,
  requireComplete = true,
  requireInspiration = true,
} = {}) => {
  const issues = [];
  const requirements = project?.requirements && typeof project.requirements === "object"
    ? project.requirements
    : {};
  const projectName = trimString(project?.projectName);
  const audience = trimString(requirements.targetAudience);

  if (requireComplete || Object.prototype.hasOwnProperty.call(project, "projectName")) {
    if (typeof project?.projectName !== "string") addIssue(issues, "projectName", "INVALID_PROJECT_NAME", "Project name must be text.");
    else if (requireComplete && !projectName) addIssue(issues, "projectName", "MISSING_PROJECT_NAME", "Enter a project name.");
  }
  if (requireComplete || Object.prototype.hasOwnProperty.call(requirements, "projectType")) {
    if (requirements.projectType !== undefined && typeof requirements.projectType !== "string") {
      addIssue(issues, "projectType", "INVALID_PROJECT_TYPE", "Industry must be text.");
    } else if (trimString(requirements.projectType) && !INDUSTRIES.has(trimString(requirements.projectType))) {
      addIssue(issues, "projectType", "INVALID_PROJECT_TYPE", "Select a supported industry.");
    } else if (requireComplete && !INDUSTRIES.has(trimString(requirements.projectType))) {
      addIssue(issues, "projectType", "INVALID_PROJECT_TYPE", "Select a supported industry.");
    }
  }
  if (requireComplete || Object.prototype.hasOwnProperty.call(requirements, "targetAudience")) {
    if (requirements.targetAudience !== undefined && requirements.targetAudience !== null && typeof requirements.targetAudience !== "string") {
      addIssue(issues, "targetAudience", "INVALID_TARGET_AUDIENCE", "Target audience must be text.");
    }
    if (requireComplete && audience.length > 240) addIssue(issues, "targetAudience", "TARGET_AUDIENCE_TOO_LONG", "Target audience must be 240 characters or fewer.");
    else if (requireComplete && !audience) addIssue(issues, "targetAudience", "MISSING_TARGET_AUDIENCE", "Enter the target audience.");
  }
  const notes = trimString(requirements.notes);
  const noAdditionalNotes = project?.noAdditionalNotes;
  const notesDecisionProvided = requireComplete
    || Object.prototype.hasOwnProperty.call(requirements, "notes")
    || Object.prototype.hasOwnProperty.call(project, "noAdditionalNotes");
  if (notesDecisionProvided) {
    if (requirements.notes !== undefined && requirements.notes !== null && typeof requirements.notes !== "string") {
      addIssue(issues, "notes", "INVALID_NOTES", "Additional notes must be text.");
    }
    if (noAdditionalNotes !== null && noAdditionalNotes !== undefined && typeof noAdditionalNotes !== "boolean") {
      addIssue(issues, "noAdditionalNotes", "INVALID_NOTES_DECISION", "The no-additional-notes selection is invalid.");
    }
    if (requireComplete && !notes && noAdditionalNotes !== true && !allowLegacyEmptyNotes) {
      addIssue(issues, "notes", "MISSING_NOTES_DECISION", "Enter additional notes or choose No additional notes.");
    }
    if (noAdditionalNotes === true && notes) {
      addIssue(issues, "notes", "NOTES_DECISION_CONFLICT", "Clear additional notes or turn off No additional notes.");
    }
  }
  if (requireComplete || Object.prototype.hasOwnProperty.call(requirements, "designPreferences")) {
    validateDesignPreferences(issues, requirements.designPreferences, requireComplete);
  }
  validateChoiceArray(issues, "pages", requirements.pages, PAGES, "page", requireComplete);
  // Features are optional: an explicit empty list means the user requested no
  // optional feature obligations. Keep validation for malformed or unsupported
  // selections while allowing complete projects to omit feature work.
  validateChoiceArray(issues, "features", requirements.features, FEATURES, "feature", false);
  validateChoiceArray(issues, "devices", requirements.devices, DEVICES, "device", requireComplete);

  if (requireInspiration && requireComplete) {
    if (!Array.isArray(project?.inspirations)) {
      addIssue(issues, "inspirations", "INVALID_INSPIRATIONS", "Inspiration selections must be an array.");
    } else if (project.inspirations.length === 0) {
      addIssue(issues, "inspirations", "MISSING_INSPIRATION", "Select at least one inspiration before continuing.");
    }
  }

  if (requireComplete && project?.showcaseMode === true && Array.isArray(requirements.pages) && requirements.pages.length !== 1) {
    addIssue(issues, "pages", "SHOWCASE_REQUIRES_ONE_PAGE", "Showcase mode supports exactly one public page.");
  }
  if (project?.showcaseMode !== undefined && typeof project.showcaseMode !== "boolean") {
    addIssue(issues, "showcaseMode", "INVALID_SHOWCASE_MODE", "Showcase mode must be a boolean.");
  }

  const requirementAssetIds = requirements.assetIds;
  const selectedAssetIds = Array.isArray(project?.assetSelections)
    ? project.assetSelections.map((item) => item?.assetId).filter(Boolean)
    : project?.assetSelections === undefined ? [] : null;
  const hasRequirementAssets = Array.isArray(requirementAssetIds) && requirementAssetIds.length > 0;
  const hasSelectedAssets = Array.isArray(selectedAssetIds) && selectedAssetIds.length > 0;
  if (requirementAssetIds !== undefined && !Array.isArray(requirementAssetIds)) {
    addIssue(issues, "assets", "INVALID_ASSET_IDS", "Requirement attachments must be an array.");
  }
  if (project?.assetSelections !== undefined && !Array.isArray(project.assetSelections)) {
    addIssue(issues, "assets", "INVALID_ASSET_SELECTIONS", "Asset selections must be an array.");
  }
  const hasAssets = hasRequirementAssets || hasSelectedAssets;
  const assetsSkipped = project?.assetsSkipped;
  const assetDecisionProvided = requireComplete
    || Object.prototype.hasOwnProperty.call(project, "assetsSkipped")
    || Object.prototype.hasOwnProperty.call(requirements, "assetIds")
    || Object.prototype.hasOwnProperty.call(project, "assetSelections");
  if (assetDecisionProvided && assetsSkipped === true && hasAssets) {
    addIssue(issues, "assets", "ASSET_SKIP_CONFLICT", "Skipped assets cannot be combined with selected assets.");
  } else if (requireComplete && assetsSkipped !== true && !hasAssets && !allowLegacyEmptyAssets) {
    addIssue(issues, "assets", "MISSING_ASSET_DECISION", "Upload an asset or choose Skip assets.");
  }
  if (assetsSkipped !== null && assetsSkipped !== undefined && typeof assetsSkipped !== "boolean") {
    addIssue(issues, "assetsSkipped", "INVALID_ASSET_SKIP_STATE", "The asset skip selection is invalid.");
  }

  return {
    valid: issues.length === 0,
    issues,
  };
};

module.exports = {
  validateProjectRequirements,
  REQUIREMENT_OPTIONS: Object.freeze({
    industries: [...INDUSTRIES],
    styles: [...STYLES],
    pages: [...PAGES],
    features: [...FEATURES],
    devices: [...DEVICES],
    colors: Object.fromEntries(COLORS),
  }),
};
