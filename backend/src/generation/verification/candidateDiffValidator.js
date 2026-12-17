const parser = require("@babel/parser");
const postcss = require("postcss");

function stripAstMetadata(value) {
  if (Array.isArray(value)) return value.map(stripAstMetadata);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !["start", "end", "loc", "extra", "errors", "comments", "tokens"].includes(key))
    .map(([key, child]) => [key, stripAstMetadata(child)]));
}

function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalJson(value[key])]));
}

function canonicalCss(source) {
  const root = postcss.parse(source || "");
  root.walkComments((comment) => comment.remove());
  root.walk((node) => {
    if (typeof node.raws === "object") node.raws = {};
  });
  return root.toString().replace(/\s+/g, " ").replace(/\s*([{}:;,>+~])\s*/g, "$1").trim();
}

function canonicalSource(file) {
  const source = String(file?.content || "");
  const filePath = String(file?.path || "");
  try {
    if (/\.css$/i.test(filePath)) return `css:${canonicalCss(source)}`;
    if (/\.json$/i.test(filePath)) return `json:${JSON.stringify(canonicalJson(JSON.parse(source)))}`;
    if (/\.(?:jsx?|tsx?)$/i.test(filePath)) {
      const ast = parser.parse(source, { sourceType: "unambiguous", plugins: ["jsx", "typescript"] });
      return `ast:${JSON.stringify(stripAstMetadata(ast.program))}`;
    }
  } catch {
    // Invalid source remains the responsibility of the existing syntax validators.
  }
  return `text:${source.replace(/\s+/g, " ").trim()}`;
}

function compareCandidateFiles(originalFiles, candidateFiles) {
  const original = new Map((originalFiles || []).map((file) => [file.path, file]));
  const candidate = new Map((candidateFiles || []).map((file) => [file.path, file]));
  const paths = new Set([...original.keys(), ...candidate.keys()]);
  const changedFiles = [];
  const formattingOnlyFiles = [];
  const unchangedFiles = [];
  paths.forEach((filePath) => {
    const before = original.get(filePath);
    const after = candidate.get(filePath);
    if (!before || !after) {
      changedFiles.push(filePath);
      return;
    }
    if (before.content === after.content) {
      unchangedFiles.push(filePath);
      return;
    }
    if (canonicalSource(before) === canonicalSource(after)) formattingOnlyFiles.push(filePath);
    else changedFiles.push(filePath);
  });
  return { changedFiles, formattingOnlyFiles, unchangedFiles };
}

function validateCandidateDiff(originalFiles, candidateFiles, plan) {
  const comparison = compareCandidateFiles(originalFiles, candidateFiles);
  if (plan?.status !== "planned") return { status: "not_applicable", findings: [], ...comparison };
  const authorized = new Set(plan.target?.authorizedFiles || []);
  const targetPaths = new Set(plan.criteria.flatMap((criterion) => criterion.targetFiles || []));
  const findings = [];
  if (!comparison.changedFiles.length) {
    findings.push({ status: "failed", code: "REQUEST_OUTCOME_NO_CHANGE", message: "The follow-up candidate contains no meaningful source change.", mandatory: true, affectedFiles: [...new Set([...targetPaths, ...authorized])] });
  } else if (targetPaths.size && !comparison.changedFiles.some((filePath) => targetPaths.has(filePath))) {
    const cssCriterion = plan.criteria.some((criterion) => criterion.kind === "css-property-change");
    const changedAuthorizedStylesheet = cssCriterion && comparison.changedFiles.some((filePath) => authorized.has(filePath) && /\.css$/i.test(filePath));
    if (!changedAuthorizedStylesheet) findings.push({ status: "failed", code: "REQUEST_TARGET_UNCHANGED", message: "The uniquely identified request target was not meaningfully changed.", mandatory: true, affectedFiles: [...targetPaths] });
  }
  const unauthorized = authorized.size ? comparison.changedFiles.filter((filePath) => !authorized.has(filePath)) : [];
  if (unauthorized.length) findings.push({ status: "failed", code: "REQUEST_SCOPE_VIOLATION", message: "The follow-up candidate changed files outside the authorized targeted scope.", mandatory: true, affectedFiles: unauthorized });
  return { status: findings.length ? "failed" : "verified", findings, ...comparison };
}

module.exports = { canonicalSource, compareCandidateFiles, validateCandidateDiff };
