const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");

const { buildGenerationPlan } = require("../src/generation/planning/generationPlan");
const {
  PREVIEW_INTERACTION_MANIFEST_VERSION,
  SUPPORTED_VIEWPORTS,
  MAX_SECTIONS,
  MAX_NAVIGATION,
  MAX_ACTIONS,
  MAX_SERIALIZED_BYTES,
  buildPreviewInteractionManifest,
  validatePreviewInteractionManifest,
} = require("../src/generation/contracts/previewInteractionManifest");
const { hashGeneratedFiles } = require("../src/generation/contracts/generatedFilesHash");
const GenerationRun = require("../src/models/GenerationRun");
const {
  getPreviewInteractionManifest,
  persistGenerationRunTerminal,
} = require("../src/services/generationRunService");

function plan() {
  return buildGenerationPlan({
    project: { prompt: "Create a portfolio website" },
    requirements: { projectType: "portfolio", pages: ["Home", "About"], features: [], devices: ["Desktop", "Mobile"] },
    assetManifest: [],
    attachments: [],
    showcaseMode: false,
  });
}

function candidate() {
  return {
    project: { name: "Portfolio" },
    files: [{
      path: "frontend/src/App.jsx",
      language: "jsx",
      content: "export default function App(){return <><section id=\"hero\"/><section id=\"featured-content\"/><section id=\"cta\"/><section id=\"intro\"/><section id=\"story\"/></>}",
    }],
  };
}

function build() {
  const value = buildPreviewInteractionManifest({
    plan: plan(),
    candidate: candidate(),
    projectId: "507f1f77bcf86cd799439011",
    generationId: "generation-manifest-1",
    userId: "507f1f77bcf86cd799439012",
  });
  assert.equal(value.valid, true, JSON.stringify(value));
  return value.value;
}

test("builds a hash-bound Desktop/Mobile manifest from validated plan and candidate", () => {
  const manifest = build();
  assert.equal(manifest.version, PREVIEW_INTERACTION_MANIFEST_VERSION);
  assert.deepEqual(manifest.viewports, SUPPORTED_VIEWPORTS);
  assert.equal(manifest.generatedFilesHash, hashGeneratedFiles(candidate().files));
  assert.ok(manifest.sections.some((item) => item.anchorId === "hero"));
  assert.deepEqual(manifest.navigation.map((item) => item.target), ["/", "/about"]);
  assert.equal(validatePreviewInteractionManifest(manifest, {
    projectId: manifest.projectId,
    generationId: manifest.generationId,
    userId: manifest.userId,
    generatedFilesHash: manifest.generatedFilesHash,
  }).valid, true);
});

test("frontend-only and MERN candidates use the same bounded contract", () => {
  const manifest = build();
  const frontendOnly = { ...manifest, sections: manifest.sections.slice(0, 2), navigation: manifest.navigation.slice(0, 1) };
  assert.equal(validatePreviewInteractionManifest(frontendOnly).valid, true);
  assert.equal(validatePreviewInteractionManifest({ ...manifest, projectId: "different-project" }, { projectId: manifest.projectId }).valid, false);
});

test("unsupported plan sections and navigation omit the optional manifest instead of inventing evidence", () => {
  const missingAnchor = buildGenerationPlan({
    project: { prompt: "Create a portfolio website" },
    requirements: { projectType: "portfolio", pages: ["Home"], features: [], devices: ["Desktop", "Mobile"] },
    assetManifest: [], attachments: [], showcaseMode: true,
  });
  const result = buildPreviewInteractionManifest({
    plan: missingAnchor,
    candidate: { files: [{ path: "frontend/src/App.jsx", language: "jsx", content: "export default function App(){return <main/>}" }] },
    projectId: "507f1f77bcf86cd799439011",
    generationId: "generation-manifest-2",
    userId: "507f1f77bcf86cd799439012",
  });
  assert.equal(result.valid, false);
  assert.ok(result.issues.includes("MANIFEST_SECTION_UNSUPPORTED"));
});

