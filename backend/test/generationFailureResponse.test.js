const assert = require("node:assert/strict");
const test = require("node:test");
const { getGenerationFailureResponse } = require("../src/services/generationFailureResponse");
const { buildGenerationDiagnostic } = require("../src/services/generationDiagnostics");
const { ProjectGenerationError, validationDiagnosticMetadata } = require("../src/services/projectGenerationService");
const { validateLayoutIslandsAgainstFiles } = require("../src/generation/validators/layoutIdentityValidator");
const { validateFrontendDependencies } = require("../src/generation/validators/frontendDependencyValidator");

test("provider failures retain gateway status with safe actionable messages", () => {
  assert.equal(getGenerationFailureResponse({ code: "PROVIDER_UNAVAILABLE" }).status, 502);
  assert.match(getGenerationFailureResponse({ code: "PROVIDER_UNAVAILABLE" }).message, /AI provider/);
  assert.equal(getGenerationFailureResponse({ code: "PROVIDER_ERROR" }).status, 502);
  assert.equal(getGenerationFailureResponse({ code: "MALFORMED_PROVIDER_RESPONSE" }).status, 502);
  assert.equal(getGenerationFailureResponse({ code: "INVALID_GENERATED_PROJECT" }).status, 422);
  assert.deepEqual(
    (({ status, code, requestId }) => ({ status, code, requestId }))(getGenerationFailureResponse({ code: "PROVIDER_ERROR", generationId: "gen-123" })),
    { status: 502, code: "PROVIDER_ERROR", requestId: "gen-123" },
  );
});

test("source-layout and showcase validation failures remain client errors with safe issue codes", () => {
  const layout = getGenerationFailureResponse(new ProjectGenerationError(
    "The generated project did not satisfy its declared source identity contract. The project was not saved.",
    "LAYOUT_IDENTITY_INVALID",
    { issueCodes: ["FRONTEND_IMPORT_PARSE_FAILED", "LAYOUT_SOURCE_PARSE_FAILED"] },
  ));
  assert.equal(layout.status, 422);
  assert.equal(layout.code, "LAYOUT_IDENTITY_INVALID");
  assert.match(layout.message, /FRONTEND_IMPORT_PARSE_FAILED/);
  assert.match(layout.message, /LAYOUT_SOURCE_PARSE_FAILED/);

  const showcase = getGenerationFailureResponse(new ProjectGenerationError(
    "The generated one-page showcase did not render all planned section anchors. The project was not saved.",
    "SHOWCASE_SECTION_ANCHOR_INVALID",
    { issueCodes: ["SHOWCASE_SECTION_ANCHOR_INVALID"] },
  ));
  assert.equal(showcase.status, 422);
  assert.equal(showcase.code, "SHOWCASE_SECTION_ANCHOR_INVALID");
  assert.match(showcase.message, /SHOWCASE_SECTION_ANCHOR_INVALID/);
});

test("sensitive-content failures keep the generic 422 response and redact detected values", () => {
  const sensitiveValue = "do-not-return-this-sensitive-value";
  const error = new ProjectGenerationError(
    "The generated project did not pass validation. Generated file contains a prohibited secret or private key.",
    "INVALID_GENERATED_PROJECT",
    {
      generationId: "sensitive-http-response-test",
      issueCodes: ["SENSITIVE_CONTENT"],
      affectedFiles: [".env.example"],
      validationDiagnostics: [{
        code: "SENSITIVE_CONTENT",
        file: ".env.example",
        line: 2,
        detectionRule: "credential-assignment",
        rawValue: sensitiveValue,
      }],
    },
  );
  const response = getGenerationFailureResponse(error);
  assert.equal(response.status, 422);
  assert.equal(response.code, "INVALID_GENERATED_PROJECT");
  assert.equal(response.requestId, "sensitive-http-response-test");
  assert.match(response.message, /did not pass validation/i);
  assert.doesNotMatch(JSON.stringify(response), new RegExp(sensitiveValue));
  assert.doesNotMatch(JSON.stringify(response), /rawValue|credential-assignment|\.env\.example/);
});

