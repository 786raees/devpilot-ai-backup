const assert = require("node:assert/strict");
const test = require("node:test");
const {
  buildStageBDesignHandoff,
  buildProviderPayload,
  buildStagedManifestResponseFormat,
  createDownstreamReservePolicy,
  createProviderCallBudget,
  describeStagedManifestResponseShape,
  summarizeStagedManifestOwnership,
  evaluateStagedDesignPlan,
  generateProjectStaged,
  getStagedGenerationLimits,
  makeStagedManifestPayload,
  makeStagedManifestRepairPayload,
  modelSupportsStructuredOutputs,
  normalizeStagedManifest,
  normalizeVisualSpecification,
  requestProviderProject,
  classifyVisualSpecificationNormalizationFailure,
  stagedManifestRequestMetadata,
  STAGED_MANIFEST_OUTPUT_TOKENS,
  validateStagedPageOwnership,
  validateMandatoryDesignPlan,
  validateGenerationManifest,
  MAX_VISUAL_SPECIFICATION_BYTES,
} = require("../src/services/projectGenerationService");
const { buildGenerationPlan } = require("../src/generation/planning/generationPlan");
const { getProjectContract } = require("../src/generation/schemas/projectContract");

const files = [
  ["frontend/package.json", "json"], ["frontend/index.html", "html"],
  ["frontend/src/main.jsx", "jsx"], ["frontend/src/App.jsx", "jsx"],
  ["backend/package.json", "json"], ["backend/src/server.js", "javascript"],
  ["backend/src/app.js", "javascript"], ["README.md", "markdown"],
  [".gitignore", "text"], [".env.example", "text"],
  ["frontend/src/pages/Home.jsx", "jsx"], ["frontend/src/pages/About.jsx", "jsx"],
].map(([path, language]) => ({ path, language, purpose: path, dependencies: [], assetIds: [] }));

function plan({ pages = ["Home"], assetId = null, includeShell = true, includeResponsive = true } = {}) {
  const value = {
    version: 1,
    siteIdentity: { category: "Text-led studio", audience: "Prospective clients", visualDirection: "Editorial", designCharacter: "Calm" },
    designSystem: {
      colors: { primary: "#111", secondary: "#666", background: "#fff", surface: "#f5f5f5" },
      typography: "Large readable headings and quiet body copy", spacing: "Generous vertical rhythm", layout: "Fluid constrained content", componentPatterns: ["Editorial sections"], visualMotifs: ["Fine rules"],
    },
    pages: pages.map((page) => ({ page, sections: [
      { id: "hero", purpose: `Introduce ${page}`, layout: "Typography-led hero", content: "Heading, supporting copy, primary CTA", treatment: "Strong type hierarchy" },
      { id: "details", purpose: `Explain ${page}`, layout: "Narrow reading column", content: "Proof and supporting details", treatment: "Alternating surface" },
    ] })),
    hero: { page: pages[0], layout: "Typography-led hero", hierarchy: "Heading then supporting copy", cta: "Primary action", visualTreatment: "No required photography", mediaType: "typography-led", worksWithoutPhotography: true },
    media: assetId ? [{ page: pages[0], sectionId: "hero", needed: true, purpose: "Lead content image", subject: "Supplied image", placement: "Hero media column", aspectRatio: "4:3", assetId, assetPurpose: null, worksWithoutPhotography: false }] : [],
    motion: { hover: "Subtle", focus: "Visible", transitions: "Short", entrance: "Restrained", scroll: "None required", navigation: "Menu state", interactions: "Immediate feedback", reducedMotion: "Disable non-essential motion" },
  };
  if (includeShell) value.sharedShell = { headerOwner: "frontend/src/App.jsx", footerOwner: "frontend/src/App.jsx", navigation: "One shared navigation", layoutConventions: "Pages render ordered sections inside the shell" };
  if (includeResponsive) value.responsive = { navigation: "Collapse to accessible menu", hero: "Stack on mobile", multiColumn: "Collapse to one column", imagery: "Preserve focal point", mobileComposition: "Keep order and CTA hierarchy" };
  return value;
}

function realisticThreePageMediaPlan() {
  const pages = ["Home", "Portfolio", "Contact"];
  const value = plan({ pages });
  value.siteIdentity = {
    category: "Creative production studio portfolio",
    audience: "Prospective clients seeking video editing and production services",
    visualDirection: "Cinematic editorial presentation with confident typography and project-led storytelling",
    designCharacter: "Professional, energetic, polished, and visually focused",
  };
  value.designSystem = {
    colors: { primary: "Deep charcoal", secondary: "Warm orange accent", background: "Near-black neutral", surface: "Elevated dark surface" },
    typography: "Bold display headings paired with compact readable supporting copy",
    spacing: "Generous desktop rhythm with tighter but deliberate mobile spacing",
    layout: "Fluid editorial grids with asymmetric emphasis and constrained content widths",
    componentPatterns: ["Framed project media", "Service proof blocks", "Clear CTA groups"],
    visualMotifs: ["Subtle film-frame borders", "Warm accent lines", "Layered dark surfaces"],
  };
  value.pages = pages.map((page) => ({ page, sections: [
    { id: "hero", purpose: `Introduce ${page}`, layout: "Asymmetric editorial hero", content: "Heading, supporting copy, proof, and primary action", treatment: "High contrast with restrained accent" },
    { id: "services", purpose: `Explain the ${page} offer`, layout: "Alternating feature rows", content: "Service details and measurable outcomes", treatment: "Layered surfaces with varied media alignment" },
    { id: "work", purpose: `Show ${page} evidence`, layout: "Mixed-size project mosaic", content: "Selected work and contextual captions", treatment: "Cinematic crops with clear hierarchy" },
    { id: "process", purpose: `Explain the ${page} process`, layout: "Numbered editorial sequence", content: "Clear steps, responsibilities, and deliverables", treatment: "Compact rhythm with strong numeric anchors" },
    { id: "cta", purpose: `Convert ${page} visitors`, layout: "Focused call-to-action band", content: "Concise invitation and contact action", treatment: "Accent surface with strong button contrast" },
  ] }));
  value.hero = {
    page: "Home", layout: "Split editorial composition", hierarchy: "Display heading, proof statement, then primary and secondary actions",
    cta: "Primary project inquiry with secondary portfolio action", visualTreatment: "Framed lead image with readable text contrast",
    mediaType: "photography", worksWithoutPhotography: false,
  };
  value.media = [
    { page: "Home", sectionId: "hero", needed: true, purpose: "Establish studio credibility", subject: "Supplied studio image", placement: "Hero media column with a deliberate focal crop", aspectRatio: "4:3", assetId: "asset-home", assetPurpose: "content-image", worksWithoutPhotography: false },
    ...[1, 2, 3].map((index) => ({ page: "Portfolio", sectionId: "work", needed: true, purpose: `Show portfolio project ${index}`, subject: `Supplied portfolio image ${index}`, placement: "Mixed-size project mosaic with a contextual caption", aspectRatio: index === 1 ? "16:9" : "4:3", assetId: `asset-work-${index}`, assetPurpose: "portfolio-gallery", worksWithoutPhotography: false })),
  ];
  value.sharedShell = {
    headerOwner: "frontend/src/components/Header.jsx", footerOwner: "frontend/src/components/Footer.jsx",
    navigation: "One responsive shared navigation with Home, Portfolio, and Contact routes",
    layoutConventions: "Shared maximum widths, section rhythm, media treatment, and CTA conventions",
  };
  value.responsive = {
    navigation: "Collapse to one accessible mobile menu below tablet width",
    hero: "Stack copy above media and reduce display scale without losing hierarchy",
    multiColumn: "Move three-column layouts to two columns on tablet and one column on mobile",
    imagery: "Preserve focal subjects with cover crops and bounded aspect-ratio containers",
    mobileComposition: "Keep page section order, move primary actions near headings, and avoid decorative overlap",
  };
  value.motion = {
    hover: "Subtle media scale and link emphasis", focus: "Visible high-contrast focus rings", transitions: "Short opacity and transform transitions",
    entrance: "Restrained section reveals", scroll: "No essential scroll-bound behavior", navigation: "Clear mobile menu open and close states",
    interactions: "Immediate control feedback", reducedMotion: "Disable transforms and entrance reveals",
  };
  return value;
}

function context(overrides = {}) {
  return {
    requirements: { pages: ["Home"], devices: ["Desktop", "Tablet", "Mobile"] },
    assetManifest: [], visualReferences: [], ...overrides,
  };
}

