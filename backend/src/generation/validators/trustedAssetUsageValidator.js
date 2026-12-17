const path = require("node:path");
const parser = require("@babel/parser");
const postcss = require("postcss");
const { resolveImportPath } = require("./frontendQualityValidator");

const MEDIA_ATTRIBUTES = Object.freeze({
  img: new Set(["src", "srcset"]),
  source: new Set(["src", "srcset"]),
  video: new Set(["src", "poster"]),
});
const MEDIA_EXTENSIONS = /\.(?:jsx?|tsx?)$/i;
const FRONTEND_SOURCE_EXTENSIONS = /\.(?:jsx?|tsx?|css|html|svg)$/i;
const UNKNOWN = Symbol("unknown");

// This validator intentionally does not evaluate arbitrary calls, concatenation,
// interpolated templates, dynamic properties, spreads, or multi-hop component data flow.

class TrustedAssetUsageError extends Error {
  constructor(message, code = "ASSET_NOT_USED", details = {}) {
    super(message);
    this.name = "TrustedAssetUsageError";
    this.code = code;
    Object.assign(this, details);
  }
}

function normalizeLiteral(value) {
  return typeof value === "string"
    ? value.replace(/\\\//g, "/").replace(/&amp;/g, "&").trim()
    : "";
}

function parseFrontendSource(source, filePath) {
  try {
    return parser.parse(source || "", {
      sourceType: "unambiguous",
      plugins: ["jsx", "typescript"],
      errorRecovery: false,
      sourceFilename: filePath,
    });
  } catch {
    return null;
  }
}

function walkAst(node, visitor) {
  if (!node || typeof node !== "object") return;
  visitor(node);
  for (const [key, value] of Object.entries(node)) {
    if (["loc", "start", "end", "extra"].includes(key)) continue;
    if (Array.isArray(value)) value.forEach((child) => walkAst(child, visitor));
    else if (value && typeof value === "object" && typeof value.type === "string") walkAst(value, visitor);
  }
}

function unwrapExpression(node) {
  let current = node;
  while (current && ["TSAsExpression", "TSTypeAssertion", "TypeCastExpression"].includes(current.type)) current = current.expression;
  return current;
}

function literalValue(node) {
  const value = unwrapExpression(node);
  if (!value) return UNKNOWN;
  if (value.type === "StringLiteral") return value.value;
  if (value.type === "TemplateLiteral" && value.expressions.length === 0) {
    return value.quasis.map((part) => part.value.cooked ?? part.value.raw).join("");
  }
  return UNKNOWN;
}

function staticValue(node, bindings) {
  const value = unwrapExpression(node);
  if (!value) return UNKNOWN;

  const literal = literalValue(value);
  if (literal !== UNKNOWN) return literal;

  if (value.type === "Identifier") return bindings.get(value.name) ?? UNKNOWN;

  if (value.type === "NewExpression"
    && value.callee?.type === "Identifier"
    && value.callee.name === "URL"
    && value.arguments.length === 1) {
    return staticValue(value.arguments[0], bindings);
  }

  if (value.type === "ObjectExpression") {
    const result = new Map();
    for (const property of value.properties) {
      if (property.type !== "ObjectProperty" || property.computed) return UNKNOWN;
      const key = property.key?.type === "Identifier"
        ? property.key.name
        : property.key?.type === "StringLiteral"
          ? property.key.value
          : null;
      if (!key) return UNKNOWN;
      const propertyValue = property.shorthand
        ? bindings.get(key)
        : staticValue(property.value, bindings);
      if (propertyValue === UNKNOWN) return UNKNOWN;
      result.set(String(key), propertyValue);
    }
    return result;
  }

  if (value.type === "ArrayExpression") {
    const result = [];
    for (const element of value.elements) {
      if (!element) return UNKNOWN;
      const elementValue = staticValue(element, bindings);
      if (elementValue === UNKNOWN) return UNKNOWN;
      result.push(elementValue);
    }
    return result;
  }

  if (value.type === "MemberExpression" && !value.computed) {
    const object = staticValue(value.object, bindings);
    if (object instanceof Map) return object.get(value.property?.name) ?? UNKNOWN;
    return UNKNOWN;
  }

  if (value.type === "MemberExpression" && value.computed && value.property?.type === "NumericLiteral") {
    const object = staticValue(value.object, bindings);
    return Array.isArray(object) ? (object[value.property.value] ?? UNKNOWN) : UNKNOWN;
  }

  return UNKNOWN;
}

function bindStaticPattern(pattern, value, bindings) {
  const node = unwrapExpression(pattern);
  if (!node) return false;
  if (node.type === "Identifier") {
    bindings.set(node.name, value);
    return true;
  }
  if (node.type === "AssignmentPattern") return bindStaticPattern(node.left, value, bindings);
  if (node.type === "ObjectPattern" && value instanceof Map) {
    for (const property of node.properties || []) {
      if (property.type !== "ObjectProperty" || property.computed) return false;
      const key = property.key?.type === "Identifier"
        ? property.key.name
        : property.key?.type === "StringLiteral"
          ? property.key.value
          : null;
      if (!key || !value.has(String(key)) || !bindStaticPattern(property.value, value.get(String(key)), bindings)) return false;
    }
    return true;
  }
  if (node.type === "ArrayPattern" && Array.isArray(value)) {
    for (let index = 0; index < (node.elements || []).length; index += 1) {
      const element = node.elements[index];
      if (element && !bindStaticPattern(element, value[index] ?? UNKNOWN, bindings)) return false;
    }
    return true;
  }
  return false;
}

function invalidateMutatedBinding(node, bindings) {
  if (node?.type === "AssignmentExpression" && node.left?.type === "Identifier") {
    bindings.set(node.left.name, UNKNOWN);
  }
  if (node?.type === "UpdateExpression" && node.argument?.type === "Identifier") {
    bindings.set(node.argument.name, UNKNOWN);
  }
}

function collectStaticBindings(ast) {
  const bindings = new Map();
  const collect = (node) => {
    if (!node || typeof node !== "object") return;
    if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)) return;
    if (node.type === "VariableDeclarator" && node.id?.type === "Identifier") {
      const value = staticValue(node.init, bindings);
      bindings.set(node.id.name, value);
    }
    invalidateMutatedBinding(node, bindings);
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end", "extra"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(collect);
      else if (value && typeof value === "object" && typeof value.type === "string") collect(value);
    }
  };
  for (let pass = 0; pass < 3; pass += 1) {
    for (const statement of ast.program?.body || []) collect(statement);
  }
  return bindings;
}