test("configuration and project validation failures use distinct statuses", () => {
  assert.equal(getGenerationFailureResponse({ code: "PROVIDER_NOT_CONFIGURED" }).status, 503);
  assert.equal(getGenerationFailureResponse({ code: "QUALITY_REPAIR_FAILED", message: "specific safe validation detail" }).status, 422);
  assert.equal(getGenerationFailureResponse({ code: "QUALITY_REPAIR_FAILED", message: "specific safe validation detail" }).message, "specific safe validation detail");
  assert.equal(getGenerationFailureResponse({ code: "QUALITY_REPAIR_PROVIDER_FAILED", message: "validation findings and safe provider failure detail" }).status, 502);
  assert.equal(getGenerationFailureResponse({ code: "QUALITY_REPAIR_PROVIDER_FAILED", message: "validation findings and safe provider failure detail" }).message, "validation findings and safe provider failure detail");
  const outcomeFailure = getGenerationFailureResponse({ code: "REQUEST_OUTCOME_VERIFICATION_FAILED", message: "private validator detail" });
  assert.equal(outcomeFailure.status, 422);
  assert.match(outcomeFailure.message, /previous project was preserved/i);
  assert.doesNotMatch(outcomeFailure.message, /private validator detail/i);
  assert.equal(getGenerationFailureResponse({ code: "FOLLOW_UP_PERSISTENCE_FAILED" }).status, 500);
  assert.match(getGenerationFailureResponse({ code: "FOLLOW_UP_PERSISTENCE_FAILED" }).message, /could not be saved/i);
  const scopeFailure = getGenerationFailureResponse({ code: "UNEXPECTED_BACKEND_SCOPE" });
  assert.equal(scopeFailure.status, 422);
  assert.equal(scopeFailure.code, "UNEXPECTED_BACKEND_SCOPE");
  assert.match(scopeFailure.message, /frontend-only generation plan/i);
});

test("budget exhaustion retains the intended gateway response", () => {
  const result = getGenerationFailureResponse({
    code: "GENERATION_BUDGET_EXHAUSTED",
    generationId: "budget-response-test",
    stage: "provider-budget",
    phase: "quality-repair",
  });
  assert.equal(result.status, 504);
  assert.equal(result.code, "GENERATION_BUDGET_EXHAUSTED");
  assert.equal(result.requestId, "budget-response-test");
});

test("predicted staged infeasibility remains distinct from runtime budget exhaustion", () => {
  const result = getGenerationFailureResponse({
    code: "STAGED_WORKFLOW_INFEASIBLE",
    generationId: "workflow-forecast-test",
    message: "private forecast details",
  });
  assert.equal(result.status, 422);
  assert.equal(result.code, "STAGED_WORKFLOW_INFEASIBLE");
  assert.equal(result.requestId, "workflow-forecast-test");
  assert.match(result.message, /cannot safely fit/i);
  assert.doesNotMatch(result.message, /private forecast details/i);
});

test("budget failures expose safe internal classifications without leaking admission details", () => {
  const admission = new ProjectGenerationError("internal admission detail", "GENERATION_BUDGET_EXHAUSTED", {
    generationId: "budget-admission-test",
    budgetFailureType: "protected-reserve-admission-refused",
    remainingBudgetMs: 120000,
    requiredBudgetMs: 150000,
    budgetShortfallMs: 30000,
    admissionReason: "nominal-or-downstream-reserve-insufficient",
  });
  const response = getGenerationFailureResponse(admission);
  assert.equal(response.status, 504);
  assert.equal(response.code, "GENERATION_BUDGET_EXHAUSTED");
  assert.match(response.message, /remaining generation window/i);
  assert.doesNotMatch(response.message, /120000|150000|30000|nominal/);

  const diagnostic = buildGenerationDiagnostic(admission, { stage: "provider-budget", status: 504, expected: true });
  assert.equal(diagnostic.budgetFailureType, "protected-reserve-admission-refused");
  assert.equal(diagnostic.remainingBudgetMs, 120000);
  assert.equal(diagnostic.requiredBudgetMs, 150000);
  assert.equal(diagnostic.budgetShortfallMs, 30000);
  assert.equal(diagnostic.admissionReason, "nominal-or-downstream-reserve-insufficient");
  assert.doesNotMatch(JSON.stringify(response), /remainingBudgetMs|requiredBudgetMs|admissionReason/);

  const providerTimeout = new ProjectGenerationError("internal timeout detail", "GENERATION_BUDGET_EXHAUSTED", {
    generationId: "budget-provider-timeout-test",
    budgetFailureType: "provider-timeout-deadline",
  });
  assert.match(getGenerationFailureResponse(providerTimeout).message, /provider request reached the generation deadline/i);
});

test("unexpected internal failures are not mislabeled as gateway failures", () => {
  const result = getGenerationFailureResponse(new Error("private internal detail"));
  assert.equal(result.status, 500);
  assert.doesNotMatch(result.message, /private internal detail/);
});

test("unexpected local failures log stage, safe type/code, and stack frames without error text", () => {
  const error = new Error("token=private-value https://private.example/path");
  error.code = "ELOCAL_FAILURE";
  const diagnostic = buildGenerationDiagnostic(error, { stage: "persist-generated-project", status: 500 });
  assert.equal(diagnostic.stage, "persist-generated-project");
  assert.equal(diagnostic.errorType, "Error");
  assert.equal(diagnostic.errorCode, "ELOCAL_FAILURE");
  assert.equal(diagnostic.httpStatus, 500);
  assert.ok(diagnostic.stack.length > 0);
  assert.doesNotMatch(JSON.stringify(diagnostic), /private-value|private\.example/);
});

