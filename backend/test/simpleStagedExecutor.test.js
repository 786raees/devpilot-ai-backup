const assert = require("node:assert/strict");
const test = require("node:test");

const { buildGenerationPlan } = require("../src/generation/planning/generationPlan");
const { createSimpleGenerationInput } = require("../src/generation/contracts/simpleGenerationInput");
const { validateGeneratedProject } = require("../src/generation/validators/generatedProjectValidator");
const { hashGeneratedFiles, validateStageArtifact } = require("../src/generation/contracts/stageArtifact");
const {
  runSimpleStagedExecutor,
  buildSimpleBatchRequest,
} = require("../src/generation/executors/simpleStagedExecutor");

const visualSpecification = {
  version: 1,
  pages: [
    { page: "Home", sections: [{ id: "hero", purpose: "Intro", layout: "Editorial", content: "Heading", treatment: "Contrast" }] },
    { page: "About", sections: [{ id: "intro", purpose: "Story", layout: "Readable", content: "Story", treatment: "Calm" }] },
  ],
  siteIdentity: { category: "Portfolio", audience: "Clients", visualDirection: "Editorial", designCharacter: "Polished" },
  designSystem: { colors: { primary: "#172033", secondary: "#d9a441", background: "#f7f3ed", surface: "#fff" }, typography: "Readable", spacing: "Generous", layout: "Responsive", componentPatterns: ["Cards"], visualMotifs: ["Rules"] },
  sharedShell: { headerOwner: "frontend/src/App.jsx", footerOwner: "frontend/src/App.jsx", navigation: "Links", layoutConventions: "Shared shell" },
  responsive: { navigation: "Collapse", hero: "Stack", multiColumn: "One column", imagery: "Visible", mobileComposition: "Preserve order" },
  hero: { page: "Home", layout: "Editorial", hierarchy: "Heading then CTA", cta: "Contact", visualTreatment: "Typography", mediaType: "typography-led", worksWithoutPhotography: true },
  media: [], motion: { hover: "Lift", focus: "Rings", transitions: "Opacity", entrance: "Subtle", scroll: "None", navigation: "Menu", interactions: "Feedback", reducedMotion: "Disable" },
};

