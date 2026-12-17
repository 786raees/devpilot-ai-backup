const parser = require("@babel/parser");
const {
  validateLayoutIslands,
  SUPPORTED_MOVABLE_TAGS,
} = require("../schemas/layoutIdentitySchema");

const MAX_SOURCE_FILES_TO_PARSE = 80;
const MAX_SOURCE_BYTES_TO_PARSE = 3 * 1024 * 1024;
const MAX_AST_NODES = 100000;
const MAX_AST_DEPTH = 200;
const INTERACTIVE_TAGS = new Set(["a", "button", "datalist", "details", "fieldset", "form", "input", "label", "option", "output", "select", "summary", "textarea"]);
const PARSE_EXTENSIONS = new Set([".js", ".jsx", ".ts", ".tsx"]);
const AST_METADATA_KEYS = new Set(["loc", "start", "end", "extra", "leadingComments", "trailingComments", "innerComments"]);

function diagnostic(code, filePath, node, message) {
  const location = node?.loc?.start || node?.loc || null;
  return {
    code,
    file: filePath,
    line: location?.line || null,
    column: location?.column ?? null,
    message,
  };
}

function jsxTagName(node) {
  if (!node) return "";
  if (node.type === "JSXIdentifier") return node.name;
  return "";
}

function attributeName(attribute) {
  return attribute?.name?.type === "JSXIdentifier" ? attribute.name.name : "";
}

function parsePlugins(filePath) {
  const extension = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
  if (extension === ".tsx") return ["typescript", "jsx"];
  if (extension === ".ts") return ["typescript"];
  return ["jsx"];
}

function parseSource(file) {
  try {
    return { ast: parser.parse(file.content, { sourceType: "module", plugins: parsePlugins(file.path), errorRecovery: false }) };
  } catch (error) {
    return {
      error: diagnostic("LAYOUT_SOURCE_PARSE_FAILED", file.path, error, `Parser error: ${error.message}`),
    };
  }
}

function isDynamicExpression(node) {
  return node?.type === "JSXExpressionContainer" || node?.type === "JSXSpreadAttribute";
}

function staticAttributeValue(attribute) {
  if (!attribute?.value || attribute.value.type !== "StringLiteral") return null;
  return attribute.value.value;
}

function collectAttributes(openingElement, filePath, issues) {
  const attributes = new Map();
  for (const attribute of openingElement.attributes || []) {
    const name = attributeName(attribute);
    if (!name) continue;
    if (attributes.has(name)) {
      issues.push(diagnostic("DUPLICATE_JSX_ATTRIBUTE", filePath, attribute, `Attribute ${name} appears more than once.`));
      continue;
    }
    attributes.set(name, attribute);
  }
  return attributes;
}

function hasStaticSafetyViolation(node, filePath) {
  let violation = null;
  let nodeCount = 0;
  const visit = (current, isRoot = false, depth = 0) => {
    if (!current || violation) return;
    if (depth > MAX_AST_DEPTH) {
      violation = diagnostic("LAYOUT_AST_DEPTH_LIMIT_EXCEEDED", filePath, current, `Static-content AST nesting exceeds the maximum depth of ${MAX_AST_DEPTH}.`);
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_AST_NODES) {
      violation = diagnostic("LAYOUT_AST_NODE_LIMIT_EXCEEDED", filePath, current, `Static-content AST exceeds the maximum node count of ${MAX_AST_NODES}.`);
      return;
    }
    if (current.type === "JSXExpressionContainer" || current.type === "JSXSpreadAttribute") {
      violation = "dynamic JSX expressions or children are not allowed";
      return;
    }
    if (current.type === "JSXElement") {
      const tag = jsxTagName(current.openingElement.name);
      if (!tag || tag[0] === tag[0].toUpperCase()) {
        violation = "custom React components are not supported in static-content islands";
        return;
      }
      if (INTERACTIVE_TAGS.has(tag.toLowerCase())) {
        if (tag.toLowerCase() !== "audio" && tag.toLowerCase() !== "video") {
          violation = `interactive tag ${tag} is not allowed in static-content islands`;
          return;
        }
      }
      if (["audio", "video"].includes(tag.toLowerCase())
        && (current.openingElement.attributes || []).some((attribute) => attributeName(attribute) === "controls")) {
        violation = `media tag ${tag} with controls is not allowed in static-content islands`;
        return;
      }
      for (const attribute of current.openingElement.attributes || []) {
        const name = attributeName(attribute);
        if (name === "ref" || name === "contentEditable" || /^on[A-Z]/.test(name) || attribute.type === "JSXSpreadAttribute") {
          violation = `unsafe attribute ${name || "spread"} is not allowed in static-content islands`;
          return;
        }
        if (isDynamicExpression(attribute.value)) {
          violation = "dynamic JSX attributes are not allowed in static-content islands";
          return;
        }
      }
      for (const child of current.children || []) visit(child, false, depth + 1);
      return;
    }
    if (current.type === "JSXText") return;
    if (current.type === "JSXFragment") {
      for (const child of current.children || []) visit(child, false, depth + 1);
      return;
    }
    if (!isRoot && current.type === "JSXEmptyExpression") return;
    if (current && typeof current === "object") {
      for (const [key, value] of Object.entries(current)) {
        if (AST_METADATA_KEYS.has(key)) continue;
        if (Array.isArray(value)) value.forEach((item) => visit(item, false, depth + 1));
        else if (value && typeof value === "object") visit(value, false, depth + 1);
      }
    }
  };
  visit(node, true, 0);
  return violation;
}

