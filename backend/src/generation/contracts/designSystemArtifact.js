const ARTIFACT_VERSION = 1;
const MAX_PAGES = 12;
const MAX_SECTIONS_PER_PAGE = 12;
const MAX_MEDIA_SLOTS = 24;
const MAX_STRING_LENGTH = 420;
const MAX_ARTIFACT_BYTES = 12288;

const SITE_IDENTITY_KEYS = ["category", "audience", "visualDirection", "designCharacter"];
const DESIGN_SYSTEM_KEYS = ["colors", "typography", "spacing", "layout", "componentPatterns", "visualMotifs"];
const COLOR_KEYS = ["primary", "secondary", "background", "surface"];
const SHELL_KEYS = ["headerOwner", "footerOwner", "navigation", "layoutConventions"];
const RESPONSIVE_KEYS = ["navigation", "hero", "multiColumn", "imagery", "mobileComposition"];
const MOTION_KEYS = ["hover", "focus", "transitions", "entrance", "scroll", "navigation", "interactions", "reducedMotion"];
const SECTION_KEYS = ["id", "purpose", "layout", "content", "treatment"];
const HERO_KEYS = ["page", "layout", "hierarchy", "cta", "visualTreatment", "mediaType", "worksWithoutPhotography"];
const MEDIA_KEYS = ["page", "sectionId", "needed", "purpose", "subject", "placement", "aspectRatio", "assetId", "assetPurpose", "worksWithoutPhotography"];

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value, keys) {
  return isPlainObject(value)
    && Object.keys(value).length === keys.length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
    && Object.keys(value).every((key) => keys.includes(key));
}

function validString(value, limit = MAX_STRING_LENGTH) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= limit;
}

function validStringList(value, maxItems = 12) {
  return Array.isArray(value)
    && value.length <= maxItems
    && value.every((item) => validString(item));
}

function addDiagnostic(diagnostics, code, path, reason) {
  diagnostics.push({ code, path, reason });
}