function makeInput(frontendOnly = false) {
  const generationPlan = buildGenerationPlan({
    project: { prompt: frontendOnly ? "Create a frontend-only portfolio website" : "Create a portfolio website" },
    requirements: { projectType: "portfolio", pages: ["Home", "About"], features: [], devices: ["Desktop", "Mobile"], ...(frontendOnly ? { notes: "frontend-only static presentation" } : {}) },
    assetManifest: [], attachments: [], showcaseMode: false,
  });
  const files = [
    { path: "frontend/package.json", language: "json", purpose: "Frontend package", dependencies: [], assetIds: [] },
    { path: "frontend/index.html", language: "html", purpose: "HTML shell", dependencies: [], assetIds: [] },
    { path: "frontend/src/main.jsx", language: "jsx", purpose: "Frontend entrypoint", dependencies: ["frontend/src/App.jsx"], assetIds: [] },
    { path: "frontend/src/App.jsx", language: "jsx", purpose: "Application shell", dependencies: [], assetIds: [] },
    { path: "frontend/src/pages/Home.jsx", language: "jsx", purpose: "Home page", dependencies: [], assetIds: [] },
    { path: "frontend/src/pages/About.jsx", language: "jsx", purpose: "About page", dependencies: [], assetIds: [] },
    { path: "README.md", language: "markdown", purpose: "Guide", dependencies: [], assetIds: [] },
    { path: ".gitignore", language: "text", purpose: "Ignore rules", dependencies: [], assetIds: [] },
    { path: ".env.example", language: "text", purpose: "Safe placeholders", dependencies: [], assetIds: [] },
  ];
  if (!frontendOnly) files.push(
    { path: "backend/package.json", language: "json", purpose: "Backend package", dependencies: [], assetIds: [] },
    { path: "backend/src/server.js", language: "javascript", purpose: "Backend entrypoint", dependencies: ["backend/src/app.js"], assetIds: [] },
    { path: "backend/src/app.js", language: "javascript", purpose: "Express app", dependencies: [], assetIds: [] },
  );
  const manifest = {
    schemaVersion: 1,
    project: { name: "Portfolio", summary: "A polished portfolio.", stack: frontendOnly ? ["React", "Vite"] : ["React", "Vite", "Node.js", "Express", "MongoDB"], entrypoints: frontendOnly ? { frontend: "frontend/src/main.jsx" } : { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" } },
    packageConfiguration: frontendOnly ? { frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" } } : { frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" }, backendDependencies: { express: "^5.0.0", mongoose: "^8.0.0" } },
    designProfiles: [{ referenceId: "ref-1", purpose: "design-reference", placement: "hero", placementDetails: "Hero style", customPurpose: "", instructions: "Use palette", palette: ["cream", "ink"], contrast: "High", typography: "Serif", navigation: "Compact", composition: "Editorial", spacing: "Generous", components: "Cards", imageTreatment: "None", mood: "Calm", distinctiveFeatures: ["Rules"] }],
    sharedContracts: "main renders App; server imports app",
    pageOwnership: [{ path: "frontend/src/pages/Home.jsx", role: "page", pages: ["Home"] }, { path: "frontend/src/pages/About.jsx", role: "page", pages: ["About"] }, { path: "frontend/src/App.jsx", role: "shared", pages: ["Home", "About"] }],
    visualSpecification,
    files,
  };
  const context = { project: { prompt: "Create a portfolio website" }, requirements: { projectType: "portfolio", pages: ["Home", "About"], features: [], devices: ["Desktop", "Mobile"] }, generationPlan, visualReferences: [{ inspirationId: "ref-1", role: "visual-inspiration", purpose: "design-reference", placement: "hero", placementDetails: "Hero style", customPurpose: "", instructions: "Use palette" }], assetManifest: [], attachments: [] };
  const adapted = createSimpleGenerationInput({ generationPlan, stageAManifest: manifest, context });
  assert.equal(adapted.valid, true, JSON.stringify(adapted.error));
  return { input: adapted.value, generationPlan };
}

function contentFor(path) {
  const values = {
    "frontend/package.json": JSON.stringify({ name: "portfolio", version: "1.0.0", dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" } }),
    "frontend/index.html": "<!doctype html><html><body><div id=\"root\"></div><script type=\"module\" src=\"/src/main.jsx\"></script></body></html>",
    "frontend/src/main.jsx": "import React from 'react'; import { createRoot } from 'react-dom/client'; import App from './App.jsx'; createRoot(document.getElementById('root')).render(<App />);",
    "frontend/src/App.jsx": "export default function App(){return <main><h1>Portfolio</h1></main>;}",
    "frontend/src/pages/Home.jsx": "export default function Home(){return <section><h2>Home</h2></section>;}",
    "frontend/src/pages/About.jsx": "export default function About(){return <section><h2>About</h2></section>;}",
    "README.md": "# Portfolio\n",
    ".gitignore": "node_modules\n.env\n",
    ".env.example": "MONGO_URI=mongodb://localhost:27017/devpilot_example\n",
    "backend/package.json": JSON.stringify({ name: "portfolio-api", version: "1.0.0", dependencies: { express: "^5.0.0", mongoose: "^8.0.0" } }),
    "backend/src/server.js": "const app = require('./app'); module.exports = app;",
    "backend/src/app.js": "const express = require('express'); const app = express(); module.exports = app;",
  };
  return values[path];
}

function providerFor(input, mutate = null) {
  return (request) => {
    const context = JSON.parse(request.messages[1].content.split("\n")[1]);
    const files = context.requestedFiles.map((file) => ({ path: file.path, language: file.language, content: contentFor(file.path) }));
    if (mutate) mutate(request, files);
    return { files, ...(context.requestedFiles.every((file) => file.path.startsWith("backend/")) ? { implementationContract: null } : {}) };
  };
}

test("runs deterministic MERN batches through the injected provider and final structural validator", async () => {
  const { input, generationPlan } = makeInput();
  const requests = [];
  const result = await runSimpleStagedExecutor({ simpleInput: input, batchSize: 3, requestProvider: async (request) => { requests.push(request); return providerFor(input)(request); }, finalValidate: (candidate) => validateGeneratedProject(candidate, { generationPlan }) });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.providerCallCount, requests.length);
  assert.ok(result.providerCallCount > 1);
  assert.equal(validateGeneratedProject(result.candidate, { generationPlan }).valid, true);
  assert.deepEqual(requests.map((request) => request.response_format.type), requests.map(() => "json_schema"));
  assert.ok(result.batchDiagnostics.every((entry) => entry.requestBytes > 0 && entry.responseBytes > 0));
  assert.equal(JSON.stringify(input).includes("completedDependencyFiles"), false);
  console.log("simple-executor-measurement", JSON.stringify({
    scope: "mern",
    plannedBatches: result.completedBatches,
    providerRequests: result.providerCallCount,
    requestBytes: result.batchDiagnostics.map((entry) => entry.requestBytes),
    totalRequestBytes: result.batchDiagnostics.reduce((sum, entry) => sum + entry.requestBytes, 0),
    responseBytes: result.batchDiagnostics.map((entry) => entry.responseBytes),
    totalResponseBytes: result.batchDiagnostics.reduce((sum, entry) => sum + entry.responseBytes, 0),
    maxRequestBytes: Math.max(...result.batchDiagnostics.map((entry) => entry.requestBytes)),
    maxResponseBytes: Math.max(...result.batchDiagnostics.map((entry) => entry.responseBytes)),
  }));
});

test("exercises the real validateCandidate boundary for the assembled candidate", async () => {
  const { input, generationPlan } = makeInput();
  const result = await runSimpleStagedExecutor({
    simpleInput: input,
    batchSize: 3,
    requestProvider: providerFor(input),
    validationContext: {
      requirements: { pages: ["Home", "About"], devices: ["Desktop", "Mobile"] },
      generationPlan,
      visualReferences: [{ inspirationId: "ref-1", role: "visual-inspiration", purpose: "design-reference", placement: "hero", placementDetails: "Hero style", customPurpose: "", instructions: "Use palette" }],
      assetManifest: [],
    },
    validationOptions: { initialWholeProject: false, isFollowUp: false },
  });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.validation.valid, true);
});

test("real validateCandidate rejection cannot be returned as executor success", async () => {
  const { input, generationPlan } = makeInput();
  const result = await runSimpleStagedExecutor({
    simpleInput: input,
    batchSize: 3,
    requestProvider: (request) => {
      const response = providerFor(input)(request);
      const app = response.files.find((file) => file.path === "frontend/src/App.jsx");
      if (app) app.content = "import Missing from './Missing.jsx'; export default function App(){return <Missing />;}";
      return response;
    },
    validationContext: { requirements: {}, generationPlan, visualReferences: [], assetManifest: [] },
    validationOptions: { initialWholeProject: false, isFollowUp: false },
  });
  assert.equal(result.success, false);
  assert.equal(result.stage, "final-validation");
  assert.ok(result.error.issueCodes.length > 0);
});

test("creates a simple artifact only after real final validation with exact generated-file hash parity", async () => {
  const { input, generationPlan } = makeInput();
  const result = await runSimpleStagedExecutor({
    simpleInput: input,
    batchSize: 3,
    artifactIdentity: { generationId: "simple-generation-1", projectId: "simple-project-1" },
    requestProvider: providerFor(input),
    validationContext: { requirements: {}, generationPlan, visualReferences: [], assetManifest: [] },
    validationOptions: { initialWholeProject: false, isFollowUp: false },
  });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.stageArtifact.stage, "simple-executor-files");
  assert.equal(result.stageArtifact.schemaFingerprint, "simple-executor-files-v1");
  assert.equal(result.stageArtifact.outputHashStrategy, "generated-files-v1");
  assert.equal(result.stageArtifact.outputHash, hashGeneratedFiles(result.candidate.files));
  assert.equal(validateStageArtifact(result.stageArtifact, {
    generationId: "simple-generation-1",
    projectId: "simple-project-1",
    input: input,
    output: result.candidate.files,
    stage: "simple-executor-files",
    schemaFingerprint: "simple-executor-files-v1",
    outputHashStrategy: "generated-files-v1",
  }).valid, true);
});