function manifest(value = plan()) {
  return {
    schemaVersion: 1,
    project: { name: "Demo", summary: "Demo", stack: ["React", "Vite", "Node.js", "Express", "MongoDB"], entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" } },
    packageConfiguration: { frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" }, backendDependencies: { express: "^5.0.0", mongoose: "^8.0.0" } },
    designProfiles: [], sharedContracts: "Shared route and data conventions",
    pageOwnership: value.pages.map((page) => ({
      path: files.some((file) => file.path === `frontend/src/pages/${page.page}.jsx`)
        ? `frontend/src/pages/${page.page}.jsx`
        : "frontend/src/App.jsx",
      role: "page",
      pages: [page.page],
    })),
    files, visualSpecification: value,
  };
}

function frontendOnlyGenerationPlan() {
  return buildGenerationPlan({
    project: { name: "Frontend Only", summary: "A static frontend fixture." },
    requirements: {
      projectType: "Business",
      targetAudience: "Customers",
      pages: ["Home"],
      features: [],
      devices: ["Desktop"],
    },
  });
}

function frontendOnlyManifest() {
  const value = manifest();
  return {
    ...value,
    project: {
      ...value.project,
      stack: ["React", "Vite"],
      entrypoints: { frontend: "frontend/src/main.jsx" },
    },
    packageConfiguration: { frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" } },
    files: value.files.filter((file) => !file.path.startsWith("backend/")),
  };
}

const CAMPUS_CONNECT_PAGES = ["Dashboard", "Events", "Resources"];

function campusConnectContext() {
  const project = {
    prompt: "Build Campus Connect with Dashboard, Events, and Resources pages. Include meaningful navigation, Events and Resources browsing, client-side search and filtering, and responsive menus. Frontend-only: no backend, authentication, database, APIs, or external integrations.",
  };
  const requirements = {
    projectType: "Education",
    targetAudience: "University students",
    pages: CAMPUS_CONNECT_PAGES,
    features: ["Search"],
    devices: ["Desktop", "Mobile"],
    notes: "Frontend-only prototype; no backend functionality.",
  };
  return context({
    project,
    requirements,
    generationPlan: buildGenerationPlan({ project, requirements }),
  });
}

function campusConnectManifest() {
  const value = manifest(plan({ pages: CAMPUS_CONNECT_PAGES }));
  const pageFiles = CAMPUS_CONNECT_PAGES.map((page) => ({
    path: `frontend/src/pages/${page}.jsx`,
    language: "jsx",
    purpose: `${page} page renderer`,
    dependencies: [],
    assetIds: [],
  }));
  return {
    ...value,
    project: {
      ...value.project,
      stack: ["React", "Vite"],
      entrypoints: { frontend: "frontend/src/main.jsx" },
    },
    packageConfiguration: {
      frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
    },
    files: [
      ...value.files.filter((file) => !file.path.startsWith("backend/") && !file.path.includes("/pages/")),
      ...pageFiles,
    ],
    pageOwnership: [
      { path: "frontend/src/App.jsx", role: "shared", pages: CAMPUS_CONNECT_PAGES },
      ...pageFiles.map((file, index) => ({
        path: file.path,
        role: "page",
        pages: [CAMPUS_CONNECT_PAGES[index]],
      })),
    ],
  };
}

test("valid mandatory plan covers every requested page and normalizes its shared contract", () => {
  const value = plan({ pages: ["Home", "About"] });
  const result = validateMandatoryDesignPlan(value, context({ requirements: { pages: ["Home", "About"] } }));
  assert.equal(result.valid, true);
  assert.deepEqual(result.normalized.sharedShell, value.sharedShell);
  assert.deepEqual(result.normalized.responsive, value.responsive);
});

test("schema-compatible visual strings survive normalization without losing media relationships", () => {
  const value = plan({ assetId: "asset-home" });
  value.siteIdentity.visualDirection = "Editorial direction\nwith a restrained supporting rhythm";
  value.media[0].placement = `Hero media column ${"with deliberate editorial spacing ".repeat(6)}`.trim();
  assert.ok(value.media[0].placement.length > 180);
  assert.ok(value.media[0].placement.length <= 320);

  const normalized = normalizeVisualSpecification(value, context({
    assetManifest: [{ assetId: "asset-home", purpose: "content-image", trustedReference: "https://example.com/home.png" }],
  }));

  assert.ok(normalized);
  assert.equal(normalized.siteIdentity.visualDirection, "Editorial direction with a restrained supporting rhythm");
  assert.equal(normalized.media[0].placement, value.media[0].placement);
  assert.deepEqual(normalized.media.map(({ assetId, page, sectionId }) => ({ assetId, page, sectionId })), [
    { assetId: "asset-home", page: "Home", sectionId: "hero" },
  ]);
});

test("a realistic three-page media plan remains within the normalized size boundary", () => {
  const value = realisticThreePageMediaPlan();
  const designContext = context({
    requirements: { pages: ["Home", "Portfolio", "Contact"], devices: ["Desktop", "Tablet", "Mobile"] },
    assetManifest: [
      { assetId: "asset-home", purpose: "content-image", trustedReference: "https://example.com/home.png" },
      ...[1, 2, 3].map((index) => ({ assetId: `asset-work-${index}`, purpose: "portfolio-gallery", trustedReference: `https://example.com/work-${index}.png` })),
    ],
  });
  const serializedBytes = Buffer.byteLength(JSON.stringify(value), "utf8");
  const normalized = normalizeVisualSpecification(value, designContext);

  assert.ok(serializedBytes > 6000, `expected representative plan to exceed the former 6000-byte ceiling, received ${serializedBytes}`);
  assert.ok(serializedBytes <= MAX_VISUAL_SPECIFICATION_BYTES);
  assert.ok(normalized);
  assert.deepEqual(normalized.media.map(({ assetId, page, sectionId }) => ({ assetId, page, sectionId })), [
    { assetId: "asset-home", page: "Home", sectionId: "hero" },
    { assetId: "asset-work-1", page: "Portfolio", sectionId: "work" },
    { assetId: "asset-work-2", page: "Portfolio", sectionId: "work" },
    { assetId: "asset-work-3", page: "Portfolio", sectionId: "work" },
  ]);
});

test("a realistic five-page media plan over the former limit preserves page and section assignments", () => {
  const value = realisticThreePageMediaPlan();
  const additionalPages = ["About", "Services"].map((page) => ({
    page,
    sections: [
      { id: "hero", purpose: `Introduce ${page}`, layout: "Typography-led hero", content: "Heading, supporting copy, and primary action", treatment: "Clear visual hierarchy" },
      { id: "proof", purpose: `Show ${page} proof`, layout: "Editorial split", content: "Supporting evidence and outcomes", treatment: "Layered surface with focal emphasis" },
      { id: "cta", purpose: `Convert ${page} visitors`, layout: "Focused CTA band", content: "Concise invitation and contact action", treatment: "Accent surface with strong contrast" },
    ],
  }));
  value.pages.push(...additionalPages);
  value.media.push(
    { page: "About", sectionId: "proof", needed: true, purpose: "Show the studio approach", subject: "Supplied about image", placement: "Editorial proof section", aspectRatio: "4:3", assetId: "asset-about", assetPurpose: "content-image", worksWithoutPhotography: false },
    { page: "Services", sectionId: "hero", needed: true, purpose: "Establish service context", subject: "Supplied services image", placement: "Hero media column", aspectRatio: "16:9", assetId: "asset-services", assetPurpose: "content-image", worksWithoutPhotography: false },
  );
  const pages = ["Home", "Portfolio", "Contact", "About", "Services"];
  const designContext = context({
    requirements: { pages, devices: ["Desktop", "Tablet", "Mobile"] },
    assetManifest: [
      { assetId: "asset-home", purpose: "content-image", trustedReference: "https://example.com/home.png" },
      ...[1, 2, 3].map((index) => ({ assetId: `asset-work-${index}`, purpose: "portfolio-gallery", trustedReference: `https://example.com/work-${index}.png` })),
      { assetId: "asset-about", purpose: "content-image", trustedReference: "https://example.com/about.png" },
      { assetId: "asset-services", purpose: "content-image", trustedReference: "https://example.com/services.png" },
    ],
  });
  const bytes = Buffer.byteLength(JSON.stringify(value), "utf8");
  const normalized = normalizeVisualSpecification(value, designContext);

  assert.ok(bytes > 8192, `expected the fixture to exceed the former limit, received ${bytes}`);
  assert.ok(bytes <= MAX_VISUAL_SPECIFICATION_BYTES);
  assert.ok(normalized);
  assert.deepEqual(normalized.media.map(({ assetId, page, sectionId }) => ({ assetId, page, sectionId })), [
    { assetId: "asset-home", page: "Home", sectionId: "hero" },
    { assetId: "asset-work-1", page: "Portfolio", sectionId: "work" },
    { assetId: "asset-work-2", page: "Portfolio", sectionId: "work" },
    { assetId: "asset-work-3", page: "Portfolio", sectionId: "work" },
    { assetId: "asset-about", page: "About", sectionId: "proof" },
    { assetId: "asset-services", page: "Services", sectionId: "hero" },
  ]);
});

test("plan sizing applies to the normalized contract instead of harmless schema-valid whitespace", () => {
  const value = realisticThreePageMediaPlan();
  for (const page of value.pages) {
    for (const section of page.sections) {
      section.purpose += " ".repeat(200);
      section.layout += " ".repeat(200);
      section.content += " ".repeat(200);
      section.treatment += " ".repeat(200);
    }
  }
  const designContext = context({
    requirements: { pages: ["Home", "Portfolio", "Contact"] },
    assetManifest: [
      { assetId: "asset-home", purpose: "content-image", trustedReference: "https://example.com/home.png" },
      ...[1, 2, 3].map((index) => ({ assetId: `asset-work-${index}`, purpose: "portfolio-gallery", trustedReference: `https://example.com/work-${index}.png` })),
    ],
  });
  const rawBytes = Buffer.byteLength(JSON.stringify(value), "utf8");
  const normalized = normalizeVisualSpecification(value, designContext);

  assert.ok(rawBytes > MAX_VISUAL_SPECIFICATION_BYTES);
  assert.ok(normalized);
  assert.ok(Buffer.byteLength(JSON.stringify(normalized), "utf8") <= MAX_VISUAL_SPECIFICATION_BYTES);
  assert.deepEqual(normalized.media.map(({ page, sectionId }) => ({ page, sectionId })), [
    { page: "Home", sectionId: "hero" },
    { page: "Portfolio", sectionId: "work" },
    { page: "Portfolio", sectionId: "work" },
    { page: "Portfolio", sectionId: "work" },
  ]);
});

test("oversized and genuinely malformed plans remain rejected with accurate diagnostics", () => {
  const designContext = context({ requirements: { pages: ["Home", "Portfolio", "Contact"] } });
  const oversized = realisticThreePageMediaPlan();
  oversized.media = [];
  for (const page of oversized.pages) {
    while (page.sections.length < 12) {
      const index = page.sections.length + 1;
      page.sections.push({
        id: `supporting-${index}`,
        purpose: `Provide detailed supporting evidence ${index} for the requested page experience`,
        layout: `Distinct editorial composition ${index} with bounded content hierarchy and responsive intent`,
        content: `Concise supporting copy, proof points, and an action appropriate to section ${index}`,
        treatment: `Controlled surface and typography treatment ${index} that remains consistent with the shared system`,
      });
    }
  }
  assert.ok(Buffer.byteLength(JSON.stringify(oversized), "utf8") > MAX_VISUAL_SPECIFICATION_BYTES);
  const normalizationDiagnostics = {};
  const normalizedManifest = normalizeStagedManifest(manifest(oversized), designContext, normalizationDiagnostics);
  assert.equal(normalizedManifest.visualSpecification, undefined);
  assert.equal(normalizationDiagnostics.visualSpecificationReason, "plan-exceeds-size-limit");
  assert.equal(classifyVisualSpecificationNormalizationFailure(oversized), "plan-exceeds-size-limit");

  const malformed = realisticThreePageMediaPlan();
  malformed.media = [];
  malformed.pages[0].sections[0].id = "";
  assert.equal(normalizeVisualSpecification(malformed, designContext), null);
  assert.equal(classifyVisualSpecificationNormalizationFailure(malformed), "invalid-plan-structure");
});

test("missing, malformed, incomplete, and uncovered plans are blocking", () => {
  assert.equal(validateMandatoryDesignPlan(undefined, context()).diagnostics[0].code, "MISSING_DESIGN_PLAN");
  assert.equal(validateMandatoryDesignPlan({ version: 1 }, context()).diagnostics[0].code, "INVALID_DESIGN_PLAN");
  assert.equal(validateMandatoryDesignPlan(plan({ includeShell: false }), context()).diagnostics[0].code, "INVALID_DESIGN_PLAN_SHELL");
  const uncovered = validateMandatoryDesignPlan(plan(), context({ requirements: { pages: ["Home", "About"] } }));
  assert.equal(uncovered.valid, false);
  assert.equal(uncovered.diagnostics[0].code, "INVALID_DESIGN_PLAN");
});

test("unknown assets and design-reference assets cannot become renderable plan media", () => {
  const value = plan({ assetId: "reference" });
  const designReferenceContext = context({ assetManifest: [{ assetId: "reference", purpose: "design-reference", trustedReference: "https://example.com/reference.png" }] });
  assert.equal(validateMandatoryDesignPlan(value, designReferenceContext).valid, false);
  const unknown = validateMandatoryDesignPlan(plan({ assetId: "missing" }), context());
  assert.equal(unknown.valid, false);
});

test("text-led pages do not require photography", () => {
  const value = plan();
  assert.equal(value.media.length, 0);
  assert.equal(validateMandatoryDesignPlan(value, context()).valid, true);
});

test("manifest validation requires the plan only for initial staged generation", () => {
  const value = manifest();
  assert.equal(validateGenerationManifest(value, context(), getStagedGenerationLimits()).valid, true);
  delete value.visualSpecification;
  const check = validateGenerationManifest(value, context(), getStagedGenerationLimits(), { requireDesignPlan: true });
  assert.equal(check.valid, false);
  assert.ok(check.issues.includes("MISSING_DESIGN_PLAN"));
});

test("initial staged manifests require explicit page ownership while legacy validation remains compatible", () => {
  const value = manifest();
  assert.equal(validateStagedPageOwnership(value.pageOwnership, value.files, context(), value.visualSpecification).valid, true);
  delete value.pageOwnership;
  const normalized = require("../src/services/projectGenerationService").normalizeStagedManifest(value, context());
  const check = validateGenerationManifest(normalized, context(), getStagedGenerationLimits(), { requireDesignPlan: true });
  assert.ok(check.issues.includes("MISSING_DESIGN_PLAN_OWNERSHIP"));
  assert.equal(validateGenerationManifest(normalized, context(), getStagedGenerationLimits()).valid, true);
});

test("frontend-only initial manifests reject backend scope while preserving shared files", () => {
  const generationPlan = frontendOnlyGenerationPlan();
  const baseContext = context({ generationPlan });
  const validate = (value) => validateGenerationManifest(
    value,
    baseContext,
    getStagedGenerationLimits(),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
  );

  assert.equal(validate(frontendOnlyManifest()).valid, true);
  assert.deepEqual(frontendOnlyManifest().files.map((file) => file.path).filter((path) => path.startsWith("backend/")), []);

  const backendFile = frontendOnlyManifest();
  backendFile.files.push({ path: "backend/src/app.js", language: "javascript", purpose: "Unexpected backend app", dependencies: [], assetIds: [] });
  assert.ok(validate(backendFile).issues.includes("UNEXPECTED_BACKEND_SCOPE"));

  const backendEntrypoint = frontendOnlyManifest();
  backendEntrypoint.project.entrypoints.backend = "backend/src/server.js";
  assert.ok(validate(backendEntrypoint).issues.includes("UNEXPECTED_BACKEND_SCOPE"));

  const backendDependencies = frontendOnlyManifest();
  backendDependencies.packageConfiguration.backendDependencies = {};
  assert.ok(validate(backendDependencies).issues.includes("UNEXPECTED_BACKEND_SCOPE"));

  const backendStack = frontendOnlyManifest();
  backendStack.project.stack.push("Express");
  assert.ok(validate(backendStack).issues.includes("UNEXPECTED_BACKEND_SCOPE"));
});

test("frontend-only package normalization preserves absent backend scope and ownership diagnostics", () => {
  const generationPlan = frontendOnlyGenerationPlan();
  const baseContext = context({ generationPlan });
  const value = frontendOnlyManifest();
  const normalized = normalizeStagedManifest(value, baseContext);

  assert.equal(Object.prototype.hasOwnProperty.call(value.packageConfiguration, "backendDependencies"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(normalized.packageConfiguration, "backendDependencies"), false);

  const checked = validateGenerationManifest(
    normalized,
    baseContext,
    getStagedGenerationLimits(),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
  );
  assert.equal(checked.valid, true, JSON.stringify(checked.diagnostics));

  const summary = summarizeStagedManifestOwnership(normalized, baseContext);
  assert.equal(summary.backendDependenciesPresent, false);
  assert.deepEqual(summary.backendDependencyNames, []);
});

test("explicit backend dependencies remain detectable after frontend-only normalization", () => {
  const generationPlan = frontendOnlyGenerationPlan();
  const baseContext = context({ generationPlan });
  const value = frontendOnlyManifest();
  value.packageConfiguration.backendDependencies = { express: "^5.0.0" };
  const normalized = normalizeStagedManifest(value, baseContext);

  assert.deepEqual(normalized.packageConfiguration.backendDependencies, { express: "^5.0.0" });
  const checked = validateGenerationManifest(
    normalized,
    baseContext,
    getStagedGenerationLimits(),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
  );
  assert.ok(checked.issues.includes("UNEXPECTED_BACKEND_SCOPE"));
  const summary = summarizeStagedManifestOwnership(normalized, baseContext);
  assert.equal(summary.backendDependenciesPresent, true);
  assert.deepEqual(summary.backendDependencyNames, ["express"]);
});

test("Campus Connect frontend-only Stage A baseline normalizes with complete ownership", () => {
  const designContext = campusConnectContext();
  const manifestValue = campusConnectManifest();
  const normalized = normalizeStagedManifest(manifestValue, designContext);
  const checked = validateGenerationManifest(
    normalized,
    designContext,
    getStagedGenerationLimits(),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
  );
  const summary = summarizeStagedManifestOwnership(normalized, designContext);

  assert.equal(getProjectContract(designContext.generationPlan).requiresBackend, false);
  assert.equal(checked.valid, true, JSON.stringify(checked.diagnostics));
  assert.equal(checked.issues.includes("UNEXPECTED_BACKEND_SCOPE"), false);
  assert.deepEqual(summary.requestedPageCoverage, CAMPUS_CONNECT_PAGES.map((page) => ({ page, pageOwnerCount: 1 })));
  assert.deepEqual(summary.missingRequestedPages, []);
  assert.equal(summary.backendPathCount, 0);
  assert.equal(summary.backendEntrypointPresent, false);
  assert.equal(summary.backendDependenciesPresent, false);
  assert.deepEqual(summary.backendDependencyNames, []);
  assert.equal(summary.backendStackDeclarationCount, 0);
});

test("Campus Connect Stage A blocks missing or incomplete page ownership", () => {
  const designContext = campusConnectContext();

  const missing = campusConnectManifest();
  delete missing.pageOwnership;
  const missingNormalized = normalizeStagedManifest(missing, designContext);
  const missingCheck = validateGenerationManifest(
    missingNormalized,
    designContext,
    getStagedGenerationLimits(),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
  );
  assert.ok(missingCheck.issues.includes("MISSING_DESIGN_PLAN_OWNERSHIP"));
  assert.deepEqual(summarizeStagedManifestOwnership(missingNormalized, designContext).missingRequestedPages, CAMPUS_CONNECT_PAGES);

  const sharedOnly = campusConnectManifest();
  sharedOnly.pageOwnership = [{ path: "frontend/src/App.jsx", role: "shared", pages: CAMPUS_CONNECT_PAGES }];
  const sharedOnlyNormalized = normalizeStagedManifest(sharedOnly, designContext);
  const sharedOnlyCheck = validateGenerationManifest(
    sharedOnlyNormalized,
    designContext,
    getStagedGenerationLimits(),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
  );
  assert.ok(sharedOnlyCheck.issues.includes("MISSING_DESIGN_PLAN_OWNERSHIP"));
  assert.deepEqual(summarizeStagedManifestOwnership(sharedOnlyNormalized, designContext).missingRequestedPages, CAMPUS_CONNECT_PAGES);

  const omittedPage = campusConnectManifest();
  omittedPage.pageOwnership = omittedPage.pageOwnership.filter((entry) => !entry.pages.includes("Resources"));
  const omittedNormalized = normalizeStagedManifest(omittedPage, designContext);
  const omittedCheck = validateGenerationManifest(
    omittedNormalized,
    designContext,
    getStagedGenerationLimits(),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
  );
  assert.ok(omittedCheck.issues.includes("MISSING_DESIGN_PLAN_OWNERSHIP"));
  assert.deepEqual(summarizeStagedManifestOwnership(omittedNormalized, designContext).missingRequestedPages, ["Resources"]);
});

test("Campus Connect Stage A retains frontend-only scope and dependency failures", () => {
  const designContext = campusConnectContext();
  const variants = [
    ["backend dependency", (value) => { value.packageConfiguration.backendDependencies = { express: "^5.0.0" }; }],
    ["backend file", (value) => value.files.push({ path: "backend/src/app.js", language: "javascript", purpose: "Unexpected backend app", dependencies: [], assetIds: [] })],
    ["backend entrypoint", (value) => { value.project.entrypoints.backend = "backend/src/server.js"; }],
    ["backend stack", (value) => value.project.stack.push("Express")],
  ];

  for (const [name, mutate] of variants) {
    const value = campusConnectManifest();
    mutate(value);
    const normalized = normalizeStagedManifest(value, designContext);
    const checked = validateGenerationManifest(
      normalized,
      designContext,
      getStagedGenerationLimits(),
      { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
    );
    assert.ok(checked.issues.includes("UNEXPECTED_BACKEND_SCOPE"), name);
  }

  const undeclaredDependency = campusConnectManifest();
  undeclaredDependency.files.push({
    path: "backend/src/app.js",
    language: "javascript",
    purpose: "Unexpected backend app",
    dependencies: ["express"],
    assetIds: [],
  });
  const dependencyNormalized = normalizeStagedManifest(undeclaredDependency, designContext);
  const dependencyCheck = validateGenerationManifest(
    dependencyNormalized,
    designContext,
    getStagedGenerationLimits(),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
  );
  assert.ok(dependencyCheck.issues.includes("UNEXPECTED_BACKEND_SCOPE"));
  assert.ok(dependencyCheck.issues.includes("UNKNOWN_FILE_DEPENDENCY"));
  assert.deepEqual(dependencyCheck.diagnostics.find((diagnostic) => diagnostic.code === "UNKNOWN_FILE_DEPENDENCY"), {
    code: "UNKNOWN_FILE_DEPENDENCY",
    path: "backend/src/app.js",
    dependency: "express",
    reason: "Each dependency must exactly match another declared file path, including its extension and case after safe normalization.",
  });
});

test("Campus Connect correction responses use the same normalized Stage A contract", () => {
  const designContext = campusConnectContext();
  const correctionResponse = campusConnectManifest();
  const normalized = normalizeStagedManifest(correctionResponse, designContext);
  const checked = validateGenerationManifest(
    normalized,
    designContext,
    getStagedGenerationLimits(),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
  );

  assert.equal(checked.valid, true, JSON.stringify(checked.diagnostics));
  assert.deepEqual(summarizeStagedManifestOwnership(normalized, designContext).missingRequestedPages, []);

  const invalidCorrection = campusConnectManifest();
  invalidCorrection.pageOwnership = invalidCorrection.pageOwnership.filter((entry) => !entry.pages.includes("Events"));
  const invalidNormalized = normalizeStagedManifest(invalidCorrection, designContext);
  const invalidCheck = validateGenerationManifest(
    invalidNormalized,
    designContext,
    getStagedGenerationLimits(),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
  );
  assert.ok(invalidCheck.issues.includes("MISSING_DESIGN_PLAN_OWNERSHIP"));
  assert.deepEqual(summarizeStagedManifestOwnership(invalidNormalized, designContext).missingRequestedPages, ["Events"]);
});

test("backend-required initial manifests retain their complete backend contract", () => {
  const generationPlan = buildGenerationPlan({
    project: { name: "Backend Required", summary: "A data-backed fixture." },
    requirements: {
      projectType: "Business",
      targetAudience: "Customers",
      pages: ["Home"],
      features: ["Authentication"],
      devices: ["Desktop"],
    },
  });
  const value = manifest();
  const check = validateGenerationManifest(
    value,
    context({ generationPlan }),
    getStagedGenerationLimits(),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
  );
  assert.equal(check.valid, true, JSON.stringify(check.diagnostics));

  const normalized = normalizeStagedManifest(value, context({ generationPlan }));
  assert.deepEqual(normalized.packageConfiguration.backendDependencies, {
    express: "^5.0.0",
    mongoose: "^8.0.0",
  });
  const normalizedCheck = validateGenerationManifest(
    normalized,
    context({ generationPlan }),
    getStagedGenerationLimits(),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
  );
  assert.equal(normalizedCheck.valid, true, JSON.stringify(normalizedCheck.diagnostics));

  const missingBackend = manifest();
  missingBackend.files = missingBackend.files.filter((file) => file.path !== "backend/src/app.js");
  const invalid = validateGenerationManifest(
    missingBackend,
    context({ generationPlan }),
    getStagedGenerationLimits(),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
  );
  assert.equal(invalid.valid, false);
  assert.ok(invalid.issues.includes("REQUIRED_FILE_MISSING"), JSON.stringify(invalid.issues));
});

test("batch handoffs share design decisions and receive only relevant page/media slices", () => {
  const value = manifest(plan({ pages: ["Home", "About"], assetId: "hero" }));
  const handoff = buildStageBDesignHandoff(value, {
    ...context({ assetManifest: [{ assetId: "hero", purpose: "content-image", trustedReference: "https://example.com/hero.png" }] }),
    requestedFiles: [{ path: "frontend/src/pages/Home.jsx", purpose: "Marketing landing screen", assetIds: ["hero"] }],
  });
  assert.deepEqual(handoff.sharedDesignSystem.shell, value.visualSpecification.sharedShell);
  assert.deepEqual(handoff.sharedDesignSystem.responsive, value.visualSpecification.responsive);
  assert.deepEqual(handoff.pages.map((page) => page.page), ["Home"]);
  assert.deepEqual(handoff.media.map((slot) => slot.assetId), ["hero"]);
  assert.equal(JSON.stringify(handoff).includes("About"), false);
  const pageWithoutAsset = buildStageBDesignHandoff(value, {
    ...context({ assetManifest: [{ assetId: "hero", purpose: "content-image", trustedReference: "https://example.com/hero.png" }] }),
    requestedFiles: [{ path: "frontend/src/pages/About.jsx", purpose: "Work page renderer", assetIds: [] }],
  });
  assert.deepEqual(pageWithoutAsset.pages, [value.visualSpecification.pages.find((page) => page.page === "About")]);
  assert.deepEqual(pageWithoutAsset.media, []);
  const shellOnly = buildStageBDesignHandoff(value, {
    ...context({ assetManifest: [{ assetId: "hero", purpose: "content-image", trustedReference: "https://example.com/hero.png" }] }),
    requestedFiles: [{ path: "frontend/src/components/SiteHeader.jsx", purpose: "Shared site header", assetIds: [] }],
  });
  assert.deepEqual(shellOnly.pages, []);
  assert.deepEqual(shellOnly.media, []);
  assert.ok(shellOnly.ownershipDiagnostics.some((diagnostic) => diagnostic.code === "MISSING_DESIGN_PLAN_OWNERSHIP"));
});

test("separate page asset assignments stay isolated while unassigned media guidance remains available", () => {
  const value = manifest(plan({ pages: ["Home", "About"] }));
  value.visualSpecification.media = [
    { page: "Home", sectionId: "hero", needed: true, purpose: "Home lead image", subject: "Home asset", placement: "Hero", aspectRatio: "4:3", assetId: "home-asset", assetPurpose: "content-image", worksWithoutPhotography: false },
    { page: "About", sectionId: "gallery", needed: true, purpose: "About gallery image", subject: "About asset", placement: "Gallery", aspectRatio: "1:1", assetId: "about-asset", assetPurpose: "gallery", worksWithoutPhotography: false },
    { page: "About", sectionId: "details", needed: false, purpose: "Optional visual accent", subject: "No assigned asset", placement: "Section accent", aspectRatio: "16:9", assetId: null, assetPurpose: null, worksWithoutPhotography: true },
  ];
  const assets = [
    { assetId: "home-asset", purpose: "content-image", trustedReference: "https://example.com/home.png" },
    { assetId: "about-asset", purpose: "gallery", trustedReference: "https://example.com/about.png" },
  ];
  const home = buildStageBDesignHandoff(value, {
    ...context({ requirements: { pages: ["Home", "About"] }, assetManifest: assets }),
    requestedFiles: [{ path: "frontend/src/pages/Home.jsx", purpose: "Landing implementation", assetIds: ["home-asset"] }],
  });
  assert.deepEqual(home.media.map((slot) => slot.assetId), ["home-asset"]);

  const about = buildStageBDesignHandoff(value, {
    ...context({ requirements: { pages: ["Home", "About"] }, assetManifest: assets }),
    requestedFiles: [{ path: "frontend/src/pages/About.jsx", purpose: "About implementation", assetIds: ["about-asset"] }],
  });
  assert.deepEqual(about.media.map((slot) => slot.assetId), ["about-asset", null]);

  const aboutWithoutAsset = buildStageBDesignHandoff(value, {
    ...context({ requirements: { pages: ["Home", "About"] }, assetManifest: assets }),
    requestedFiles: [{ path: "frontend/src/pages/About.jsx", purpose: "About implementation", assetIds: [] }],
  });
  assert.deepEqual(aboutWithoutAsset.media.map((slot) => slot.assetId), [null]);
});

test("page ownership supports naming differences, deliberate shared files, and ambiguous files safely", () => {
  const value = manifest(plan({ pages: ["Home", "About"] }));
  value.files = value.files.map((file) => file.path === "frontend/src/pages/Home.jsx"
    ? { ...file, path: "frontend/src/pages/Landing.jsx" }
    : file);
  value.pageOwnership = [
    { path: "frontend/src/pages/Landing.jsx", role: "page", pages: ["Home"] },
    { path: "frontend/src/pages/About.jsx", role: "page", pages: ["About"] },
    { path: "frontend/src/App.jsx", role: "shared", pages: ["Home", "About"] },
  ];
  const landing = buildStageBDesignHandoff(value, {
    ...context({ requirements: { pages: ["Home", "About"] } }),
    requestedFiles: [{ path: "frontend/src/pages/Landing.jsx", purpose: "Marketing landing screen", assetIds: [] }],
  });
  assert.deepEqual(landing.pages.map((page) => page.page), ["Home"]);
  const shared = buildStageBDesignHandoff(value, {
    ...context({ requirements: { pages: ["Home", "About"] } }),
    requestedFiles: [{ path: "frontend/src/components/Work.jsx", purpose: "Shared work renderer", assetIds: [] }],
  });
  assert.deepEqual(shared.pages, []);
  assert.ok(shared.ownershipDiagnostics.some((diagnostic) => diagnostic.path === "frontend/src/components/Work.jsx"));
  const routePlanner = buildStageBDesignHandoff(value, {
    ...context({ requirements: { pages: ["Home", "About"] } }),
    requestedFiles: [{ path: "frontend/src/components/RoutePlanner.jsx", purpose: "Application route planner", assetIds: [] }],
  });
  assert.deepEqual(routePlanner.pages, []);
  assert.ok(routePlanner.ownershipDiagnostics.some((diagnostic) => diagnostic.path === "frontend/src/components/RoutePlanner.jsx"));
  const sharedMapping = { ...value, pageOwnership: [...value.pageOwnership, { path: "frontend/src/components/Work.jsx", role: "shared", pages: ["Home", "About"] }] };
  const sharedHandoff = buildStageBDesignHandoff(sharedMapping, {
    ...context({ requirements: { pages: ["Home", "About"] } }),
    requestedFiles: [{ path: "frontend/src/components/Work.jsx", purpose: "Shared work renderer", assetIds: [] }],
  });
  assert.deepEqual(sharedHandoff.pages.map((page) => page.page), ["Home", "About"]);
});

test("mixed direct and shared visual batches union canonical page and asset slices", () => {
  const value = manifest(plan({ pages: ["Events", "Resources", "Dashboard", "About"] }));
  value.visualSpecification.media = [
    { page: "Events", sectionId: "hero", needed: true, purpose: "Events lead image", subject: "Events asset", placement: "Events hero", aspectRatio: "4:3", assetId: "events-asset", assetPurpose: "content-image", worksWithoutPhotography: false },
    { page: "Resources", sectionId: "hero", needed: true, purpose: "Resources lead image", subject: "Resources asset", placement: "Resources hero", aspectRatio: "4:3", assetId: "resources-asset", assetPurpose: "content-image", worksWithoutPhotography: false },
    { page: "Dashboard", sectionId: "hero", needed: true, purpose: "Dashboard lead image", subject: "Dashboard asset", placement: "Dashboard hero", aspectRatio: "4:3", assetId: "dashboard-asset", assetPurpose: "content-image", worksWithoutPhotography: false },
    { page: "About", sectionId: "hero", needed: true, purpose: "About lead image", subject: "About asset", placement: "About hero", aspectRatio: "4:3", assetId: "about-asset", assetPurpose: "content-image", worksWithoutPhotography: false },
  ];
  value.pageOwnership = [
    { path: "frontend/src/components/ResourceDashboardShell.jsx", role: "shared", pages: ["Resources", "Dashboard"] },
    { path: "frontend/src/pages/EventsPanel.jsx", role: "page", pages: ["Events"] },
  ];
  const handoff = buildStageBDesignHandoff(value, {
    ...context({
      requirements: { pages: ["Events", "Resources", "Dashboard", "About"] },
      assetManifest: [
        { assetId: "events-asset", purpose: "content-image", trustedReference: "https://example.com/events.png" },
        { assetId: "resources-asset", purpose: "content-image", trustedReference: "https://example.com/resources.png" },
        { assetId: "dashboard-asset", purpose: "content-image", trustedReference: "https://example.com/dashboard.png" },
        { assetId: "about-asset", purpose: "content-image", trustedReference: "https://example.com/about.png" },
      ],
    }),
    requestedFiles: [
      { path: "frontend/src/components/ResourceDashboardShell.jsx", purpose: "Shared Resources and Dashboard renderer", assetIds: ["resources-asset"] },
      { path: "frontend/src/pages/EventsPanel.jsx", purpose: "Events page renderer", assetIds: ["events-asset"] },
    ],
  });

  assert.deepEqual(handoff.pages.map((page) => page.page), ["Events", "Resources", "Dashboard"]);
  assert.equal(new Set(handoff.pages.map((page) => page.page)).size, handoff.pages.length);
  assert.deepEqual(handoff.media.map((slot) => slot.assetId), ["events-asset", "resources-asset"]);
  assert.equal(handoff.pages.some((page) => page.page === "About"), false);
  assert.equal(handoff.media.some((slot) => slot.assetId === "dashboard-asset" || slot.assetId === "about-asset"), false);
});

test("Stage A capacity leaves room for realistic multi-page manifests without changing call limits", () => {
  const small = manifest(plan({ pages: ["Home"] }));
  const large = manifest(plan({ pages: ["Home", "About", "Services", "Work", "Contact"] }));
  large.files = [
    ...large.files,
    ...["Services", "Work", "Contact"].map((page) => ({
      path: `frontend/src/pages/${page}.jsx`,
      language: "jsx",
      purpose: `${page} page renderer`,
      dependencies: [],
      assetIds: [],
    })),
    ...Array.from({ length: 20 }, (_, index) => ({
      path: `frontend/src/sections/Section${String(index + 1).padStart(2, "0")}.jsx`,
      language: "jsx",
      purpose: "Page section",
      dependencies: [],
      assetIds: [],
    })),
  ];
  large.designProfiles = Array.from({ length: 5 }, (_, index) => ({
    ...small.designProfiles,
    referenceId: `reference-${index + 1}`,
  }));
  large.pageOwnership = [
    { path: "frontend/src/pages/Home.jsx", role: "page", pages: ["Home"] },
    { path: "frontend/src/pages/About.jsx", role: "page", pages: ["About"] },
    { path: "frontend/src/pages/Services.jsx", role: "page", pages: ["Services"] },
    { path: "frontend/src/pages/Work.jsx", role: "page", pages: ["Work"] },
    { path: "frontend/src/pages/Contact.jsx", role: "page", pages: ["Contact"] },
  ];
  const smallBytes = Buffer.byteLength(JSON.stringify(small), "utf8");
  const largeBytes = Buffer.byteLength(JSON.stringify(large), "utf8");
  assert.ok(largeBytes > smallBytes * 2);
  const design = { ...context(), requirements: { pages: ["Home", "About", "Services", "Work", "Contact"] } };
  const payload = makeStagedManifestPayload(buildProviderPayload(design, "gpt-4.1-mini"), "gpt-4.1-mini", getStagedGenerationLimits(), design);
  assert.equal(payload.max_completion_tokens, STAGED_MANIFEST_OUTPUT_TOKENS);
  assert.ok(payload.max_completion_tokens >= 12000);
  assert.ok(payload.max_completion_tokens <= 32768);
  assert.equal(getStagedGenerationLimits().maxCalls, 24);
});

test("offline design evaluation exposes weak repetition without blocking subjective style", () => {
  const value = plan({ pages: ["Home", "About"] });
  const homeHandoff = buildStageBDesignHandoff(manifest(value), { ...context({ requirements: { pages: ["Home", "About"] } }), requestedFiles: [{ path: "frontend/src/pages/Home.jsx", purpose: "Home page", assetIds: [] }] });
  const aboutHandoff = buildStageBDesignHandoff(manifest(value), { ...context({ requirements: { pages: ["Home", "About"] } }), requestedFiles: [{ path: "frontend/src/pages/About.jsx", purpose: "About page", assetIds: [] }] });
  const strong = evaluateStagedDesignPlan(value, [homeHandoff, aboutHandoff]);
  assert.equal(strong.valid, true);
  assert.deepEqual(strong.blocking, []);
  assert.equal(strong.handoffCount, 2);
  assert.deepEqual(homeHandoff.pages.map((page) => page.page), ["Home"]);
  assert.deepEqual(aboutHandoff.pages.map((page) => page.page), ["About"]);

  const weak = plan({ pages: ["Home", "About"] });
  weak.pages.forEach((page) => {
    page.sections = page.sections.map((section) => ({ ...section, layout: "Same repeated layout", treatment: "Same repeated treatment" }));
    page.sections.push({ id: "third", purpose: "More content", layout: "Same repeated layout", content: "Repeated content", treatment: "Same repeated treatment" });
  });
  const weakResult = evaluateStagedDesignPlan(weak);
  assert.equal(weakResult.valid, true);
  assert.ok(weakResult.advisory.some((finding) => finding.startsWith("REPETITIVE_SECTION_COMPOSITION:")));
  assert.ok(weakResult.advisory.includes("REPETITIVE_PAGE_COMPOSITION"));
});

test("manifest prompt and request schema make the plan mandatory", () => {
  const payload = makeStagedManifestPayload(buildProviderPayload(context(), "gpt-4.1-mini"), "gpt-4.1-mini", getStagedGenerationLimits(), context());
  const system = payload.messages.find((message) => message.role === "system").content;
  assert.match(system, /MANDATORY STAGED DESIGN PLAN/);
  assert.match(system, /Missing or malformed visualSpecification is a blocking design-plan validation error/);
  assert.match(system, new RegExp(`below ${MAX_VISUAL_SPECIFICATION_BYTES} UTF-8 bytes`));
  assert.match(system, /"pageOwnership":\[\{"path":"frontend\/src\/App\.jsx","role":"page\|shared"/);
  assert.match(system, /"layoutIslands":\{"version":1,"islands":\[\]\},"visualSpecification":\{"version":1/);
  assert.equal(payload.response_format.type, "json_schema");
  assert.equal(payload.response_format.json_schema.strict, true);
  assert.ok(payload.response_format.json_schema.schema.required.includes("visualSpecification"));
  assert.ok(payload.response_format.json_schema.schema.required.includes("pageOwnership"));
  assert.equal(payload.response_format.json_schema.schema.properties.visualSpecification.type, "object");
  assert.equal(payload.response_format.json_schema.schema.properties.pageOwnership.items.additionalProperties, false);
  assert.equal(buildStagedManifestResponseFormat(context()).json_schema.name, "devpilot_staged_manifest");
});

test("Stage A ownership preflight enumerates exact pages while validation remains strict", () => {
  const designContext = context({ requirements: { pages: ["Home", "About"] } });
  const value = manifest(plan({ pages: ["Home", "About"] }));
  const payload = makeStagedManifestPayload(
    buildProviderPayload(designContext, "gpt-4.1-mini"),
    "gpt-4.1-mini",
    getStagedGenerationLimits(),
    designContext,
  );
  const system = payload.messages.find((message) => message.role === "system").content;
  assert.match(system, /PAGE OWNERSHIP PREFLIGHT CHECKLIST/);
  assert.match(system, /\[\"Home\",\"About\"\]/);
  assert.deepEqual(
    payload.response_format.json_schema.schema.properties.pageOwnership.items.properties.pages.items.enum,
    ["Home", "About"],
  );
  assert.equal(validateGenerationManifest(value, designContext, getStagedGenerationLimits(), { requireDesignPlan: true }).valid, true);

  value.pageOwnership = value.pageOwnership.filter((entry) => !entry.pages.includes("About"));
  const invalid = validateGenerationManifest(value, designContext, getStagedGenerationLimits(), { requireDesignPlan: true });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.diagnostics.some((diagnostic) => diagnostic.code === "MISSING_DESIGN_PLAN_OWNERSHIP" && diagnostic.page === "About"));
});

test("Stage A prompt hardens page ownership and conditionally declares forbidden frontend-only scope", () => {
  const frontendContext = context({
    requirements: { pages: ["Home", "About"] },
    generationPlan: frontendOnlyGenerationPlan(),
  });
  const frontendPayload = makeStagedManifestPayload(
    buildProviderPayload(frontendContext, "gpt-4.1-mini"),
    "gpt-4.1-mini",
    getStagedGenerationLimits(),
    frontendContext,
  );
  const frontendSystem = frontendPayload.messages.find((message) => message.role === "system").content;
  assert.match(frontendSystem, /one separate pageOwnership entry for each item/);
  assert.match(frontendSystem, /\{"page":"Home","role":"page","path":"one exact declared frontend renderer path"\}/);
  assert.match(frontendSystem, /\{"page":"About","role":"page","path":"one exact declared frontend renderer path"\}/);
  assert.match(frontendSystem, /role \"shared\" entry may cover multiple listed pages but never replaces any page-specific checklist item/);
  assert.match(frontendSystem, /FRONTEND-ONLY MANIFEST SCOPE CHECKLIST/);
  assert.match(frontendSystem, /backendDependencies/);
  assert.match(frontendSystem, /Node\.js or Express backend stack declarations/);
  assert.match(frontendSystem, /MongoDB backend stack declarations/);
  assert.match(frontendSystem, /APIs/);
  assert.match(frontendSystem, /persistence/);
  assert.match(frontendSystem, /backend environment variables/);
  const dependencyStart = frontendSystem.indexOf("DEPENDENCY PREFLIGHT CHECKLIST");
  const dependencyEnd = frontendSystem.indexOf("FRONTEND RUNTIME DEPENDENCY PLAN", dependencyStart);
  const frontendDependencyChecklist = frontendSystem.slice(dependencyStart, dependencyEnd);
  assert.match(frontendDependencyChecklist, /frontend-only manifest/);
  assert.match(frontendDependencyChecklist, /packageConfiguration\.frontendDependencies/);
  assert.doesNotMatch(frontendDependencyChecklist, /backend\/src\/server\.js|backend\/src\/app\.js/);
  assert.equal(frontendPayload.response_format.json_schema.schema.properties.project.properties.entrypoints.properties.backend, undefined);
  assert.equal(frontendPayload.response_format.json_schema.schema.properties.packageConfiguration.properties.backendDependencies, undefined);
  assert.match(frontendPayload.response_format.json_schema.schema.properties.files.items.properties.dependencies.description, /local generated-file prerequisites only/i);

  const correctionPayload = makeStagedManifestRepairPayload(
    buildProviderPayload(frontendContext, "gpt-4.1-mini"),
    frontendOnlyManifest(),
    [{ code: "MISSING_DESIGN_PLAN_OWNERSHIP", page: "About" }],
    getStagedGenerationLimits(),
    frontendContext,
  );
  const correctionSystem = correctionPayload.messages.find((message) => message.role === "system").content;
  assert.match(correctionSystem, /FRONTEND-ONLY MANIFEST SCOPE CHECKLIST/);
  assert.match(correctionSystem, /\{"page":"Home","role":"page","path":"one exact declared frontend renderer path"\}/);
  assert.match(correctionSystem, /\{"page":"About","role":"page","path":"one exact declared frontend renderer path"\}/);
  const correctionText = correctionPayload.messages.map((message) => Array.isArray(message.content)
    ? message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n")
    : String(message.content || "")).join("\n");
  assert.match(correctionText, /FRONTEND-ONLY CORRECTION PRIORITY/);
  assert.match(correctionText, /Remove every backend\/\*\* file/);

  const backendContext = context({
    generationPlan: buildGenerationPlan({
      project: { name: "Backend Required", summary: "A data-backed fixture." },
      requirements: {
        projectType: "Business",
        targetAudience: "Customers",
        pages: ["Home"],
        features: ["Authentication"],
        devices: ["Desktop"],
      },
    }),
  });
  const backendPayload = makeStagedManifestPayload(
    buildProviderPayload(backendContext, "gpt-4.1-mini"),
    "gpt-4.1-mini",
    getStagedGenerationLimits(),
    backendContext,
  );
  const backendSystem = backendPayload.messages.find((message) => message.role === "system").content;
  assert.doesNotMatch(backendSystem, /FRONTEND-ONLY MANIFEST SCOPE CHECKLIST/);
  assert.ok(backendPayload.response_format.json_schema.schema.properties.project.properties.entrypoints.properties.backend);
  assert.ok(backendPayload.response_format.json_schema.schema.properties.packageConfiguration.properties.backendDependencies);
  assert.match(backendSystem.slice(backendSystem.indexOf("DEPENDENCY PREFLIGHT CHECKLIST")), /backend\/src\/server\.js depends on backend\/src\/app\.js/);
});

test("staged initial generation refuses an unverified model instead of silently using the weak prompt-only path", async () => {
  assert.equal(modelSupportsStructuredOutputs("gpt-4.1-mini"), true);
  assert.equal(modelSupportsStructuredOutputs("gpt-6-luna"), true);
  const lunaPayload = makeStagedManifestPayload(
    buildProviderPayload(context(), "gpt-6-luna"),
    "gpt-6-luna",
    getStagedGenerationLimits(),
    context(),
  );
  assert.equal(lunaPayload.reasoning_effort, "medium");
  assert.equal(Object.prototype.hasOwnProperty.call(lunaPayload, "temperature"), false);
  assert.equal(lunaPayload.max_completion_tokens, STAGED_MANIFEST_OUTPUT_TOKENS);
  assert.equal(modelSupportsStructuredOutputs("gpt-6.1-sol"), true);
  const solPayload = makeStagedManifestPayload(
    buildProviderPayload(context(), "gpt-6.1-sol"),
    "gpt-6.1-sol",
    getStagedGenerationLimits(),
    context(),
  );
  assert.equal(solPayload.reasoning_effort, "medium");
  assert.equal(Object.prototype.hasOwnProperty.call(solPayload, "temperature"), false);
  assert.equal(solPayload.max_completion_tokens, STAGED_MANIFEST_OUTPUT_TOKENS);
  assert.equal(modelSupportsStructuredOutputs("gpt-3.5-turbo"), false);
  await assert.rejects(generateProjectStaged({
    context: context(),
    providerPayload: { model: "gpt-3.5-turbo", messages: [] },
    apiKey: "test-only",
    generationId: "unsupported-structured-output-model",
    deadlineAt: Date.now() + 270000,
    signal: new AbortController().signal,
  }), (error) => error.code === "STAGED_STRUCTURED_OUTPUTS_UNSUPPORTED");
});

function stagedSource(path) {
  const sources = {
    "frontend/package.json": JSON.stringify({ name: "demo", version: "1.0.0", dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" } }),
    "frontend/index.html": "<!doctype html><html><body><div id=\"root\"></div></body></html>",
    "frontend/src/main.jsx": 'import App from "./App.jsx"; export default App;',
    "frontend/src/App.jsx": "export default function App(){ return <main><h1>Demo</h1></main>; }",
    "backend/package.json": JSON.stringify({ name: "demo-api", version: "1.0.0", dependencies: { express: "^5.0.0", mongoose: "^8.0.0" } }),
    "backend/src/server.js": 'const app = require("./app"); app.listen(3000);',
    "backend/src/app.js": 'module.exports = require("express")();',
    "README.md": "# Demo",
    ".gitignore": "node_modules\n",
    ".env.example": "MONGO_URI=mongodb://localhost:27017/demo",
  };
  return sources[path] || "export default function Generated(){ return null; }";
}

function stagedRequestedFiles(body) {
  const text = body.messages.flatMap((message) => {
    if (typeof message.content === "string") return [message.content];
    return Array.isArray(message.content)
      ? message.content.filter((part) => part.type === "text").map((part) => part.text)
      : [];
  }).join("\n");
  const match = text.match(/these requested paths, in this order: (\[[\s\S]*?\])\. Do not include/);
  assert.ok(match, "Stage B request lists its exact paths");
  return JSON.parse(match[1]);
}

test("a missing Stage A plan is corrected once and a valid corrected plan reaches Stage B", async () => {
  const originalFetch = global.fetch;
  const originalInfo = console.info;
  const value = manifest();
  const corrected = manifest(plan());
  corrected.packageConfiguration = {
    frontendDependencies: Object.entries(corrected.packageConfiguration.frontendDependencies).map(([name, version]) => ({ name, version })),
    backendDependencies: Object.entries(corrected.packageConfiguration.backendDependencies).map(([name, version]) => ({ name, version })),
  };
  delete value.visualSpecification;
  let calls = 0;
  let correctionCalls = 0;
  let stageBCalls = 0;
  const requestBodies = [];
  const diagnosticEvents = [];
  console.info = (label, value) => {
    if (label === "Generation diagnostic:") diagnosticEvents.push(JSON.parse(value));
  };
  global.fetch = async (_url, options) => {
    calls += 1;
    const body = JSON.parse(options.body);
    requestBodies.push(body);
    const userText = body.messages.filter((message) => message.role === "user")
      .map((message) => Array.isArray(message.content) ? message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n") : message.content)
      .join("\n");
    if (userText.includes("Correct this Stage A manifest")) {
      correctionCalls += 1;
      return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(corrected) } }] }) };
    }
    if (body.messages.find((message) => message.role === "system").content.includes("Stage A manifest response only")) {
      return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(value) } }] }) };
    }
    stageBCalls += 1;
    const requested = stagedRequestedFiles(body);
    return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ files: requested.map(({ path, language }) => ({ path, language, content: stagedSource(path) })) }) } }] }) };
  };
  try {
    const limits = getStagedGenerationLimits();
    const result = await generateProjectStaged({
      context: context(),
      providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "design-plan-correction-success",
      deadlineAt: Date.now() + 270000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("design-plan-correction-success", limits.maxCalls),
      limits,
      downstreamReserve: createDownstreamReservePolicy(context()),
    });
    assert.equal(correctionCalls, 1);
    assert.ok(stageBCalls > 0);
    assert.equal(result.files.length, files.length);
    assert.equal(calls, 2 + stageBCalls);
    assert.ok(calls <= limits.maxCalls);
  } finally {
    global.fetch = originalFetch;
    console.info = originalInfo;
  }
  assert.equal(requestBodies[0].response_format.type, "json_schema");
  assert.equal(requestBodies[0].response_format.json_schema.strict, true);
  assert.equal(requestBodies[0].response_format.json_schema.name, "devpilot_staged_manifest");
  assert.equal(requestBodies[0].response_format.json_schema.schema.additionalProperties, false);
  assert.ok(requestBodies[0].response_format.json_schema.schema.required.includes("visualSpecification"));
  assert.ok(requestBodies[0].response_format.json_schema.schema.required.includes("pageOwnership"));
  assert.equal(requestBodies[0].max_completion_tokens, STAGED_MANIFEST_OUTPUT_TOKENS);
  assert.equal(requestBodies[1].response_format.type, "json_schema");
  assert.equal(requestBodies[1].response_format.json_schema.strict, true);
  assert.equal(requestBodies[1].response_format.json_schema.name, "devpilot_staged_manifest");
  assert.equal(requestBodies[1].response_format.json_schema.schema.additionalProperties, false);
  assert.ok(requestBodies[1].response_format.json_schema.schema.required.includes("visualSpecification"));
  assert.ok(requestBodies[1].response_format.json_schema.schema.required.includes("pageOwnership"));
  assert.equal(requestBodies[1].max_completion_tokens, STAGED_MANIFEST_OUTPUT_TOKENS);
  const requestContracts = diagnosticEvents.filter((event) => event.event === "staged-manifest-request-contract");
  assert.deepEqual(requestContracts.slice(0, 2).map((event) => [event.phase, event.contractValid]), [
    ["staged-manifest", true],
    ["staged-manifest-repair", true],
  ]);
  assert.ok(requestContracts[0].schemaFingerprint);
  assert.equal(requestContracts[0].schemaFingerprint, requestContracts[1].schemaFingerprint);
  assert.equal(requestContracts[0].schemaIdentityMatchesExpected, true);
  assert.equal(requestContracts[1].schemaIdentityMatchesExpected, true);
  assert.equal(requestContracts[0].expectedSchemaFingerprint, requestContracts[0].schemaFingerprint);
  assert.equal(requestContracts[1].expectedSchemaFingerprint, requestContracts[1].schemaFingerprint);
  assert.equal(requestContracts[0].expectedSchemaFingerprint, requestContracts[1].expectedSchemaFingerprint);
  const responseShapes = diagnosticEvents.filter((event) => event.event === "staged-manifest-response-shape");
  assert.deepEqual(responseShapes.map((event) => [event.phase, event.stage, event.planDisposition]), [
    ["staged-manifest", "pre-normalization", "provider-omitted"],
    ["staged-manifest", "post-normalization", "provider-omitted"],
    ["staged-manifest-repair", "pre-normalization", "provider-supplied-object"],
    ["staged-manifest-repair", "post-normalization", "valid-plan-survived-normalization"],
  ]);
  assert.equal(responseShapes[2].rootKeys.includes("visualSpecification"), true);
  assert.equal(responseShapes[3].rootKeys.includes("visualSpecification"), true);
  const correctedPlanBytes = Buffer.byteLength(JSON.stringify(corrected.visualSpecification), "utf8");
  assert.equal(responseShapes[2].visualSpecificationBytes, correctedPlanBytes);
  assert.equal(responseShapes[3].visualSpecificationBytes, correctedPlanBytes);
  assert.equal(responseShapes[3].rawVisualSpecificationBytes, correctedPlanBytes);
});

