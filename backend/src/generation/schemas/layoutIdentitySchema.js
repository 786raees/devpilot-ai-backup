const { validateGeneratedPath } = require("../validators/pathValidator");

const LAYOUT_ISLANDS_VERSION = 1;
const MAX_LAYOUT_ISLANDS = 20;
const MAX_LAYOUT_ELEMENTS = 100;
const MAX_ID_LENGTH = 64;

const SUPPORTED_STATIC_CLASSIFICATIONS = new Set(["static-content"]);
const SUPPORTED_LAYOUT_MODES = new Set(["flex", "grid-auto"]);
const SUPPORTED_MOVABLE_TAGS = new Set([
  "a", "article", "aside", "button", "div", "figure", "footer", "header",
  "img", "li", "main", "nav", "ol", "p", "section", "span", "ul",
]);

const ID_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/;

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const validIdentity = (value) => typeof value === "string"
  && value.length <= MAX_ID_LENGTH
  && ID_PATTERN.test(value);

function validateLayoutIslands(value) {
  const issues = [];
  const issue = (code) => { if (!issues.includes(code)) issues.push(code); };

  if (value === undefined || value === null) return { valid: true, issues: [], value: null };
  if (!isPlainObject(value)
    || Object.keys(value).length !== 2
    || value.version !== LAYOUT_ISLANDS_VERSION
    || !Array.isArray(value.islands)
    || value.islands.length > MAX_LAYOUT_ISLANDS) {
    return { valid: false, issues: ["INVALID_LAYOUT_ISLANDS_SCHEMA"], value: null };
  }

  const containers = new Set();
  const elements = new Set();
  let elementCount = 0;
  const normalized = [];

  for (const island of value.islands) {
    if (!isPlainObject(island)
      || (Object.keys(island).length !== 4 && Object.keys(island).length !== 5)
      || !Object.prototype.hasOwnProperty.call(island, "containerId")
      || !Object.prototype.hasOwnProperty.call(island, "sourceFile")
      || !Object.prototype.hasOwnProperty.call(island, "classification")
      || !Object.prototype.hasOwnProperty.call(island, "elements")) {
      issue("INVALID_LAYOUT_ISLAND");
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(island, "layoutMode")
      && !SUPPORTED_LAYOUT_MODES.has(island.layoutMode)) issue("UNSUPPORTED_LAYOUT_MODE");
    if (!validIdentity(island.containerId) || containers.has(island.containerId)) issue("DUPLICATE_OR_INVALID_CONTAINER_ID");
    if (containers.has(island.containerId)) continue;
    containers.add(island.containerId);
    const source = validateGeneratedPath(island.sourceFile);
    if (!source.valid
      || !source.normalizedPath.startsWith("frontend/")
      || !["jsx", "tsx", "js", "ts"].includes(source.normalizedPath.split(".").pop().toLowerCase())) issue("INVALID_LAYOUT_SOURCE_FILE");
    if (!SUPPORTED_STATIC_CLASSIFICATIONS.has(island.classification)) issue("UNSUPPORTED_LAYOUT_CLASSIFICATION");
    if (!Array.isArray(island.elements) || island.elements.length > MAX_LAYOUT_ELEMENTS) {
      issue("INVALID_LAYOUT_ELEMENTS");
      continue;
    }
    const normalizedElements = [];
    for (const element of island.elements) {
      elementCount += 1;
      if (!isPlainObject(element)
        || Object.keys(element).length !== 2
        || !validIdentity(element.id)
        || typeof element.tag !== "string"
        || !SUPPORTED_MOVABLE_TAGS.has(element.tag.toLowerCase())
        || elements.has(element.id)) {
        issue("INVALID_OR_DUPLICATE_LAYOUT_ELEMENT");
        continue;
      }
      elements.add(element.id);
      normalizedElements.push({ id: element.id, tag: element.tag.toLowerCase() });
    }
    normalized.push({
      containerId: island.containerId,
      sourceFile: source.normalizedPath,
      classification: island.classification,
      ...(island.layoutMode ? { layoutMode: island.layoutMode } : {}),
      elements: normalizedElements,
    });
  }

  if (elementCount > MAX_LAYOUT_ELEMENTS) issue("LAYOUT_ELEMENT_LIMIT_EXCEEDED");
  return { valid: issues.length === 0, issues, value: issues.length === 0
    ? { version: LAYOUT_ISLANDS_VERSION, islands: normalized }
    : null };
}

module.exports = {
  LAYOUT_ISLANDS_VERSION,
  MAX_LAYOUT_ISLANDS,
  MAX_LAYOUT_ELEMENTS,
  SUPPORTED_MOVABLE_TAGS,
  SUPPORTED_LAYOUT_MODES,
  validateLayoutIslands,
};