function collectFunctionBindings(functionNode, parentBindings, parameterValues = []) {
  const bindings = new Map(parentBindings);
  const bindUnknownPattern = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "Identifier") {
      bindings.set(node.name, UNKNOWN);
      return;
    }
    if (node.type === "AssignmentPattern") {
      bindUnknownPattern(node.left);
      return;
    }
    if (node.type === "RestElement") {
      bindUnknownPattern(node.argument);
      return;
    }
    if (node.type === "ObjectPattern") {
      node.properties?.forEach((property) => bindUnknownPattern(property.type === "RestElement" ? property : property.value));
      return;
    }
    if (node.type === "ArrayPattern") node.elements?.forEach(bindUnknownPattern);
  };
  functionNode.params?.forEach(bindUnknownPattern);
  functionNode.params?.forEach((parameter, index) => {
    if (index < parameterValues.length) bindStaticPattern(parameter, parameterValues[index], bindings);
  });
  const collect = (node) => {
    if (!node || typeof node !== "object") return;
    if (node !== functionNode && ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)) return;
    if (node.type === "VariableDeclarator" && node.id?.type === "Identifier") {
      const value = staticValue(node.init, bindings);
      bindings.set(node.id.name, value);
    }
    invalidateMutatedBinding(node, bindings);
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end", "extra"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(collect);
      else if (value && typeof value === "object" && typeof value.type === "string") collect(value);
    }
  };
  for (let pass = 0; pass < 3; pass += 1) collect(functionNode.body);
  return bindings;
}