function validateLayoutIslandsAgainstFiles(layoutIslands, generatedFiles, { allowedIdentityIds = new Set() } = {}) {
  const structural = validateLayoutIslands(layoutIslands);
  if (!structural.valid) return { valid: false, issues: structural.issues, value: null };
  // A missing manifest is backward compatible and does not require parsing
  // legacy projects. An explicit empty manifest is authoritative, so parse
  // bounded source files to reject leftover undeclared identity attributes.
  if (!structural.value) return { valid: true, issues: [], value: structural.value };

  const files = (Array.isArray(generatedFiles) ? generatedFiles : [])
    .filter((file) => file && typeof file.path === "string" && typeof file.content === "string" && file.path.startsWith("frontend/")
      && PARSE_EXTENSIONS.has(file.path.slice(file.path.lastIndexOf(".")).toLowerCase()));
  if (files.length > MAX_SOURCE_FILES_TO_PARSE) {
    return { valid: false, issues: [{ code: "LAYOUT_SOURCE_FILE_LIMIT_EXCEEDED", message: "Too many generated source files require identity validation." }], value: null };
  }
  const totalBytes = files.reduce((total, file) => total + Buffer.byteLength(file.content, "utf8"), 0);
  if (totalBytes > MAX_SOURCE_BYTES_TO_PARSE) {
    return { valid: false, issues: [{ code: "LAYOUT_SOURCE_BYTES_LIMIT_EXCEEDED", message: "Generated source is too large for bounded identity validation." }], value: null };
  }

  const declaredContainers = new Map();
  const declaredElements = new Map();
  for (const island of structural.value.islands) {
    declaredContainers.set(island.containerId, island);
    for (const element of island.elements) declaredElements.set(element.id, { ...element, island });
  }
  const containerOccurrences = new Map();
  const elementOccurrences = new Map();
  const attributesByElement = new WeakMap();
  const issues = [];

  for (const file of files) {
    const parsed = parseSource(file);
    if (parsed.error) {
      issues.push(parsed.error);
      continue;
    }
    let traversalIssue = null;
    let nodeCount = 0;
    const visit = (node, parentJsxElement = null, depth = 0) => {
      if (!node || typeof node !== "object") return;
      if (traversalIssue) return;
      if (depth > MAX_AST_DEPTH) {
        traversalIssue = diagnostic("LAYOUT_AST_DEPTH_LIMIT_EXCEEDED", file.path, node, `AST nesting exceeds the maximum depth of ${MAX_AST_DEPTH}.`);
        return;
      }
      nodeCount += 1;
      if (nodeCount > MAX_AST_NODES) {
        traversalIssue = diagnostic("LAYOUT_AST_NODE_LIMIT_EXCEEDED", file.path, node, `AST exceeds the maximum node count of ${MAX_AST_NODES}.`);
        return;
      }
      if (node.type === "JSXElement") {
        const attributes = collectAttributes(node.openingElement, file.path, issues);
        attributesByElement.set(node, attributes);
        const containerAttribute = attributes.get("data-devpilot-container");
        const elementAttribute = attributes.get("data-devpilot-element");
        const tag = jsxTagName(node.openingElement.name);
        if (!tag || !SUPPORTED_MOVABLE_TAGS.has(tag.toLowerCase())) {
          if (containerAttribute || elementAttribute) issues.push(diagnostic("UNSUPPORTED_IDENTITY_TAG", file.path, node.openingElement, `Identity attributes are not supported on JSX tag ${tag || "unknown"}.`));
        }
        const recordOccurrence = (attribute, map, kind) => {
          if (!attribute) return null;
          const value = staticAttributeValue(attribute);
          if (value === null || !value.trim()) {
            issues.push(diagnostic("DYNAMIC_OR_MISSING_IDENTITY_VALUE", file.path, attribute, `${kind} identity must be a non-empty static string literal.`));
            return null;
          }
          const occurrence = { file: file.path, node, parent: parentJsxElement, tag: tag.toLowerCase(), attribute };
          const list = map.get(value) || [];
          list.push(occurrence);
          map.set(value, list);
          return value;
        };
        const containerId = recordOccurrence(containerAttribute, containerOccurrences, "Container");
        const elementId = recordOccurrence(elementAttribute, elementOccurrences, "Element");
        if (containerId && elementId) issues.push(diagnostic("CONTAINER_ELEMENT_SAME_ROOT", file.path, node.openingElement, "A JSX root cannot declare both container and element identity."));
        for (const child of node.children || []) {
          // Only a literal JSXElement child is eligible for direct-child identity
          // validation. Fragments and expression containers are not equivalent
          // layout parents, even when they eventually render one element.
          visit(child, child?.type === "JSXElement" ? node : null, depth + 1);
        }
        return;
      }
      if (node.type === "JSXFragment") {
        for (const child of node.children || []) visit(child, null, depth + 1);
        return;
      }
      for (const [key, value] of Object.entries(node)) {
        if (AST_METADATA_KEYS.has(key)) continue;
        if (Array.isArray(value)) value.forEach((item) => visit(item, parentJsxElement, depth + 1));
        else if (value && typeof value === "object") visit(value, parentJsxElement, depth + 1);
      }
    };
    try {
      visit(parsed.ast);
    } catch (error) {
      traversalIssue = diagnostic("LAYOUT_AST_TRAVERSAL_FAILED", file.path, null, `Could not safely inspect generated source: ${error.message}`);
    }
    if (traversalIssue) return { valid: false, issues: [traversalIssue], value: null };
  }

  for (const [id, occurrences] of containerOccurrences) {
    const declared = declaredContainers.get(id);
    if (!declared && !allowedIdentityIds.has(id)) issues.push(diagnostic("UNDECLARED_CONTAINER_IDENTITY", occurrences[0].file, occurrences[0].attribute, `Container identity ${id} was not declared.`));
    if (occurrences.length !== 1) issues.push(diagnostic("DUPLICATE_CONTAINER_IDENTITY", occurrences[0].file, occurrences[0].attribute, `Container identity ${id} must occur exactly once.`));
    if (declared && occurrences[0].file !== declared.sourceFile) issues.push(diagnostic("IDENTITY_SOURCE_FILE_MISMATCH", occurrences[0].file, occurrences[0].attribute, `Container identity ${id} is in the wrong source file.`));
  }
  for (const [id, declared] of declaredContainers) {
    if (!containerOccurrences.has(id)) {
      issues.push(diagnostic("MISSING_CONTAINER_IDENTITY", declared.sourceFile, null, `Declared container identity ${id} does not occur in its source file.`));
    }
  }
  for (const [id, occurrences] of elementOccurrences) {
    const declared = declaredElements.get(id);
    if (!declared && !allowedIdentityIds.has(id)) issues.push(diagnostic("UNDECLARED_ELEMENT_IDENTITY", occurrences[0].file, occurrences[0].attribute, `Element identity ${id} was not declared.`));
    if (occurrences.length !== 1) issues.push(diagnostic("DUPLICATE_ELEMENT_IDENTITY", occurrences[0].file, occurrences[0].attribute, `Element identity ${id} must occur exactly once.`));
    if (!declared || !occurrences.length) continue;
    const occurrence = occurrences[0];
    if (occurrence.file !== declared.island.sourceFile) issues.push(diagnostic("IDENTITY_SOURCE_FILE_MISMATCH", occurrence.file, occurrence.attribute, `Element identity ${id} is in the wrong source file.`));
    if (occurrence.tag !== declared.tag) issues.push(diagnostic("IDENTITY_TAG_MISMATCH", occurrence.file, occurrence.attribute, `Element identity ${id} must be on <${declared.tag}>.`));
    const parentAttributes = occurrence.parent ? attributesByElement.get(occurrence.parent) || new Map() : new Map();
    const parentContainerAttribute = parentAttributes.get("data-devpilot-container");
    const parentContainerId = staticAttributeValue(parentContainerAttribute);
    if (parentContainerId !== declared.island.containerId) issues.push(diagnostic("IDENTITY_NOT_DIRECT_CHILD", occurrence.file, occurrence.attribute, `Element identity ${id} must be a direct child of container ${declared.island.containerId}.`));
    if (declared.island.classification === "static-content") {
      const safetyViolation = hasStaticSafetyViolation(occurrence.node, occurrence.file);
      if (safetyViolation) {
        if (typeof safetyViolation === "string") issues.push(diagnostic("UNSAFE_STATIC_LAYOUT_ELEMENT", occurrence.file, occurrence.attribute, safetyViolation));
        else issues.push(safetyViolation);
      }
    }
  }
  for (const [id, declared] of declaredElements) {
    if (!elementOccurrences.has(id)) {
      issues.push(diagnostic("MISSING_ELEMENT_IDENTITY", declared.island.sourceFile, null, `Declared element identity ${id} does not occur in its source file.`));
    }
  }

  return { valid: issues.length === 0, issues, value: issues.length === 0 ? structural.value : null };
}

module.exports = {
  MAX_SOURCE_FILES_TO_PARSE,
  MAX_SOURCE_BYTES_TO_PARSE,
  MAX_AST_NODES,
  MAX_AST_DEPTH,
  validateLayoutIslandsAgainstFiles,
};
