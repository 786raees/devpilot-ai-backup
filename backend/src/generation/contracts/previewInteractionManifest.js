const { validateGenerationPlan } = require("../planning/generationPlan");
const { hashGeneratedFiles } = require("./generatedFilesHash");

const PREVIEW_INTERACTION_MANIFEST_VERSION = 1;
const SUPPORTED_VIEWPORTS = Object.freeze(["Desktop", "Mobile"]);
const MAX_SECTIONS = 32;
const MAX_NAVIGATION = 32;
const MAX_ACTIONS = 2;
const MAX_STRING_LENGTH = 180;
const MAX_SERIALIZED_BYTES = 32 * 1024;
const SAFE_ID = /^[A-Za-z][A-Za-z0-9_-]{0,179}$/;
const SAFE_IDENTITY = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,179}$/;
const SAFE_HASH = /^[a-f0-9]{64}$/i;
const SAFE_ROUTE = /^\/(?!\/)[A-Za-z0-9._~!$&'()*+,;=:@%/?-]{0,179}$/;
const SAFE_ANCHOR = /^#[A-Za-z][A-Za-z0-9_:.-]{0,179}$/;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function bounded(value, fallback = "") {
  return typeof value === "string" ? value.trim().slice(0, MAX_STRING_LENGTH) : fallback;
}

function safeIdentity(value) {
  return typeof value === "string" && SAFE_IDENTITY.test(value) ? value : null;
}

function safeHash(value) {
  return typeof value === "string" && SAFE_HASH.test(value) ? value.toLowerCase() : null;
}

function safeDomId(value) {
  return typeof value === "string" && SAFE_ID.test(value) ? value : null;
}

function safeDestination(value) {
  if (typeof value !== "string" || value.length > MAX_STRING_LENGTH || /\s/.test(value)) return null;
  if (SAFE_ROUTE.test(value)) return { kind: "route", target: value };
  if (SAFE_ANCHOR.test(value)) return { kind: "hash", target: value };
  return null;
}

function sourceText(candidate) {
  return (Array.isArray(candidate?.files) ? candidate.files : [])
    .filter((file) => typeof file?.path === "string" && /^(frontend\/|index\.html$)/.test(file.path))
    .filter((file) => typeof file?.content === "string")
    .map((file) => file.content)
    .join("\n");
}