test("supports explicit frontend-only input and equivalent runs are deterministic", async () => {
  const { input, generationPlan } = makeInput(true);
  const run = async () => runSimpleStagedExecutor({ simpleInput: input, batchSize: 2, requestProvider: providerFor(input), finalValidate: (candidate) => validateGeneratedProject(candidate, { generationPlan }) });
  const first = await run();
  const second = await run();
  assert.equal(first.success, true, JSON.stringify(first));
  assert.equal(second.success, true, JSON.stringify(second));
  assert.deepEqual(first.candidate, second.candidate);
  assert.equal(first.candidate.project.entrypoints.backend, undefined);
  assert.deepEqual(first.batchDiagnostics.map((item) => item.requestBytes), second.batchDiagnostics.map((item) => item.requestBytes));
  console.log("simple-executor-measurement", JSON.stringify({
    scope: "frontend-only",
    plannedBatches: first.completedBatches,
    providerRequests: first.providerCallCount,
    requestBytes: first.batchDiagnostics.map((entry) => entry.requestBytes),
    totalRequestBytes: first.batchDiagnostics.reduce((sum, entry) => sum + entry.requestBytes, 0),
    responseBytes: first.batchDiagnostics.map((entry) => entry.responseBytes),
    totalResponseBytes: first.batchDiagnostics.reduce((sum, entry) => sum + entry.responseBytes, 0),
    maxRequestBytes: Math.max(...first.batchDiagnostics.map((entry) => entry.requestBytes)),
    maxResponseBytes: Math.max(...first.batchDiagnostics.map((entry) => entry.responseBytes)),
  }));
});