function exportedStaticBindings(ast, bindings) {
  const exported = new Map();
  walkAst(ast, (node) => {
    if (node.type !== "ExportNamedDeclaration") return;
    if (node.declaration?.type === "VariableDeclaration") {
      for (const declaration of node.declaration.declarations) {
        if (declaration.id?.type === "Identifier" && bindings.has(declaration.id.name)) {
          exported.set(declaration.id.name, bindings.get(declaration.id.name));
        }
      }
    }
    for (const specifier of node.specifiers || []) {
      if (specifier.local?.name && specifier.exported?.name && bindings.has(specifier.local.name)) {
        exported.set(specifier.exported.name, bindings.get(specifier.local.name));
      }
    }
  });
  return exported;
}

function importedStaticBindings(file, records, byPath) {
  const bindings = new Map();
  for (const declaration of file.ast.program.body.filter((node) => node.type === "ImportDeclaration")) {
    if (!declaration.source?.value || !declaration.specifiers?.length) continue;
    const resolved = resolveImportPath(file.path, declaration.source.value, byPath);
    const importedFile = records.get(resolved);
    if (!importedFile) continue;
    for (const specifier of declaration.specifiers) {
      if (specifier.type !== "ImportSpecifier" || !specifier.local?.name) continue;
      const importedName = specifier.imported?.name || specifier.imported?.value;
      if (importedName && importedFile.exports.has(importedName)) bindings.set(specifier.local.name, importedFile.exports.get(importedName));
    }
  }
  return bindings;
}

function collectComponentDefinitions(ast) {
  const components = new Map();
  const collectDeclaration = (declaration) => {
    if (declaration?.type === "FunctionDeclaration" && declaration.id?.name) {
      components.set(declaration.id.name, declaration);
    }
    if (declaration?.type === "VariableDeclaration") {
      for (const item of declaration.declarations || []) {
        const initializer = unwrapExpression(item.init);
        if (item.id?.type === "Identifier"
          && ["FunctionExpression", "ArrowFunctionExpression"].includes(initializer?.type)) {
          components.set(item.id.name, initializer);
        }
      }
    }
  };
  for (const statement of ast.program?.body || []) {
    collectDeclaration(statement.type === "ExportNamedDeclaration" ? statement.declaration : statement);
  }
  return components;
}

function collectComponentExports(ast, components) {
  const exports = new Map();
  for (const statement of ast.program?.body || []) {
    if (statement.type === "ExportDefaultDeclaration") {
      const declaration = unwrapExpression(statement.declaration);
      if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(declaration?.type)) {
        exports.set("default", declaration);
      } else if (declaration?.type === "Identifier" && components.has(declaration.name)) {
        exports.set("default", components.get(declaration.name));
      }
    }
    if (statement.type !== "ExportNamedDeclaration") continue;
    if (statement.declaration?.type === "FunctionDeclaration" && statement.declaration.id?.name) {
      exports.set(statement.declaration.id.name, statement.declaration);
    }
    if (statement.declaration?.type === "VariableDeclaration") {
      for (const declaration of statement.declaration.declarations || []) {
        if (declaration.id?.type === "Identifier" && components.has(declaration.id.name)) {
          exports.set(declaration.id.name, components.get(declaration.id.name));
        }
      }
    }
    for (const specifier of statement.specifiers || []) {
      const localName = specifier.local?.name;
      const exportedName = specifier.exported?.name || specifier.exported?.value;
      if (localName && exportedName && components.has(localName)) exports.set(exportedName, components.get(localName));
    }
  }
  return exports;
}

function importedComponentBindings(file, records, byPath) {
  const components = new Map();
  for (const declaration of file.ast.program.body.filter((node) => node.type === "ImportDeclaration")) {
    if (!declaration.source?.value) continue;
    const resolved = resolveImportPath(file.path, declaration.source.value, byPath);
    const importedFile = records.get(resolved);
    if (!importedFile) continue;
    for (const specifier of declaration.specifiers || []) {
      if (specifier.type !== "ImportSpecifier" || !specifier.local?.name) continue;
      const importedName = specifier.imported?.name || specifier.imported?.value;
      const component = importedFile.componentExports.get(importedName);
      if (component) components.set(specifier.local.name, { record: importedFile, node: component });
    }
  }
  return components;
}

