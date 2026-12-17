const assert = require("node:assert/strict");
const test = require("node:test");
const {
  validateCandidate,
  validateFollowUpCssScope,
  planFollowUpScope,
  getStagedGenerationLimits,
} = require("../src/services/projectGenerationService");

const project = {
  name: "Contact site",
  summary: "A contact-focused test site.",
  stack: ["React", "Vite", "Node.js", "Express", "MongoDB"],
  entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" },
};

const sourceFiles = ({ contactStylesheet = false, contactMarkers = true } = {}) => [
  { path: "frontend/package.json", language: "json", content: '{"name":"contact-site","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0"}}' },
  { path: "frontend/index.html", language: "html", content: "<!doctype html><html><body><div id=\"root\"></div></body></html>" },
  { path: "frontend/src/main.jsx", language: "jsx", content: 'import "./styles/global.css"; import App from "./App.jsx"; export default App;' },
  { path: "frontend/src/App.jsx", language: "jsx", content: 'import ContactForm from "./components/ContactForm.jsx"; export default function App(){ return <main><ContactForm /></main>; }' },
  { path: "backend/package.json", language: "json", content: '{"name":"contact-api","version":"1.0.0","dependencies":{"express":"^5.0.0","mongoose":"^8.0.0"}}' },
  { path: "backend/src/server.js", language: "javascript", content: 'const app = require("./app"); app.listen(3000);' },
  { path: "backend/src/app.js", language: "javascript", content: 'module.exports = require("express")();' },
  { path: "README.md", language: "markdown", content: "# Contact site" },
  { path: ".gitignore", language: "text", content: "node_modules" },
  { path: ".env.example", language: "text", content: "MONGO_URI=" },
  {
    path: "frontend/src/components/ContactForm.jsx",
    language: "jsx",
    content: `${contactStylesheet ? 'import "./ContactForm.css"; ' : 'import "../styles/global.css"; '}export default function ContactForm(){ return <section${contactMarkers ? ' className="contact-section"' : ""}><form${contactMarkers ? ` className="contact-form${contactStylesheet ? " form-shell" : ""}"` : ""}><button${contactMarkers ? ' className="contact-form__submit"' : ""} type="submit">Send</button></form></section>; }`,
  },
  { path: "frontend/src/styles/global.css", language: "css", content: ":root { --brand: #123456; } body { margin: 0; background: #fff; } .hero { padding: 4rem; } .contact-section { padding: 2rem; } .contact-form__submit { color: var(--brand); } @media (max-width: 40rem) { .contact-section { padding: 1rem; } }" },
  ...(contactStylesheet ? [{ path: "frontend/src/components/ContactForm.css", language: "css", content: ".form-shell { display: grid; gap: 1rem; }" }] : []),
];

function scopeFor(...paths) {
  return {
    reason: "named-component-style-change",
    requestedFiles: paths.map((path) => ({ path, language: path.endsWith(".css") ? "css" : "jsx" })),
  };
}

function fixture({ contactStylesheet = false, contactMarkers = true } = {}) {
  const existingGeneratedFiles = sourceFiles({ contactStylesheet, contactMarkers });
  return {
    project: { prompt: "Build a contact site" },
    requirements: { pages: ["Home"], devices: ["Desktop", "Mobile"] },
    visualReferences: [],
    assetManifest: [],
    existingGeneratedFiles,
    followUpInstruction: "Improve the Contact section layout and spacing on the homepage only.",
    followUpScope: scopeFor(
      "frontend/src/components/ContactForm.jsx",
      contactStylesheet ? "frontend/src/components/ContactForm.css" : "frontend/src/styles/global.css",
    ),
  };
}

function candidateFrom(context, updateCss, targetPath = "frontend/src/styles/global.css") {
  const files = context.existingGeneratedFiles.map((file) => ({ ...file }));
  const css = files.find((file) => file.path === targetPath);
  if (updateCss && css) css.content = updateCss(css.content);
  return { schemaVersion: 1, project, designProfiles: [], files };
}

function scopeIssues(context, candidate) {
  return validateFollowUpCssScope(candidate.files, context, context.followUpScope);
}