test("a correction that still omits the plan fails before Stage B", async () => {
  const originalFetch = global.fetch;
  const missing = manifest();
  delete missing.visualSpecification;
  let calls = 0;
  global.fetch = async (_url, options) => {
    calls += 1;
    const body = JSON.parse(options.body);
    const isCorrection = body.messages.filter((message) => message.role === "user")
      .some((message) => JSON.stringify(message.content).includes("Correct this Stage A manifest"));
    const response = isCorrection ? missing : missing;
    return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(response) } }] }) };
  };
  try {
    const limits = getStagedGenerationLimits();
    await assert.rejects(generateProjectStaged({
      context: context(),
      providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "design-plan-correction-failure",
      deadlineAt: Date.now() + 270000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("design-plan-correction-failure", limits.maxCalls),
      limits,
      downstreamReserve: createDownstreamReservePolicy(context()),
    }), (error) => error.code === "GENERATION_DESIGN_PLAN_INVALID"
      && error.issueCodes.includes("MISSING_DESIGN_PLAN"));
    assert.equal(calls, 2);
  } finally {
    global.fetch = originalFetch;
  }
});

test("a provider-supplied malformed plan is distinguished from an omitted plan and remains blocking", async () => {
  const originalFetch = global.fetch;
  const originalInfo = console.info;
  const malformed = manifest();
  malformed.visualSpecification = { version: 1 };
  const events = [];
  let calls = 0;
  console.info = (label, value) => {
    if (label === "Generation diagnostic:") events.push(JSON.parse(value));
  };
  global.fetch = async (_url, options) => {
    calls += 1;
    const body = JSON.parse(options.body);
    assert.equal(body.response_format.type, "json_schema");
    assert.equal(body.response_format.json_schema.strict, true);
    return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(malformed) } }] }) };
  };
  try {
    const limits = getStagedGenerationLimits();
    await assert.rejects(generateProjectStaged({
      context: context(),
      providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "design-plan-malformed-shape",
      deadlineAt: Date.now() + 270000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("design-plan-malformed-shape", limits.maxCalls),
      limits,
      downstreamReserve: createDownstreamReservePolicy(context()),
    }), (error) => error.code === "GENERATION_DESIGN_PLAN_INVALID"
      && error.issueCodes.includes("MISSING_DESIGN_PLAN"));
  } finally {
    global.fetch = originalFetch;
    console.info = originalInfo;
  }
  assert.equal(calls, 2);
  const responseShapes = events.filter((event) => event.event === "staged-manifest-response-shape");
  assert.deepEqual(responseShapes.map((event) => [event.stage, event.planDisposition]), [
    ["pre-normalization", "provider-supplied-object"],
    ["post-normalization", "provider-supplied-but-rejected-by-normalization"],
    ["pre-normalization", "provider-supplied-object"],
    ["post-normalization", "provider-supplied-but-rejected-by-normalization"],
  ]);
  assert.equal(responseShapes[1].normalizationRejectionReason, "invalid-plan-structure");
});

