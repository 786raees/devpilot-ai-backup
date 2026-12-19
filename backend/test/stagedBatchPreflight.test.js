const assert = require("node:assert/strict");
const test = require("node:test");
const {
  validateStagedBatchSource,
  generateProjectStaged,
  buildProviderPayload,
  createProviderCallBudget,
  createDownstreamReservePolicy,
} = require("../src/services/projectGenerationService");
const { buildGenerationPlan } = require("../src/generation/planning/generationPlan");

test("post-batch preflight rejects malformed JSX with a precise diagnostic", () => {
  const result = validateStagedBatchSource([
    { path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() { return (<main>" },
  ]);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some((issue) => issue.code === "FRONTEND_SOURCE_PARSE_FAILED"));
  const issue = result.issues.find((item) => item.code === "FRONTEND_SOURCE_PARSE_FAILED");
  assert.equal(issue.file, "frontend/src/App.jsx");
  assert.ok(Number.isInteger(issue.line));
  assert.ok(Number.isInteger(issue.column));
});

test("post-batch preflight accepts valid JSX imports whose target is in a later batch", () => {
  const result = validateStagedBatchSource([
    {
      path: "frontend/src/App.jsx",
      language: "jsx",
      content: 'import Other from "./Other.jsx"; export default function App() { return <Other />; }',
    },
  ]);
  assert.equal(result.valid, true, JSON.stringify(result.issues));
});

test("post-batch preflight validates CSS and backend syntax without a full build", () => {
  const result = validateStagedBatchSource([
    { path: "frontend/src/styles.css", language: "css", content: "body { color: red; }" },
    { path: "backend/src/app.js", language: "javascript", content: "const express = require('express'); module.exports = express();" },
  ]);
  assert.equal(result.valid, true, JSON.stringify(result.issues));
});

test("malformed first staged batch stops before the second provider call", async () => {
  const previousFetch = global.fetch;
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  let calls = 0;
  global.fetch = async (_url, options) => {
    calls += 1;
    const body = JSON.parse(options.body);
    const requested = body.response_format.json_schema.schema.properties.files.items.properties.path.enum;
    return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
      files: requested.map((path) => ({ path, language: "jsx", content: "export default function App() { return (<main>" })),
    }) } }] }) };
  };
  const context = {
    project: { id: "project-1", prompt: "Create a one-page frontend-only portfolio with no backend." },
    requirements: { projectType: "frontend-only", pages: ["Home"], features: [], devices: ["Desktop", "Mobile"] },
    generationPlan: buildGenerationPlan({
      project: { id: "project-1", prompt: "Create a one-page frontend-only portfolio with no backend." },
      requirements: { projectType: "frontend-only", pages: ["Home"], features: [], devices: ["Desktop", "Mobile"] },
      assetManifest: [], attachments: [], showcaseMode: false,
    }),
    visualReferences: [], assetManifest: [], attachments: [],
    existingGeneratedFiles: [
      { path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() { return <main />; }" },
      { path: "frontend/src/Other.jsx", language: "jsx", content: "export default function Other() { return <span />; }" },
    ],
  };
  const manifest = {
    schemaVersion: 1,
    project: { name: "Portfolio", summary: "Fixture", stack: ["React", "Vite"], entrypoints: { frontend: "frontend/src/main.jsx" } },
    packageConfiguration: { frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" } },
    designProfiles: [], sharedContracts: "", files: [
      { path: "frontend/package.json", language: "json", purpose: "Package", dependencies: [], assetIds: [] },
      { path: "frontend/index.html", language: "html", purpose: "HTML", dependencies: [], assetIds: [] },
      { path: "frontend/src/main.jsx", language: "jsx", purpose: "Entry", dependencies: [], assetIds: [] },
      { path: "frontend/src/App.jsx", language: "jsx", purpose: "App", dependencies: [], assetIds: [] },
      { path: "frontend/src/Other.jsx", language: "jsx", purpose: "Other", dependencies: [], assetIds: [] },
      { path: "frontend/src/styles.css", language: "css", purpose: "Styles", dependencies: [], assetIds: [] },
      { path: "frontend/src/components/Header.jsx", language: "jsx", purpose: "Header", dependencies: [], assetIds: [] },
      { path: "frontend/src/components/Footer.jsx", language: "jsx", purpose: "Footer", dependencies: [], assetIds: [] },
      { path: "frontend/src/components/Card.jsx", language: "jsx", purpose: "Card", dependencies: [], assetIds: [] },
      { path: "README.md", language: "markdown", purpose: "Docs", dependencies: [], assetIds: [] },
      { path: ".gitignore", language: "text", purpose: "Ignore", dependencies: [], assetIds: [] },
      { path: ".env.example", language: "text", purpose: "Environment", dependencies: [], assetIds: [] },
    ],
  };
  try {
    await assert.rejects(generateProjectStaged({
      context,
      providerPayload: buildProviderPayload(context, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "generation-1",
      deadlineAt: Date.now() + 270_000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("generation-1", 8),
      limits: { maxFiles: 12, maxCalls: 8, batchSize: 1, maxFileBytes: 200_000, maxTotalBytes: 2_000_000 },
      downstreamReserve: createDownstreamReservePolicy(context),
      followUpScope: { manifest, requestedFiles: manifest.files.slice(3, 5), requiresStageAManifest: false },
      isFollowUp: true,
    }), (error) => {
      if (error?.code !== "STAGED_BATCH_SOURCE_INVALID") console.error("unexpected staged fixture error", error.code, error.issueCodes, error.details);
      return error?.code === "STAGED_BATCH_SOURCE_INVALID";
    });
    assert.equal(calls, 1);
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL; else process.env.OPENAI_MODEL = previousModel;
  }
});
