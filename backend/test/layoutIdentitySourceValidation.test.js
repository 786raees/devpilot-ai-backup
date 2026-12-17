const assert = require("node:assert/strict");
const test = require("node:test");
const {
  MAX_AST_DEPTH,
  MAX_AST_NODES,
  validateLayoutIslandsAgainstFiles,
} = require("../src/generation/validators/layoutIdentityValidator");

const islands = (sourceFile = "frontend/src/App.jsx") => ({
  version: 1,
  islands: [{
    containerId: "hero-section",
    sourceFile,
    classification: "static-content",
    elements: [{ id: "hero-copy", tag: "p" }],
  }],
});

const files = (content, path = "frontend/src/App.jsx") => [{ path, language: path.endsWith(".tsx") ? "tsx" : path.endsWith(".ts") ? "typescript" : "jsx", content }];
const codes = (result) => result.issues.map((issue) => typeof issue === "string" ? issue : issue.code);

test("valid JSX identities are accepted with source locations available to diagnostics", () => {
  const result = validateLayoutIslandsAgainstFiles(islands(), files('<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy">Hello</p></section>'));
  assert.equal(result.valid, true);
});

test("missing, duplicate, undeclared, dynamic, and misplaced identities are rejected", () => {
  assert.ok(codes(validateLayoutIslandsAgainstFiles(islands(), files('<section data-devpilot-container="hero-section" />'))).includes("MISSING_ELEMENT_IDENTITY"));
  assert.ok(codes(validateLayoutIslandsAgainstFiles(islands(), files('<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy" /><p data-devpilot-element="hero-copy" /></section>'))).includes("DUPLICATE_ELEMENT_IDENTITY"));
  assert.ok(codes(validateLayoutIslandsAgainstFiles(islands(), files('<section data-devpilot-container="hero-section"><p data-devpilot-element="other">Hello</p></section>'))).includes("UNDECLARED_ELEMENT_IDENTITY"));
  assert.ok(codes(validateLayoutIslandsAgainstFiles(islands(), files('const id = "hero-copy"; <section data-devpilot-container="hero-section"><p data-devpilot-element={id} /></section>'))).includes("DYNAMIC_OR_MISSING_IDENTITY_VALUE"));
  assert.ok(codes(validateLayoutIslandsAgainstFiles(islands(), files('<section data-devpilot-container="hero-section"><div><p data-devpilot-element="hero-copy">Hello</p></div></section>'))).includes("IDENTITY_NOT_DIRECT_CHILD"));
});

test("an explicit empty manifest rejects undeclared source identities", () => {
  const result = validateLayoutIslandsAgainstFiles(
    { version: 1, islands: [] },
    files('<section data-devpilot-container="old-section"><p>Legacy</p></section>'),
  );
  assert.ok(codes(result).includes("UNDECLARED_CONTAINER_IDENTITY"));
});

test("static-content rejects unsafe event, interactive, dynamic, and custom-component structures", () => {
  const cases = [
    '<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy" onClick={handle}>Hello</p></section>',
    '<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy"><button>Go</button></p></section>',
    '<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy">{name}</p></section>',
    '<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy"><Copy /></p></section>',
    '<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy"><fieldset /></p></section>',
    '<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy"><output /></p></section>',
    '<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy"><datalist /></p></section>',
    '<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy"><details /></p></section>',
    '<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy"><summary /></p></section>',
    '<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy"><audio controls /></p></section>',
    '<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy"><video controls /></p></section>',
  ];
  cases.forEach((source) => assert.ok(codes(validateLayoutIslandsAgainstFiles(islands(), files(source))).includes("UNSAFE_STATIC_LAYOUT_ELEMENT")));
});

test("AST node and depth limits fail safely with file diagnostics", () => {
  const manyNodes = Array.from({ length: Math.ceil(MAX_AST_NODES / 2) }, (_, index) => `<span>${index}</span>`).join("");
  const nodeLimited = validateLayoutIslandsAgainstFiles(islands(), files(`<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy">${manyNodes}</p></section>`));
  assert.ok(codes(nodeLimited).includes("LAYOUT_AST_NODE_LIMIT_EXCEEDED"));
  assert.equal(nodeLimited.issues[0].file, "frontend/src/App.jsx");

  const opening = "<div>".repeat(MAX_AST_DEPTH + 10);
  const closing = "</div>".repeat(MAX_AST_DEPTH + 10);
  const depthLimited = validateLayoutIslandsAgainstFiles(islands(), files(`${opening}<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy">Hello</p></section>${closing}`));
  assert.ok(codes(depthLimited).includes("LAYOUT_AST_DEPTH_LIMIT_EXCEEDED"));
  assert.equal(depthLimited.issues[0].file, "frontend/src/App.jsx");
});