async function requestStagedManifestFixture(responseEnvelope) {
  const originalFetch = global.fetch;
  const originalInfo = console.info;
  const events = [];
  let calls = 0;
  console.info = (label, value) => {
    if (label === "Generation diagnostic:") events.push(JSON.parse(value));
  };
  global.fetch = async () => {
    calls += 1;
    return { ok: true, json: async () => responseEnvelope };
  };
  try {
    const design = context();
    const payload = makeStagedManifestPayload(
      buildProviderPayload(design, "gpt-4.1-mini"),
      "gpt-4.1-mini",
      getStagedGenerationLimits(),
      design,
    );
    let result = null;
    let error = null;
    try {
      result = await requestProviderProject(payload, "test-only", {
        generationId: "staged-manifest-response-shape-test",
        phase: "staged-manifest",
        deadlineAt: Date.now() + 10000,
      });
    } catch (caught) {
      error = caught;
    }
    return { result, error, events, calls };
  } finally {
    global.fetch = originalFetch;
    console.info = originalInfo;
  }
}

test("staged-manifest response diagnostics distinguish unexpected roots from plan omissions and malformed values", async () => {
  for (const root of [null, [], "text", 42, true]) {
    const outcome = await requestStagedManifestFixture({
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(root) } }],
    });
    assert.equal(outcome.error, null);
    assert.equal(outcome.calls, 1);
    const shape = outcome.events.find((event) => event.event === "staged-manifest-response-shape");
    assert.equal(shape.rootType, root === null ? "null" : Array.isArray(root) ? "array" : typeof root);
    assert.equal(shape.planDisposition, "unexpected-root-shape");
  }

  const omitted = manifest();
  delete omitted.visualSpecification;
  const omittedOutcome = await requestStagedManifestFixture({
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify(omitted) } }],
  });
  assert.equal(omittedOutcome.error, null);
  assert.equal(omittedOutcome.events.find((event) => event.event === "staged-manifest-response-shape").planDisposition, "provider-omitted");

  const malformed = manifest();
  malformed.visualSpecification = null;
  const malformedOutcome = await requestStagedManifestFixture({
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify(malformed) } }],
  });
  assert.equal(malformedOutcome.error, null);
  assert.equal(malformedOutcome.events.find((event) => event.event === "staged-manifest-response-shape").planDisposition, "provider-supplied-malformed-value");

  const validOutcome = await requestStagedManifestFixture({
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify(manifest()) } }],
  });
  assert.equal(validOutcome.error, null);
  assert.equal(validOutcome.events.find((event) => event.event === "staged-manifest-response-shape").planDisposition, "provider-supplied-object");
});

