const parser = require("@babel/parser");

function sourceFiles(files) {
  return (files || []).filter((file) => file && typeof file.path === "string" && typeof file.content === "string");
}

function countOccurrences(source, value) {
  if (!value) return 0;
  let count = 0;
  let offset = 0;
  while ((offset = source.indexOf(value, offset)) !== -1) {
    count += 1;
    offset += value.length;
  }
  return count;
}

function collectStaticRoutes(files) {
  const routes = new Set();
  let dynamic = false;
  sourceFiles(files).filter((file) => /frontend\/.*\.(?:jsx?|tsx?)$/i.test(file.path)).forEach((file) => {
    try {
      parser.parse(file.content, { sourceType: "unambiguous", plugins: ["jsx", "typescript"] });
    } catch {
      return;
    }
    for (const match of file.content.matchAll(/<Route\b[^>]*\bpath\s*=\s*["'`]([^"'`]+)["'`]/g)) routes.add(match[1]);
    for (const match of file.content.matchAll(/\b(?:to|href)\s*=\s*["'`](\/[a-z0-9/_-]*)["'`]/gi)) routes.add(match[1]);
    if (/<Route\b[^>]*\bpath\s*=\s*\{/.test(file.content) || /\b(?:to|href)\s*=\s*\{/.test(file.content)) dynamic = true;
  });
  return { routes, dynamic };
}

function collectStaticVisibleText(source) {
  let ast;
  try { ast = parser.parse(source || "", { sourceType: "unambiguous", plugins: ["jsx", "typescript"] }); } catch { return null; }
  const values = [];
  const add = (value) => {
    const normalized = String(value || "").replace(/\s+/g, " ").trim();
    if (normalized) values.push(normalized);
  };
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "JSXText") add(node.value);
    if (node.type === "JSXExpressionContainer" && node.expression?.type === "StringLiteral") add(node.expression.value);
    if (node.type === "JSXExpressionContainer" && node.expression?.type === "TemplateLiteral" && !node.expression.expressions?.length) add(node.expression.quasis?.[0]?.value?.cooked);
    if (node.type === "JSXAttribute" && ["alt", "title", "placeholder", "aria-label"].includes(node.name?.name)) {
      if (node.value?.type === "StringLiteral") add(node.value.value);
      if (node.value?.type === "JSXExpressionContainer" && node.value.expression?.type === "StringLiteral") add(node.value.expression.value);
    }
    Object.entries(node).forEach(([key, value]) => {
      if (!["loc", "start", "end", "extra"].includes(key)) {
        if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === "object") visit(value);
      }
    });
  };
  visit(ast.program);
  return values;
}

function validateSourceOutcomes(originalFiles, candidateFiles, plan, comparison = {}) {
  const criteria = (plan?.criteria || []).filter((criterion) => ["literal-replacement", "literal-preserved", "static-content-preserved", "static-route-exists", "target-file-changed"].includes(criterion.kind));
  if (!criteria.length) return { status: "not_applicable", findings: [] };
  const beforeByPath = new Map(sourceFiles(originalFiles).map((file) => [file.path, file.content]));
  const afterByPath = new Map(sourceFiles(candidateFiles).map((file) => [file.path, file.content]));
  const findings = [];
  for (const criterion of criteria) {
    if (criterion.kind === "target-file-changed") {
      if (!(criterion.targetFiles || []).some((filePath) => (comparison.changedFiles || []).includes(filePath))) {
        findings.push({ status: "failed", code: "REQUEST_TARGET_UNCHANGED", message: "The uniquely identified component was not meaningfully changed.", mandatory: true, criterionId: criterion.id, affectedFiles: criterion.targetFiles });
      }
      continue;
    }
    if (criterion.kind === "literal-preserved") {
      const beforeCount = [...beforeByPath.values()].reduce((count, source) => count + countOccurrences(source, criterion.value), 0);
      const afterCount = [...afterByPath.values()].reduce((count, source) => count + countOccurrences(source, criterion.value), 0);
      if (!beforeCount) {
        findings.push({ status: "inconclusive", code: "PRESERVED_LITERAL_NOT_FOUND", message: "The explicitly preserved literal was not found in the original source.", mandatory: true, criterionId: criterion.id, affectedFiles: criterion.targetFiles });
      } else if (afterCount < beforeCount) {
        findings.push({ status: "failed", code: "PRESERVED_LITERAL_REMOVED", message: "The candidate removed explicitly preserved content.", mandatory: true, criterionId: criterion.id, affectedFiles: criterion.targetFiles });
      }
      continue;
    }
    if (criterion.kind === "static-content-preserved") {
      const missing = [];
      let observed = 0;
      for (const filePath of criterion.targetFiles || []) {
        const beforeValues = collectStaticVisibleText(beforeByPath.get(filePath));
        const afterValues = collectStaticVisibleText(afterByPath.get(filePath));
        if (!beforeValues || !afterValues) {
          findings.push({ status: "inconclusive", code: "STATIC_CONTENT_VERIFICATION_INCONCLUSIVE", message: "The target component could not be parsed for static content preservation.", mandatory: true, criterionId: criterion.id, affectedFiles: [filePath] });
          continue;
        }
        observed += beforeValues.length;
        const remaining = [...afterValues];
        beforeValues.forEach((value) => {
          const index = remaining.indexOf(value);
          if (index === -1) missing.push({ filePath, value });
          else remaining.splice(index, 1);
        });
      }
      if (!observed) findings.push({ status: "inconclusive", code: "STATIC_CONTENT_NOT_OBSERVABLE", message: "No static visible content was available to verify the preservation instruction.", mandatory: true, criterionId: criterion.id, affectedFiles: criterion.targetFiles });
      else if (missing.length) findings.push({ status: "failed", code: "PRESERVED_STATIC_CONTENT_CHANGED", message: "The candidate changed or removed static visible content despite an explicit preservation instruction.", mandatory: true, criterionId: criterion.id, affectedFiles: [...new Set(missing.map((item) => item.filePath))], evidence: missing.map((item) => item.value.slice(0, 80)).slice(0, 8) });
      continue;
    }
    if (criterion.kind === "literal-replacement") {
      const matches = (criterion.targetFiles || []).filter((filePath) => countOccurrences(beforeByPath.get(filePath) || "", criterion.from) > 0);
      if (!matches.length) {
        findings.push({ status: "inconclusive", code: "REQUESTED_TEXT_TARGET_NOT_FOUND", message: "The requested original text was not found in the identified target files.", mandatory: true, criterionId: criterion.id, affectedFiles: criterion.targetFiles });
        continue;
      }
      if (matches.length > 1 || matches.some((filePath) => countOccurrences(beforeByPath.get(filePath), criterion.from) > 1)) {
        findings.push({ status: "inconclusive", code: "REQUESTED_TEXT_TARGET_AMBIGUOUS", message: "The requested original text occurs more than once, so the intended occurrence cannot be proven statically.", mandatory: true, criterionId: criterion.id, affectedFiles: matches });
        continue;
      }
      const filePath = matches[0];
      const beforeOld = countOccurrences(beforeByPath.get(filePath), criterion.from);
      const afterOld = countOccurrences(afterByPath.get(filePath) || "", criterion.from);
      const beforeNew = countOccurrences(beforeByPath.get(filePath), criterion.to);
      const afterNew = countOccurrences(afterByPath.get(filePath) || "", criterion.to);
      if (afterOld >= beforeOld || afterNew <= beforeNew) {
        findings.push({ status: "failed", code: "REQUESTED_TEXT_NOT_REPLACED", message: "The candidate did not perform the requested literal text replacement in the identified target.", mandatory: true, criterionId: criterion.id, affectedFiles: [filePath] });
      }
      continue;
    }
    const routes = collectStaticRoutes(candidateFiles);
    if (!routes.routes.has(criterion.route)) {
      findings.push({ status: routes.dynamic ? "inconclusive" : "failed", code: routes.dynamic ? "STATIC_ROUTE_VERIFICATION_INCONCLUSIVE" : "REQUESTED_STATIC_ROUTE_MISSING", message: routes.dynamic ? "Dynamic route or link expressions prevent reliable static route verification." : `The requested static route ${criterion.route} is not present in the candidate source.`, mandatory: true, criterionId: criterion.id, affectedFiles: criterion.targetFiles });
    } else {
      const escapedRoute = criterion.route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const routePattern = new RegExp(`["'\`]${escapedRoute}["'\`]`, "g");
      const targetPaths = criterion.targetFiles || [];
      const beforeCount = targetPaths.reduce((count, filePath) => count + (beforeByPath.get(filePath)?.match(routePattern)?.length || 0), 0);
      const afterCount = targetPaths.reduce((count, filePath) => count + (afterByPath.get(filePath)?.match(routePattern)?.length || 0), 0);
      if (afterCount <= beforeCount) findings.push({ status: "failed", code: "REQUESTED_ROUTE_TARGET_UNCHANGED", message: "The requested static destination was not added to the identified navigation target.", mandatory: true, criterionId: criterion.id, affectedFiles: targetPaths });
    }
  }
  const failed = findings.some((finding) => finding.status === "failed");
  const inconclusive = findings.some((finding) => finding.status === "inconclusive");
  return { status: failed ? "failed" : inconclusive ? "inconclusive" : "verified", findings };
}

module.exports = { collectStaticRoutes, collectStaticVisibleText, validateSourceOutcomes };