test("duplicate identities across files, malformed source, and unsupported files are rejected", () => {
  const duplicate = validateLayoutIslandsAgainstFiles(islands(), [
    ...files('<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy">One</p></section>'),
    { path: "frontend/src/Other.jsx", language: "jsx", content: '<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy">Two</p></section>' },
  ]);
  assert.ok(codes(duplicate).includes("DUPLICATE_CONTAINER_IDENTITY"));
  assert.ok(codes(duplicate).includes("DUPLICATE_ELEMENT_IDENTITY"));

  const malformedResult = validateLayoutIslandsAgainstFiles(islands(), files('<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy">'));
  assert.ok(codes(malformedResult).includes("LAYOUT_SOURCE_PARSE_FAILED"));
  assert.equal(malformedResult.issues[0].file, "frontend/src/App.jsx");
  assert.equal(malformedResult.issues[0].line, 1);
  assert.ok(codes(validateLayoutIslandsAgainstFiles(islands("frontend/src/App.css"), [{ path: "frontend/src/App.css", language: "css", content: "body {}" }])).includes("INVALID_LAYOUT_SOURCE_FILE"));
});

test("raw CSS tokens in JSX are rejected while quoted inline styles and CSS files remain valid", () => {
  for (const source of [
    'const style = { color: #1d4ed8 }; export default function App(){ return <section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy">Hello</p></section>; }',
    'const style = { padding: 24px, fontSize: 1.5rem }; export default function App(){ return <section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy">Hello</p></section>; }',
  ]) {
    const result = validateLayoutIslandsAgainstFiles(islands(), files(source));
    const issue = result.issues.find((entry) => entry.code === "LAYOUT_SOURCE_PARSE_FAILED");
    assert.ok(issue);
    assert.equal(issue.file, "frontend/src/App.jsx");
    assert.equal(typeof issue.line, "number");
    assert.equal(typeof issue.column, "number");
  }

  const valid = validateLayoutIslandsAgainstFiles(islands(), [
    ...files('export default function App(){ return <section data-devpilot-container="hero-section" style={{ color: "#1d4ed8", padding: "24px", fontSize: "1.5rem", minHeight: "100vh" }}><p data-devpilot-element="hero-copy">Hello</p></section>; }'),
    { path: "frontend/src/style.css", language: "css", content: ".hero { color: #1d4ed8; padding: 24px; font-size: 1.5rem; min-height: 100vh; }" },
  ]);
  assert.equal(valid.valid, true);
});

test("multiple malformed frontend files retain bounded path and location diagnostics", () => {
  const result = validateLayoutIslandsAgainstFiles(islands(), [
    ...files('export default function App(){ return <section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy">Hello</p></section>; }'),
    { path: "frontend/src/Hero.jsx", language: "jsx", content: "const color = #1d4ed8; export default function Hero(){ return <section />; }" },
    { path: "frontend/src/Card.jsx", language: "jsx", content: "const spacing = 24px; export default function Card(){ return <article />; }" },
  ]);
  const parserIssues = result.issues.filter((issue) => issue.code === "LAYOUT_SOURCE_PARSE_FAILED");
  assert.equal(parserIssues.length, 2);
  assert.deepEqual(parserIssues.map((issue) => issue.file), ["frontend/src/Hero.jsx", "frontend/src/Card.jsx"]);
  assert.ok(parserIssues.every((issue) => Number.isInteger(issue.line) && Number.isInteger(issue.column)));
  assert.ok(parserIssues.length <= 20, "parser diagnostics remain within the existing diagnostic cap");
});

test("JavaScript, TypeScript, and TSX source forms are parsed", () => {
  assert.equal(validateLayoutIslandsAgainstFiles(islands("frontend/src/App.js"), files('<section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy">Hello</p></section>', "frontend/src/App.js")).valid, true);
  assert.ok(!codes(validateLayoutIslandsAgainstFiles(islands("frontend/src/App.ts"), files('type Label = string; const label: Label = "Hello";', "frontend/src/App.ts"))).includes("LAYOUT_SOURCE_PARSE_FAILED"));
  const tsxResult = validateLayoutIslandsAgainstFiles(islands("frontend/src/App.tsx"), files('const App = (): JSX.Element => <section data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy">Hello</p></section>;', "frontend/src/App.tsx"));
  assert.ok(!codes(tsxResult).includes("LAYOUT_SOURCE_PARSE_FAILED"));
});

console.log("Layout identity source validation tests passed.");
