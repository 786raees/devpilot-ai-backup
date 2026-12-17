const assert = require("node:assert/strict");
const test = require("node:test");

const {
  assessGenerationComplexity,
  buildProviderPayload,
  buildStageBDesignHandoff,
  buildStagedManifestResponseFormat,
  getStagedGenerationLimits,
  makeStagedFilePayload,
  normalizeVisualSpecification,
  classifyStagedManifestFile,
  validateGenerationManifest,
  validateShowcaseSourceContract,
  ProjectGenerationError,
} = require("../src/services/projectGenerationService");

const { buildProjectGenerationContext } = require("../src/generation/context/projectGenerationContext");

const showcaseContext = {
  project: { name: "Showcase", prompt: "Build a polished portfolio showcase." },
  requirements: { pages: ["Home"], devices: ["Desktop", "Tablet", "Mobile"] },
  showcaseMode: true,
  visualReferences: [],
  assetManifest: [],
  attachments: [],
};

const visualSpecification = {
  version: 1,
  siteIdentity: { category: "portfolio", audience: "clients", visualDirection: "editorial", designCharacter: "confident" },
  designSystem: {
    colors: { primary: "#111", secondary: "#777", background: "#f8f8f6", surface: "#fff" },
    typography: "expressive sans",
    spacing: "generous rhythm",
    layout: "wide editorial grid",
    componentPatterns: ["pill buttons"],
    visualMotifs: ["fine rules"],
  },
  sharedShell: { headerOwner: "App.jsx", footerOwner: "App.jsx", navigation: "in-page anchors", layoutConventions: "single shell" },
  responsive: { navigation: "collapse to one toggle", hero: "stack on mobile", multiColumn: "collapse to one column", imagery: "preserve crop", mobileComposition: "keep section order" },
  pages: [{ page: "Home", sections: [
    { id: "hero", purpose: "Introduce the studio", layout: "split hero", content: "Heading and CTA", treatment: "high contrast" },
    { id: "work", purpose: "Show selected work", layout: "offset gallery", content: "Project previews", treatment: "editorial rhythm" },
  ] }],
  hero: { page: "Home", layout: "split hero", hierarchy: "headline then CTA", cta: "View work", visualTreatment: "large type", mediaType: "typography-led", worksWithoutPhotography: true },
  media: [],
  motion: { hover: "subtle lift", focus: "visible ring", transitions: "short ease", entrance: "fade", scroll: "none", navigation: "smooth", interactions: "button feedback", reducedMotion: "disable nonessential motion" },
};

const files = [
  { path: "frontend/package.json", language: "json", purpose: "Frontend dependencies", dependencies: [], assetIds: [] },
  { path: "frontend/index.html", language: "html", purpose: "Frontend shell", dependencies: [], assetIds: [] },
  { path: "frontend/src/main.jsx", language: "jsx", purpose: "Frontend entrypoint", dependencies: ["frontend/src/App.jsx"], assetIds: [] },
  { path: "frontend/src/App.jsx", language: "jsx", purpose: "Single showcase page", dependencies: [], assetIds: [] },
  { path: "backend/package.json", language: "json", purpose: "Backend dependencies", dependencies: [], assetIds: [] },
  { path: "backend/src/server.js", language: "javascript", purpose: "Backend entrypoint", dependencies: ["backend/src/app.js"], assetIds: [] },
  { path: "backend/src/app.js", language: "javascript", purpose: "Express app", dependencies: [], assetIds: [] },
  { path: "README.md", language: "markdown", purpose: "Project guide", dependencies: [], assetIds: [] },
  { path: ".gitignore", language: "text", purpose: "Ignored files", dependencies: [], assetIds: [] },
  { path: ".env.example", language: "text", purpose: "Environment placeholders", dependencies: [], assetIds: [] },
];