test("staged-manifest response failures do not emit false plan-omission diagnostics", async () => {
  const cases = [
    {
      name: "refusal",
      envelope: { choices: [{ finish_reason: "stop", message: { refusal: "not available" } }] },
      category: "content_refusal",
    },
    {
      name: "malformed envelope",
      envelope: { choices: [] },
      category: "missing_content",
    },
    {
      name: "malformed JSON",
      envelope: { choices: [{ finish_reason: "stop", message: { content: "{\"schemaVersion\":" } }] },
      category: "invalid_json",
    },
  ];
  for (const item of cases) {
    const outcome = await requestStagedManifestFixture(item.envelope);
    assert.equal(outcome.error?.providerErrorCategory, item.category, item.name);
    assert.equal(outcome.events.some((event) => event.event === "staged-manifest-response-shape"), false, item.name);
    assert.equal(outcome.events.some((event) => event.planDisposition === "provider-omitted"), false, item.name);
  }
});

test("post-normalization diagnostics preserve unexpected root shapes", () => {
  assert.equal(describeStagedManifestResponseShape(null, {
    stage: "post-normalization",
    rawManifest: null,
  }).planDisposition, "unexpected-root-shape");
  assert.equal(describeStagedManifestResponseShape([], {
    stage: "post-normalization",
    rawManifest: [],
  }).planDisposition, "unexpected-root-shape");
  assert.equal(describeStagedManifestResponseShape({}, {
    stage: "post-normalization",
    rawManifest: {},
  }).planDisposition, "provider-omitted");
});

