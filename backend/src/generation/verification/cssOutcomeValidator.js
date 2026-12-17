const postcss = require("postcss");
const parser = require("@babel/parser");
const {
  findReachableFrontendFiles,
  importedSpecifiers,
  resolveImportPath,
} = require("../validators/frontendQualityValidator");

function normalizeColor(value, variables = new Map()) {
  let source = String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
  const variable = source.match(/^var\(\s*(--[a-z0-9_-]+)\s*(?:,[^)]+)?\)$/i)?.[1];
  if (variable && variables.has(variable)) source = variables.get(variable);
  const named = {
    white: "#ffffff", black: "#000000", red: "#ff0000", blue: "#0000ff", green: "#008000",
    transparent: "transparent", grey: "#808080", gray: "#808080",
  };
  if (named[source]) return named[source];
  if (/^#[0-9a-f]{3}$/i.test(source)) return `#${[...source.slice(1)].map((value) => value + value).join("")}`;
  const rgb = source.match(/^rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/);
  if (rgb && (!rgb[4] || rgb[4] === "1" || rgb[4] === "100%")) return `#${rgb.slice(1, 4).map((value) => Number(value).toString(16).padStart(2, "0")).join("")}`;
  return source;
}

function selectorList(selector) {
  return String(selector || "").split(",").map((item) => item.trim()).filter(Boolean);
}

function staticJsxValue(attribute) {
  if (!attribute?.value) return null;
  if (attribute.value.type === "StringLiteral") return attribute.value.value;
  if (attribute.value.type === "JSXExpressionContainer" && attribute.value.expression?.type === "StringLiteral") {
    return attribute.value.expression.value;
  }
  return null;
}

function jsxAttribute(openingElement, name) {
  return openingElement?.attributes?.find((attribute) => attribute.type === "JSXAttribute" && attribute.name?.name === name) || null;
}

function walkAst(node, visit) {
  if (!node || typeof node !== "object") return;
  visit(node);
  Object.entries(node).forEach(([key, value]) => {
    if (["loc", "start", "end", "extra", "tokens", "comments"].includes(key)) return;
    if (Array.isArray(value)) value.forEach((child) => walkAst(child, visit));
    else if (value && typeof value === "object") walkAst(value, visit);
  });
}

function parseFrontendAst(source) {
  try {
    return parser.parse(source || "", { sourceType: "unambiguous", plugins: ["jsx", "typescript"] });
  } catch {
    return null;
  }
}

function componentDefinitions(ast) {
  const definitions = new Set();
  for (const statement of ast?.program?.body || []) {
    if (["FunctionDeclaration", "ClassDeclaration"].includes(statement.type) && statement.id?.name) definitions.add(statement.id.name);
    if (statement.type !== "VariableDeclaration") continue;
    statement.declarations.forEach((declaration) => {
      if (declaration.id?.type === "Identifier" && ["ArrowFunctionExpression", "FunctionExpression"].includes(declaration.init?.type)) definitions.add(declaration.id.name);
    });
  }
  return definitions;
}

function importedBindings(ast, importer, files) {
  const bindings = new Map();
  for (const statement of ast?.program?.body || []) {
    if (statement.type !== "ImportDeclaration") continue;
    const resolved = resolveImportPath(importer, statement.source?.value, files);
    if (!resolved) continue;
    statement.specifiers.forEach((specifier) => {
      if (specifier.local?.name) bindings.set(specifier.local.name, resolved);
    });
  }
  return bindings;
}

function buildFrontendImportGraph(files) {
  const byPath = new Map((files || [])
    .filter((file) => file && typeof file.path === "string" && typeof file.content === "string")
    .map((file) => [file.path, file.content]));
  const graph = new Map();
  for (const [filePath, content] of byPath.entries()) {
    graph.set(filePath, new Set(importedSpecifiers(content)
      .map((specifier) => resolveImportPath(filePath, specifier, byPath))
      .filter(Boolean)));
  }
  return { byPath, graph };
}

