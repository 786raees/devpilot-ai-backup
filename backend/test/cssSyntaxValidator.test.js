const assert = require("node:assert/strict");
const test = require("node:test");
const { validateCssSyntax } = require("../src/generation/validators/cssSyntaxValidator");

function cssFile(path, content) {
  return { path, language: "css", content };
}

test("valid CSS, CSS modules, variables, and modern syntax pass", () => {
  const issues = validateCssSyntax([
    cssFile("frontend/src/index.css", `:root { --brand: oklch(60% 0.2 250); }
@layer components { .card { color: var(--brand); display: grid; } }
@supports (selector(:has(*))) { .card:has(.icon) { gap: 1rem; } }`),
    cssFile("frontend/src/components/Card.module.css", ".root { composes: card; color: var(--brand); }"),
  ]);
  assert.deepEqual(issues, []);
});

test("invalid declarations and unclosed blocks return bounded locations and categories", () => {
  const issues = validateCssSyntax([
    cssFile("frontend/src/invalid.css", ".card { color #fff; }"),
    cssFile("frontend/src/unclosed.module.css", ".card { color: red;"),
  ]);

  assert.equal(issues.length, 2);
  assert.deepEqual(issues.map((issue) => issue.code), ["CSS_SYNTAX_INVALID", "CSS_SYNTAX_INVALID"]);
  assert.deepEqual(issues.map((issue) => issue.file), [
    "frontend/src/invalid.css",
    "frontend/src/unclosed.module.css",
  ]);
  assert.ok(issues.every((issue) => Number.isInteger(issue.line) && Number.isInteger(issue.column)));
  assert.equal(issues[0].syntaxCategory, "invalid-declaration");
  assert.equal(issues[1].syntaxCategory, "unclosed-block");
  assert.ok(issues.every((issue) => issue.message.length <= 240));
  assert.ok(issues.every((issue) => !JSON.stringify(issue).includes("color #fff")));
});

test("multiple CSS errors remain bounded and unrelated files are ignored", () => {
  const issues = validateCssSyntax([
    cssFile("frontend/src/a.css", ".a { color: ;"),
    cssFile("frontend/src/b.css", ".b { padding 1rem; }"),
    { path: "frontend/src/App.jsx", language: "jsx", content: "const broken = ;" },
    { path: "README.md", language: "markdown", content: "# docs" },
  ]);

  assert.equal(issues.length, 2);
  assert.deepEqual(issues.map((issue) => issue.file), ["frontend/src/a.css", "frontend/src/b.css"]);
  assert.ok(issues.every((issue) => issue.file.length <= 240));
  assert.ok(issues.every((issue) => issue.message === "Generated CSS contains invalid syntax."));
});

test("unsafe diagnostic paths are replaced without exposing arbitrary text", () => {
  const issues = validateCssSyntax([
    cssFile("../secret\u0000prompt.css", ".card { color #fff; }"),
  ]);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].file, "[invalid-path]");
  assert.doesNotMatch(JSON.stringify(issues), /secret|prompt/);
});
