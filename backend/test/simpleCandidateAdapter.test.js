const assert = require("node:assert/strict");
const test = require("node:test");

const buildSimpleInput = (() => {
  const { createSimpleGenerationInput } = require("../src/generation/contracts/simpleGenerationInput");
  const { buildGenerationPlan } = require("../src/generation/planning/generationPlan");

  const spec = {
    version: 1,
    siteIdentity: { category: "Portfolio", audience: "Clients", visualDirection: "Editorial", designCharacter: "Polished" },
    designSystem: {
      colors: { primary: "#172033", secondary: "#d9a441", background: "#f7f3ed", surface: "#fff" },
      typography: "Display headings and readable body",
      spacing: "Generous rhythm",
      layout: "Responsive grid",
      componentPatterns: ["Cards"],
      visualMotifs: ["Fine rules"],
    },
    sharedShell: {
      headerOwner: "frontend/src/App.jsx",
      footerOwner: "frontend/src/App.jsx",
      navigation: "Responsive links",
      layoutConventions: "Shared shell",
    },
    responsive: { navigation: "Collapse on mobile", hero: "Stack on mobile", multiColumn: "One column", imagery: "Visible focal points", mobileComposition: "Preserve order" },
    pages: [
      { page: "Home", sections: [{ id: "hero", purpose: "Introduce studio", layout: "Editorial", content: "Heading", treatment: "Contrast" }] },
      { page: "About", sections: [{ id: "intro", purpose: "Explain studio", layout: "Readable", content: "Story", treatment: "Calm" }] },
    ],
    hero: { page: "Home", layout: "Editorial", hierarchy: "Heading then CTA", cta: "Contact", visualTreatment: "Typography", mediaType: "typography-led", worksWithoutPhotography: true },
    media: [],
    motion: { hover: "Lift", focus: "Rings", transitions: "Opacity", entrance: "Subtle", scroll: "None", navigation: "Menu state", interactions: "Feedback", reducedMotion: "Disable" },
  };
  const profile = {
    referenceId: "ref-1", purpose: "design-reference", placement: "hero", placementDetails: "Hero style", customPurpose: "", instructions: "Use palette",
    palette: ["cream", "ink"], contrast: "High", typography: "Serif and sans", navigation: "Compact", composition: "Editorial", spacing: "Generous", components: "Cards", imageTreatment: "None", mood: "Calm", distinctiveFeatures: ["Rules"],
  };
  const stageFiles = (frontendOnly) => {
    const files = [
      { path: "frontend/package.json", language: "json", purpose: "Frontend package", dependencies: [], assetIds: [] },
      { path: "frontend/index.html", language: "html", purpose: "HTML shell", dependencies: [], assetIds: [] },
      { path: "frontend/src/main.jsx", language: "jsx", purpose: "Frontend entrypoint", dependencies: ["frontend/src/App.jsx"], assetIds: [] },
      { path: "frontend/src/App.jsx", language: "jsx", purpose: "Application shell", dependencies: [], assetIds: [] },
      { path: "frontend/src/pages/Home.jsx", language: "jsx", purpose: "Home page", dependencies: [], assetIds: [] },
      { path: "frontend/src/pages/About.jsx", language: "jsx", purpose: "About page", dependencies: [], assetIds: [] },
      { path: "README.md", language: "markdown", purpose: "Project guide", dependencies: [], assetIds: [] },
      { path: ".gitignore", language: "text", purpose: "Ignore rules", dependencies: [], assetIds: [] },
      { path: ".env.example", language: "text", purpose: "Safe placeholders", dependencies: [], assetIds: [] },
    ];
    if (!frontendOnly) files.push(
      { path: "backend/package.json", language: "json", purpose: "Backend package", dependencies: [], assetIds: [] },
      { path: "backend/src/server.js", language: "javascript", purpose: "Backend entrypoint", dependencies: ["backend/src/app.js"], assetIds: [] },
      { path: "backend/src/app.js", language: "javascript", purpose: "Express app", dependencies: [], assetIds: [] },
    );
    return files;
  };
  function makeManifest(frontendOnly) {
    const files = stageFiles(frontendOnly);
    return {
      schemaVersion: 1,
      project: {
        name: "Portfolio",
        summary: "A polished portfolio.",
        stack: frontendOnly ? ["React", "Vite"] : ["React", "Vite", "Node.js", "Express", "MongoDB"],
        entrypoints: frontendOnly ? { frontend: "frontend/src/main.jsx" } : { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" },
      },
      packageConfiguration: frontendOnly
        ? { frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" } }
        : { frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" }, backendDependencies: { express: "^5.0.0", mongoose: "^8.0.0" } },
      designProfiles: [profile],
      sharedContracts: "main renders App; server imports app",
      pageOwnership: [
        { path: "frontend/src/pages/Home.jsx", role: "page", pages: ["Home"] },
        { path: "frontend/src/pages/About.jsx", role: "page", pages: ["About"] },
        { path: "frontend/src/App.jsx", role: "shared", pages: ["Home", "About"] },
      ],
      visualSpecification: spec,
      files,
    };
  }
  return ({ frontendOnly = false } = {}) => {
    const generationPlan = buildGenerationPlan({
      project: { prompt: frontendOnly ? "Create a frontend-only portfolio website" : "Create a portfolio website" },
      requirements: { projectType: "portfolio", pages: ["Home", "About"], features: [], devices: ["Desktop", "Mobile"], ...(frontendOnly ? { notes: "frontend-only static presentation" } : {}) },
      assetManifest: [], attachments: [], showcaseMode: false,
    });
    const stageAManifest = makeManifest(frontendOnly);
    const context = {
      project: { prompt: frontendOnly ? "Create a frontend-only portfolio website" : "Create a portfolio website" },
      requirements: { projectType: "portfolio", pages: ["Home", "About"], features: [], devices: ["Desktop", "Mobile"], ...(frontendOnly ? { notes: "frontend-only static presentation" } : {}) },
      generationPlan, visualReferences: [{ inspirationId: "ref-1", role: "visual-inspiration", purpose: "design-reference", placement: "hero", placementDetails: "Hero style", customPurpose: "", instructions: "Use palette" }], assetManifest: [], attachments: [],
    };
    const adapted = createSimpleGenerationInput({ generationPlan, stageAManifest, context });
    assert.equal(adapted.valid, true);
    return { input: adapted.value, generationPlan };
  };
})();

function generatedFiles(frontendOnly = false) {
  const files = [
    { path: "frontend/package.json", language: "json", content: JSON.stringify({ name: "portfolio", version: "1.0.0", dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" } }) },
    { path: "frontend/index.html", language: "html", content: "<!doctype html><html><body><div id=\"root\"></div><script type=\"module\" src=\"/src/main.jsx\"></script></body></html>" },
    { path: "frontend/src/main.jsx", language: "jsx", content: "import React from 'react'; import { createRoot } from 'react-dom/client'; import App from './App.jsx'; createRoot(document.getElementById('root')).render(<App />);" },
    { path: "frontend/src/App.jsx", language: "jsx", content: "export default function App(){return <main><h1>Portfolio</h1></main>;}" },
    { path: "frontend/src/pages/Home.jsx", language: "jsx", content: "export default function Home(){return <section><h2>Home</h2></section>;}" },
    { path: "frontend/src/pages/About.jsx", language: "jsx", content: "export default function About(){return <section><h2>About</h2></section>;}" },
    { path: "README.md", language: "markdown", content: "# Portfolio\n" },
    { path: ".gitignore", language: "text", content: "node_modules\n.env\n" },
    { path: ".env.example", language: "text", content: "MONGO_URI=mongodb://localhost:27017/devpilot_example\n" },
  ];
  if (!frontendOnly) files.push(
    { path: "backend/package.json", language: "json", content: JSON.stringify({ name: "portfolio-api", version: "1.0.0", dependencies: { express: "^5.0.0", mongoose: "^8.0.0" } }) },
    { path: "backend/src/server.js", language: "javascript", content: "const app = require('./app'); module.exports = app;" },
    { path: "backend/src/app.js", language: "javascript", content: "const express = require('express'); const app = express(); module.exports = app;" },
  );
  return files;
}

const { buildCanonicalCandidate } = require("../src/generation/contracts/simpleCandidateAdapter");
const { validateGeneratedProject } = require("../src/generation/validators/generatedProjectValidator");

test("assembles a valid MERN canonical candidate and passes existing structural validation", () => {
  const { input, generationPlan } = buildSimpleInput();
  const source = generatedFiles();
  const result = buildCanonicalCandidate(input, source);
  assert.equal(result.valid, true);
  assert.equal(result.value.schemaVersion, 1);
  assert.deepEqual(result.value.project.entrypoints, input.stageA.project.entrypoints);
  assert.deepEqual(result.value.pageOwnership, input.stageA.pageOwnership);
  assert.equal(result.value.files.find((file) => file.path === "backend/src/app.js").content, source.find((file) => file.path === "backend/src/app.js").content);
  const validation = validateGeneratedProject(result.value, { generationPlan });
  assert.equal(validation.valid, true);
});

test("assembles an explicit frontend-only candidate without backend scope", () => {
  const { input, generationPlan } = buildSimpleInput({ frontendOnly: true });
  const result = buildCanonicalCandidate(input, generatedFiles(true));
  assert.equal(result.valid, true);
  assert.equal(Object.prototype.hasOwnProperty.call(result.value.project.entrypoints, "backend"), false);
  assert.equal(result.value.files.some((file) => file.path.startsWith("backend/")), false);
  assert.equal(validateGeneratedProject(result.value, { generationPlan }).valid, true);
});

test("rejects missing, unexpected, duplicate-normalized, unsafe, empty, and wrong-language files", () => {
  const { input } = buildSimpleInput();
  const source = generatedFiles();
  const missing = source.slice(1);
  assert.equal(buildCanonicalCandidate(input, missing).error.code, "MISSING_DECLARED_FILE");
  assert.equal(buildCanonicalCandidate(input, [...source, { path: "frontend/src/extra.jsx", language: "jsx", content: "export default 1;" }]).error.code, "UNEXPECTED_GENERATED_FILE");
  assert.ok(buildCanonicalCandidate(input, [...source, { path: "frontend/src/App.jsx ", language: "jsx", content: "export default 2;" }]).error.issueCodes.includes("DUPLICATE_PATH"));
  assert.ok(buildCanonicalCandidate(input, source.map((file) => file.path === "frontend/src/App.jsx" ? { ...file, path: "../App.jsx" } : file)).error.issueCodes.includes("PATH_TRAVERSAL"));
  assert.ok(buildCanonicalCandidate(input, source.map((file) => file.path === "frontend/src/App.jsx" ? { ...file, content: "" } : file)).error.issueCodes.includes("EMPTY_FILE"));
  assert.ok(buildCanonicalCandidate(input, source.map((file) => file.path === "frontend/src/App.jsx" ? { ...file, language: "javascript" } : file)).error.issueCodes.includes("LANGUAGE_EXTENSION_MISMATCH"));
});

test("rejects invalid adapter versions, scope tampering, package mismatch, and missing backend entrypoints", () => {
  const { input } = buildSimpleInput();
  const source = generatedFiles();
  assert.equal(buildCanonicalCandidate({ ...input, adapterVersion: 99 }, source).error.code, "INVALID_SIMPLE_GENERATION_INPUT");
  assert.equal(buildCanonicalCandidate({ ...input, contract: { ...input.contract, kind: "frontend-only", requiresBackend: false } }, source).error.code, "INVALID_SIMPLE_GENERATION_INPUT");
  const packageMismatch = source.map((file) => file.path === "frontend/package.json" ? { ...file, content: JSON.stringify({ dependencies: { react: "^18.0.0" } }) } : file);
  assert.equal(buildCanonicalCandidate(input, packageMismatch).error.code, "PACKAGE_DEPENDENCY_MISMATCH");
  const withoutBackend = { ...input, contract: { ...input.contract, kind: "frontend-only", requiresBackend: false }, stageA: { ...input.stageA, project: { ...input.stageA.project, entrypoints: { frontend: input.stageA.project.entrypoints.frontend } }, packageConfiguration: { frontendDependencies: input.stageA.packageConfiguration.frontendDependencies } } };
  assert.equal(buildCanonicalCandidate(withoutBackend, source).error.code, "INVALID_SIMPLE_GENERATION_INPUT");
});

test("supports a content map, preserves deterministic order, and does not mutate input", () => {
  const { input } = buildSimpleInput();
  const source = generatedFiles();
  const before = JSON.stringify(input);
  const map = Object.fromEntries(source.map((file) => [file.path, file.content]));
  const first = buildCanonicalCandidate(input, map);
  const second = buildCanonicalCandidate(input, source.map((file) => ({ ...file })));
  assert.equal(first.valid, true);
  assert.equal(JSON.stringify(first.value), JSON.stringify(second.value));
  assert.equal(JSON.stringify(input), before);
});

test("Step 1 remains explicitly selected but fail-closed outside this adapter", () => {
  const { selectGenerationExecutor } = require("../src/services/projectGenerationService");
  assert.equal(selectGenerationExecutor({ generationMode: "simple", isFollowUp: false, routing: { strategy: "whole-project" } }).executor, "simple-staged");
});