function expandImportGraph(startPath, graph) {
  const reached = new Set();
  const visit = (filePath) => {
    if (!filePath || reached.has(filePath)) return;
    reached.add(filePath);
    for (const imported of graph.get(filePath) || []) visit(imported);
  };
  visit(startPath);
  return reached;
}

function hasCustomRouteSignals(files, paths) {
  const routeSignal = /\b(?:window|document)\.location\.pathname\b|\buse(?:Location|Router|Pathname)\s*\(|\bpathname\b\s*(?:===|!==|==|!=|\.startsWith\s*\(|\.includes\s*\()/i;
  return [...paths].some((filePath) => routeSignal.test(String(files.get(filePath) || "")));
}

function buildRouteOwnership(files) {
  const { byPath, graph } = buildFrontendImportGraph(files);
  const reachability = findReachableFrontendFiles((files || []).filter((file) => file && typeof file.path === "string"));
  const reachablePaths = reachability.reached.size ? reachability.reached : null;
  const routeFiles = [];
  let dynamic = false;

  for (const [filePath, content] of byPath.entries()) {
    if (!/\.(?:jsx?|tsx?)$/i.test(filePath)) continue;
    if (reachablePaths && !reachablePaths.has(filePath)) continue;
    const ast = parseFrontendAst(content);
    if (!ast) continue;
    const bindings = importedBindings(ast, filePath, byPath);
    const definitions = componentDefinitions(ast);
    walkAst(ast.program, (node) => {
      if (node.type !== "JSXElement") return;
      const name = node.openingElement?.name?.name;
      if (name !== "Route") return;
      const pathValue = staticJsxValue(jsxAttribute(node.openingElement, "path"));
      const elementAttribute = jsxAttribute(node.openingElement, "element");
      const componentAttribute = jsxAttribute(node.openingElement, "component");
      let componentName = null;
      if (elementAttribute?.value?.type === "JSXExpressionContainer") {
        const element = elementAttribute.value.expression;
        if (element?.type === "JSXElement") componentName = element.openingElement?.name?.name || null;
      } else if (componentAttribute?.value?.type === "JSXExpressionContainer") {
        componentName = componentAttribute.value.expression?.type === "Identifier"
          ? componentAttribute.value.expression.name
          : null;
      }
      if (!pathValue || !componentName) {
        dynamic = true;
        return;
      }
      const componentPath = bindings.get(componentName) || (definitions.has(componentName) ? filePath : "");
      if (!componentPath) {
        dynamic = true;
        return;
      }
      routeFiles.push({ route: pathValue === "/" ? "/" : pathValue.replace(/\/+$/, ""), componentPath, declarationPath: filePath });
    });
    if (/\b(?:useRoutes|createBrowserRouter|lazy)\s*\(/.test(content) && !content.match(/<Route\b/)) dynamic = true;
  }

  const routes = new Map();
  routeFiles.forEach(({ route, componentPath, declarationPath }) => {
    const owned = routes.get(route) || new Set();
    owned.add(declarationPath);
    expandImportGraph(componentPath, graph).forEach((filePath) => owned.add(filePath));
    routes.set(route, owned);
  });

  if (!routes.size) {
    const candidatePaths = reachability.reached.size ? reachability.reached : new Set(byPath.keys());
    if (hasCustomRouteSignals(byPath, candidatePaths)) dynamic = true;
    const fallbackRoot = reachability.reached.size
      ? [...reachability.reached]
      : [...byPath.keys()].find((filePath) => /frontend\/src\/App\.(?:jsx?|tsx?)$/i.test(filePath));
    if (fallbackRoot) {
      const owned = reachability.reached.size ? new Set(reachability.reached) : expandImportGraph(fallbackRoot, graph);
      routes.set("/", owned);
    } else {
      dynamic = true;
    }
  }

  return { routes, dynamic };
}

function routeEvidence(files, pageScope) {
  if (pageScope !== "homepage") return null;
  const ownership = buildRouteOwnership(files);
  const homepageFiles = ownership.routes.get("/");
  if (!homepageFiles || ownership.dynamic) return { status: "inconclusive", ownership };
  const routeEvidence = new Map();
  for (const [route, paths] of ownership.routes.entries()) {
    routeEvidence.set(route, collectSourceEvidence((files || []).filter((file) => paths.has(file.path))));
  }
  const markerOwners = new Map();
  for (const [route, evidence] of routeEvidence.entries()) {
    for (const marker of new Set([...evidence.markers, ...evidence.bodyClasses])) {
      const owners = markerOwners.get(marker) || new Set();
      owners.add(route);
      markerOwners.set(marker, owners);
    }
  }
  return {
    status: "known",
    ownership,
    homepageEvidence: routeEvidence.get("/") || collectSourceEvidence([]),
    otherEvidence: [...routeEvidence.entries()].filter(([route]) => route !== "/"),
    markerOwners,
  };
}

function routeScopedSelectorStatus(selector, routeInfo) {
  if (!routeInfo) return "reachable";
  if (routeInfo.status !== "known") return "inconclusive";
  const homeStatus = selectorReachability(selector, routeInfo.homepageEvidence);
  if (homeStatus !== "reachable") return homeStatus;
  const shared = routeInfo.otherEvidence.some(([, evidence]) => selectorReachability(selector, evidence) === "reachable");
  if (!shared) return "reachable";
  const selectorTokens = [...String(selector || "").matchAll(/[.#]([a-z_][a-z0-9_-]*)/gi)].map((match) => match[1]);
  const routeScoped = selectorTokens.some((token) => routeInfo.markerOwners.get(token)?.size === 1 && routeInfo.markerOwners.get(token)?.has("/"));
  return routeScoped ? "reachable" : "inconclusive";
}

function collectSourceEvidence(files) {
  const markers = new Set();
  const tags = new Set();
  const bodyClasses = new Set();
  const attributes = new Set();
  let dynamicClasses = false;
  let dynamicAttributes = false;
  (files || []).filter((file) => /frontend\/.*\.(?:html|jsx?|tsx?)$/i.test(file.path)).forEach((file) => {
    const source = file.content || "";
    for (const match of source.matchAll(/<(\w[\w-]*)\b/g)) tags.add(match[1].toLowerCase());
    for (const match of source.matchAll(/(?:className|class|id)\s*=\s*["'`]([^"'`]+)["'`]/g)) {
      match[1].split(/\s+/).filter(Boolean).forEach((token) => markers.add(token));
    }
    for (const match of source.matchAll(/\b([a-z_:][a-z0-9_:-]*)\s*=\s*["'`]([^"'`]+)["'`]/gi)) {
      const name = match[1].toLowerCase();
      attributes.add(name);
      attributes.add(`${name}=${match[2]}`);
    }
    for (const match of source.matchAll(/<body\b[^>]*\bclass\s*=\s*["']([^"']+)["']/gi)) {
      match[1].split(/\s+/).filter(Boolean).forEach((token) => bodyClasses.add(token));
    }
    for (const match of source.matchAll(/document\.body\.classList\.(?:add|toggle)\(\s*["']([^"']+)["']/g)) bodyClasses.add(match[1]);
    if (/(?:className|class)\s*=\s*\{/.test(source)) dynamicClasses = true;
    if (/\b(?:data-[\w-]+|aria-[\w-]+|id)\s*=\s*\{/.test(source)) dynamicAttributes = true;
  });
  return { markers, tags, bodyClasses, attributes, dynamicClasses, dynamicAttributes };
}

function collectCss(files) {
  const declarations = [];
  const variables = new Map();
  (files || []).filter((file) => /\.css$/i.test(file.path)).forEach((file) => {
    let root;
    try { root = postcss.parse(file.content || "", { from: file.path }); } catch { return; }
    root.walkRules((rule) => {
      const context = [];
      for (let parent = rule.parent; parent && parent.type !== "root"; parent = parent.parent) {
        if (parent.type === "atrule") context.unshift(`@${parent.name} ${parent.params}`.trim());
      }
      rule.walkDecls((decl) => {
        const entry = {
          filePath: file.path,
          selector: rule.selector,
          property: decl.prop.toLowerCase(),
          value: String(decl.value).trim(),
          important: Boolean(decl.important),
          context,
          index: declarations.length,
        };
        declarations.push(entry);
        if ((rule.selector === ":root" || rule.selector === "html") && entry.property.startsWith("--")) variables.set(entry.property, entry.value);
      });
    });
  });
  return { declarations, variables };
}

function declarationKey(entry) {
  return `${entry.filePath}\0${entry.context.join("|")}\0${entry.selector}\0${entry.property}`;
}

function changedDeclarations(originalFiles, candidateFiles) {
  const before = collectCss(originalFiles);
  const after = collectCss(candidateFiles);
  const beforeMap = new Map(before.declarations.map((entry) => [declarationKey(entry), `${entry.value}\0${entry.important}`]));
  const changed = after.declarations.filter((entry) => beforeMap.get(declarationKey(entry)) !== `${entry.value}\0${entry.important}`);
  const afterKeys = new Set(after.declarations.map(declarationKey));
  const removed = before.declarations.filter((entry) => !afterKeys.has(declarationKey(entry)));
  return { changed, removed, candidate: after };
}

function selectorReachability(selector, evidence) {
  const results = selectorList(selector).map((part) => {
    const attributeRequirements = [...part.matchAll(/\[\s*([a-z_:][a-z0-9_:-]*)(?:\s*=\s*["']?([^\]"']+)["']?)?\s*\]/gi)]
      .map((match) => match[2] ? `${match[1].toLowerCase()}=${match[2].trim()}` : match[1].toLowerCase());
    if (attributeRequirements.some((requirement) => !evidence.attributes.has(requirement))) return false;
    const source = part.replace(/::?[a-z-]+(?:\([^)]*\))?/gi, "").replace(/\[[^\]]+\]/g, " ");
    const bodyClass = source.match(/\bbody\.([a-z0-9_-]+)/i)?.[1];
    if (bodyClass && !evidence.bodyClasses.has(bodyClass)) return false;
    const tokens = [...source.matchAll(/[.#]([a-z_][a-z0-9_-]*)/gi)].map((match) => match[1]);
    if (tokens.some((token) => !evidence.markers.has(token) && !evidence.bodyClasses.has(token))) return false;
    const tag = source.trim().match(/^([a-z][a-z0-9-]*)\b/i)?.[1]?.toLowerCase();
    if (tag && !["html", "body", "*"].includes(tag) && !evidence.tags.has(tag)) return false;
    return true;
  });
  if (results.some(Boolean)) return "reachable";
  return evidence.dynamicClasses || evidence.dynamicAttributes ? "inconclusive" : "unreachable";
}

function selectorTargetsComponent(selector, targetMarkers) {
  if (!targetMarkers.size) return false;
  return selectorList(selector).some((part) => [...targetMarkers].some((marker) => {
    const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^a-z0-9_-])[.#]${escaped}(?:$|[^a-z0-9_-])`, "i").test(part);
  }));
}

function collectTargetMarkers(files, targetPaths) {
  const markers = new Set();
  (files || []).filter((file) => targetPaths.includes(file.path)).forEach((file) => {
    for (const match of String(file.content || "").matchAll(/(?:className|class|id)\s*=\s*["'`]([^"'`]+)["'`]/g)) {
      match[1].split(/\s+/).filter(Boolean).forEach((token) => markers.add(token));
    }
  });
  return markers;
}

function cssPropertyName(value) {
  return String(value || "").replace(/[A-Z]/g, (character) => `-${character.toLowerCase()}`).toLowerCase();
}

function collectInlineStyles(files, targetPaths) {
  const entries = [];
  let dynamic = false;
  (files || []).filter((file) => targetPaths.includes(file.path) && /\.(?:jsx?|tsx?)$/i.test(file.path)).forEach((file) => {
    let ast;
    try { ast = parser.parse(file.content, { sourceType: "unambiguous", plugins: ["jsx", "typescript"] }); } catch { dynamic = true; return; }
    const visit = (node) => {
      if (!node || typeof node !== "object") return;
      if (node.type === "JSXAttribute" && node.name?.name === "style") {
        const expression = node.value?.type === "JSXExpressionContainer" ? node.value.expression : null;
        if (expression?.type !== "ObjectExpression") dynamic = true;
        else expression.properties.forEach((property) => {
          if (property.type !== "ObjectProperty" || property.computed || !["Identifier", "StringLiteral"].includes(property.key?.type)) {
            dynamic = true;
            return;
          }
          const key = property.key.name || property.key.value;
          if (!["StringLiteral", "NumericLiteral"].includes(property.value?.type)) {
            dynamic = true;
            return;
          }
          entries.push({ filePath: file.path, property: cssPropertyName(key), value: String(property.value.value) });
        });
      }
      Object.entries(node).forEach(([key, value]) => {
        if (!["loc", "start", "end", "extra"].includes(key)) {
          if (Array.isArray(value)) value.forEach(visit);
          else if (value && typeof value === "object") visit(value);
        }
      });
    };
    visit(ast.program);
    if (/\b(?:styled\.[a-z]+|css)\s*`/.test(file.content)) dynamic = true;
  });
  return { entries, dynamic };
}

function isGlobalSelector(selector) {
  return selectorList(selector).some((part) => /^(?::root|html|body|\*|h[1-6]|p|a|button|main|section)(?:\b|\s|:|\.|#|\[)/i.test(part));
}

function selectorSpecificity(selector) {
  const source = String(selector || "").replace(/:where\([^)]*\)/gi, "");
  const ids = (source.match(/#[a-z_][a-z0-9_-]*/gi) || []).length;
  const classes = (source.match(/\.[a-z_][a-z0-9_-]*|\[[^\]]+\]|:(?!:)[a-z-]+/gi) || []).length;
  const elements = (source.replace(/[#.][a-z_][a-z0-9_-]*/gi, " ").match(/(?:^|[\s>+~])(?:[a-z][a-z0-9-]*)/gi) || []).length;
  return ids * 100 + classes * 10 + elements;
}

function selectorIdentityTokens(selector) {
  return new Set([...String(selector || "").matchAll(/[.#]([a-z_][a-z0-9_-]*)/gi)].map((match) => match[1]));
}

function selectorsMayOverlap(left, right) {
  const leftTokens = selectorIdentityTokens(left);
  const rightTokens = selectorIdentityTokens(right);
  if ([...leftTokens].some((token) => rightTokens.has(token))) return true;
  return /\b(?:html|body)\b/i.test(left) && /\b(?:html|body)\b/i.test(right);
}

function isOpaqueBackground(value, variables) {
  const normalized = normalizeColor(value, variables);
  return normalized !== "transparent" && !/^rgba?\([^)]*(?:,|\/)\s*0(?:\.0+)?%?\s*\)$/i.test(String(value || ""));
}

function maskedHomepageBackground(candidateCss, evidence, variables, expectedValue, routeInfo = null) {
  const backgrounds = candidateCss.filter((entry) => ["background", "background-color"].includes(entry.property)
    && routeScopedSelectorStatus(entry.selector, routeInfo) === "reachable");
  const sizes = candidateCss.filter((entry) => ["height", "min-height"].includes(entry.property) && /(?:100vh|100dvh|100svh)/i.test(entry.value));
  return backgrounds.find((entry) => {
    if (normalizeColor(entry.value, variables) === normalizeColor(expectedValue, variables) || !isOpaqueBackground(entry.value, variables)) return false;
    if (!/(?:hero|page|screen|main)/i.test(entry.selector)) return false;
    return sizes.some((size) => size.selector === entry.selector || selectorList(size.selector).some((part) => entry.selector.includes(part)));
  });
}

function validateCssOutcomes(originalFiles, candidateFiles, plan) {
  const criteria = (plan?.criteria || []).filter((criterion) => criterion.kind === "css-property-change");
  if (!criteria.length) return { status: "not_applicable", findings: [] };
  const evidence = collectSourceEvidence(candidateFiles);
  const routeInfo = routeEvidence(candidateFiles, plan.target?.pageScope);
  const delta = changedDeclarations(originalFiles, candidateFiles);
  const targetPaths = [...new Set(criteria.flatMap((criterion) => criterion.targetFiles || []))];
  const targetMarkers = collectTargetMarkers(candidateFiles, targetPaths);
  const originalInline = collectInlineStyles(originalFiles, targetPaths);
  const candidateInline = collectInlineStyles(candidateFiles, targetPaths);
  const findings = [];

  for (const criterion of criteria) {
    const relevant = delta.changed.filter((entry) => criterion.properties.includes(entry.property));
    const selectorStatus = (entry) => criterion.pageScope === "homepage"
      ? routeScopedSelectorStatus(entry.selector, routeInfo)
      : selectorReachability(entry.selector, evidence);
    if (!relevant.length) {
      const beforeInline = new Map(originalInline.entries.map((entry) => [`${entry.filePath}\0${entry.property}`, entry.value]));
      const changedInline = candidateInline.entries.filter((entry) => criterion.properties.includes(entry.property)
        && beforeInline.get(`${entry.filePath}\0${entry.property}`) !== entry.value);
      const matchingInline = criterion.expectedValue
        ? changedInline.filter((entry) => normalizeColor(entry.value, delta.candidate.variables) === normalizeColor(criterion.expectedValue, delta.candidate.variables))
        : changedInline;
      if (matchingInline.length) continue;
      if (candidateInline.dynamic && (criterion.targetFiles || []).length) {
        findings.push({ status: "inconclusive", code: "DYNAMIC_STYLE_OUTCOME_INCONCLUSIVE", message: "Dynamic inline or CSS-in-JS styling prevents reliable static verification of the requested property.", mandatory: true, criterionId: criterion.id, affectedFiles: criterion.targetFiles });
        continue;
      }
      findings.push({ status: "failed", code: "REQUESTED_CSS_PROPERTY_UNCHANGED", message: `The candidate did not change the requested ${criterion.propertyGroup} property.`, mandatory: true, criterionId: criterion.id, affectedFiles: criterion.stylesheetFiles });
      continue;
    }
    const reachable = relevant.filter((entry) => selectorStatus(entry) === "reachable");
    if (!reachable.length) {
      const uncertain = relevant.some((entry) => selectorStatus(entry) === "inconclusive");
      findings.push({ status: uncertain ? "inconclusive" : "failed", code: uncertain ? "CSS_SELECTOR_REACHABILITY_INCONCLUSIVE" : "CSS_SELECTOR_UNREACHABLE", message: uncertain ? "Dynamic class usage prevents reliable selector reachability verification." : "The requested CSS change uses selectors that are not reachable from the generated source.", mandatory: true, criterionId: criterion.id, affectedFiles: relevant.map((entry) => entry.filePath), evidence: relevant.map((entry) => entry.selector).slice(0, 6) });
      continue;
    }
    let scoped = reachable;
    if (criterion.pageScope === "homepage") {
      scoped = reachable.filter((entry) => !isGlobalSelector(entry.selector) || /\b(?:home|homepage|landing)\b/i.test(entry.selector));
      if (!scoped.length) {
        findings.push({ status: "failed", code: "HOMEPAGE_STYLE_NOT_SCOPED", message: "A homepage-only style request was implemented through a site-wide selector.", mandatory: true, criterionId: criterion.id, affectedFiles: reachable.map((entry) => entry.filePath), evidence: reachable.map((entry) => entry.selector).slice(0, 6) });
        continue;
      }
    } else if (criterion.pageScope === "component" && targetMarkers.size) {
      scoped = reachable.filter((entry) => selectorTargetsComponent(entry.selector, targetMarkers));
      if (!scoped.length) {
        findings.push({ status: "failed", code: "COMPONENT_STYLE_NOT_SCOPED", message: "The requested component style was changed only through selectors outside the identified component.", mandatory: true, criterionId: criterion.id, affectedFiles: reachable.map((entry) => entry.filePath) });
        continue;
      }
    }
    if (criterion.expectedValue) {
      scoped = scoped.filter((entry) => normalizeColor(entry.value, delta.candidate.variables) === normalizeColor(criterion.expectedValue, delta.candidate.variables));
      if (!scoped.length) {
        findings.push({ status: "failed", code: "REQUESTED_CSS_VALUE_NOT_APPLIED", message: `The requested ${criterion.expectedValue} value was not applied to a reachable target selector.`, mandatory: true, criterionId: criterion.id, affectedFiles: relevant.map((entry) => entry.filePath) });
        continue;
      }
      const conflictingOverrides = delta.candidate.declarations.filter((entry) => scoped.some((accepted) => accepted.property === entry.property
        && selectorsMayOverlap(accepted.selector, entry.selector)
        && (entry.important && !accepted.important
          || selectorSpecificity(entry.selector) > selectorSpecificity(accepted.selector)
          || (selectorSpecificity(entry.selector) === selectorSpecificity(accepted.selector) && entry.index > accepted.index)))
        && normalizeColor(entry.value, delta.candidate.variables) !== normalizeColor(criterion.expectedValue, delta.candidate.variables)
        && selectorStatus(entry) === "reachable"
        && (entry.important || entry.context.some((context) => /^@media/i.test(context)) || entry.index > Math.min(...scoped.map((accepted) => accepted.index))));
      if (conflictingOverrides.length) {
        findings.push({ status: "inconclusive", code: "CSS_OUTCOME_OVERRIDE_CONFLICT", message: "A reachable declaration can override the requested CSS value in some cascade or viewport conditions.", mandatory: true, criterionId: criterion.id, affectedFiles: [...new Set(conflictingOverrides.map((entry) => entry.filePath))], evidence: conflictingOverrides.map((entry) => `${entry.selector}:${entry.value}`).slice(0, 6) });
        continue;
      }
    }
    if (scoped.every((entry) => entry.context.some((context) => /^@media/i.test(context))) && !/\b(?:responsive|mobile|tablet|desktop|media)\b/i.test(String(plan.instruction || ""))) {
      findings.push({ status: "inconclusive", code: "CSS_OUTCOME_VIEWPORT_LIMITED", message: "The requested style change is only present in a media query, so the general outcome cannot be confirmed.", mandatory: true, criterionId: criterion.id, affectedFiles: scoped.map((entry) => entry.filePath) });
      continue;
    }
    if (criterion.propertyGroup === "background" && criterion.pageScope === "homepage" && criterion.expectedValue) {
      const masking = maskedHomepageBackground(delta.candidate.declarations, evidence, delta.candidate.variables, criterion.expectedValue, routeInfo);
      if (masking) {
        findings.push({ status: "failed", code: "REQUESTED_BACKGROUND_MASKED", message: "A reachable full-viewport child retains an opaque background that masks the requested homepage background.", mandatory: true, criterionId: criterion.id, affectedFiles: [masking.filePath], evidence: [masking.selector] });
      }
    }
  }

  if (plan.target?.pageScope === "homepage") {
    const tokenChanges = delta.changed.filter((entry) => entry.property.startsWith("--") && /^(?::root|html)\b/i.test(entry.selector));
    if (tokenChanges.length) findings.push({ status: "failed", code: "HOMEPAGE_REQUEST_CHANGED_SHARED_TOKEN", message: "A homepage-only request changed shared design tokens.", mandatory: true, affectedFiles: tokenChanges.map((entry) => entry.filePath), evidence: tokenChanges.map((entry) => entry.property).slice(0, 8) });
  }

  if ((plan.preservation || []).some((constraint) => constraint.kind === "preserve-unrelated-colors")) {
    const relevantKeys = new Set(criteria.flatMap((criterion) => delta.changed
      .filter((entry) => criterion.properties.includes(entry.property))
      .filter((entry) => criterion.pageScope !== "homepage" || (!isGlobalSelector(entry.selector) || /\b(?:home|homepage|landing)\b/i.test(entry.selector)))
      .filter((entry) => criterion.pageScope !== "component" || !targetMarkers.size || selectorTargetsComponent(entry.selector, targetMarkers))
      .map(declarationKey)));
    const unrelatedColorChanges = delta.changed.filter((entry) => ["color", "background", "background-color", "border-color", "fill", "stroke"].includes(entry.property)
      && !relevantKeys.has(declarationKey(entry)));
    if (unrelatedColorChanges.length) {
      findings.push({
        status: "failed",
        code: "PRESERVED_COLOR_CHANGED",
        message: "The candidate changed unrelated color declarations despite an explicit preservation instruction.",
        mandatory: true,
        affectedFiles: [...new Set(unrelatedColorChanges.map((entry) => entry.filePath))],
        evidence: unrelatedColorChanges.map((entry) => `${entry.selector}:${entry.property}`).slice(0, 8),
      });
    }
  }
  if ((plan.preservation || []).some((constraint) => constraint.kind === "preserve-typography")) {
    const typographyChanges = delta.changed.filter((entry) => ["font-family", "font-size", "font-style", "font-weight", "letter-spacing", "line-height", "text-align", "text-transform"].includes(entry.property));
    if (typographyChanges.length) findings.push({ status: "failed", code: "PRESERVED_TYPOGRAPHY_CHANGED", message: "The candidate changed typography despite an explicit preservation instruction.", mandatory: true, affectedFiles: [...new Set(typographyChanges.map((entry) => entry.filePath))], evidence: typographyChanges.map((entry) => `${entry.selector}:${entry.property}`).slice(0, 8) });
  }
  if ((plan.preservation || []).some((constraint) => constraint.kind === "preserve-layout")) {
    const layoutChanges = delta.changed.filter((entry) => ["display", "position", "inset", "top", "right", "bottom", "left", "width", "height", "min-width", "min-height", "max-width", "max-height", "grid-template-columns", "grid-template-rows", "grid-area", "flex", "flex-direction", "flex-wrap", "align-items", "align-content", "justify-content", "order"].includes(entry.property));
    if (layoutChanges.length) findings.push({ status: "failed", code: "PRESERVED_LAYOUT_CHANGED", message: "The candidate changed structural layout declarations despite an explicit preservation instruction.", mandatory: true, affectedFiles: [...new Set(layoutChanges.map((entry) => entry.filePath))], evidence: layoutChanges.map((entry) => `${entry.selector}:${entry.property}`).slice(0, 8) });
  }

  const failed = findings.some((finding) => finding.status === "failed");
  const inconclusive = findings.some((finding) => finding.status === "inconclusive");
  return { status: failed ? "failed" : inconclusive ? "inconclusive" : "verified", findings, evidence: { changedDeclarationCount: delta.changed.length } };
}

module.exports = {
  collectSourceEvidence,
  changedDeclarations,
  normalizeColor,
  selectorReachability,
  collectInlineStyles,
  validateCssOutcomes,
};
