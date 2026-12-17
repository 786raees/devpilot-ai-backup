const path = require("node:path");

const STYLE_PROPERTY_GROUPS = Object.freeze({
  background: ["background", "background-color"],
  color: ["color"],
  typography: ["font-family", "font-size", "font-style", "font-weight", "letter-spacing", "line-height", "text-align", "text-transform"],
  spacing: ["gap", "column-gap", "row-gap", "margin", "margin-block", "margin-inline", "margin-top", "margin-right", "margin-bottom", "margin-left", "padding", "padding-block", "padding-inline", "padding-top", "padding-right", "padding-bottom", "padding-left"],
});

const CSS_COLOR_NAMES = new Set([
  "black", "white", "red", "green", "blue", "yellow", "orange", "purple", "pink", "gray", "grey", "transparent",
]);

function normalizedFiles(files) {
  return (Array.isArray(files) ? files : []).filter((file) => file && typeof file.path === "string" && typeof file.content === "string");
}

function requestedPaths(followUpScope) {
  return (Array.isArray(followUpScope?.requestedFiles) ? followUpScope.requestedFiles : [])
    .map((file) => file?.path)
    .filter((value) => typeof value === "string");
}

function extractExplicitColor(instruction) {
  const source = String(instruction || "");
  const colorPattern = "(#(?:[0-9a-f]{3,8})\\b|(?:rgb|hsl)a?\\([^)]*\\)|\\b(?:white|black|red|blue|green|transparent|grey|gray)\\b)";
  const transition = source.match(new RegExp(`(?:background(?:-color|\\s+color)?|text\\s+color|foreground\\s+color|\\bcolor)[^.\\n]{0,80}?\\b(?:back\\s+)?to\\s+${colorPattern}`, "i"));
  if (transition) return transition.at(-1).toLowerCase();
  const directed = source.match(new RegExp(`(?:background(?:-color|\\s+color)?|text\\s+color|foreground\\s+color|\\bcolor)\\s*(?:back\\s+)?(?:to|as|be|become|=)?\\s*${colorPattern}`, "i"))
    || source.match(new RegExp(`(?:change|set|update|make|adjust|replace)\\b[^.\\n]{0,80}?${colorPattern}`, "i"));
  if (directed) return directed.at(-1).toLowerCase();
  const values = [...source.matchAll(new RegExp(colorPattern, "gi"))].map((match) => match[1]);
  return values.at(-1)?.toLowerCase() || null;
}

function extractLiteralReplacement(instruction) {
  const source = String(instruction || "");
  const match = source.match(/\b(?:change|replace|update)\s+["'“]([^"'”]{1,240})["'”]\s+(?:to|with)\s+["'“]([^"'”]{1,240})["'”]/i);
  return match ? { from: match[1], to: match[2] } : null;
}