test("Stage A ownership summaries capture page coverage and backend scope without source content", () => {
  const designContext = context({ requirements: { pages: ["Home", "About"] } });
  const value = manifest(plan({ pages: ["Home", "About"] }));
  value.pageOwnership = [
    { path: "frontend/src/pages/Home.jsx", role: "page", pages: ["Home"] },
    { path: "frontend/src/pages/About.jsx", role: "page", pages: ["About"] },
    { path: "frontend/src/App.jsx", role: "shared", pages: ["Home", "About"] },
    { path: "frontend/src/Missing.jsx", role: "page", pages: ["About"] },
  ];
  const summary = summarizeStagedManifestOwnership(value, designContext);
  assert.equal(summary.ownershipEntryCount, 4);
  assert.deepEqual(summary.roleCounts, { page: 3, shared: 1, invalid: 0 });
  assert.deepEqual(summary.requestedPageCoverage, [
    { page: "Home", pageOwnerCount: 1 },
    { page: "About", pageOwnerCount: 2 },
  ]);
  assert.deepEqual(summary.missingRequestedPages, []);
  assert.equal(summary.declaredOwnershipPathCount, 3);
  assert.equal(summary.undeclaredOwnershipPathCount, 1);
  assert.deepEqual(summary.undeclaredOwnershipPaths, ["frontend/src/Missing.jsx"]);
  assert.equal(summary.backendPathCount, 3);
  assert.equal(summary.backendEntrypointPresent, true);
  assert.equal(summary.backendDependenciesPresent, true);
  assert.deepEqual(summary.backendDependencyNames, ["express", "mongoose"]);
  assert.equal(summary.backendStackDeclarationCount, 3);

  value.pageOwnership = value.pageOwnership.filter((entry) => entry.pages[0] !== "About");
  const missing = summarizeStagedManifestOwnership(value, designContext);
  assert.deepEqual(missing.missingRequestedPages, ["About"]);
});