function manifest(overrides = {}) {
  return {
    schemaVersion: 1,
    project: {
      name: "Showcase",
      summary: "A one-page portfolio showcase.",
      stack: ["React", "Vite", "Node.js", "Express", "MongoDB"],
      entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" },
    },
    packageConfiguration: {
      frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
      backendDependencies: { express: "^5.0.0", mongoose: "^8.0.0" },
    },
    designProfiles: [],
    sharedContracts: "One frontend shell with section anchors.",
    files: files.map((file) => ({ ...file })),
    pageOwnership: [{ path: "frontend/src/App.jsx", role: "page", pages: ["Home"] }],
    visualSpecification,
    ...overrides,
  };
}

test("showcase context requires exactly one page and forces staged planning", async () => {
  const project = {
    _id: "507f1f77bcf86cd799439011",
    user: "507f1f77bcf86cd799439099",
    projectName: "Showcase",
    prompt: "Build a portfolio",
    showcaseMode: true,
    requirements: { pages: ["Home"], devices: ["Desktop"] },
    inspirations: [],
  };
  const context = await buildProjectGenerationContext(project, {
    assetLoader: async () => [],
    manifestLoader: async () => ({ root: "/inspirations", count: 0, skipped: [], inspirations: [] }),
  });
  assert.equal(context.showcaseMode, true);
  assert.equal(assessGenerationComplexity(context).strategy, "staged");
  assert.equal(assessGenerationComplexity(context).reason, "one-page-showcase-mode");

  await assert.rejects(
    buildProjectGenerationContext({ ...project, requirements: { pages: ["Home", "About"] } }, {
      assetLoader: async () => [],
      manifestLoader: async () => ({ root: "/inspirations", count: 0, skipped: [], inspirations: [] }),
    }),
    (error) => error.code === "SHOWCASE_MODE_REQUIRES_ONE_PAGE",
  );
});

test("showcase Stage A schema and prompt enforce one page while preserving sections", () => {
  const limits = getStagedGenerationLimits();
  const schema = buildStagedManifestResponseFormat(showcaseContext, limits).json_schema.schema;
  assert.equal(schema.properties.visualSpecification.properties.pages.maxItems, 1);
  assert.equal(schema.properties.pageOwnership.items.properties.pages.maxItems, 1);
  const payload = require("../src/services/projectGenerationService").makeStagedManifestPayload(
    buildProviderPayload(showcaseContext, "gpt-4.1-mini"),
    "gpt-4.1-mini",
    limits,
    showcaseContext,
  );
  const system = payload.messages.find((message) => message.role === "system").content;
  assert.match(system, /ONE-PAGE SHOWCASE CONTRACT/);
  assert.match(system, /stable anchor-safe IDs/i);
});

test("showcase normalization rejects a provider multi-page plan instead of discarding extra pages", () => {
  const multiPage = {
    ...visualSpecification,
    pages: [
      visualSpecification.pages[0],
      { page: "About", sections: [{ id: "about", purpose: "About", layout: "stack", content: "About", treatment: "plain" }] },
    ],
    hero: { ...visualSpecification.hero, page: "Home" },
  };
  assert.equal(normalizeVisualSpecification(multiPage, showcaseContext), null);
  const checked = validateGenerationManifest(manifest({ visualSpecification: multiPage }), showcaseContext, getStagedGenerationLimits(), { requireDesignPlan: true });
  assert.equal(checked.valid, false);
  assert.ok(checked.issues.includes("INVALID_DESIGN_PLAN"));
});

test("valid showcase manifests retain section ownership and supporting files", () => {
  const checked = validateGenerationManifest(manifest(), showcaseContext, getStagedGenerationLimits(), { requireDesignPlan: true });
  assert.equal(checked.valid, true);
  const handoff = buildStageBDesignHandoff(manifest(), showcaseContext);
  assert.deepEqual(handoff.pages.map((page) => page.page), ["Home"]);
  assert.equal(handoff.consistencyRules.some((rule) => /one-page showcase/i.test(rule)), true);

  const requested = [files[3], { path: "frontend/src/sections/Work.jsx", language: "jsx", purpose: "Showcase section", dependencies: [], assetIds: [] }];
  const payload = makeStagedFilePayload(
    buildProviderPayload(showcaseContext, "gpt-4.1-mini"),
    manifest(),
    requested,
    [],
    new Map(),
    getStagedGenerationLimits(),
    false,
    [],
    [],
    showcaseContext,
  );
  const serialized = JSON.stringify(payload.messages);
  assert.match(serialized, /one public route\/page only/i);
  assert.match(serialized, /literal in-page navigation target .*for every listed section ID/i);
  assert.match(serialized, /supporting components, CSS, backend files, and assigned assets remain allowed/i);
});