function isExactReference(value, reference) {
  return typeof value === "string" && normalizeLiteral(value) === reference;
}

function jsxAttributeStaticValue(attribute, bindings) {
  if (!attribute.value) return true;
  if (attribute.value.type === "StringLiteral") return attribute.value.value;
  if (attribute.value.type === "JSXExpressionContainer") return staticValue(attribute.value.expression, bindings);
  return UNKNOWN;
}

function srcSetContainsReference(value, reference) {
  if (typeof value !== "string") return false;
  return value.split(",").some((candidate) => {
    const url = candidate.trim().split(/\s+/, 1)[0];
    return Boolean(url) && isExactReference(url, reference);
  });
}

function jsxAttributeValue(attribute, bindings, reference, attributeName) {
  const value = jsxAttributeStaticValue(attribute, bindings);
  return attributeName === "srcset"
    ? srcSetContainsReference(value, reference)
    : isExactReference(value, reference);
}

function scanJsxElement(node, bindings, reference) {
  const tag = node.openingElement?.name;
  if (tag?.type !== "JSXIdentifier") return false;
  const tagName = tag.name.toLowerCase();
  const allowedAttributes = MEDIA_ATTRIBUTES[tagName];
  if (!allowedAttributes) return false;
  return (node.openingElement.attributes || []).some((attribute) => {
    const name = attribute.name?.type === "JSXIdentifier" ? attribute.name.name.toLowerCase() : "";
    return allowedAttributes.has(name) && jsxAttributeValue(attribute, bindings, reference, name);
  });
}

function customComponentTarget(node, environment) {
  const tag = node.openingElement?.name;
  if (tag?.type !== "JSXIdentifier" || !/^[A-Z]/.test(tag.name)) return null;
  if (environment.record?.components?.has(tag.name)) {
    return { record: environment.record, node: environment.record.components.get(tag.name), key: `${environment.record.path}:${tag.name}` };
  }
  const imported = environment.record?.importedComponents?.get(tag.name);
  return imported ? { ...imported, key: `${imported.record.path}:${tag.name}` } : null;
}

function customComponentProps(node, bindings) {
  const props = new Map();
  for (const attribute of node.openingElement?.attributes || []) {
    if (attribute.type !== "JSXAttribute" || attribute.name?.type !== "JSXIdentifier") return null;
    props.set(attribute.name.name, jsxAttributeStaticValue(attribute, bindings));
  }
  return props;
}

function scanJsxAndMaps(node, bindings, reference, environment = {}, allowFunctionEntry = false) {
  if (!node || typeof node !== "object") return false;
  if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)) {
    if (!allowFunctionEntry) return false;
    const functionBindings = collectFunctionBindings(node, bindings, environment.parameterValues || []);
    return scanJsxAndMaps(node.body, functionBindings, reference, { ...environment, parameterValues: [] });
  }
  if (node.type === "JSXElement" && scanJsxElement(node, bindings, reference)) return true;
  if (node.type === "JSXElement" && (environment.componentDepth || 0) < 1) {
    const target = customComponentTarget(node, environment);
    const props = target ? customComponentProps(node, bindings) : null;
    const activeComponents = environment.activeComponents || new Set();
    if (target && props && !activeComponents.has(target.key)) {
      const nextActiveComponents = new Set(activeComponents);
      nextActiveComponents.add(target.key);
      if (scanJsxAndMaps(target.node, new Map(target.record.bindings), reference, {
        record: target.record,
        componentDepth: (environment.componentDepth || 0) + 1,
        parameterValues: [props],
        activeComponents: nextActiveComponents,
      }, true)) return true;
    }
  }

  if (node.type === "CallExpression"
    && node.callee?.type === "MemberExpression"
    && !node.callee.computed
    && node.callee.property?.type === "Identifier"
    && node.callee.property.name === "map"
    && node.arguments.length >= 1) {
    const items = staticValue(node.callee.object, bindings);
    const callback = node.arguments[0];
    if (Array.isArray(items) && ["ArrowFunctionExpression", "FunctionExpression"].includes(callback?.type)) {
      for (const item of items) {
        if (scanJsxAndMaps(callback, new Map(bindings), reference, {
          ...environment,
          parameterValues: [item],
        }, true)) return true;
      }
    }
  }

  for (const [key, value] of Object.entries(node)) {
    if (["loc", "start", "end", "extra", "callee", "arguments"].includes(key)) continue;
    if (Array.isArray(value)) {
      if (value.some((child) => scanJsxAndMaps(child, bindings, reference, environment))) return true;
    } else if (value && typeof value === "object" && typeof value.type === "string"
      && scanJsxAndMaps(value, bindings, reference, environment)) return true;
  }
  return false;
}