test("an altered staged schema is rejected before the provider fetch", async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return { ok: true, json: async () => ({ choices: [] }) };
  };
  try {
    const design = context();
    const payload = makeStagedManifestPayload(
      buildProviderPayload(design, "gpt-4.1-mini"),
      "gpt-4.1-mini",
      getStagedGenerationLimits(),
      design,
    );
    const before = stagedManifestRequestMetadata(payload, "staged-manifest");
    payload.response_format.json_schema.schema.properties.project.maxProperties = 1;
    const after = stagedManifestRequestMetadata(payload, "staged-manifest");
    assert.equal(after.expectedSchemaFingerprint, before.expectedSchemaFingerprint);
    assert.notEqual(after.schemaFingerprint, after.expectedSchemaFingerprint);
    await assert.rejects(requestProviderProject(payload, "test-only", {
      generationId: "altered-staged-schema",
      phase: "staged-manifest",
      deadlineAt: Date.now() + 10000,
    }), (error) => error.code === "STAGED_MANIFEST_REQUEST_CONTRACT_INVALID");
    assert.equal(calls, 0);
  } finally {
    global.fetch = originalFetch;
  }
});

test("an altered correction schema is rejected before the provider fetch", async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return { ok: true, json: async () => ({ choices: [] }) };
  };
  try {
    const design = context();
    const payload = makeStagedManifestRepairPayload(
      buildProviderPayload(design, "gpt-4.1-mini"),
      manifest(),
      [],
      getStagedGenerationLimits(),
      design,
    );
    const before = stagedManifestRequestMetadata(payload, "staged-manifest-repair");
    payload.response_format.json_schema.schema.properties.project.properties.summary.maxLength = 1;
    const after = stagedManifestRequestMetadata(payload, "staged-manifest-repair");
    assert.equal(after.expectedSchemaFingerprint, before.expectedSchemaFingerprint);
    assert.notEqual(after.schemaFingerprint, after.expectedSchemaFingerprint);
    await assert.rejects(requestProviderProject(payload, "test-only", {
      generationId: "altered-staged-correction-schema",
      phase: "staged-manifest-repair",
      deadlineAt: Date.now() + 10000,
    }), (error) => error.code === "STAGED_MANIFEST_REQUEST_CONTRACT_INVALID");
    assert.equal(calls, 0);
  } finally {
    global.fetch = originalFetch;
  }
});