function supportedDomIds(candidate) {
  const ids = new Set();
  const source = sourceText(candidate);
  const pattern = /\bid\s*=\s*["']([A-Za-z][A-Za-z0-9_:.-]{0,179})["']/g;
  let match;
  while ((match = pattern.exec(source)) !== null) ids.add(match[1]);
  return ids;
}

function hasNativeForm(candidate) {
  return /<form\b/i.test(sourceText(candidate));
}

function hasLocalFormHandler(candidate) {
  const source = sourceText(candidate);
  return /<form\b[\s\S]{0,400}\bonSubmit\s*=/.test(source) && !/\b(?:fetch|axios)\s*\(/.test(source);
}

function manifestKeysValid(value, keys) {
  return isPlainObject(value) && Object.keys(value).every((key) => keys.includes(key));
}

function buildSections(plan, candidate, ids) {
  const sections = [];
  const unsupported = [];
  for (const page of plan.pages) {
    for (const section of page.sections) {
      const anchorId = safeDomId(section.id);
      if (!anchorId || !ids.has(anchorId)) {
        unsupported.push(section.id);
        continue;
      }
      sections.push({
        id: `section-${page.id}-${anchorId}`.slice(0, MAX_STRING_LENGTH),
        pageId: page.id,
        route: page.route,
        anchorId,
        required: true,
      });
    }
  }
  return { sections, unsupported };
}

function buildNavigation(plan) {
  const navigation = [];
  const unsupported = [];
  for (const item of plan.navigation.items) {
    const destination = safeDestination(item.target);
    if (!destination) {
      unsupported.push(item.pageId);
      continue;
    }
    const page = plan.pages.find((candidate) => candidate.id === item.pageId);
    if (!page) {
      unsupported.push(item.pageId);
      continue;
    }
    navigation.push({
      id: `nav-${item.pageId}`.slice(0, MAX_STRING_LENGTH),
      fromRoute: page.route,
      target: destination.target,
      kind: destination.kind,
    });
  }
  return { navigation, unsupported };
}

function buildActions(plan, candidate, ids) {
  const actions = [];
  if (!hasNativeForm(candidate) || !hasLocalFormHandler(candidate)) return actions;
  const contactFeature = plan.features.find((feature) => /\bcontact\s*form\b/i.test(feature.name || ""));
  if (!contactFeature || contactFeature.implementation?.mode === "backend-powered") return actions;
  const formId = [...ids].find((id) => /form|contact/i.test(id));
  if (!formId) return actions;
  actions.push({
    id: "action-local-form",
    kind: "local-form",
    locator: { type: "id", value: formId },
    expectedOutcome: { type: "form-state", value: "success-or-validation-error" },
  });
  return actions;
}

function validatePreviewInteractionManifest(manifest, {
  projectId,
  generationId,
  userId,
  generatedFilesHash,
} = {}) {
  const issues = [];
  if (!manifestKeysValid(manifest, ["version", "projectId", "generationId", "userId", "generatedFilesHash", "viewports", "sections", "navigation", "actions"])) {
    issues.push("MANIFEST_UNKNOWN_PROPERTY");
  }
  if (!isPlainObject(manifest) || manifest.version !== PREVIEW_INTERACTION_MANIFEST_VERSION) issues.push("MANIFEST_VERSION_INVALID");
  if (!safeIdentity(manifest?.projectId)) issues.push("MANIFEST_PROJECT_ID_INVALID");
  if (!safeIdentity(manifest?.generationId)) issues.push("MANIFEST_GENERATION_ID_INVALID");
  if (!safeIdentity(manifest?.userId)) issues.push("MANIFEST_USER_ID_INVALID");
  if (typeof projectId === "string" && manifest?.projectId !== projectId) issues.push("MANIFEST_PROJECT_ID_MISMATCH");
  if (typeof generationId === "string" && manifest?.generationId !== generationId) issues.push("MANIFEST_GENERATION_ID_MISMATCH");
  if (typeof userId === "string" && manifest?.userId !== userId) issues.push("MANIFEST_USER_ID_MISMATCH");
  if (!safeHash(manifest?.generatedFilesHash)) issues.push("MANIFEST_HASH_INVALID");
  if (typeof generatedFilesHash === "string" && manifest?.generatedFilesHash !== generatedFilesHash) issues.push("MANIFEST_HASH_MISMATCH");

  if (!Array.isArray(manifest?.viewports) || manifest.viewports.length !== 2
    || JSON.stringify(manifest.viewports) !== JSON.stringify(SUPPORTED_VIEWPORTS)) issues.push("MANIFEST_VIEWPORTS_INVALID");
  if (!Array.isArray(manifest?.sections) || manifest.sections.length > MAX_SECTIONS) issues.push("MANIFEST_SECTIONS_INVALID");
  if (!Array.isArray(manifest?.navigation) || manifest.navigation.length > MAX_NAVIGATION) issues.push("MANIFEST_NAVIGATION_INVALID");
  if (!Array.isArray(manifest?.actions) || manifest.actions.length > MAX_ACTIONS) issues.push("MANIFEST_ACTIONS_INVALID");

  const sectionIds = new Set();
  for (const section of Array.isArray(manifest?.sections) ? manifest.sections : []) {
    if (!manifestKeysValid(section, ["id", "pageId", "route", "anchorId", "required"])
      || !safeDomId(section.id.replace(/^section-[^-]+-/, ""))
      || typeof section.id !== "string" || section.id.length > MAX_STRING_LENGTH
      || !safeIdentity(section.pageId) || !SAFE_ROUTE.test(section.route)
      || !safeDomId(section.anchorId) || section.required !== true || sectionIds.has(section.id)) {
      issues.push("MANIFEST_SECTION_INVALID");
    }
    sectionIds.add(section.id);
  }

  const navigationIds = new Set();
  for (const item of Array.isArray(manifest?.navigation) ? manifest.navigation : []) {
    const destination = safeDestination(item?.target);
    if (!manifestKeysValid(item, ["id", "fromRoute", "target", "kind"])
      || !safeDomId(item.id.replace(/^nav-/, ""))
      || typeof item.id !== "string" || item.id.length > MAX_STRING_LENGTH
      || !SAFE_ROUTE.test(item.fromRoute) || !destination || item.kind !== destination.kind
      || item.target !== destination.target || navigationIds.has(item.id)) {
      issues.push("MANIFEST_NAVIGATION_INVALID");
    }
    navigationIds.add(item.id);
  }

  const actionIds = new Set();
  for (const action of Array.isArray(manifest?.actions) ? manifest.actions : []) {
    if (!manifestKeysValid(action, ["id", "kind", "locator", "expectedOutcome"])
      || !safeDomId(action.id) || actionIds.has(action.id)
      || !isPlainObject(action.locator) || !manifestKeysValid(action.locator, ["type", "value"])
      || action.locator.type !== "id" || !safeDomId(action.locator.value)
      || !isPlainObject(action.expectedOutcome) || !manifestKeysValid(action.expectedOutcome, ["type", "value"])
      || !["primary-cta", "local-form"].includes(action.kind)
      || !["visible-state", "navigation", "form-state"].includes(action.expectedOutcome.type)
      || typeof action.expectedOutcome.value !== "string" || action.expectedOutcome.value.length > MAX_STRING_LENGTH) {
      issues.push("MANIFEST_ACTION_INVALID");
    }
    actionIds.add(action.id);
  }

  try {
    if (Buffer.byteLength(JSON.stringify(manifest), "utf8") > MAX_SERIALIZED_BYTES) issues.push("MANIFEST_TOO_LARGE");
  } catch {
    issues.push("MANIFEST_NOT_SERIALIZABLE");
  }
  return { valid: issues.length === 0, issues: [...new Set(issues)] };
}

function buildPreviewInteractionManifest({ plan, candidate, projectId, generationId, userId, generatedFilesHash } = {}) {
  if (!validateGenerationPlan(plan).valid) return { valid: false, issues: ["INVALID_GENERATION_PLAN"] };
  if (!isPlainObject(candidate) || !Array.isArray(candidate.files)) return { valid: false, issues: ["INVALID_CANDIDATE"] };
  const project = safeIdentity(projectId);
  const generation = safeIdentity(generationId);
  const user = safeIdentity(userId);
  const candidateHash = hashGeneratedFiles(candidate.files);
  if (!project || !generation || !user) return { valid: false, issues: ["MANIFEST_IDENTITY_INVALID"] };
  if (generatedFilesHash !== undefined && generatedFilesHash !== candidateHash) return { valid: false, issues: ["MANIFEST_HASH_MISMATCH"] };
  const ids = supportedDomIds(candidate);
  const sectionResult = buildSections(plan, candidate, ids);
  const navigationResult = buildNavigation(plan);
  if (sectionResult.unsupported.length) return { valid: false, issues: ["MANIFEST_SECTION_UNSUPPORTED"] };
  if (navigationResult.unsupported.length) return { valid: false, issues: ["MANIFEST_NAVIGATION_UNSUPPORTED"] };
  const sections = sectionResult.sections;
  const navigation = navigationResult.navigation;
  const actions = buildActions(plan, candidate, ids);
  if (sections.length > MAX_SECTIONS) return { valid: false, issues: ["MANIFEST_SECTIONS_REQUIRED_EXCEED_LIMIT"] };
  if (navigation.length > MAX_NAVIGATION) return { valid: false, issues: ["MANIFEST_NAVIGATION_REQUIRED_EXCEED_LIMIT"] };
  const manifest = {
    version: PREVIEW_INTERACTION_MANIFEST_VERSION,
    projectId: project,
    generationId: generation,
    userId: user,
    generatedFilesHash: candidateHash,
    viewports: [...SUPPORTED_VIEWPORTS],
    sections,
    navigation,
    actions,
  };
  const validation = validatePreviewInteractionManifest(manifest, {
    projectId: project,
    generationId: generation,
    userId: user,
    generatedFilesHash: candidateHash,
  });
  return validation.valid ? { valid: true, value: manifest } : validation;
}

function getPreviewInteractionManifestForVerification({
  manifest,
  projectId,
  generationId,
  userId,
  generatedFilesHash,
} = {}) {
  const validation = validatePreviewInteractionManifest(manifest, { projectId, generationId, userId, generatedFilesHash });
  return validation.valid ? { valid: true, value: manifest } : validation;
}

module.exports = {
  PREVIEW_INTERACTION_MANIFEST_VERSION,
  SUPPORTED_VIEWPORTS,
  MAX_SECTIONS,
  MAX_NAVIGATION,
  MAX_ACTIONS,
  MAX_STRING_LENGTH,
  MAX_SERIALIZED_BYTES,
  buildPreviewInteractionManifest,
  validatePreviewInteractionManifest,
  getPreviewInteractionManifestForVerification,
};