function cssValueContainsReference(value, reference, variables = new Map()) {
  const resolved = String(value || "").replace(/var\(\s*(--[\w-]+)\s*\)/g, (match, name) => variables.get(name) || match);
  const urls = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi;
  return [...resolved.matchAll(urls)].some((match) => isExactReference(match[1] ?? match[2] ?? match[3], reference));
}

function cssFileUsesReference(file, reference) {
  let root;
  try {
    root = postcss.parse(file.content || "", { from: file.path });
  } catch {
    return false;
  }
  const rootVariables = new Map();
  root.walkRules((rule) => {
    if (![":root", "html"].includes(String(rule.selector || "").trim().toLowerCase())) return;
    rule.walkDecls((decl) => {
      if (decl.prop.startsWith("--") && cssValueContainsReference(decl.value, reference)) rootVariables.set(decl.prop, decl.value);
    });
  });
  let found = false;
  root.walkRules((rule) => {
    const variables = new Map(rootVariables);
    rule.walkDecls((decl) => {
      if (decl.prop.startsWith("--") && cssValueContainsReference(decl.value, reference)) variables.set(decl.prop, decl.value);
    });
    rule.walkDecls((decl) => {
      if (["background", "background-image"].includes(decl.prop.toLowerCase())
        && cssValueContainsReference(decl.value, reference, variables)) found = true;
    });
  });
  return found;
}