test("showcase ownership keeps shared Header and Footer components out of page scope", () => {
  const header = {
    path: "frontend/src/components/Header.jsx",
    language: "jsx",
    purpose: "Page header and navigation",
    dependencies: [],
    assetIds: [],
  };
  const footer = {
    path: "frontend/src/components/Footer.jsx",
    language: "jsx",
    purpose: "Page footer",
    dependencies: [],
    assetIds: [],
  };
  const value = manifest({
    files: [...files, header, footer],
    pageOwnership: [
      { path: "frontend/src/App.jsx", role: "page", pages: ["Home"] },
      { path: header.path, role: "shared", pages: ["Home"] },
      { path: footer.path, role: "shared", pages: ["Home"] },
    ],
  });

  assert.equal(classifyStagedManifestFile(header), "component");
  assert.equal(classifyStagedManifestFile(footer), "component");
  assert.equal(validateGenerationManifest(value, showcaseContext, getStagedGenerationLimits(), { requireDesignPlan: true }).valid, true);
});

test("showcase asset assignments retain their page and section in the Stage B handoff", () => {
  const asset = {
    assetId: "showcase-hero",
    filename: "showcase-hero.jpg",
    purpose: "content-image",
    placement: "hero",
    trustedReference: "https://res.cloudinary.com/demo/showcase-hero.jpg",
    content: "image-input",
  };
  const context = { ...showcaseContext, assetManifest: [asset] };
  const specification = {
    ...visualSpecification,
    media: [{
      assetId: asset.assetId,
      page: "Home",
      sectionId: "hero",
      needed: true,
      purpose: "Introduce the showcase",
      subject: "Selected portfolio work",
      placement: "Hero media",
      aspectRatio: "4:3",
      assetPurpose: "content-image",
      worksWithoutPhotography: false,
    }],
  };
  const checked = validateGenerationManifest(manifest({
    visualSpecification: specification,
    files: files.map((file) => file.path === "frontend/src/App.jsx"
      ? { ...file, assetIds: [asset.assetId] }
      : file),
  }), context, getStagedGenerationLimits(), { requireDesignPlan: true });
  assert.ok(checked.valid, JSON.stringify(checked));

  const handoff = buildStageBDesignHandoff(manifest({ visualSpecification: specification }), {
    ...context,
    requestedFiles: [{
      ...files.find((file) => file.path === "frontend/src/App.jsx"),
      assetIds: [asset.assetId],
    }],
  });
  assert.deepEqual(handoff.media.map(({ assetId, page, sectionId }) => ({ assetId, page, sectionId })), [
    { assetId: asset.assetId, page: "Home", sectionId: "hero" },
  ]);
});

test("showcase source validation requires rendered section IDs, anchors, and no extra routes", () => {
  const validFiles = [{ path: "frontend/src/App.jsx", language: "jsx", content: '<nav><a href="#hero">Hero</a><a href="#work">Work</a></nav><main><section id="hero" /><section id="work" /></main>' }];
  assert.deepEqual(validateShowcaseSourceContract(validFiles, visualSpecification), []);
  const invalidFiles = [{ path: "frontend/src/App.jsx", language: "jsx", content: '<Routes><Route path="/about" element={<About />} /></Routes><main><section id="hero" /></main>' }];
  const issues = validateShowcaseSourceContract(invalidFiles, visualSpecification).map((issue) => issue.code);
  assert.ok(issues.includes("SHOWCASE_SECTION_ANCHOR_INVALID"));
  assert.ok(issues.includes("SHOWCASE_NAVIGATION_INVALID"));
  assert.ok(issues.includes("SHOWCASE_EXTRA_PUBLIC_ROUTE"));
});

