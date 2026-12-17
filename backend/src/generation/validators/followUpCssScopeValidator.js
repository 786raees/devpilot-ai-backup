const path = require("node:path");
const postcss = require("postcss");

function normalizedPath(value) {
  return typeof value === "string" ? value.replace(/\\/g, "/") : "";
}

function basename(value) {
  return path.posix.basename(normalizedPath(value)).toLowerCase();
}

function isCssPath(value) {
  return /\.css$/i.test(value || "");
}

function cssToken(value) {
  return String(value || "").trim().replace(/^[.#]/, "");
}

function extractSourceMarkers(source) {
  const markers = new Set();
  if (typeof source !== "string") return markers;
  const patterns = [
    /\b(?:className|class)\s*=\s*["'`]([^"'`]+)["'`]/g,
    /\bid\s*=\s*["'`]([^"'`]+)["'`]/g,
    /\bclassName\s*=\s*\{\s*styles\.([a-zA-Z0-9_-]+)/g,
    /\bclassName\s*=\s*\{\s*styles\[["'`]([^"'`]+)["'`]\]/g,
  ];
  patterns.forEach((pattern) => {
    for (const match of source.matchAll(pattern)) {
      String(match[1]).split(/\s+/).map(cssToken).filter(Boolean).forEach((token) => markers.add(token));
    }
  });
  return markers;
}

function collectFrontendFiles(files) {
  return (Array.isArray(files) ? files : [])
    .filter((file) => file && typeof file.path === "string" && file.path.startsWith("frontend/"));
}

function collectTargetComponentPaths(scope, instruction, filesByPath) {
  const requested = Array.isArray(scope?.requestedFiles) ? scope.requestedFiles : [];
  const requestedPaths = requested.map((file) => file?.path).filter(Boolean);
  const words = String(instruction || "").toLowerCase().match(/[a-z][a-z0-9-]*/g) || [];
  const targetWords = new Set(words.filter((word) => [
    "contact", "form", "hero", "about", "portfolio", "gallery", "service", "testimonial", "footer", "header", "navigation", "navbar",
  ].includes(word)));
  const components = requestedPaths
    .filter((filePath) => /\.(?:jsx?|tsx?)$/i.test(filePath))
    .map((filePath) => ({ path: filePath, base: basename(filePath).replace(/\.[^.]+$/, "") }))
    .filter(({ base }) => !["app", "main", "index", "server"].includes(base));
  if (!components.length) return [];
  const scored = components.map((component) => ({
    ...component,
    score: [...targetWords].reduce((score, word) => score + (component.base.includes(word) ? 2 : 0), 0),
  }));
  const highest = Math.max(...scored.map((item) => item.score));
  return (highest > 0 ? scored.filter((item) => item.score === highest) : scored)
    .map((item) => filesByPath.get(item.path.toLowerCase()))
    .filter(Boolean)
    .map((file) => file.path);
}

function selectorParts(selector) {
  const parts = [];
  let current = "";
  let depth = 0;
  for (const character of String(selector || "")) {
    if (character === "(" || character === "[") depth += 1;
    if (character === ")" || character === "]") depth = Math.max(0, depth - 1);
    if (character === "," && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = "";
    } else current += character;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function selectorHasMarker(selector, markers) {
  return [...markers].some((marker) => {
    const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^a-z0-9_-])[.#]${escaped}(?:$|[^a-z0-9_-])`, "i").test(selector);
  });
}

function declarationSignature(node) {
  return (node.nodes || [])
    .filter((child) => child.type === "decl")
    .map((child) => `${child.prop.toLowerCase()}:${String(child.value).replace(/\s+/g, " ").trim()}${child.important ? " !important" : ""}`)
    .join(";");
}

function cssEntries(source) {
  const root = postcss.parse(source || "");
  const entries = [];
  const visit = (container, atRuleContext = []) => {
    (container.nodes || []).forEach((node) => {
      if (node.type === "rule") {
        entries.push({
          context: [...atRuleContext],
          selector: node.selector,
          signature: declarationSignature(node),
        });
        visit(node, [...atRuleContext, `nest:${node.selector}`]);
      } else if (node.type === "atrule" && node.nodes) {
        const context = [...atRuleContext, `@${node.name} ${node.params || ""}`.trim()];
        if ((node.nodes || []).some((child) => child.type === "decl")) {
          entries.push({ context, selector: `@${node.name} ${node.params || ""}`.trim(), signature: declarationSignature(node) });
        }
        visit(node, context);
      }
    });
  };
  visit(root);
  return entries;
}

function changedCssEntries(before, after) {
  const beforeEntries = cssEntries(before);
  const afterEntries = cssEntries(after);
  const group = (entries) => {
    const result = new Map();
    entries.forEach((entry) => {
      const key = `${entry.context.join("|")}::${entry.selector}`;
      const list = result.get(key) || [];
      list.push(entry);
      result.set(key, list);
    });
    return result;
  };
  const beforeGroups = group(beforeEntries);
  const afterGroups = group(afterEntries);
  const keys = new Set([...beforeGroups.keys(), ...afterGroups.keys()]);
  const changed = [];
  keys.forEach((key) => {
    const beforeList = beforeGroups.get(key) || [];
    const afterList = afterGroups.get(key) || [];
    const count = Math.max(beforeList.length, afterList.length);
    for (let index = 0; index < count; index += 1) {
      const previous = beforeList[index];
      const current = afterList[index];
      if (!previous || !current || previous.signature !== current.signature) {
        changed.push(current || previous);
      }
    }
  });
  return changed;
}

function validateFollowUpCssScope(candidateFiles, context = {}, followUpScope = null) {
  if (!followUpScope?.requestedFiles?.length || !/^named-component(?:-|$)/.test(followUpScope.reason || "")) return [];
  const instruction = context.followUpInstruction || "";
  const existingFiles = collectFrontendFiles(context.existingGeneratedFiles);
  const currentFiles = collectFrontendFiles(candidateFiles);
  const existingByPath = new Map(existingFiles.map((file) => [file.path.toLowerCase(), file]));
  const currentByPath = new Map(currentFiles.map((file) => [file.path.toLowerCase(), file]));
  const selectedPaths = new Set(followUpScope.requestedFiles.map((file) => file?.path).filter(Boolean));
  const targetComponentPaths = collectTargetComponentPaths(followUpScope, instruction, existingByPath);
  if (!targetComponentPaths.length) {
    return [{
      code: "FOLLOW_UP_CSS_SCOPE_AMBIGUOUS",
      message: "The targeted follow-up CSS scope could not be established safely.",
      affectedFiles: [...selectedPaths].filter(isCssPath),
    }];
  }

  const targetMarkers = new Set();
  targetComponentPaths.forEach((filePath) => {
    [existingByPath.get(filePath.toLowerCase()), currentByPath.get(filePath.toLowerCase())].forEach((file) => {
      extractSourceMarkers(file?.content).forEach((marker) => targetMarkers.add(marker));
    });
  });
  const otherMarkers = new Set();
  existingFiles.filter((file) => !targetComponentPaths.includes(file.path)).forEach((file) => {
    extractSourceMarkers(file.content).forEach((marker) => otherMarkers.add(marker));
  });
  const uniqueMarkers = new Set([...targetMarkers].filter((marker) => !otherMarkers.has(marker)));
  if (!uniqueMarkers.size) {
    return [{
      code: "FOLLOW_UP_CSS_SCOPE_AMBIGUOUS",
      message: "The targeted follow-up has no unique section wrapper or class that can safely scope CSS changes.",
      affectedFiles: [...selectedPaths].filter(isCssPath),
    }];
  }
  const violations = [];
  const selectedCssFiles = currentFiles.filter((file) => selectedPaths.has(file.path) && isCssPath(file.path));
  selectedCssFiles.forEach((file) => {
    const before = existingByPath.get(file.path.toLowerCase());
    if (!before || before.content === file.content) return;
    changedCssEntries(before.content, file.content).forEach((entry) => {
      const selector = entry.selector || "";
      const scoped = selectorParts(selector).every((part) => selectorHasMarker(part, uniqueMarkers));
      if (!scoped) {
        violations.push({
          code: "FOLLOW_UP_CSS_SCOPE_VIOLATION",
          message: `A targeted follow-up changed an unrelated CSS selector in ${file.path}.`,
          affectedFiles: [file.path],
          selector: selector.slice(0, 160),
          atRuleContext: entry.context.slice(0, 4),
        });
      }
    });
  });
  return violations.slice(0, 20);
}

module.exports = {
  validateFollowUpCssScope,
};