test("Contact-specific global CSS changes, including responsive rules, are accepted", () => {
  const context = fixture();
  const candidate = candidateFrom(context, (css) => css
    .replace(".contact-section { padding: 2rem; }", ".contact-section { padding: 3rem; background: #f8fafc; }")
    .replace(".contact-section { padding: 1rem; }", ".contact-section { padding: 1.25rem; }"));
  assert.deepEqual(scopeIssues(context, candidate), []);
  const validation = validateCandidate(candidate, context, { isFollowUp: true, followUpScope: context.followUpScope });
  assert.equal(validation.valid, true);
});

for (const [label, updateCss] of [
  [":root design tokens", (css) => css.replace(":root { --brand: #123456; }", ":root { --brand: #654321; }")],
  ["body background", (css) => css.replace("body { margin: 0; background: #fff; }", "body { margin: 0; background: #111; }")],
  ["hero selector", (css) => css.replace(".hero { padding: 4rem; }", ".hero { padding: 8rem; }")],
  ["shared button selector", (css) => `${css} .btn { color: red; }`],
  ["global typography selector", (css) => `${css} h1 { font-size: 5rem; }`],
]) {
  test(`Contact-only follow-up rejects unrelated ${label} changes`, () => {
    const context = fixture();
    const candidate = candidateFrom(context, updateCss);
    const issues = scopeIssues(context, candidate);
    assert.ok(issues.some((issue) => issue.code === "FOLLOW_UP_CSS_SCOPE_VIOLATION"));
    const validation = validateCandidate(candidate, context, { isFollowUp: true, followUpScope: context.followUpScope });
    assert.equal(validation.valid, false);
    assert.ok(validation.blockingIssues.some((issue) => issue.code === "FOLLOW_UP_CSS_SCOPE_VIOLATION"));
    assert.equal(context.existingGeneratedFiles.find((file) => file.path === "frontend/src/styles/global.css").content.includes("background: #fff"), true);
  });
}

test("an unrelated media-query rule is rejected", () => {
  const context = fixture();
  const candidate = candidateFrom(context, (css) => `${css} @media (max-width: 40rem) { .hero { padding: 0; } }`);
  const issues = scopeIssues(context, candidate);
  assert.ok(issues.some((issue) => issue.code === "FOLLOW_UP_CSS_SCOPE_VIOLATION" && issue.atRuleContext.length));
});

test("a uniquely imported Contact stylesheet can change non-global selectors", () => {
  const context = fixture({ contactStylesheet: true });
  const candidate = candidateFrom(context, () => ".form-shell { display: flex; gap: 2rem; } .contact-form__submit { padding: 1rem; }", "frontend/src/components/ContactForm.css");
  assert.deepEqual(scopeIssues(context, candidate), []);
  const validation = validateCandidate(candidate, context, { isFollowUp: true, followUpScope: context.followUpScope });
  assert.equal(validation.valid, true);
});

test("targeted Contact planning prefers a component stylesheet over shared global CSS", () => {
  const context = fixture({ contactStylesheet: true });
  context.followUpInstruction = "Improve the Contact section layout and spacing.";
  const planned = planFollowUpScope(context, getStagedGenerationLimits());
  assert.ok(planned);
  const selected = new Set(planned.requestedFiles.map((file) => file.path));
  assert.ok(selected.has("frontend/src/components/ContactForm.jsx"));
  assert.ok(selected.has("frontend/src/components/ContactForm.css"));
  assert.equal(selected.has("frontend/src/styles/global.css"), false);
});

test("missing section markers use conservative blocking behavior", () => {
  const context = fixture({ contactMarkers: false });
  const candidate = candidateFrom(context, (css) => css.replace(".hero { padding: 4rem; }", ".hero { padding: 8rem; }"));
  const validation = validateCandidate(candidate, context, { isFollowUp: true, followUpScope: context.followUpScope });
  assert.equal(validation.valid, false);
  assert.ok(validation.blockingIssues.some((issue) => issue.code === "FOLLOW_UP_CSS_SCOPE_AMBIGUOUS"));
});