test("showcase navigation rejects a planned section without a literal in-page target", () => {
  const filesWithMissingNavigation = [{
    path: "frontend/src/App.jsx",
    language: "jsx",
    content: '<nav><a href="#hero">Hero</a></nav><main><section id="hero" /><section id="work" /></main>',
  }];
  const issues = validateShowcaseSourceContract(filesWithMissingNavigation, visualSpecification);
  assert.deepEqual(issues.map((issue) => issue.code), ["SHOWCASE_NAVIGATION_INVALID"]);
  assert.deepEqual(issues[0].missingSectionIds, ["work"]);
  assert.deepEqual(issues[0].affectedFiles, ["frontend/src/App.jsx"]);
  assert.match(issues[0].message, /work/);
});

test("showcase validation reports a missing footer anchor while preserving its valid navigation target", () => {
  const specificationWithFooter = {
    ...visualSpecification,
    pages: [{
      ...visualSpecification.pages[0],
      sections: [...visualSpecification.pages[0].sections, {
        id: "footer",
        purpose: "Footer navigation",
        layout: "full width",
        content: "Contact details",
        treatment: "quiet contrast",
      }],
    }],
  };
  const files = [{
    path: "frontend/src/App.jsx",
    language: "jsx",
    content: '<nav><a href="#hero">Hero</a><a href="#work">Work</a><a href="#footer">Footer</a></nav><main><section id="hero" /><section id="work" /></main>',
  }];
  const issues = validateShowcaseSourceContract(files, specificationWithFooter);
  assert.deepEqual(issues.map((issue) => issue.code), ["SHOWCASE_SECTION_ANCHOR_INVALID"]);
  assert.deepEqual(issues[0].missingSectionIds, ["footer"]);
});

test("showcase navigation accepts static template-literal targets outside the header", () => {
  const filesWithSectionNavigation = [
    {
      path: "frontend/src/components/Header.jsx",
      language: "jsx",
      content: "export default function Header() { return <header><a href=\"#hero\">Home</a></header>; }",
    },
    {
      path: "frontend/src/components/Sections.jsx",
      language: "jsx",
      content: "export default function Sections() { return <main><section id=\"hero\" /><a href={`#work`}>See work</a><section id=\"work\" /></main>; }",
    },
  ];
  assert.deepEqual(validateShowcaseSourceContract(filesWithSectionNavigation, visualSpecification), []);
});

test("showcase navigation diagnostics identify missing IDs and all scanned source files", () => {
  const files = [
    { path: "frontend/src/components/Header.jsx", language: "jsx", content: "export default function Header() { return <><nav><a href=\"#hero\">Hero</a></nav><section id=\"hero\" /></>; }" },
    { path: "frontend/src/sections/Work.jsx", language: "jsx", content: "export default function Work() { return <section id=\"work\" />; }" },
  ];
  const issue = validateShowcaseSourceContract(files, visualSpecification)[0];
  assert.equal(issue.code, "SHOWCASE_NAVIGATION_INVALID");
  assert.deepEqual(issue.missingSectionIds, ["work"]);
  assert.deepEqual(issue.affectedFiles, ["frontend/src/components/Header.jsx", "frontend/src/sections/Work.jsx"]);
});

test("showcase navigation diagnostics survive bounded generation-error sanitization", () => {
  const error = new ProjectGenerationError(
    "Missing literal in-page target for work.",
    "SHOWCASE_NAVIGATION_INVALID",
    {
      affectedFiles: ["frontend/src/components/Header.jsx", "frontend/src/sections/Work.jsx"],
      validationDiagnostics: [{
        code: "SHOWCASE_NAVIGATION_INVALID",
        message: "Missing literal in-page target for work.",
        affectedFiles: ["frontend/src/components/Header.jsx", "frontend/src/sections/Work.jsx"],
        missingSectionIds: ["work", "https://should-not-be-logged.example"],
      }],
    },
  );
  assert.deepEqual(error.affectedFiles, ["frontend/src/components/Header.jsx", "frontend/src/sections/Work.jsx"]);
  assert.deepEqual(error.validationDiagnostics[0].missingSectionIds, ["work"]);
});
