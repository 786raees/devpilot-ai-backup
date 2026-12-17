const assert = require("node:assert/strict");
const test = require("node:test");
const {
  normalizeDesignSystemArtifact,
  validateDesignSystemArtifact,
} = require("../src/generation/contracts/designSystemArtifact");

function visualSpecification(pageNames = ["Home", "About", "Contact"]) {
  const pages = pageNames.map((page, index) => ({
    page,
    sections: [
      { id: "hero", purpose: `Introduce ${page}`, layout: "Editorial hero", content: "Heading and supporting copy", treatment: "Strong contrast" },
      ...(index === 0 ? [{ id: "content", purpose: "Present the main offer", layout: "Split content", content: "Proof and details", treatment: "Balanced rhythm" }] : []),
    ],
  }));
  return {
    version: 1,
    siteIdentity: { category: "Studio", audience: "Clients", visualDirection: "Editorial", designCharacter: "Confident" },
    designSystem: {
      colors: { primary: "ink", secondary: "accent", background: "paper", surface: "white" },
      typography: "Display headings and readable body text",
      spacing: "Generous section rhythm",
      layout: "Fluid responsive composition",
      componentPatterns: ["Editorial cards"],
      visualMotifs: ["Framed media"],
    },
    sharedShell: {
      headerOwner: "frontend/src/App.jsx",
      footerOwner: "frontend/src/App.jsx",
      navigation: "One shared responsive navigation",
      layoutConventions: "Pages render ordered sections inside the shell",
    },
    responsive: {
      navigation: "Collapse into an accessible mobile menu",
      hero: "Stack hero content below tablet width",
      multiColumn: "Reduce columns on narrow screens",
      imagery: "Preserve focal points with bounded crops",
      mobileComposition: "Retain hierarchy while reducing spacing",
    },
    pages,
    hero: {
      page: pageNames[0],
      layout: "Editorial hero",
      hierarchy: "Heading, proof, and CTA",
      cta: "Primary inquiry action",
      visualTreatment: "Framed lead visual",
      mediaType: "photography",
      worksWithoutPhotography: true,
    },
    media: [{
      page: pageNames[0],
      sectionId: "hero",
      needed: true,
      purpose: "Establish visual credibility",
      subject: "Supplied project image",
      placement: "Hero visual column",
      aspectRatio: "4:3",
      assetId: "content-asset",
      assetPurpose: "content-image",
      worksWithoutPhotography: false,
    }],
    motion: {
      hover: "Subtle lift",
      focus: "Visible focus rings",
      transitions: "Short opacity transitions",
      entrance: "Restrained reveals",
      scroll: "No essential scroll interaction",
      navigation: "Clear open and close states",
      interactions: "Immediate control feedback",
      reducedMotion: "Disable substantial motion",
    },
  };
}

test("normalizes a bounded three-page artifact without changing page, section, or media order", () => {
  const source = visualSpecification();
  const result = normalizeDesignSystemArtifact({
    visualSpecification: source,
    generationPlan: { pages: [{ name: "Unrelated" }] },
    requestedPages: ["Home", "About", "Contact"],
  });
  assert.equal(result.diagnostics.length, 0);
  assert.deepEqual(result.artifact, source);
  assert.deepEqual(result.artifact.pages.map((page) => page.page), ["Home", "About", "Contact"]);
  assert.equal(result.artifact.pages[0].sections[1].id, "content");
  assert.equal(result.artifact.media[0].page, "Home");
  assert.equal(result.artifact.media[0].sectionId, "hero");
});

test("preserves a valid one-page showcase artifact and rejects showcase scope drift", () => {
  const onePage = visualSpecification(["Home"]);
  const valid = normalizeDesignSystemArtifact({ visualSpecification: onePage, requestedPages: ["Home"], showcaseMode: true });
  assert.equal(valid.diagnostics.length, 0);
  assert.equal(valid.artifact.pages.length, 1);

  const invalid = validateDesignSystemArtifact(visualSpecification(), { requestedPages: ["Home", "About", "Contact"], showcaseMode: true });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.diagnostics.some((diagnostic) => diagnostic.code === "SHOWCASE_DESIGN_SYSTEM_SCOPE_INVALID"));
});

test("rejects missing shell, responsive intent, page coverage, duplicate sections, and ineligible media", () => {
  const missingContracts = visualSpecification();
  delete missingContracts.sharedShell;
  delete missingContracts.responsive;
  const result = validateDesignSystemArtifact(missingContracts, { requestedPages: ["Home", "About", "Contact"] });
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "MISSING_DESIGN_SYSTEM_SHELL"));
  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "MISSING_DESIGN_SYSTEM_RESPONSIVE"));

  const duplicateSection = visualSpecification();
  duplicateSection.pages[0].sections.push({ ...duplicateSection.pages[0].sections[0] });
  assert.equal(validateDesignSystemArtifact(duplicateSection).valid, false);

  const designReference = visualSpecification();
  designReference.media[0].assetPurpose = "design-reference";
  assert.equal(validateDesignSystemArtifact(designReference).valid, false);

  const missingPage = visualSpecification();
  missingPage.pages = missingPage.pages.filter((page) => page.page !== "Contact");
  assert.equal(validateDesignSystemArtifact(missingPage, { requestedPages: ["Home", "About", "Contact"] }).valid, false);
});

test("does not invent pages, sections, assets, or ownership and does not mutate input", () => {
  const source = visualSpecification(["Home"]);
  const before = JSON.parse(JSON.stringify(source));
  const result = normalizeDesignSystemArtifact({ visualSpecification: source, requestedPages: ["Home", "About"] });
  assert.equal(result.artifact, null);
  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "DESIGN_SYSTEM_PAGE_COVERAGE_INVALID"));
  assert.deepEqual(source, before);
});

