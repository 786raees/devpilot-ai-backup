const assert = require("node:assert/strict");
const test = require("node:test");

const {
  createSimpleGenerationInput,
} = require("../src/generation/contracts/simpleGenerationInput");
const {
  buildGenerationPlan,
  validateGenerationPlan,
} = require("../src/generation/planning/generationPlan");
const {
  validateGenerationManifest,
  getStagedGenerationLimits,
  selectGenerationExecutor,
} = require("../src/services/projectGenerationService");

function visualSpecification() {
  return {
    version: 1,
    siteIdentity: {
      category: "Portfolio studio",
      audience: "Prospective clients",
      visualDirection: "Editorial and confident",
      designCharacter: "Polished and restrained",
    },
    designSystem: {
      colors: { primary: "#172033", secondary: "#d9a441", background: "#f7f3ed", surface: "#ffffff" },
      typography: "Expressive display headings with readable body text",
      spacing: "Generous section rhythm",
      layout: "Responsive editorial grid",
      componentPatterns: ["Project cards", "Outlined buttons"],
      visualMotifs: ["Fine rules", "Warm neutral surfaces"],
    },
    sharedShell: {
      headerOwner: "frontend/src/App.jsx",
      footerOwner: "frontend/src/App.jsx",
      navigation: "Responsive navigation links Home and About",
      layoutConventions: "Pages render inside one shared shell",
    },
    responsive: {
      navigation: "Collapse navigation on narrow screens",
      hero: "Stack hero content on mobile",
      multiColumn: "Reduce grids to one column",
      imagery: "Keep focal points visible",
      mobileComposition: "Preserve hierarchy and section order",
    },
    pages: [
      { page: "Home", sections: [{ id: "hero", purpose: "Introduce the studio", layout: "Editorial", content: "Headline and CTA", treatment: "High contrast" }] },
      { page: "About", sections: [{ id: "intro", purpose: "Explain the studio", layout: "Readable column", content: "Story and approach", treatment: "Calm" }] },
    ],
    hero: {
      page: "Home",
      layout: "Editorial split",
      hierarchy: "Heading then CTA",
      cta: "Start a conversation",
      visualTreatment: "Typography-led",
      mediaType: "typography-led",
      worksWithoutPhotography: true,
    },
    media: [],
    motion: {
      hover: "Subtle elevation",
      focus: "Visible focus rings",
      transitions: "Short opacity transitions",
      entrance: "Restrained reveal",
      scroll: "No essential scroll interaction",
      navigation: "Clear menu state",
      interactions: "Immediate feedback",
      reducedMotion: "Disable nonessential motion",
    },
  };
}

function visualReference() {
  return {
    inspirationId: "reference-1",
    role: "visual-inspiration",
    purpose: "design-reference",
    placement: "hero",
    placementDetails: "Use for the landing page hero style",
    customPurpose: "",
    instructions: "Use the restrained palette",
  };
}

function designProfile() {
  return {
    referenceId: "reference-1",
    purpose: "design-reference",
    placement: "hero",
    placementDetails: "Use for the landing page hero style",
    customPurpose: "",
    instructions: "Use the restrained palette",
    palette: ["warm cream", "ink"],
    contrast: "High contrast headings",
    typography: "Display serif with sans-serif body",
    navigation: "Compact responsive links",
    composition: "Editorial hero with clear columns",
    spacing: "Generous section spacing",
    components: "Project cards and outlined buttons",
    imageTreatment: "No photography required",
    mood: "Confident and calm",
    distinctiveFeatures: ["Fine rules", "Warm neutral surfaces"],
  };
}

function plan({ frontendOnly = false } = {}) {
  return buildGenerationPlan({
    project: { prompt: "Create a polished portfolio studio website" },
    requirements: {
      projectType: "portfolio",
      pages: ["Home", "About"],
      features: [],
      devices: ["Desktop", "Mobile"],
    },
    assetManifest: [],
    attachments: [],
    showcaseMode: false,
    ...(frontendOnly ? { requirements: {
      projectType: "portfolio",
      pages: ["Home", "About"],
      features: [],
      devices: ["Desktop", "Mobile"],
      notes: "frontend-only static presentation",
    } } : {}),
  });
}

function context(generationPlan) {
  return {
    project: { prompt: "Create a polished portfolio studio website" },
    requirements: { projectType: "portfolio", pages: ["Home", "About"], features: [], devices: ["Desktop", "Mobile"] },
    generationPlan,
    visualReferences: [visualReference()],
    assetManifest: [],
    attachments: [],
  };
}