function extractStaticRoute(instruction) {
  const source = String(instruction || "");
  const route = source.match(/(?:\b(?:route|link|navigate|navigation|href|destination)\b[^\n]{0,60}?)["'`](\/[a-z0-9/_-]*)["'`]/i)
    || source.match(/\b(?:to|at)\s+(\/[a-z0-9/_-]*)\b/i);
  return route?.[1] || null;
}

function extractPreservedLiterals(instruction) {
  const values = [];
  for (const match of String(instruction || "").matchAll(/\b(?:preserv(?:e|ing)|keep(?:ing)?|retain(?:ing)?)\b[^.\n]{0,50}?["'“]([^"'”]{1,240})["'”]/gi)) values.push(match[1]);
  return [...new Set(values)];
}

function componentCandidates(paths) {
  return paths.filter((filePath) => /frontend\/src\/.*\.(?:jsx?|tsx?)$/i.test(filePath))
    .filter((filePath) => !/(?:^|\/)(?:App|main|index)\.(?:jsx?|tsx?)$/i.test(filePath));
}

function createRequestAcceptancePlan(context = {}, followUpScope = null) {
  const instruction = typeof context.followUpInstruction === "string" ? context.followUpInstruction.trim() : "";
  if (!instruction || !normalizedFiles(context.existingGeneratedFiles).length) {
    return { status: "not_applicable", objectivelyVerifiable: false, verificationLevel: "none", criteria: [], preservation: [], reason: "not-a-follow-up" };
  }

  const lower = instruction.toLowerCase();
  const scopePaths = requestedPaths(followUpScope);
  const components = componentCandidates(scopePaths);
  const stylesheets = scopePaths.filter((filePath) => /\.css$/i.test(filePath));
  const pageScope = /\b(?:homepage|home\s+page)\b/.test(lower)
    ? "homepage"
    : /\b(?:site[-\s]?wide|global|whole\s+(?:site|website)|every\s+page|all\s+pages)\b/.test(lower)
      ? "site-wide"
      : components.length === 1 ? "component" : "unspecified";
  const preservation = [];
  if (/\b(?:homepage|home\s+page)\s+only\b|\bdo\s+not\s+(?:modify|change|redesign)\s+(?:any\s+)?(?:other|separate)\b/i.test(instruction)) {
    preservation.push({ kind: "authorized-files-only", files: scopePaths });
  }
  const preserveVerb = "(?:preserv(?:e|ing)|keep(?:ing)?|retain(?:ing)?)";
  if (new RegExp(`\\b${preserveVerb}\\b[^.\\n]{0,100}\\b(?:color|palette)s?\\b`, "i").test(instruction)) preservation.push({ kind: "preserve-unrelated-colors" });
  if (new RegExp(`\\b${preserveVerb}\\b[^.\\n]{0,100}\\b(?:content|text|details|copy)\\b`, "i").test(instruction)) preservation.push({ kind: "preserve-content" });
  if (new RegExp(`\\b${preserveVerb}\\b[^.\\n]{0,100}\\b(?:typography|font|type\\s+style)\\b`, "i").test(instruction)) preservation.push({ kind: "preserve-typography" });
  if (new RegExp(`\\b${preserveVerb}\\b[^.\\n]{0,100}\\b(?:layout|structure|alignment)\\b`, "i").test(instruction)) preservation.push({ kind: "preserve-layout" });
  if (/\b(?:preserve|keep|retain)\b[^.\n]{0,100}\b(?:typography|font|type\s+style)\b/i.test(instruction)) preservation.push({ kind: "preserve-typography" });
  if (/\b(?:preserve|keep|retain)\b[^.\n]{0,100}\b(?:layout|spacing|alignment|structure)\b/i.test(instruction)) preservation.push({ kind: "preserve-layout" });

  const criteria = [];
  const explicitColor = extractExplicitColor(instruction);
  const actionableInstruction = instruction.replace(/\b(?:preserv(?:e|ing)|keep(?:ing)?|retain(?:ing)?)\b[^.\n;]*/gi, "");
  const changeVerb = "(?:change|set|update|make|adjust|replace|improve|refine|modify|fix)";
  const requestsProperty = (propertyPattern) => new RegExp(`\\b${changeVerb}\\b[^.\\n;]{0,100}\\b(?:${propertyPattern})\\b|\\b(?:${propertyPattern})\\b[^.\\n;]{0,60}\\b(?:to|as|should\\s+be|become)\\b`, "i").test(actionableInstruction);
  const mentionsBackground = requestsProperty("background(?:-color|\\s+color)?");
  const mentionsColor = requestsProperty("(?:text\\s+color|foreground\\s+color|color)");
  if (mentionsBackground || mentionsColor) {
    const group = mentionsBackground ? "background" : "color";
    criteria.push({
      id: `style-${group}`,
      kind: "css-property-change",
      mandatory: true,
      propertyGroup: group,
      properties: STYLE_PROPERTY_GROUPS[group],
      expectedValue: explicitColor,
      pageScope,
      targetFiles: components,
      stylesheetFiles: stylesheets,
    });
  }
  if (requestsProperty("(?:typography|font|line-height|letter-spacing|text\\s+alignment)")) {
    criteria.push({ id: "style-typography", kind: "css-property-change", mandatory: true, propertyGroup: "typography", properties: STYLE_PROPERTY_GROUPS.typography, expectedValue: null, pageScope, targetFiles: components, stylesheetFiles: stylesheets });
  }
  if (requestsProperty("(?:spacing|padding|margin|gap)")) {
    criteria.push({ id: "style-spacing", kind: "css-property-change", mandatory: true, propertyGroup: "spacing", properties: STYLE_PROPERTY_GROUPS.spacing, expectedValue: null, pageScope, targetFiles: components, stylesheetFiles: stylesheets });
  }

  const replacement = extractLiteralReplacement(instruction);
  if (replacement) criteria.push({ id: "literal-content", kind: "literal-replacement", mandatory: true, ...replacement, targetFiles: components.length ? components : scopePaths });
  extractPreservedLiterals(instruction).forEach((value, index) => criteria.push({ id: `preserved-literal-${index + 1}`, kind: "literal-preserved", mandatory: true, value, targetFiles: components.length ? components : scopePaths }));
  if (preservation.some((item) => item.kind === "preserve-content") && components.length) {
    criteria.push({ id: "preserve-static-content", kind: "static-content-preserved", mandatory: true, targetFiles: components });
  }
  const route = extractStaticRoute(instruction);
  if (route) criteria.push({ id: "static-route", kind: "static-route-exists", mandatory: true, route, targetFiles: scopePaths });

  if (!criteria.length && components.length === 1 && /\b(?:change|update|edit|modify)\b/i.test(instruction)) {
    criteria.push({ id: "target-component", kind: "target-file-changed", mandatory: true, targetFiles: components });
  }

  const ownershipKnown = scopePaths.length > 0;
  if (!criteria.length) {
    return {
      status: /\b(?:professional|beautiful|modern|polished|better|improve)\b/i.test(instruction) ? "inconclusive" : "not_applicable",
      objectivelyVerifiable: false,
      verificationLevel: "none",
      requestCategory: "unsupported-or-subjective",
      target: { pageScope, componentPaths: components, authorizedFiles: scopePaths },
      criteria: [],
      preservation,
      reason: "no-objective-criterion",
    };
  }
  if (!ownershipKnown) {
    return {
      status: "inconclusive",
      objectivelyVerifiable: false,
      verificationLevel: "none",
      requestCategory: criteria[0].kind,
      target: { pageScope, componentPaths: components, authorizedFiles: [] },
      criteria: [],
      preservation,
      reason: "target-ownership-unresolved",
    };
  }

  return {
    status: "planned",
    objectivelyVerifiable: true,
    verificationLevel: criteria.every((criterion) => criterion.expectedValue || criterion.kind !== "css-property-change") ? "full" : "partial",
    requestCategory: criteria.length === 1 ? criteria[0].kind : "multi-criterion",
    target: {
      pageScope,
      componentPaths: components,
      authorizedFiles: scopePaths,
      labels: components.map((filePath) => path.posix.basename(filePath).replace(/\.[^.]+$/, "")),
    },
    criteria,
    preservation,
    reason: followUpScope?.reason || "deterministic-follow-up-plan",
    instruction,
  };
}

module.exports = {
  STYLE_PROPERTY_GROUPS,
  createRequestAcceptancePlan,
  extractExplicitColor,
  extractLiteralReplacement,
  extractPreservedLiterals,
  extractStaticRoute,
};
