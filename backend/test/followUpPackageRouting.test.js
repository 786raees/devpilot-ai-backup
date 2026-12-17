const assert = require("node:assert/strict");
const test = require("node:test");
const {
  getStagedGenerationLimits,
  parseFollowUpPackageConfiguration,
  planFollowUpScope,
} = require("../src/services/projectGenerationService");
const { buildGenerationPlan, generationPlanRequiresBackend } = require("../src/generation/planning/generationPlan");

const frontendPackage = JSON.stringify({ name: "site", version: "1.0.0", dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" } });
const backendPackage = JSON.stringify({ name: "site-api", version: "1.0.0", dependencies: { express: "^5.0.0", mongoose: "^8.0.0" } });

function files({ includeBackend = false, invalidFrontend = false } = {}) {
  return [
    { path: "frontend/package.json", language: "json", content: invalidFrontend ? "{bad" : frontendPackage },
    { path: "frontend/index.html", language: "html", content: "<!doctype html><html><body><div id=\"root\"></div></body></html>" },
    { path: "frontend/src/main.jsx", language: "jsx", content: 'import "./style.css"; import App from "./App.jsx"; export default App;' },
    { path: "frontend/src/App.jsx", language: "jsx", content: 'import Hero from "./components/Hero.jsx"; export default function App(){ return <main><Hero /></main>; }' },
    { path: "frontend/src/components/Hero.jsx", language: "jsx", content: 'import "../style.css"; export default function Hero(){ return <section className="hero"><h1>Home</h1></section>; }' },
    { path: "frontend/src/style.css", language: "css", content: ".hero { color: #111; }" },
    { path: "README.md", language: "markdown", content: "# Site" },
    { path: ".gitignore", language: "text", content: "node_modules" },
    { path: ".env.example", language: "text", content: "VITE_API_URL=" },
    ...(includeBackend ? [
      { path: "backend/package.json", language: "json", content: backendPackage },
      { path: "backend/src/server.js", language: "javascript", content: 'const app = require("./app"); app.listen(3000);' },
      { path: "backend/src/app.js", language: "javascript", content: 'module.exports = require("express")();' },
    ] : []),
  ];
}

function frontendPlan() {
  return buildGenerationPlan({
    project: { prompt: "Create a static brochure site." },
    requirements: { pages: ["Home"], features: ["Search"], devices: ["Desktop"] },
  });
}

function backendPlan() {
  return buildGenerationPlan({
    project: { prompt: "Build a member portal with login and persistent user accounts." },
    requirements: { pages: ["Home"], features: [], devices: ["Desktop"] },
  });
}

function followUpContext(plan, existingGeneratedFiles, overrides = {}) {
  return {
    project: { name: "Site", prompt: "Create a static brochure site." },
    requirements: { pages: ["Home"], devices: ["Desktop"] },
    generationPlan: plan,
    visualReferences: [],
    assetManifest: [],
    existingGeneratedFiles,
    followUpInstruction: "Improve the Hero styling",
    ...overrides,
  };
}

test("frontend-only targeted follow-up routes without backend/package.json", () => {
  const plan = frontendPlan();
  assert.equal(generationPlanRequiresBackend(plan), false);
  const context = followUpContext(plan, files());
  const scope = planFollowUpScope(context, getStagedGenerationLimits());
  assert.ok(scope);
  assert.equal(scope.requiresStageAManifest, false);
  assert.deepEqual(scope.manifest.packageConfiguration, {
    frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
  });
  assert.deepEqual(scope.manifest.project.entrypoints, { frontend: "frontend/src/main.jsx" });
  assert.equal(scope.manifest.files.some((file) => file.path === "backend/package.json"), false);
  assert.deepEqual(scope.requestedFiles.map((file) => file.path), ["frontend/src/style.css", "frontend/src/components/Hero.jsx"]);
});

test("frontend-only targeted follow-up tolerates optional existing backend files without making them required", () => {
  const plan = frontendPlan();
  const existing = files({ includeBackend: true });
  const parsed = parseFollowUpPackageConfiguration(existing, { generationPlan: plan });
  assert.deepEqual(parsed.backendDependencies, { express: "^5.0.0", mongoose: "^8.0.0" });
  const scope = planFollowUpScope(followUpContext(plan, existing), getStagedGenerationLimits());
  assert.ok(scope);
  assert.equal(scope.manifest.files.some((file) => file.path === "backend/package.json"), true);
  assert.equal(scope.manifest.project.entrypoints.backend, undefined);
});

test("backend-required targeted follow-up retains both package requirements", () => {
  const plan = backendPlan();
  assert.equal(generationPlanRequiresBackend(plan), true);
  const scope = planFollowUpScope(followUpContext(plan, files({ includeBackend: true }), {
    project: { name: "Member portal", prompt: "Build a member portal with login and persistent user accounts." },
    requirements: { pages: ["Home"], devices: ["Desktop"] },
  }), getStagedGenerationLimits());
  assert.ok(scope);
  assert.deepEqual(scope.manifest.packageConfiguration.backendDependencies, { express: "^5.0.0", mongoose: "^8.0.0" });
  assert.equal(scope.manifest.project.entrypoints.backend, "backend/src/server.js");
});

test("backend-required follow-up without backend package fails closed, while malformed frontend package also fails", () => {
  const plan = backendPlan();
  assert.equal(parseFollowUpPackageConfiguration(files(), { generationPlan: plan }), null);
  assert.equal(parseFollowUpPackageConfiguration(files({ invalidFrontend: true }), { generationPlan: frontendPlan() }), null);
});

test("missing or invalid generation plan keeps the safe backend-required contract", () => {
  assert.equal(parseFollowUpPackageConfiguration(files(), {}), null);
  assert.equal(parseFollowUpPackageConfiguration(files({ includeBackend: true }), {} ).backendDependencies.express, "^5.0.0");
});

test("targeted manifest retains design continuity and the complete existing file inventory", () => {
  const designArtifact = {
    version: 1,
    source: "whole-project-design-profiles",
    designProfiles: [{ referenceId: "ref-1", purpose: "design-reference", placement: "ai", placementDetails: "Whole interface", customPurpose: "", instructions: "Preserve the direction", palette: ["ink"], contrast: "High", typography: "Editorial", navigation: "Shared", composition: "Split", spacing: "Generous", components: "Cards", imageTreatment: "Contained", mood: "Warm", distinctiveFeatures: ["Rules"] }],
  };
  const scope = planFollowUpScope(followUpContext(frontendPlan(), files(), { designArtifact }), getStagedGenerationLimits());
  assert.ok(scope);
  assert.deepEqual(scope.manifest.designProfiles, designArtifact.designProfiles);
  assert.deepEqual(new Set(scope.manifest.files.map((file) => file.path)), new Set(files().map((file) => file.path)));
  assert.equal(scope.manifest.files.find((file) => file.path === "frontend/src/components/Hero.jsx").content, undefined);
});