test("malformed provider JSON stops before the next planned batch", async () => {
  const { input } = makeInput();
  let calls = 0;
  const result = await runSimpleStagedExecutor({ simpleInput: input, batchSize: 2, requestProvider: async () => { calls += 1; return "not-json"; }, finalValidate: () => ({ valid: true }) });
  assert.equal(result.success, false);
  assert.equal(result.stage, "response-parsing");
  assert.equal(result.error.code, "INVALID_PROVIDER_RESPONSE_JSON");
  assert.equal(calls, 1);
});

test("source preflight failure prevents the next provider batch", async () => {
  const { input } = makeInput();
  let calls = 0;
  const result = await runSimpleStagedExecutor({ simpleInput: input, batchSize: 2, requestProvider: async (request) => { calls += 1; const response = providerFor(input)(request); const jsx = response.files.find((file) => file.path.endsWith(".jsx")); if (jsx) jsx.content = "export default function Broken(){"; return response; }, finalValidate: () => ({ valid: true }) });
  assert.equal(result.success, false);
  assert.equal(result.stage, "source-preflight");
  assert.ok(calls < 6);
});

test("provider timeout, admission refusal, and final-validation failure stay bounded and distinct", async () => {
  const { input } = makeInput();
  const timeout = await runSimpleStagedExecutor({ simpleInput: input, batchSize: 2, providerTimeoutMs: 5, requestProvider: () => new Promise(() => {}) });
  assert.equal(timeout.error.code, "PROVIDER_TIMEOUT");
  const refused = await runSimpleStagedExecutor({ simpleInput: input, admission: () => ({ permitted: false }), requestProvider: providerFor(input) });
  assert.equal(refused.error.code, "ADMISSION_REFUSED");
  const invalid = await runSimpleStagedExecutor({ simpleInput: input, requestProvider: providerFor(input), finalValidate: () => ({ valid: false, blockingIssues: [{ code: "BUILD_FAILED" }] }) });
  assert.equal(invalid.stage, "final-validation");
  assert.equal(invalid.error.issueCodes[0], "BUILD_FAILED");
});

test("rejects malformed supplied simple input before invoking the provider", async () => {
  let called = false;
  const result = await runSimpleStagedExecutor({ simpleInput: { adapterVersion: 99 }, requestProvider: async () => { called = true; return {}; } });
  assert.equal(result.success, false);
  assert.equal(result.stage, "input-adapter");
  assert.equal(called, false);
});

test("request construction preserves strict paths and dependency handoff without mutating input", () => {
  const { input } = makeInput();
  const before = JSON.stringify(input);
  const batch = input.stageA.files.slice(0, 2);
  const built = buildSimpleBatchRequest(input, batch, [{ path: "frontend/src/App.jsx", language: "jsx", content: "export default function App(){}" }]);
  assert.equal(built.request.response_format.type, "json_schema");
  assert.deepEqual(JSON.parse(built.request.messages[1].content.split("\n")[1]).completedDependencyFiles, [{ path: "frontend/src/App.jsx", language: "jsx", content: "export default function App(){}" }]);
  assert.equal(JSON.stringify(input), before);
});