test("a broken staged runtime request fails before fetch while non-staged requests remain unaffected", async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: "{}" } }] }) };
  };
  try {
    const design = context();
    const payload = makeStagedManifestPayload(
      buildProviderPayload(design, "gpt-4.1-mini"),
      "gpt-4.1-mini",
      getStagedGenerationLimits(),
      design,
    );
    delete payload.response_format;
    await assert.rejects(requestProviderProject(payload, "test-only", {
      generationId: "broken-staged-request",
      phase: "staged-manifest",
      deadlineAt: Date.now() + 10000,
    }), (error) => error.code === "STAGED_MANIFEST_REQUEST_CONTRACT_INVALID");
    assert.equal(calls, 0);

    await requestProviderProject({ model: "gpt-4.1-mini", messages: [] }, "test-only", {
      generationId: "non-staged-request",
      phase: "quality-repair",
      deadlineAt: Date.now() + 10000,
    });
    assert.equal(calls, 1);
  } finally {
    global.fetch = originalFetch;
  }
});

test("design-plan correction preserves asset ownership instructions", () => {
  const assetContext = context({ assetManifest: [{ assetId: "hero", purpose: "content-image", trustedReference: "https://example.com/hero.png" }] });
  const invalidManifest = { ...manifest(), files: files.map((file) => ({ ...file, assetIds: [...file.assetIds] })) };
  invalidManifest.files.find((file) => file.path === "frontend/src/App.jsx").assetIds = ["hero"];
  const payload = require("../src/services/projectGenerationService").makeStagedManifestRepairPayload(
    buildProviderPayload(assetContext, "gpt-4.1-mini"),
    invalidManifest,
    [{ code: "CONTENT_ASSET_OWNER_MISMATCH", path: "frontend/src/App.jsx" }, { code: "MISSING_DESIGN_PLAN", path: "visualSpecification" }],
    getStagedGenerationLimits(),
    assetContext,
  );
  const text = payload.messages.at(-1).content;
  assert.match(text, /complete corrected Stage A manifest/);
  assert.match(text, /mandatory root-level visualSpecification/);
  assert.match(text, /eligible trusted content asset IDs/);
  assert.match(text, new RegExp(`below ${MAX_VISUAL_SPECIFICATION_BYTES} UTF-8 bytes`));
  assert.match(text, /Do not duplicate the user brief, shared design system, or page prose/);
  assert.match(text, /preserve every valid content-asset assignment/);
  assert.match(text, /ASSET ASSIGNMENT REPAIR CHECKLIST/);
  assert.match(text, /"assetId":"hero"/);
  assert.match(text, /frontend\/src\/App\.jsx/);
  assert.match(text, /"assignmentStatus":"missing-media-assignment"/);
});

test("targeted asset repair carries multiple page destinations and the corrected plan validates", () => {
  const assetContext = context({
    requirements: { pages: ["Home", "About"], devices: ["Desktop", "Tablet", "Mobile"] },
    assetManifest: [
      { assetId: "asset-home", purpose: "content-image", placement: "hero", trustedReference: "https://example.com/home.png" },
      { assetId: "asset-about", purpose: "gallery", placement: "gallery", trustedReference: "https://example.com/about.png" },
    ],
  });
  const invalidManifest = manifest(plan({ pages: ["Home", "About"] }));
  invalidManifest.files = invalidManifest.files.map((file) => ({ ...file, assetIds: [...file.assetIds] }));
  invalidManifest.files.find((file) => file.path === "frontend/src/pages/Home.jsx").assetIds = ["asset-home"];
  invalidManifest.files.find((file) => file.path === "frontend/src/pages/About.jsx").assetIds = ["asset-about"];
  invalidManifest.visualSpecification.media = [];

  const invalid = validateGenerationManifest(invalidManifest, assetContext, getStagedGenerationLimits(), { requireDesignPlan: true });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.issues.includes("CONTENT_ASSET_OWNER_MISMATCH"));

  const repair = require("../src/services/projectGenerationService").makeStagedManifestRepairPayload(
    buildProviderPayload(assetContext, "gpt-4.1-mini"),
    invalidManifest,
    invalid.diagnostics,
    getStagedGenerationLimits(),
    assetContext,
  );
  const repairText = repair.messages.at(-1).content;
  assert.match(repairText, /asset-home/);
  assert.match(repairText, /asset-about/);
  assert.match(repairText, /frontend\/src\/pages\/Home\.jsx/);
  assert.match(repairText, /frontend\/src\/pages\/About\.jsx/);
  assert.match(repairText, /requestedPages/);
  assert.match(repairText, /missing-media-assignment/);

  const corrected = {
    ...invalidManifest,
    visualSpecification: {
      ...invalidManifest.visualSpecification,
      media: [
        { page: "Home", sectionId: "hero", needed: true, purpose: "Home lead image", subject: "Home asset", placement: "Hero media", aspectRatio: "4:3", assetId: "asset-home", assetPurpose: null, worksWithoutPhotography: false },
        { page: "About", sectionId: "details", needed: true, purpose: "About supporting image", subject: "About asset", placement: "Detail media", aspectRatio: "1:1", assetId: "asset-about", assetPurpose: null, worksWithoutPhotography: false },
      ],
    },
  };
  const normalized = normalizeStagedManifest(corrected, assetContext);
  const valid = validateGenerationManifest(normalized, assetContext, getStagedGenerationLimits(), { requireDesignPlan: true });
  assert.equal(valid.valid, true);
  assert.deepEqual(normalized.visualSpecification.media.map(({ assetId, page, sectionId }) => ({ assetId, page, sectionId })), [
    { assetId: "asset-home", page: "Home", sectionId: "hero" },
    { assetId: "asset-about", page: "About", sectionId: "details" },
  ]);
});