test("expected provider failures keep their upstream status and do not log a stack", () => {
  const diagnostic = buildGenerationDiagnostic(
    Object.assign(new Error("private provider response"), { name: "ProjectGenerationError", code: "PROVIDER_ERROR" }),
    { stage: "provider-generation", status: 502, expected: true },
  );
  assert.equal(diagnostic.errorCode, "PROVIDER_ERROR");
  assert.equal(diagnostic.httpStatus, 502);
  assert.equal("stack" in diagnostic, false);
});

test("generation diagnostics whitelist provider messages and include correlation metadata", () => {
  const diagnostic = buildGenerationDiagnostic(Object.assign(new Error("secret prompt sk-secret-value"), {
    name: "ProjectGenerationError",
    code: "PROVIDER_ERROR",
    generationId: "gen-safe-1",
    phase: "quality-repair",
    upstreamStatus: 429,
    providerErrorCategory: "rate_limit",
    providerMessage: "Provider quota or rate limit reached.",
  }), { stage: "provider-generation", status: 502, expected: true });
  assert.equal(diagnostic.generationId, "gen-safe-1");
  assert.equal(diagnostic.phase, "quality-repair");
  assert.equal(diagnostic.upstreamStatus, 429);
  assert.equal(diagnostic.providerErrorCategory, "rate_limit");
  assert.equal(diagnostic.providerMessage, "Provider quota or rate limit reached.");
  assert.doesNotMatch(JSON.stringify(diagnostic), /secret prompt|sk-secret-value/);

  const unsafe = buildGenerationDiagnostic(Object.assign(new Error(""), {
    providerErrorCategory: "raw provider details",
    providerMessage: "raw provider prompt echo",
  }), { expected: true });
  assert.equal(unsafe.providerErrorCategory, "unknown");
  assert.equal(unsafe.providerMessage, null);
});

test("layout identity diagnostics preserve only safe issue metadata", () => {
  const error = new ProjectGenerationError("private generated source", "LAYOUT_IDENTITY_INVALID", {
    generationId: "layout-diagnostic-test",
    phase: "candidate-validation",
    issueCodes: ["MISSING_ELEMENT_IDENTITY", "not safe"],
    affectedFiles: ["frontend/src/App.jsx", "../private.js", "backend/src/app.js"],
    validationDiagnostics: [{
      code: "MISSING_ELEMENT_IDENTITY",
      file: "frontend/src/App.jsx",
      line: 14,
      column: 6,
      message: "private source content must not be logged",
    }],
  });
  const diagnostic = buildGenerationDiagnostic(error, { stage: "candidate-validation", status: 500, expected: true });
  assert.deepEqual(diagnostic.issueCodes, ["MISSING_ELEMENT_IDENTITY"]);
  assert.deepEqual(diagnostic.affectedFiles, ["frontend/src/App.jsx", "backend/src/app.js"]);
  assert.deepEqual(diagnostic.validationDiagnostics, [{
    code: "MISSING_ELEMENT_IDENTITY",
    file: "frontend/src/App.jsx",
    line: 14,
    column: 6,
    message: null,
  }]);
  assert.doesNotMatch(JSON.stringify(diagnostic), /private source content|private\.js|not safe/);
});