function manifest({ frontendOnly = false } = {}) {
  const files = [
    { path: "frontend/package.json", language: "json", purpose: "Frontend dependencies", dependencies: [], assetIds: [] },
    { path: "frontend/index.html", language: "html", purpose: "Frontend document", dependencies: [], assetIds: [] },
    { path: "frontend/src/main.jsx", language: "jsx", purpose: "Frontend entrypoint", dependencies: ["frontend/src/App.jsx"], assetIds: [] },
    { path: "frontend/src/App.jsx", language: "jsx", purpose: "Shared application shell", dependencies: [], assetIds: [] },
    { path: "frontend/src/pages/Home.jsx", language: "jsx", purpose: "Home page renderer", dependencies: [], assetIds: [] },
    { path: "frontend/src/pages/About.jsx", language: "jsx", purpose: "About page renderer", dependencies: [], assetIds: [] },
    { path: "README.md", language: "markdown", purpose: "Project guide", dependencies: [], assetIds: [] },
    { path: ".gitignore", language: "text", purpose: "Ignored files", dependencies: [], assetIds: [] },
    { path: ".env.example", language: "text", purpose: "Safe environment placeholders", dependencies: [], assetIds: [] },
  ];
  if (!frontendOnly) {
    files.push(
      { path: "backend/package.json", language: "json", purpose: "Backend dependencies", dependencies: [], assetIds: [] },
      { path: "backend/src/server.js", language: "javascript", purpose: "Backend entrypoint", dependencies: ["backend/src/app.js"], assetIds: [] },
      { path: "backend/src/app.js", language: "javascript", purpose: "Express application", dependencies: [], assetIds: [] },
    );
  }
  return {
    schemaVersion: 1,
    project: {
      name: "Portfolio Studio",
      summary: "A polished portfolio presentation.",
      stack: frontendOnly ? ["React", "Vite"] : ["React", "Vite", "Node.js", "Express", "MongoDB"],
      entrypoints: frontendOnly
        ? { frontend: "frontend/src/main.jsx" }
        : { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" },
    },
    packageConfiguration: frontendOnly
      ? { frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" } }
      : {
        frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
        backendDependencies: { express: "^5.0.0", mongoose: "^8.0.0" },
      },
    designProfiles: [designProfile()],
    sharedContracts: "The frontend entrypoint renders App and backend server imports app.",
    pageOwnership: [
      { path: "frontend/src/pages/Home.jsx", role: "page", pages: ["Home"] },
      { path: "frontend/src/pages/About.jsx", role: "page", pages: ["About"] },
      { path: "frontend/src/App.jsx", role: "shared", pages: ["Home", "About"] },
    ],
    visualSpecification: visualSpecification(),
    files,
  };
}

function input({ frontendOnly = false } = {}) {
  const generationPlan = plan({ frontendOnly });
  const stageAManifest = manifest({ frontendOnly });
  const generationContext = context(generationPlan);
  return { generationPlan, stageAManifest, generationContext };
}

test("adapts a valid default MERN plan and accepted Stage A manifest", () => {
  const fixture = input();
  assert.equal(validateGenerationPlan(fixture.generationPlan).valid, true);
  const result = createSimpleGenerationInput({
    generationPlan: fixture.generationPlan,
    stageAManifest: fixture.stageAManifest,
    context: fixture.generationContext,
  });
  assert.equal(result.valid, true);
  assert.equal(result.value.adapterVersion, 1);
  assert.equal(result.value.contract.kind, "mern");
  assert.equal(result.value.contract.requiresBackend, true);
  assert.deepEqual(result.value.requirements.features, []);
  assert.equal(result.value.inspiration.required, true);
  assert.deepEqual(result.value.stageA.declaredPaths, fixture.stageAManifest.files.map((file) => file.path));
  assert.ok(result.value.stageA.generationOrder.includes("backend/src/server.js"));
  assert.deepEqual(result.value.stageA.packageConfiguration, fixture.stageAManifest.packageConfiguration);
  assert.equal(Object.prototype.hasOwnProperty.call(result.value.stageA, "inventedFile"), false);
});

test("preserves an explicit frontend-only plan without backend files or dependencies", () => {
  const fixture = input({ frontendOnly: true });
  const result = createSimpleGenerationInput(fixtureToArgs(fixture));
  assert.equal(result.valid, true);
  assert.equal(result.value.contract.kind, "frontend-only");
  assert.equal(result.value.contract.requiresBackend, false);
  assert.equal(Object.prototype.hasOwnProperty.call(result.value.stageA.project.entrypoints, "backend"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(result.value.stageA.packageConfiguration, "backendDependencies"), false);
  assert.equal(result.value.stageA.files.some((file) => file.path.startsWith("backend/")), false);
});

function fixtureToArgs(fixture) {
  return {
    generationPlan: fixture.generationPlan,
    stageAManifest: fixture.stageAManifest,
    context: fixture.generationContext,
  };
}

test("output is deterministic for equivalent inputs and inputs remain immutable", () => {
  const first = input();
  const second = JSON.parse(JSON.stringify(first));
  const before = JSON.stringify(first);
  const firstResult = createSimpleGenerationInput(fixtureToArgs(first));
  const secondResult = createSimpleGenerationInput(fixtureToArgs(second));
  assert.equal(firstResult.valid, true);
  assert.equal(secondResult.valid, true);
  assert.equal(JSON.stringify(firstResult.value), JSON.stringify(secondResult.value));
  assert.equal(JSON.stringify(first), before);
});

test("rejects malformed, missing, inconsistent, unsafe, duplicate, and oversized input", () => {
  const fixture = input();
  assert.equal(createSimpleGenerationInput({ ...fixtureToArgs(fixture), generationPlan: null }).error.code, "INVALID_GENERATION_PLAN");
  assert.equal(createSimpleGenerationInput({ ...fixtureToArgs(fixture), stageAManifest: null }).error.code, "INVALID_STAGE_A_MANIFEST");

  const wrongPage = JSON.parse(JSON.stringify(fixture.stageAManifest));
  wrongPage.visualSpecification.pages[1].page = "Missing";
  assert.equal(createSimpleGenerationInput({ ...fixtureToArgs(fixture), stageAManifest: wrongPage }).error.code, "INVALID_STAGE_A_MANIFEST");

  const unsafe = JSON.parse(JSON.stringify(fixture.stageAManifest));
  unsafe.files[3].path = "../unsafe.jsx";
  assert.equal(createSimpleGenerationInput({ ...fixtureToArgs(fixture), stageAManifest: unsafe }).error.code, "INVALID_STAGE_A_MANIFEST");

  const duplicate = JSON.parse(JSON.stringify(fixture.stageAManifest));
  duplicate.files.push({ ...duplicate.files[3] });
  assert.equal(createSimpleGenerationInput({ ...fixtureToArgs(fixture), stageAManifest: duplicate }).error.code, "INVALID_STAGE_A_MANIFEST");

  assert.equal(createSimpleGenerationInput({ ...fixtureToArgs(fixture), maxSerializedBytes: 32 }).error.code, "SIMPLE_GENERATION_INPUT_TOO_LARGE");
  assert.equal(createSimpleGenerationInput({ ...fixtureToArgs(fixture), context: { ...fixture.generationContext, visualReferences: [] } }).error.code, "MISSING_MANDATORY_INSPIRATION");
  assert.equal(createSimpleGenerationInput({
    ...fixtureToArgs(fixture),
    context: { ...fixture.generationContext, visualReferences: [{ role: "content-asset", assetId: "content-1" }] },
  }).error.code, "MISSING_MANDATORY_INSPIRATION");
});

test("accepted manifest validation and adapter preserve ownership, dependencies, and entrypoints", () => {
  const fixture = input();
  const validation = validateGenerationManifest(
    fixture.stageAManifest,
    fixture.generationContext,
    getStagedGenerationLimits(fixture.generationContext),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: false },
  );
  assert.equal(validation.valid, true);
  const result = createSimpleGenerationInput(fixtureToArgs(fixture));
  assert.equal(result.valid, true);
  assert.deepEqual(result.value.stageA.pageOwnership, fixture.stageAManifest.pageOwnership);
  assert.deepEqual(result.value.stageA.files.map((file) => file.dependencies), fixture.stageAManifest.files.map((file) => file.dependencies));
  assert.deepEqual(result.value.stageA.project.entrypoints, fixture.stageAManifest.project.entrypoints);
});

test("Step 1 still selects simple explicitly but remains fail-closed until the executor exists", () => {
  assert.deepEqual(selectGenerationExecutor({
    generationMode: "simple",
    isFollowUp: false,
    stagedIntegrationEnabled: false,
    routing: { strategy: "whole-project" },
  }).executor, "simple-staged");
});