test("strict validation rejects bounds, unknown properties, unsafe destinations, selectors, and viewports", () => {
  const base = build();
  const cases = [
    { ...base, extra: true },
    { ...base, viewports: ["desktop", "Mobile"] },
    { ...base, navigation: [{ ...base.navigation[0], target: "https://example.com" }] },
    { ...base, actions: [{ id: "a", kind: "local-form", locator: { type: "css", value: ".form" }, expectedOutcome: { type: "form-state", value: "ok" } }] },
    { ...base, sections: Array.from({ length: MAX_SECTIONS + 1 }, (_, index) => ({ ...base.sections[0], id: `section-${index}` })) },
    { ...base, navigation: Array.from({ length: MAX_NAVIGATION + 1 }, (_, index) => ({ ...base.navigation[0], id: `nav-${index}` })) },
    { ...base, actions: Array.from({ length: MAX_ACTIONS + 1 }, (_, index) => ({ id: `action-${index}`, kind: "primary-cta", locator: { type: "id", value: "cta" }, expectedOutcome: { type: "visible-state", value: "ready" } })) },
    { ...base, projectId: "x".repeat(181) },
    { ...base, generatedFilesHash: "0".repeat(63) },
    { ...base, sections: [{ ...base.sections[0], id: "x".repeat(181) }] },
  ];
  for (const value of cases) assert.equal(validatePreviewInteractionManifest(value).valid, false);
  const oversized = { ...base, actions: [{ id: "action", kind: "primary-cta", locator: { type: "id", value: "cta" }, expectedOutcome: { type: "visible-state", value: "x".repeat(180) } }] };
  assert.ok(Buffer.byteLength(JSON.stringify(oversized), "utf8") < MAX_SERIALIZED_BYTES);
});

test("terminal GenerationRun persistence carries only a valid identity-bound manifest", async () => {
  const manifest = build();
  const projectId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  const collector = { snapshot: () => ({ metadata: { strategy: "simple-staged" }, status: "completed", events: [], summary: {}, finalOutcome: {} }) };
  const previous = GenerationRun.updateOne;
  let update;
  GenerationRun.updateOne = async (_filter, value) => { update = value; return { acknowledged: true }; };
  try {
    assert.equal(await persistGenerationRunTerminal({
      collector,
      generationId: manifest.generationId,
      projectId,
      userId,
      kind: "initial",
      model: "test-model",
      status: "completed",
      previewInteractionManifest: { ...manifest, projectId: String(projectId), userId: String(userId) },
    }), true);
  } finally {
    GenerationRun.updateOne = previous;
  }
  assert.ok(update.$set.previewInteractionManifest);
  assert.equal(update.$set.previewInteractionManifest.generatedFilesHash, manifest.generatedFilesHash);
  const run = new GenerationRun({
    generationId: manifest.generationId,
    projectId,
    userId,
    kind: "initial",
    model: "test-model",
    status: "completed",
    startedAt: new Date(1000),
    expiresAt: new Date(3000),
    ...update.$set,
  });
  assert.equal(run.validateSync(), undefined);
});

test("manifest retrieval requires completed status, ownership, generation, and exact file hash", async () => {
  const manifest = build();
  const model = {
    findOne(filter) {
      assert.deepEqual(filter, {
        generationId: manifest.generationId,
        projectId: manifest.projectId,
        userId: manifest.userId,
        status: "completed",
      });
      return {
        async select() {
          return { ...filter, previewInteractionManifest: manifest };
        },
      };
    },
  };
  assert.equal((await getPreviewInteractionManifest({
    generationId: manifest.generationId,
    projectId: manifest.projectId,
    userId: manifest.userId,
    generatedFilesHash: manifest.generatedFilesHash,
    generationRunModel: model,
  })).valid, true);
  assert.equal((await getPreviewInteractionManifest({
    generationId: manifest.generationId,
    projectId: manifest.projectId,
    userId: manifest.userId,
    generatedFilesHash: "0".repeat(64),
    generationRunModel: model,
  })).valid, false);
});