test("layout parser explanations survive validation, generation error, and controller diagnostics", () => {
  const candidate = {
    schemaVersion: 1,
    project: {
      name: "Parser diagnostic test",
      summary: "A valid project shape for parser diagnostics.",
      stack: ["React", "Vite", "Node.js", "Express", "MongoDB"],
      entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" },
    },
    files: [
      { path: "frontend/package.json", language: "json", content: '{"name":"test","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0"}}' },
      { path: "frontend/index.html", language: "html", content: "<!doctype html><html><body><div id=\"root\"></div></body></html>" },
      { path: "frontend/src/main.jsx", language: "jsx", content: 'import App from "./App.jsx"; createRoot(document.getElementById("root")).render(<App />);' },
      { path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() { return <main><h1>" },
      { path: "backend/package.json", language: "json", content: '{"name":"api","version":"1.0.0","dependencies":{"express":"^5.0.0","mongoose":"^8.0.0"}}' },
      { path: "backend/src/server.js", language: "javascript", content: "const app = require('./app');" },
      { path: "backend/src/app.js", language: "javascript", content: "module.exports = require('express')();" },
      { path: "README.md", language: "markdown", content: "# Test" },
      { path: ".gitignore", language: "text", content: "node_modules" },
      { path: ".env.example", language: "text", content: "MONGO_URI=example" },
    ],
    layoutIslands: { version: 1, islands: [{ containerId: "hero-section", sourceFile: "frontend/src/App.jsx", classification: "static-content", elements: [{ id: "hero-copy", tag: "p" }] }] },
  };
  const validation = validateLayoutIslandsAgainstFiles(candidate.layoutIslands, candidate.files);
  const parserIssue = validation.issues.find((issue) => issue.code === "LAYOUT_SOURCE_PARSE_FAILED");
  assert.ok(parserIssue);
  const error = new ProjectGenerationError("layout source rejected", "LAYOUT_IDENTITY_INVALID", validationDiagnosticMetadata([parserIssue]));
  const diagnostic = buildGenerationDiagnostic(error, { stage: "candidate-validation", status: 500, expected: true });
  const parserDiagnostic = diagnostic.validationDiagnostics[0];
  assert.equal(parserDiagnostic.code, "LAYOUT_SOURCE_PARSE_FAILED");
  assert.equal(parserDiagnostic.file, "frontend/src/App.jsx");
  assert.equal(typeof parserDiagnostic.message, "string");
  assert.ok(parserDiagnostic.message.length > 0);
  assert.doesNotMatch(JSON.stringify(diagnostic), /export default function App|<main>|Parser diagnostic test/);
});

test("layout parser diagnostics preserve only a bounded sanitized syntax explanation", () => {
  const error = new ProjectGenerationError("private generated source", "LAYOUT_IDENTITY_INVALID", {
    validationDiagnostics: [{
      code: "LAYOUT_SOURCE_PARSE_FAILED",
      file: "frontend/src/App.jsx",
      line: 438,
      column: 9,
      message: "Unexpected token '<div>' in C:\\Users\\DELL\\workspace\\App.jsx\n  <div>secret source</div>\n  ^",
    }],
  });
  const diagnostic = buildGenerationDiagnostic(error, { stage: "candidate-validation", status: 500, expected: true });
  const parserDiagnostic = diagnostic.validationDiagnostics[0];
  assert.equal(parserDiagnostic.code, "LAYOUT_SOURCE_PARSE_FAILED");
  assert.equal(parserDiagnostic.file, "frontend/src/App.jsx");
  assert.equal(parserDiagnostic.line, 438);
  assert.equal(parserDiagnostic.column, 9);
  assert.equal(parserDiagnostic.message, "Unexpected token [redacted] in [redacted-path]");
  assert.doesNotMatch(JSON.stringify(diagnostic), /secret source|Users|DELL|workspace\\App|<div>/);
});

test("the reproduced App.jsx parser failure is shared by both validators and affected files are deduplicated", () => {
  const appSource = [
    "import React from \"react\";",
    "export default function App() {",
    "  return (",
    "    <main>",
    "      <h1>Portfolio</h1>",
    "      <p>About</p>",
    "      <section>",
    "        <h2>Projects</h2>",
    "        <p>One</p>",
    "      </section>",
    "    </main>",
    "  );",
    "}",
    "",
    "const footer = true;",
    "}",
  ].join("\n");
  const files = [
    { path: "frontend/package.json", language: "json", content: '{"dependencies":{"react":"^19.0.0","react-dom":"^19.0.0"}}' },
    { path: "frontend/src/App.jsx", language: "jsx", content: appSource },
  ];
  const dependencyIssue = validateFrontendDependencies(files).find((issue) => issue.code === "FRONTEND_IMPORT_PARSE_FAILED");
  const layoutIssue = validateLayoutIslandsAgainstFiles({
    version: 1,
    islands: [{
      containerId: "hero",
      sourceFile: "frontend/src/App.jsx",
      classification: "static-content",
      elements: [{ id: "hero-copy", tag: "p" }],
    }],
  }, files).issues.find((issue) => issue.code === "LAYOUT_SOURCE_PARSE_FAILED");
  assert.ok(dependencyIssue);
  assert.ok(layoutIssue);
  assert.equal(dependencyIssue.file, "frontend/src/App.jsx");
  assert.equal(layoutIssue.file, "frontend/src/App.jsx");
  assert.equal(dependencyIssue.line, 16);
  assert.equal(layoutIssue.line, 16);
  assert.equal(dependencyIssue.column, 0);
  assert.equal(layoutIssue.column, 0);
  assert.match(dependencyIssue.message, /Unexpected token \(16:0\)/);
  assert.match(layoutIssue.message, /Unexpected token \(16:0\)/);
  const metadata = validationDiagnosticMetadata([dependencyIssue, layoutIssue]);
  assert.deepEqual(metadata.affectedFiles, ["frontend/src/App.jsx"]);
  assert.deepEqual(metadata.issueCodes, ["FRONTEND_IMPORT_PARSE_FAILED", "LAYOUT_SOURCE_PARSE_FAILED"]);
});