function markupFileUsesReference(file, reference) {
  const source = String(file.content || "").replace(/<!--[\s\S]*?-->/g, "");
  const tagPattern = /\.svg$/i.test(file.path)
    ? /<image\b[^>]*>/gi
    : /<(?:img|source|video)\b[^>]*>/gi;
  const attributePattern = /\.svg$/i.test(file.path)
    ? /\b(?:href|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
    : /\b(src|srcset|poster)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  return [...source.matchAll(tagPattern)].some((tagMatch) => [...tagMatch[0].matchAll(attributePattern)].some((attributeMatch) => {
    const attributeName = /\.svg$/i.test(file.path) ? "href" : String(attributeMatch[1] || "").toLowerCase();
    const value = /\.svg$/i.test(file.path)
      ? (attributeMatch[1] ?? attributeMatch[2])
      : (attributeMatch[2] ?? attributeMatch[3]);
    return attributeName === "srcset" ? srcSetContainsReference(value, reference) : isExactReference(value, reference);
  }));
}

function normalizeFilePath(value) {
  return typeof value === "string" ? value.replace(/\\/g, "/").toLowerCase() : "";
}

function buildOwnershipScope(asset, generatedFiles, assetOwnership) {
  if (assetOwnership?.ownershipRequired !== true) return null;
  const ownershipManifestFiles = Array.isArray(assetOwnership.ownershipManifestFiles)
    ? assetOwnership.ownershipManifestFiles
    : assetOwnership.manifestFiles;
  if (!Array.isArray(ownershipManifestFiles) || !Array.isArray(assetOwnership.pageOwnership)) {
    throw new TrustedAssetUsageError(
      "The staged asset ownership mapping was unavailable or incomplete; the selected asset cannot be verified safely.",
      "ASSET_OWNERSHIP_UNRESOLVED",
    );
  }
  const manifestByPath = new Map(ownershipManifestFiles
    .filter((file) => typeof file?.path === "string")
    .map((file) => [normalizeFilePath(file.path), file]));
  const ownershipByPath = new Map();
  for (const entry of assetOwnership.pageOwnership) {
    const key = normalizeFilePath(entry?.path);
    if (!key || ownershipByPath.has(key) || !manifestByPath.has(key)) {
      throw new TrustedAssetUsageError(
        "The staged asset ownership mapping was ambiguous or did not match the accepted manifest.",
        "ASSET_OWNERSHIP_UNRESOLVED",
      );
    }
    ownershipByPath.set(key, entry);
  }
  const assigned = ownershipManifestFiles
    .filter((file) => Array.isArray(file?.assetIds) && file.assetIds.includes(asset.assetId))
    .map((file) => normalizeFilePath(file.path))
    .filter(Boolean);
  if (!assigned.length) return new Set();
  const hasAuthoritativeMediaAssignments = Array.isArray(assetOwnership.mediaAssignments);
  const mediaPages = new Set((hasAuthoritativeMediaAssignments ? assetOwnership.mediaAssignments : [])
    .filter((assignment) => assignment?.assetId === asset.assetId && typeof assignment.page === "string" && assignment.page.trim())
    .map((assignment) => assignment.page.trim().toLowerCase()));
  if (hasAuthoritativeMediaAssignments && !mediaPages.size) {
    throw new TrustedAssetUsageError(
      "The staged asset assignment did not have an authoritative media page assignment.",
      "ASSET_OWNERSHIP_UNRESOLVED",
    );
  }
  const dependencies = new Map([...manifestByPath.entries()].map(([key, file]) => [
    key,
    (Array.isArray(file.dependencies) ? file.dependencies : []).map(normalizeFilePath).filter(Boolean),
  ]));
  const reverseDependencies = new Map([...manifestByPath.keys()].map((key) => [key, new Set()]));
  for (const [filePath, fileDependencies] of dependencies) {
    for (const dependency of fileDependencies) reverseDependencies.get(dependency)?.add(filePath);
  }
  const allowed = new Set();
  const ownershipPages = (entry) => new Set((Array.isArray(entry?.pages) ? entry.pages : [])
    .filter((page) => typeof page === "string" && page.trim())
    .map((page) => page.trim().toLowerCase()));
  const pagesIntersect = (left, right) => [...left].some((page) => right.has(page));
  const visit = (start, graph) => {
    const queue = [start];
    while (queue.length) {
      const current = queue.shift();
      if (allowed.has(`${graph === dependencies ? "dependency" : "consumer"}:${current}`)) continue;
      allowed.add(`${graph === dependencies ? "dependency" : "consumer"}:${current}`);
      graph.get(current)?.forEach((next) => queue.push(next));
    }
  };
  const visitAuthorizedRelatedFiles = (start, graph, authorizedPages, direction) => {
    const queue = [start];
    const visited = new Set([start]);
    while (queue.length) {
      const current = queue.shift();
      for (const relatedPath of graph.get(current) || []) {
        if (visited.has(relatedPath)) continue;
        visited.add(relatedPath);
        const relatedOwnership = ownershipByPath.get(relatedPath);
        if (!relatedOwnership || !pagesIntersect(ownershipPages(relatedOwnership), authorizedPages)) continue;
        allowed.add(`${direction}:${relatedPath}`);
        queue.push(relatedPath);
      }
    }
  };
  for (const assignedPath of assigned) {
    const entry = ownershipByPath.get(assignedPath);
    if (!entry || !["page", "shared"].includes(entry.role)) {
      throw new TrustedAssetUsageError(
        "The staged asset assignment did not have a valid page or shared ownership entry.",
        "ASSET_OWNERSHIP_UNRESOLVED",
      );
    }
    const declaredPages = ownershipPages(entry);
    if (mediaPages.size && !pagesIntersect(declaredPages, mediaPages)) {
      throw new TrustedAssetUsageError(
        "The staged asset assignment did not cover its authoritative media page.",
        "ASSET_OWNERSHIP_UNRESOLVED",
      );
    }
    if (entry.role === "page") {
      visit(assignedPath, dependencies);
    } else {
      const authorizedPages = mediaPages.size ? mediaPages : declaredPages;
      allowed.add(`dependency:${assignedPath}`);
      visitAuthorizedRelatedFiles(assignedPath, dependencies, authorizedPages, "dependency");
      visitAuthorizedRelatedFiles(assignedPath, reverseDependencies, authorizedPages, "consumer");
    }
  }
  const result = new Set();
  for (const file of generatedFiles) {
    const key = normalizeFilePath(file?.path);
    if (allowed.has(`dependency:${key}`) || allowed.has(`consumer:${key}`)) result.add(file.path);
  }
  return result;
}

function buildFrontendRecords(frontendSources) {
  const byPath = new Map(frontendSources.map((file) => [file.path, file.content]));
  const records = new Map();
  for (const file of frontendSources.filter((item) => MEDIA_EXTENSIONS.test(item.path))) {
    const ast = parseFrontendSource(file.content, file.path);
    if (!ast) continue;
    const bindings = collectStaticBindings(ast);
    const components = collectComponentDefinitions(ast);
    records.set(file.path, {
      ...file,
      ast,
      bindings,
      components,
      exports: exportedStaticBindings(ast, bindings),
      componentExports: collectComponentExports(ast, components),
      importedComponents: new Map(),
    });
  }
  for (const record of records.values()) {
    const imports = importedStaticBindings(record, records, byPath);
    for (const [name, value] of imports) record.bindings.set(name, value);
    record.importedComponents = importedComponentBindings(record, records, byPath);
  }
  return records;
}

function recordUsesReference(record, reference) {
  const defaultExport = record.componentExports.get("default");
  const roots = defaultExport ? [defaultExport] : [];
  if (!roots.length) {
    roots.push(...(record.ast.program?.body || [])
      .filter((node) => node.type === "ExpressionStatement")
      .map((node) => node.expression));
  }
  return roots.some((root) => scanJsxAndMaps(root, new Map(record.bindings), reference, {
    record,
    componentDepth: 0,
    parameterValues: [],
    activeComponents: new Set(),
  }, ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(root?.type)));
}

function validateSelectedAssetUsage(context = {}, generatedFiles = [], assetOwnership = null) {
  const frontendSources = (Array.isArray(generatedFiles) ? generatedFiles : [])
    .filter((file) => typeof file?.path === "string"
      && typeof file?.content === "string"
      && file.path.startsWith("frontend/")
      && FRONTEND_SOURCE_EXTENSIONS.test(file.path));
  const records = buildFrontendRecords(frontendSources);
  const selectedAssets = (Array.isArray(context.assetManifest) ? context.assetManifest : [])
    .filter((asset) => asset?.content === "image-input"
      && asset?.purpose !== "design-reference"
      && typeof asset?.trustedReference === "string");
  for (const asset of selectedAssets) {
    const reference = normalizeLiteral(asset.trustedReference);
    const ownershipScope = buildOwnershipScope(asset, frontendSources, assetOwnership);
    const candidates = ownershipScope ? frontendSources.filter((file) => ownershipScope.has(file.path)) : frontendSources;
    const recognized = candidates.some((file) => {
      if (/\.css$/i.test(file.path)) return cssFileUsesReference(file, reference);
      if (MEDIA_EXTENSIONS.test(file.path)) {
        const record = records.get(file.path);
        return record ? recordUsesReference(record, reference) : false;
      }
      if (/\.(?:html|svg)$/i.test(file.path)) return markupFileUsesReference(file, reference);
      return false;
    });
    if (!recognized) {
      const filename = String(asset.filename || "selected image").replace(/[\r\n\u0000-\u001f]/g, " ").slice(0, 120);
      throw new TrustedAssetUsageError(`The generated source did not include ${filename}. Retry generation so the selected image is used.`, "ASSET_NOT_USED");
    }
  }
}

module.exports = {
  TrustedAssetUsageError,
  validateSelectedAssetUsage,
};