function validateDesignSystemArtifact(artifact, { requestedPages = [], showcaseMode = false } = {}) {
  const diagnostics = [];
  const add = (code, path, reason) => addDiagnostic(diagnostics, code, path, reason);

  if (!isPlainObject(artifact)) {
    add("INVALID_DESIGN_SYSTEM_ARTIFACT", "artifact", "The design-system artifact must be an object.");
    return { valid: false, diagnostics };
  }
  const topLevelKeys = ["version", "siteIdentity", "designSystem", "sharedShell", "responsive", "pages", "hero", "media", "motion"];
  if (!exactKeys(artifact, topLevelKeys)) {
    add("INVALID_DESIGN_SYSTEM_ARTIFACT", "artifact", "The artifact contains an incomplete or unsupported top-level structure.");
  }
  if (artifact.version !== ARTIFACT_VERSION) {
    add("INVALID_DESIGN_SYSTEM_VERSION", "artifact.version", "The artifact version is not supported.");
  }

  if (!exactKeys(artifact.siteIdentity, SITE_IDENTITY_KEYS)
    || SITE_IDENTITY_KEYS.some((key) => !validString(artifact.siteIdentity?.[key]))) {
    add("INVALID_DESIGN_SYSTEM_IDENTITY", "artifact.siteIdentity", "All site identity fields are required.");
  }

  if (!exactKeys(artifact.designSystem, DESIGN_SYSTEM_KEYS)
    || !exactKeys(artifact.designSystem?.colors, COLOR_KEYS)
    || COLOR_KEYS.some((key) => !validString(artifact.designSystem?.colors?.[key], 180))
    || !validString(artifact.designSystem?.typography)
    || !validString(artifact.designSystem?.spacing)
    || !validString(artifact.designSystem?.layout)
    || !validStringList(artifact.designSystem?.componentPatterns)
    || !validStringList(artifact.designSystem?.visualMotifs)) {
    add("INVALID_DESIGN_SYSTEM_TOKENS", "artifact.designSystem", "Design tokens and visual conventions are incomplete.");
  }

  for (const [key, keys, code] of [
    ["sharedShell", SHELL_KEYS, "MISSING_DESIGN_SYSTEM_SHELL"],
    ["responsive", RESPONSIVE_KEYS, "MISSING_DESIGN_SYSTEM_RESPONSIVE"],
    ["motion", MOTION_KEYS, "INVALID_DESIGN_SYSTEM_MOTION"],
  ]) {
    if (!exactKeys(artifact[key], keys) || keys.some((field) => !validString(artifact[key]?.[field]))) {
      add(code, `artifact.${key}`, `The ${key} contract is incomplete.`);
    }
  }

  const pages = Array.isArray(artifact.pages) ? artifact.pages : [];
  if (!pages.length || pages.length > MAX_PAGES) {
    add("INVALID_DESIGN_SYSTEM_PAGES", "artifact.pages", "The artifact must contain a bounded page composition.");
  }
  const pageNames = new Map();
  const sectionIdsByPage = new Map();
  for (const page of pages) {
    if (!exactKeys(page, ["page", "sections"]) || !validString(page.page, 120)
      || !Array.isArray(page.sections) || !page.sections.length || page.sections.length > MAX_SECTIONS_PER_PAGE) {
      add("INVALID_DESIGN_SYSTEM_PAGE", "artifact.pages", "Each page needs an identity and ordered sections.");
      continue;
    }
    const pageKey = page.page.trim().toLowerCase();
    if (pageNames.has(pageKey)) {
      add("DUPLICATE_DESIGN_SYSTEM_PAGE", "artifact.pages", "Page identities must be unique.");
      continue;
    }
    pageNames.set(pageKey, page.page);
    const sectionIds = new Set();
    for (const section of page.sections) {
      if (!exactKeys(section, SECTION_KEYS) || SECTION_KEYS.some((key) => !validString(section[key]))) {
        add("INVALID_DESIGN_SYSTEM_SECTION", `artifact.pages.${page.page}.sections`, "Each section needs bounded composition fields.");
        continue;
      }
      if (sectionIds.has(section.id)) {
        add("DUPLICATE_DESIGN_SYSTEM_SECTION", `artifact.pages.${page.page}.sections`, "Section IDs must be unique within a page.");
      }
      sectionIds.add(section.id);
    }
    sectionIdsByPage.set(pageKey, sectionIds);
  }

  const requested = Array.isArray(requestedPages)
    ? requestedPages.filter((page) => typeof page === "string" && page.trim()).map((page) => page.trim())
    : [];
  if (requested.length) {
    const requestedKeys = new Set(requested.map((page) => page.toLowerCase()));
    if (pageNames.size !== requestedKeys.size || [...requestedKeys].some((page) => !pageNames.has(page))) {
      add("DESIGN_SYSTEM_PAGE_COVERAGE_INVALID", "artifact.pages", "Every requested page must have one composition.");
    }
  }
  if (showcaseMode && pageNames.size !== 1) {
    add("SHOWCASE_DESIGN_SYSTEM_SCOPE_INVALID", "artifact.pages", "Showcase mode requires exactly one public page.");
  }

  if (!exactKeys(artifact.hero, HERO_KEYS) || !validString(artifact.hero?.page, 120)
    || !pageNames.has(artifact.hero?.page?.trim().toLowerCase())
    || HERO_KEYS.filter((key) => key !== "page" && key !== "mediaType" && key !== "worksWithoutPhotography")
      .some((key) => !validString(artifact.hero?.[key]))
    || typeof artifact.hero?.mediaType !== "string"
    || typeof artifact.hero?.worksWithoutPhotography !== "boolean") {
    add("INVALID_DESIGN_SYSTEM_HERO", "artifact.hero", "The hero contract must reference a planned page and preserve its hierarchy.");
  }

  const media = Array.isArray(artifact.media) ? artifact.media : [];
  if (media.length > MAX_MEDIA_SLOTS) {
    add("INVALID_DESIGN_SYSTEM_MEDIA", "artifact.media", "Media assignments exceed the bounded artifact limit.");
  }
  for (const slot of media) {
    const pageKey = typeof slot?.page === "string" ? slot.page.trim().toLowerCase() : "";
    const sectionIds = sectionIdsByPage.get(pageKey);
    if (!exactKeys(slot, MEDIA_KEYS)
      || !validString(slot.page, 120)
      || !pageNames.has(pageKey)
      || !validString(slot.sectionId, 120)
      || (slot.sectionId !== "hero" && !sectionIds?.has(slot.sectionId))
      || typeof slot.needed !== "boolean"
      || !validString(slot.purpose)
      || !validString(slot.subject)
      || !validString(slot.placement, 320)
      || !validString(slot.aspectRatio, 80)
      || (slot.assetId !== null && !validString(slot.assetId))
      || (slot.assetPurpose !== null && !validString(slot.assetPurpose))
      || ((slot.assetId === null) !== (slot.assetPurpose === null))
      || typeof slot.worksWithoutPhotography !== "boolean"
      || ["design-reference", "requirements-document"].includes(String(slot.assetPurpose || "").toLowerCase())) {
      add("INVALID_DESIGN_SYSTEM_MEDIA", "artifact.media", "Media assignments must reference planned sections and remain renderable-asset safe.");
    }
  }

  return { valid: diagnostics.length === 0, diagnostics };
}

function cloneArtifact(value) {
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized, "utf8") > MAX_ARTIFACT_BYTES) return null;
  return JSON.parse(serialized);
}

function normalizeDesignSystemArtifact({ visualSpecification, generationPlan, requestedPages, showcaseMode } = {}) {
  // GenerationPlan is intentionally advisory. It cannot fill or override the
  // authoritative normalized Stage A visual specification.
  void generationPlan;
  try {
    const artifact = cloneArtifact(visualSpecification);
    if (!artifact) {
      return {
        artifact: null,
        diagnostics: [{ code: "DESIGN_SYSTEM_ARTIFACT_TOO_LARGE", path: "visualSpecification", reason: "The normalized design artifact exceeds its bounded size." }],
      };
    }
    const validation = validateDesignSystemArtifact(artifact, { requestedPages, showcaseMode });
    return { artifact: validation.valid ? artifact : null, diagnostics: validation.diagnostics };
  } catch {
    return {
      artifact: null,
      diagnostics: [{ code: "INVALID_DESIGN_SYSTEM_ARTIFACT", path: "visualSpecification", reason: "The normalized design artifact could not be safely represented." }],
    };
  }
}

module.exports = {
  ARTIFACT_VERSION,
  normalizeDesignSystemArtifact,
  validateDesignSystemArtifact,
};
