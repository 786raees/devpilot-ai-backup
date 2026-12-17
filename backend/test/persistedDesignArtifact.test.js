const assert = require("node:assert/strict");
const test = require("node:test");
const Project = require("../src/models/Project");
const {
  normalizePersistedDesignArtifact,
  validatePersistedDesignArtifact,
} = require("../src/generation/contracts/persistedDesignArtifact");
const { mapAuthorizedStagedResult } = require("../src/services/projectGenerationService");

const profile = {
  referenceId: "ref-1",
  purpose: "design-reference",
  placement: "ai",
  placementDetails: "Whole interface",
  customPurpose: "",
  instructions: "Keep the editorial rhythm",
  palette: ["ink", "paper", "coral"],
  contrast: "High contrast type on quiet surfaces",
  typography: "Display serif with readable sans-serif body",
  navigation: "Compact shared navigation",
  composition: "Editorial split sections",
  spacing: "Generous vertical rhythm",
  components: "Framed cards and outlined buttons",
  imageTreatment: "Contained media with intentional crops",
  mood: "Confident and warm",
  distinctiveFeatures: ["Asymmetric hero", "Thin rules"],
};

function visualSpecification() {
  return {
    version: 1,
    siteIdentity: { category: "Studio", audience: "Clients", visualDirection: "Editorial", designCharacter: "Confident" },
    designSystem: { colors: { primary: "ink", secondary: "accent", background: "paper", surface: "white" }, typography: "Display headings and readable body", spacing: "Generous rhythm", layout: "Fluid composition", componentPatterns: ["Editorial cards"], visualMotifs: ["Framed media"] },
    sharedShell: { headerOwner: "frontend/src/App.jsx", footerOwner: "frontend/src/App.jsx", navigation: "Shared navigation", layoutConventions: "Ordered page sections" },
    responsive: { navigation: "Accessible mobile menu", hero: "Stack on mobile", multiColumn: "Reduce columns", imagery: "Bounded crops", mobileComposition: "Retain hierarchy" },
    pages: [{ page: "Home", sections: [{ id: "hero", purpose: "Introduce the studio", layout: "Editorial hero", content: "Heading and copy", treatment: "Strong contrast" }] }],
    hero: { page: "Home", layout: "Editorial hero", hierarchy: "Heading and proof", cta: "Contact action", visualTreatment: "Framed visual", mediaType: "photography", worksWithoutPhotography: true },
    media: [],
    motion: { hover: "Subtle lift", focus: "Visible rings", transitions: "Short fades", entrance: "Restrained reveals", scroll: "No essential scroll", navigation: "Clear open close", interactions: "Immediate feedback", reducedMotion: "Disable substantial motion" },
  };
}

test("normalizes a bounded profile-only artifact and drops untrusted extra fields", () => {
  const artifact = normalizePersistedDesignArtifact({
    designProfiles: [{ ...profile, providerReasoning: "ignore me", executable: "require('fs')" }],
  });
  assert.equal(artifact.version, 1);
  assert.equal(artifact.source, "whole-project-design-profiles");
  assert.deepEqual(artifact.designProfiles, [profile]);
  assert.equal(validatePersistedDesignArtifact(artifact).valid, true);
});

test("rejects malformed and unsafe design artifacts without weakening the fallback", () => {
  assert.equal(normalizePersistedDesignArtifact({ designProfiles: [{ ...profile, typography: "javascript:alert(1)" }] }), null);
  assert.equal(validatePersistedDesignArtifact({ version: 99, source: "whole-project-design-profiles", designProfiles: [profile] }).valid, false);
  assert.equal(normalizePersistedDesignArtifact({ value: { version: 1, source: "whole-project-design-profiles", designProfiles: [] } }), null);
});

test("project model accepts a valid artifact and rejects an invalid version while editorDesign stays separate", () => {
  const valid = normalizePersistedDesignArtifact({ designProfiles: [profile] });
  const project = new Project({ user: "507f1f77bcf86cd799439011", designArtifact: valid, editorDesign: { pages: { Home: { accent: "user-choice" } } } });
  assert.ok(!project.validateSync());
  assert.deepEqual(project.editorDesign.pages.Home, { accent: "user-choice" });

  project.designArtifact = { ...valid, version: 2 };
  assert.ok(project.validateSync().errors.designArtifact);
});

test("authorized staged result mapping carries the accepted structured visual specification into persistence", () => {
  const result = mapAuthorizedStagedResult({
    status: "passed",
    authorized: true,
    eligibleForCompletion: true,
    authorization: { authorized: true, status: "authorized", eligibleForCompletion: true },
    orchestrationResult: {
      candidate: {
        project: { name: "Design continuity fixture" },
        files: [{ path: "frontend/src/App.jsx", content: "export default function App() {}" }],
        visualSpecification: visualSpecification(),
      },
    },
  }, "design-run", { requirements: { pages: ["Home"] } });
  assert.equal(result.designArtifact.source, "staged-visual-specification");
  assert.equal(result.designArtifact.visualSpecification.pages[0].page, "Home");
});
