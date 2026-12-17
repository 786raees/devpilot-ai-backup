const assert = require("node:assert/strict");
const test = require("node:test");
const { validateBackendSourceSyntax } = require("../src/generation/validators/backendSourceSyntaxValidator");

function backendFile(path, content, language = path.endsWith(".ts") || path.endsWith(".tsx") ? "typescript" : "javascript") {
  return { path, language, content };
}

test("valid backend JavaScript and TypeScript source passes syntax validation", () => {
  const issues = validateBackendSourceSyntax([
    backendFile("backend/src/app.js", 'const express = require("express"); module.exports = express();'),
    backendFile("backend/src/server.ts", "const port: number = 3000; export default port;"),
    backendFile("backend/src/routes.tsx", "export default function Routes() { return <div />; }", "tsx"),
  ]);
  assert.deepEqual(issues, []);
});

test("malformed backend source is rejected with bounded file and location metadata", () => {
  const issues = validateBackendSourceSyntax([
    backendFile("backend/src/app.js", "module.exports = {;"),
    backendFile("backend/src/server.ts", "const port: number = ;"),
  ]);
  assert.equal(issues.length, 2);
  assert.deepEqual(issues.map((issue) => issue.code), ["BACKEND_SOURCE_PARSE_FAILED", "BACKEND_SOURCE_PARSE_FAILED"]);
  assert.deepEqual(issues.map((issue) => issue.file), ["backend/src/app.js", "backend/src/server.ts"]);
  assert.ok(issues.every((issue) => Number.isInteger(issue.line) && Number.isInteger(issue.column)));
  assert.ok(issues.every((issue) => issue.message.length <= 240));
});

test("frontend and non-source files are outside the backend syntax validator", () => {
  assert.deepEqual(validateBackendSourceSyntax([
    { path: "frontend/src/App.jsx", language: "jsx", content: "const broken = ;" },
    { path: "backend/package.json", language: "json", content: "{not source}" },
    { path: "frontend/src/style.css", language: "css", content: ".broken { color: #fff;" },
  ]), []);
});
