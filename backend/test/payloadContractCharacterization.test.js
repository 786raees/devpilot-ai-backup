const assert = require("node:assert/strict");
const test = require("node:test");

const {
  buildProviderPayload,
  createStageBProjection,
  deriveTargetedFollowUpFileProviderPayload,
  createGenerationPlan,
  generateCandidate,
  makeQualityRepairPayload,
  makeStagedFilePayload,
  makeStagedManifestPayload,
  stagedFileRequestMetadata,
  stagedManifestRequestMetadata,
  getStagedGenerationLimits,
  planStagedFileBatches,
  createProviderCallBudget,
  createDownstreamReservePolicy,
  planFollowUpScope,
} = require("../src/services/projectGenerationService");
const { buildGenerationPlan } = require("../src/generation/planning/generationPlan");
const { frozenStageBSerialized } = require("./fixtures/stageBPreOptimizationGolden");

const MODEL = "gpt-4.1-mini";

function generationContext(overrides = {}) {
  const project = {
    name: "Cafe",
    prompt: "Create a small cafe portfolio website with a contact form.",
    ...(overrides.project || {}),
  };
  const requirements = {
    pages: ["Home"],
    features: ["Contact form"],
    devices: ["Desktop"],
    targetAudience: "Local customers",
    ...(overrides.requirements || {}),
  };
  const context = {
    project,
    requirements,
    generationPlan: buildGenerationPlan({ project, requirements }),
    persona: "designer",
    inspirations: [],
    visualReferences: [],
    attachments: [],
    assetManifest: [],
    ...overrides,
  };
  if (!context.generationPlan) {
    context.generationPlan = buildGenerationPlan({
      project: context.project,
      requirements: context.requirements,
    });
  }
  return context;
}

function textParts(payload) {
  return payload.messages.flatMap((message) => {
    if (typeof message.content === "string") return [message.content];
    return Array.isArray(message.content)
      ? message.content.filter((part) => part.type === "text").map((part) => part.text)
      : [];
  });
}

function firstUserText(payload) {
  const user = payload.messages.find((message) => message.role === "user");
  return user?.content?.find((part) => part.type === "text")?.text || "";
}

function projectContextFromPayload(payload) {
  const text = firstUserText(payload);
  const startMarker = "Project context follows:";
  const endMarker = "\n\nRESPONSIVE DEVICE CONTRACT";
  const start = text.indexOf(startMarker);
  const end = text.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, "provider payload contains a bounded project context marker");
  return JSON.parse(text.slice(start + startMarker.length, end).trim());
}

function removeWholeProjectAuthority(text) {
  return text.replace(
    /\n\nAUTHORITATIVE WHOLE-PROJECT FUNCTIONAL BLUEPRINT:[\s\S]*?\n\nBACKEND CONTRACT:/,
    "\n\nBACKEND CONTRACT:",
  );
}

function mockedProviderResponse(value, finishReason = "stop") {
  return {
    ok: true,
    json: async () => ({
      choices: [{ finish_reason: finishReason, message: { content: typeof value === "string" ? value : JSON.stringify(value) } }],
    }),
  };
}

function limitedProviderResponse() {
  return mockedProviderResponse('{"files":[', "length");
}

function requestedFilesFromBody(body) {
  const texts = textParts(body);
  const match = texts
    .map((text) => text.match(/these requested paths, in this order: (\[[\s\S]*?\])\. Do not include/))
    .find(Boolean);
  assert.ok(match, "staged request contains its requested path allowlist");
  return JSON.parse(match[1]);
}

function stagedContextFromBody(body) {
  const text = textParts(body).find((part) => part.includes("Staged project context: "));
  assert.ok(text, "staged request contains its structured context");
  return JSON.parse(text.slice(text.indexOf("Staged project context: ") + "Staged project context: ".length));
}

function withMockedEnvironment(run) {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = MODEL;
  return Promise.resolve()
    .then(run)
    .finally(() => {
      if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previousKey;
      if (previousModel === undefined) delete process.env.OPENAI_MODEL;
      else process.env.OPENAI_MODEL = previousModel;
      global.fetch = previousFetch;
    });
}

function followUpFiles() {
  return [
    { path: "frontend/package.json", language: "json", content: '{"name":"cafe","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0"}}' },
    { path: "frontend/index.html", language: "html", content: '<!doctype html><html><body><div id="root"></div></body></html>' },
    { path: "frontend/src/main.jsx", language: "jsx", content: 'import "./style.css"; import App from "./App.jsx"; import { createRoot } from "react-dom/client"; createRoot(document.getElementById("root")).render(<App />);' },
    { path: "frontend/src/App.jsx", language: "jsx", content: 'export default function App() { return <main><h1>Cafe</h1><p>Welcome.</p></main>; }' },
    { path: "frontend/src/style.css", language: "css", content: "* { box-sizing: border-box; } body { margin: 0; background: #111; color: #fff; }" },
    { path: "backend/package.json", language: "json", content: '{"name":"cafe-api","version":"1.0.0","dependencies":{"express":"^5.0.0","mongoose":"^8.0.0"}}' },
    { path: "backend/src/server.js", language: "javascript", content: 'const app = require("./app"); app.listen(3000);' },
    { path: "backend/src/app.js", language: "javascript", content: 'module.exports = require("express")();' },
    { path: "README.md", language: "markdown", content: "# Cafe\nA generated cafe website." },
    { path: ".gitignore", language: "text", content: "node_modules\n.env" },
    { path: ".env.example", language: "text", content: "MONGO_URI=mongodb://localhost:27017/example" },
  ];
}

function stageBCharacterizationFixture() {
  const files = [
    { path: "frontend/package.json", language: "json", purpose: "Frontend package", dependencies: [], assetIds: [] },
    { path: "backend/package.json", language: "json", purpose: "Backend package", dependencies: [], assetIds: [] },
    { path: "frontend/src/components/Button.jsx", language: "jsx", purpose: "Shared button", dependencies: [], assetIds: [] },
    { path: "backend/src/models/Message.js", language: "javascript", purpose: "Message model", dependencies: [], assetIds: [] },
    { path: "frontend/src/components/Hero.jsx", language: "jsx", purpose: "Hero component", dependencies: ["frontend/src/components/Button.jsx"], assetIds: [] },
    { path: "backend/src/controllers/contactController.js", language: "javascript", purpose: "Contact controller", dependencies: ["backend/src/models/Message.js"], assetIds: [] },
    { path: "frontend/src/App.jsx", language: "jsx", purpose: "Application shell", dependencies: ["frontend/src/components/Hero.jsx"], assetIds: [] },
    { path: "backend/src/routes/contact.js", language: "javascript", purpose: "Contact route", dependencies: ["backend/src/controllers/contactController.js"], assetIds: [] },
    { path: "frontend/src/main.jsx", language: "jsx", purpose: "Frontend entrypoint", dependencies: ["frontend/src/App.jsx"], assetIds: [] },
    { path: "backend/src/app.js", language: "javascript", purpose: "Express app", dependencies: ["backend/src/routes/contact.js"], assetIds: [] },
    { path: "backend/src/server.js", language: "javascript", purpose: "Backend server", dependencies: ["backend/src/app.js"], assetIds: [] },
  ];
  const context = {
    project: { name: "Synthetic MERN Portfolio", prompt: "Create a responsive portfolio with contact form." },
    requirements: { pages: ["Home"], features: ["Contact form"], devices: ["Desktop", "Mobile"] },
    persona: "designer",
    inspirations: [],
    visualReferences: [],
    attachments: [],
    assetManifest: [],
  };
  const manifest = {
    schemaVersion: 1,
    project: {
      name: "Synthetic MERN Portfolio",
      summary: "A deterministic Stage B characterization fixture.",
      stack: ["React", "Vite", "Node.js", "Express", "MongoDB"],
      entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" },
    },
    packageConfiguration: {
      frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
      backendDependencies: { express: "^5.0.0", mongoose: "^8.0.0" },
    },
    designProfiles: [],
    sharedContracts: "Shared routes, exports, and responsive CSS conventions.",
    files,
    visualSpecification: {
      version: 1,
      siteIdentity: { category: "portfolio", audience: "clients", visualDirection: "clean", designCharacter: "editorial" },
      designSystem: {
        colors: { primary: "#111", secondary: "#666", background: "#fff", surface: "#f8f8f8" },
        typography: "sans", spacing: "regular", layout: "responsive",
        componentPatterns: ["cards"], visualMotifs: ["grid"],
      },
      sharedShell: {
        headerOwner: "frontend/src/App.jsx", footerOwner: "frontend/src/App.jsx",
        navigation: "section links", layoutConventions: "shared shell",
      },
      responsive: { navigation: "mobile menu", hero: "stack", multiColumn: "collapse", imagery: "fluid", mobileComposition: "single column" },
      pages: [{ page: "Home", sections: [{ id: "hero", purpose: "intro", layout: "split", content: "portfolio", treatment: "bold" }] }],
      hero: { page: "Home", layout: "split", hierarchy: "title", cta: "contact", visualTreatment: "type", mediaType: "typography-led", worksWithoutPhotography: true },
      media: [],
      motion: { hover: "none", focus: "visible", transitions: "short", entrance: "none", scroll: "none", navigation: "menu", interactions: "none", reducedMotion: "respect" },
    },
  };
  return { context, manifest, files, basePayload: buildProviderPayload(context, MODEL) };
}

function stageBFixtureSource(file) {
  const sizeByName = { package: 260, Button: 700, Message: 600, Hero: 900, contactController: 1100, App: 1500, contact: 800, main: 500, app: 1000, server: 700 };
  const key = Object.keys(sizeByName).find((name) => file.path.includes(name));
  return {
    path: file.path,
    language: file.language,
    content: `// deterministic source for ${file.path}\n${"x".repeat(sizeByName[key] || 500)}`,
  };
}

function stageBContextFromPayload(payload) {
  return stagedContextFromBody(payload);
}

function assertFrozenStageBPayload(caseName, payload, { staged = true } = {}) {
  assert.equal(JSON.stringify(payload), frozenStageBSerialized(caseName), `frozen case ${caseName}`);
  if (staged) assert.equal(stagedFileRequestMetadata(payload, `frozen-${caseName}`).contractValid, true);
}

test("whole-project base and authority payloads differ only by intentional authority instructions", () => {
  const context = generationContext();
  const plan = createGenerationPlan(context, MODEL, "payload-characterization-whole", null, {
    includeWholeProjectPlanAuthority: true,
  });

  assert.equal(plan.routing.strategy, "whole-project");
  assert.notStrictEqual(plan.providerPayload, plan.wholeProjectProviderPayload);
  assert.equal(JSON.stringify(projectContextFromPayload(plan.providerPayload)), JSON.stringify(projectContextFromPayload(plan.wholeProjectProviderPayload)));
  assert.deepEqual(
    plan.providerPayload.messages.map((message) => message.role),
    plan.wholeProjectProviderPayload.messages.map((message) => message.role),
  );
  assert.deepEqual(
    plan.providerPayload.messages.map((message) => Array.isArray(message.content)
      ? message.content.map((part) => part.type)
      : typeof message.content),
    plan.wholeProjectProviderPayload.messages.map((message) => Array.isArray(message.content)
      ? message.content.map((part) => part.type)
      : typeof message.content),
  );

  const baseText = firstUserText(plan.providerPayload);
  const authorityText = firstUserText(plan.wholeProjectProviderPayload);
  assert.doesNotMatch(baseText, /AUTHORITATIVE WHOLE-PROJECT FUNCTIONAL BLUEPRINT/);
  assert.doesNotMatch(baseText, /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
  assert.match(authorityText, /AUTHORITATIVE WHOLE-PROJECT FUNCTIONAL BLUEPRINT/);
  assert.match(authorityText, /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
  assert.equal(removeWholeProjectAuthority(authorityText), baseText);

  assert.equal(plan.providerPayload.model, plan.wholeProjectProviderPayload.model);
  assert.equal(plan.providerPayload.max_completion_tokens, plan.wholeProjectProviderPayload.max_completion_tokens);
  assert.deepEqual(plan.providerPayload.response_format, plan.wholeProjectProviderPayload.response_format);
});

test("whole-project token-limit fallback sends the base payload into Stage A, not the authority payload", async () => {
  const context = generationContext();
  const plan = createGenerationPlan(context, MODEL, "payload-characterization-fallback", null, {
    includeWholeProjectPlanAuthority: true,
  });
  const bodies = [];
  const previousFetch = global.fetch;
  global.fetch = async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return bodies.length === 1 ? limitedProviderResponse() : mockedProviderResponse({});
  };
  try {
    await assert.rejects(
      generateCandidate(plan, context, {
        apiKey: "test-only",
        generationId: "payload-characterization-fallback",
        deadlineAt: Date.now() + 300000,
        signal: new AbortController().signal,
        state: {},
      }),
    );
  } finally {
    global.fetch = previousFetch;
  }

  assert.ok(bodies.length >= 2, "the whole request and a staged manifest request were attempted");
  assert.match(textParts(bodies[0]).join("\n"), /AUTHORITATIVE WHOLE-PROJECT FUNCTIONAL BLUEPRINT/);
  assert.match(textParts(bodies[0]).join("\n"), /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
  const stagedBodies = bodies.slice(1);
  assert.ok(stagedBodies.some((body) => textParts(body).some((text) => text.includes("Stage A manifest response only"))));
  for (const body of stagedBodies) {
    const text = textParts(body).join("\n");
    assert.doesNotMatch(text, /AUTHORITATIVE WHOLE-PROJECT FUNCTIONAL BLUEPRINT/);
    assert.doesNotMatch(text, /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
  }
});

test("quality repair derives from the base payload and retains repair-specific contract content", () => {
  const context = generationContext();
  const basePayload = buildProviderPayload(context, MODEL);
  const authorityPayload = buildProviderPayload(context, MODEL, { includeWholeProjectPlanAuthority: true });
  const candidate = {
    project: { name: "Cafe" },
    designProfiles: [],
    files: [{ path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() { return <main />; }" }],
  };
  const repair = makeQualityRepairPayload(basePayload, candidate, [{
    code: "UNSTYLED_CLASS_BASED_LAYOUT",
    category: "quality",
    path: "frontend/src/App.jsx",
  }], context);
  const repairText = textParts(repair).join("\n");

  assert.match(repairText, /Make only the smallest changes needed to resolve these exact findings/);
  assert.match(repairText, /Create a small cafe portfolio website/);
  assert.doesNotMatch(repairText, /AUTHORITATIVE WHOLE-PROJECT FUNCTIONAL BLUEPRINT/);
  assert.doesNotMatch(repairText, /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
  assert.deepEqual(repair.messages[0], basePayload.messages[0]);
  assert.notDeepEqual(repair.messages, authorityPayload.messages);
  assert.equal(repair.response_format.type, "json_schema");
});

test("targeted follow-up projection omits existing files from the base context but preserves dependency handoff", () => {
  const existingGeneratedFiles = [
    ...followUpFiles(),
    { path: "frontend/src/components/Hero.jsx", language: "jsx", content: "export default function Hero() { return <section>Hero</section>; }" },
  ];
  const context = generationContext({
    project: { name: "Cafe", prompt: "Create a three-page cafe website" },
    requirements: { pages: ["Home", "About", "Contact"], devices: ["Desktop"] },
    existingGeneratedFiles,
    followUpInstruction: "Make the background color white while preserving the existing layout and content.",
  });
  const scope = planFollowUpScope(context, getStagedGenerationLimits());
  assert.ok(scope);
  assert.equal(scope.requiresStageAManifest, false);

  const originalPayload = buildProviderPayload(context, MODEL);
  const strippedContext = Object.fromEntries(Object.entries(context).filter(([key]) => key !== "existingGeneratedFiles"));
  const fileProviderPayload = buildProviderPayload(strippedContext, MODEL);
  const originalSerialized = JSON.stringify(originalPayload);
  const derivedPayload = deriveTargetedFollowUpFileProviderPayload(originalPayload);
  assert.ok(derivedPayload);
  assert.equal(JSON.stringify(derivedPayload), JSON.stringify(fileProviderPayload));
  assert.equal(JSON.stringify(originalPayload), originalSerialized);
  assert.notStrictEqual(derivedPayload.response_format, originalPayload.response_format);
  assert.match(firstUserText(originalPayload), /existingGeneratedFiles/);
  assert.doesNotMatch(firstUserText(fileProviderPayload), /existingGeneratedFiles/);
  assert.doesNotMatch(firstUserText(fileProviderPayload), /Welcome\./);

  const manifest = {
    project: {
      name: "Cafe",
      summary: "Cafe website",
      stack: ["React", "Vite", "Node.js", "Express", "MongoDB"],
      entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" },
    },
    packageConfiguration: {
      frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
      backendDependencies: { express: "^5.0.0", mongoose: "^8.0.0" },
    },
    files: [
      { path: "frontend/src/style.css", language: "css", purpose: "Global stylesheet", dependencies: [], assetIds: [] },
      { path: "frontend/src/App.jsx", language: "jsx", purpose: "Application shell", dependencies: ["frontend/src/components/Hero.jsx"], assetIds: [] },
      { path: "frontend/src/components/Hero.jsx", language: "jsx", purpose: "Hero component", dependencies: [], assetIds: [] },
    ],
    designProfiles: [],
    sharedContracts: "Keep the shell and Hero component consistent.",
  };
  const requestedFiles = [manifest.files[1]];
  const stagePayload = makeStagedFilePayload(
    fileProviderPayload,
    manifest,
    requestedFiles,
    [],
    new Map(),
    getStagedGenerationLimits(),
    false,
    [],
    existingGeneratedFiles,
    { ...strippedContext },
  );
  const stageContext = stagedContextFromBody(stagePayload);
  assert.deepEqual(stageContext.requestedFiles, [{ path: "frontend/src/App.jsx", language: "jsx" }]);
  assert.deepEqual(stageContext.completedDependencyFiles, [
    {
      path: "frontend/src/App.jsx",
      language: "jsx",
      content: "export default function App() { return <main><h1>Cafe</h1><p>Welcome.</p></main>; }",
    },
    {
      path: "frontend/src/components/Hero.jsx",
      language: "jsx",
      content: "export default function Hero() { return <section>Hero</section>; }",
    },
  ]);
});

test("broad and visual follow-ups retain the intended original-versus-Stage-A distinction", () => {
  const broadContext = generationContext({
    existingGeneratedFiles: followUpFiles(),
    followUpInstruction: "Improve the layout and add a testimonials section.",
  });
  assert.equal(planFollowUpScope(broadContext, getStagedGenerationLimits()), null);

  const visualContext = generationContext({
    existingGeneratedFiles: followUpFiles(),
    followUpInstruction: "Make the background color white while preserving the existing layout.",
    visualReferences: [{
      role: "visual-inspiration",
      inspirationId: "synthetic-reference",
      url: "data:image/png;base64,AA==",
    }],
  });
  const visualScope = planFollowUpScope(visualContext, getStagedGenerationLimits());
  assert.ok(visualScope);
  assert.equal(visualScope.requiresStageAManifest, true);
  const originalPayload = buildProviderPayload(visualContext, MODEL);
  const originalSerialized = JSON.stringify(originalPayload);
  assert.match(firstUserText(originalPayload), /existingGeneratedFiles/);
  const stageBProjection = buildProviderPayload(
    Object.fromEntries(Object.entries(visualContext).filter(([key]) => key !== "existingGeneratedFiles")),
    MODEL,
  );
  const derivedPayload = deriveTargetedFollowUpFileProviderPayload(originalPayload);
  assert.ok(derivedPayload);
  assert.equal(JSON.stringify(derivedPayload), JSON.stringify(stageBProjection));
  assert.equal(JSON.stringify(originalPayload), originalSerialized);
  assert.notStrictEqual(derivedPayload.response_format, originalPayload.response_format);
  const originalImagePart = originalPayload.messages.flatMap((message) => message.content || [])
    .find((part) => part.type === "image_url");
  const derivedImagePart = derivedPayload.messages.flatMap((message) => message.content || [])
    .find((part) => part.type === "image_url");
  assert.ok(originalImagePart && derivedImagePart);
  assert.notStrictEqual(derivedPayload.messages, originalPayload.messages);
  assert.notStrictEqual(derivedImagePart, originalImagePart);
  assert.notStrictEqual(derivedImagePart.image_url, originalImagePart.image_url);
  assert.doesNotMatch(firstUserText(stageBProjection), /existingGeneratedFiles/);
  const stageAManifestPayload = makeStagedManifestPayload(
    originalPayload,
    MODEL,
    getStagedGenerationLimits(),
    visualContext,
  );
  assert.match(firstUserText(stageAManifestPayload), /existingGeneratedFiles/);
});

test("targeted follow-up projection deep-copies nested response-format schema data", () => {
  const payload = buildProviderPayload(generationContext({ existingGeneratedFiles: followUpFiles() }), MODEL);
  payload.response_format = {
    type: "json_schema",
    json_schema: {
      name: "targeted_follow_up",
      strict: true,
      schema: {
        type: "object",
        properties: {
          files: { type: "array", items: { type: "object" } },
        },
        required: ["files"],
        additionalProperties: false,
      },
    },
  };
  const originalSerialized = JSON.stringify(payload);
  const derivedPayload = deriveTargetedFollowUpFileProviderPayload(payload);
  assert.ok(derivedPayload);
  assert.equal(JSON.stringify(derivedPayload.response_format), JSON.stringify(payload.response_format));
  assert.notStrictEqual(derivedPayload.response_format, payload.response_format);
  assert.notStrictEqual(derivedPayload.response_format.json_schema, payload.response_format.json_schema);
  assert.notStrictEqual(derivedPayload.response_format.json_schema.schema, payload.response_format.json_schema.schema);
  derivedPayload.response_format.json_schema.schema.properties.files.items.type = "string";
  assert.equal(payload.response_format.json_schema.schema.properties.files.items.type, "object");
  assert.equal(JSON.stringify(payload), originalSerialized);
});

test("targeted follow-up projection fails closed when the serialized context marker is malformed", () => {
  const payload = buildProviderPayload(generationContext({ existingGeneratedFiles: followUpFiles() }), MODEL);
  const malformed = {
    ...payload,
    messages: payload.messages.map((message) => ({
      ...message,
      content: Array.isArray(message.content)
        ? message.content.map((part) => part.type === "text" && part.text.includes("Project context follows:")
          ? { ...part, text: part.text.replace(/Project context follows:[\s\S]*?\n\nRESPONSIVE DEVICE CONTRACT/, "Project context follows:\n{not-json\n\nRESPONSIVE DEVICE CONTRACT") }
          : { ...part })
        : message.content,
    })),
  };
  assert.equal(deriveTargetedFollowUpFileProviderPayload(malformed), null);
  assert.match(firstUserText(payload), /existingGeneratedFiles/);
});

test("derived staged payloads retain strict schema and request diagnostics", () => {
  const context = generationContext();
  const limits = getStagedGenerationLimits();
  const basePayload = buildProviderPayload(context, MODEL);
  const manifestPayload = makeStagedManifestPayload(basePayload, MODEL, limits, context);
  const manifestMetadata = stagedManifestRequestMetadata(manifestPayload, "characterization-manifest");
  assert.equal(manifestMetadata.responseFormatType, "json_schema");
  assert.equal(manifestMetadata.strict, true);
  assert.equal(manifestMetadata.schemaIdentityMatchesExpected, true);
  assert.equal(manifestMetadata.requiredVisualSpecification, true);
  assert.equal(manifestMetadata.requiredPageOwnership, true);
  assert.ok(manifestMetadata.completionTokenLimit > 0);

  const manifest = {
    project: {
      name: "Cafe",
      summary: "Cafe website",
      stack: ["React", "Vite"],
      entrypoints: { frontend: "frontend/src/main.jsx" },
    },
    packageConfiguration: { frontendDependencies: { react: "^19.0.0" } },
    files: [{ path: "frontend/src/App.jsx", language: "jsx", purpose: "Home", dependencies: [], assetIds: [] }],
    designProfiles: [],
    sharedContracts: "Keep App export stable.",
  };
  const filePayload = makeStagedFilePayload(
    basePayload,
    manifest,
    manifest.files,
    [],
    new Map(),
    limits,
    false,
    [],
    [],
    context,
  );
  const fileMetadata = stagedFileRequestMetadata(filePayload, "characterization-file");
  assert.equal(fileMetadata.contractValid, true);
  assert.equal(fileMetadata.schemaIdentityMatchesExpected, true);
  assert.equal(fileMetadata.expectedRequestedFileCount, undefined);
  assert.equal(fileMetadata.requestedPathCount, 1);
  assert.equal(fileMetadata.expectedRequestedPathCount, 1);
  assert.ok(fileMetadata.completionTokenLimit > 0);
  assert.deepEqual(fileMetadata.fileEntryProperties, ["content", "language", "path"]);
});

test("mocked targeted follow-up sends the stripped Stage B projection without unrelated source content", async () => {
  await withMockedEnvironment(async () => {
    const context = generationContext({
      project: { name: "Cafe", prompt: "Create a three-page cafe website" },
      requirements: { pages: ["Home", "About", "Contact"], devices: ["Desktop"] },
      existingGeneratedFiles: followUpFiles(),
      conversation: [{ role: "user", content: "Create a three-page cafe website", status: "completed" }],
      followUpInstruction: "Make the background color white while preserving the existing layout and content.",
    });
    const bodies = [];
    global.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      bodies.push(body);
      const requested = requestedFilesFromBody(body);
      return mockedProviderResponse({
        files: requested.map(({ path, language }) => ({
          path,
          language,
          content: path === "frontend/src/style.css"
            ? "* { box-sizing: border-box; } body { margin: 0; background: #fff; color: #111; }"
            : followUpFiles().find((file) => file.path === path)?.content,
        })),
      });
    };
    const result = await require("../src/services/projectGenerationService").generateProject(context, {
      generationId: "payload-characterization-targeted-follow-up",
      isFollowUp: true,
    });
    assert.equal(bodies.length, 1);
    const strippedContext = Object.fromEntries(Object.entries(context).filter(([key]) => key !== "existingGeneratedFiles"));
    const independentBasePayload = buildProviderPayload(strippedContext, MODEL);
    const scope = planFollowUpScope(context, getStagedGenerationLimits());
    assert.ok(scope);
    const independentlyConstructedStageBPayload = makeStagedFilePayload(
      independentBasePayload,
      scope.manifest,
      scope.requestedFiles,
      [],
      new Map(),
      getStagedGenerationLimits(),
      false,
      context.assetManifest || [],
      context.existingGeneratedFiles,
      context,
    );
    assert.equal(JSON.stringify(bodies[0]), JSON.stringify(independentlyConstructedStageBPayload));
    const allText = textParts(bodies[0]).join("\n");
    assert.doesNotMatch(allText, /Welcome\./);
    assert.match(allText, /Make the background color white/);
    assert.equal(result.generatedFiles.find((file) => file.path === "frontend/src/style.css").content.includes("#fff"), true);
  });
});

test("six-batch Stage B fixture is deterministic and preserves exact per-batch baseline payloads", () => {
  const fixture = stageBCharacterizationFixture();
  const limits = { ...getStagedGenerationLimits(), batchSize: 2, maxFileBytes: 200000, maxTotalBytes: 3000000 };
  const stageBProjection = createStageBProjection(fixture.basePayload, fixture.manifest, fixture.context, fixture.context.assetManifest);
  const batches = planStagedFileBatches(fixture.files, limits.batchSize);
  assert.equal(batches.length, 6);
  const originalSerialized = JSON.stringify(fixture.basePayload);
  const serializedSizes = [];
  const allPaths = fixture.files.map((file) => file.path);

  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index];
    const completedFiles = fixture.files
      .filter((file) => batches.slice(0, index).some((previousBatch) => previousBatch.some((previous) => previous.path === file.path)))
      .map(stageBFixtureSource);
    const payload = makeStagedFilePayload(
      fixture.basePayload,
      fixture.manifest,
      batch,
      completedFiles,
      new Map(),
      limits,
      false,
      [],
      [],
      fixture.context,
      { stageBProjection },
    );
    const frozenCaseName = index === 0 ? "first" : index === 1 ? "laterNoDeps" : `batch${index + 1}`;
    assertFrozenStageBPayload(frozenCaseName, payload);
    assert.deepEqual(payload.messages.map((message) => message.role), ["system", "user"]);
    assert.deepEqual(stageBContextFromPayload(payload).manifestFileIndex.map((file) => file.path), allPaths);
    assert.deepEqual(stageBContextFromPayload(payload).requestedFiles, batch.map(({ path, language }) => ({ path, language })));
    assert.equal(stagedFileRequestMetadata(payload, `characterization-batch-${index + 1}`).contractValid, true);
    assert.equal(stagedFileRequestMetadata(payload, `characterization-batch-${index + 1}`).requestedPathCount, batch.length);
    serializedSizes.push(Buffer.byteLength(JSON.stringify(payload), "utf8"));
  }

  assert.equal(serializedSizes.length, 6);
  assert.deepEqual(serializedSizes, [35105, 35259, 37292, 37571, 38100, 35948]);
  assert.ok(serializedSizes.every((size) => size > 30000));
  assert.equal(JSON.stringify(fixture.basePayload), originalSerialized);
});

test("Stage B dependency closure preserves one-file and larger completed-source handoffs", () => {
  const fixture = stageBCharacterizationFixture();
  const limits = { ...getStagedGenerationLimits(), batchSize: 2, maxFileBytes: 200000, maxTotalBytes: 3000000 };
  const requested = [{
    ...fixture.manifest.files.find((file) => file.path === "frontend/src/App.jsx"),
    dependencies: ["frontend/src/components/Hero.jsx", "frontend/src/components/Button.jsx"],
  }];
  const sourceByPath = new Map(fixture.files.map((file) => [file.path, stageBFixtureSource(file)]));
  const makePayload = (completedFiles) => makeStagedFilePayload(
    buildProviderPayload(JSON.parse(JSON.stringify(fixture.context)), MODEL),
    JSON.parse(JSON.stringify(fixture.manifest)),
    JSON.parse(JSON.stringify(requested)),
    JSON.parse(JSON.stringify(completedFiles)),
    new Map(),
    limits,
    false,
    [],
    [],
    JSON.parse(JSON.stringify(fixture.context)),
  );
  const none = makePayload([]);
  const one = makePayload([sourceByPath.get("frontend/src/components/Hero.jsx")]);
  const closure = makePayload([
    sourceByPath.get("frontend/src/components/Hero.jsx"),
    sourceByPath.get("frontend/src/components/Button.jsx"),
  ]);
  const noneContext = stageBContextFromPayload(none);
  const oneContext = stageBContextFromPayload(one);
  const closureContext = stageBContextFromPayload(closure);
  assert.deepEqual(noneContext.completedDependencyFiles, []);
  assert.deepEqual(oneContext.completedDependencyFiles.map((file) => file.path), ["frontend/src/components/Hero.jsx"]);
  assert.deepEqual(closureContext.completedDependencyFiles.map((file) => file.path), [
    "frontend/src/components/Hero.jsx",
    "frontend/src/components/Button.jsx",
  ]);
  assert.equal(closureContext.completedDependencyFiles[1].content, sourceByPath.get("frontend/src/components/Button.jsx").content);
  assert.ok(Buffer.byteLength(JSON.stringify(closure), "utf8") > Buffer.byteLength(JSON.stringify(one), "utf8"));
  assert.ok(Buffer.byteLength(JSON.stringify(one), "utf8") > Buffer.byteLength(JSON.stringify(none), "utf8"));
});

test("frozen pre-optimization payload reference matches route and scope projections", () => {
  const fixture = stageBCharacterizationFixture();
  const limits = { ...getStagedGenerationLimits(), batchSize: 2, maxFileBytes: 200000, maxTotalBytes: 3000000 };
  const stageBProjection = createStageBProjection(fixture.basePayload, fixture.manifest, fixture.context, fixture.context.assetManifest);
  const sourceByPath = new Map(fixture.files.map((file) => [file.path, stageBFixtureSource(file)]));
  const app = {
    ...fixture.manifest.files.find((file) => file.path === "frontend/src/App.jsx"),
    dependencies: ["frontend/src/components/Hero.jsx"],
  };
  assertFrozenStageBPayload("oneDependency", makeStagedFilePayload(
    fixture.basePayload,
    fixture.manifest,
    [app],
    [sourceByPath.get("frontend/src/components/Hero.jsx")],
    new Map(),
    limits,
    false,
    [],
    [],
    fixture.context,
    { stageBProjection },
  ));

  const largerApp = {
    ...app,
    dependencies: ["frontend/src/components/Hero.jsx", "frontend/src/components/Button.jsx"],
  };
  assertFrozenStageBPayload("largerClosure", makeStagedFilePayload(
    fixture.basePayload,
    fixture.manifest,
    [largerApp],
    [sourceByPath.get("frontend/src/components/Hero.jsx"), sourceByPath.get("frontend/src/components/Button.jsx")],
    new Map(),
    limits,
    false,
    [],
    [],
    fixture.context,
    { stageBProjection },
  ));

  const hero = fixture.manifest.files.find((file) => file.path === "frontend/src/components/Hero.jsx");
  assertFrozenStageBPayload("frontendScope", makeStagedFilePayload(
    fixture.basePayload,
    fixture.manifest,
    [hero],
    [],
    new Map(),
    limits,
    false,
    [],
    [],
    fixture.context,
    { stageBProjection },
  ));

  const server = fixture.manifest.files.find((file) => file.path === "backend/src/server.js");
  assertFrozenStageBPayload("backendScope", makeStagedFilePayload(
    fixture.basePayload,
    fixture.manifest,
    [server],
    [],
    new Map(),
    limits,
    false,
    [],
    [],
    { ...fixture.context, stageScope: "backend", backendFrontendExpectations: { status: "available", contract: { endpoints: [], features: [] } } },
  ));

  const assetId = "portfolio-image-1";
  const asset = {
    assetId,
    filename: "portfolio.png",
    purpose: "portfolio-gallery",
    customPurpose: "Featured project image",
    placement: "Projects",
    placementDetails: "First project card",
    instructions: "Use the supplied image as project media.",
    trustedReference: "https://cdn.example.test/portfolio.png",
    source: "user-upload",
    content: "image-input",
  };
  const assetContext = {
    ...fixture.context,
    assetManifest: [asset],
    visualReferences: [{ role: "content-asset", assetId, label: "portfolio.png", purpose: "portfolio-gallery", url: "data:image/png;base64,AA==" }],
  };
  const assetManifest = JSON.parse(JSON.stringify(fixture.manifest));
  assetManifest.files = assetManifest.files.map((file) => file.path === hero.path ? { ...file, assetIds: [assetId] } : file);
  const assetPayload = buildProviderPayload(assetContext, MODEL);
  const assetParts = assetPayload.messages.flatMap((message) => Array.isArray(message.content) ? message.content : []);
  const imagePart = assetParts.find((part) => part.type === "image_url");
  const imageLabel = assetParts.find((part) => part.type === "text" && part.text.includes(`referenceId=${assetId}`));
  const imageReferences = new Map([[assetId, { label: imageLabel.text, image: imagePart }]]);
  const assetHero = assetManifest.files.find((file) => file.path === hero.path);
  assertFrozenStageBPayload("assetFrontend", makeStagedFilePayload(
    assetPayload,
    assetManifest,
    [assetHero],
    [],
    imageReferences,
    limits,
    false,
    [asset],
    [],
    assetContext,
    { stageBProjection: createStageBProjection(assetPayload, assetManifest, assetContext, [asset]) },
  ));

  const targetedContext = generationContext({
    existingGeneratedFiles: followUpFiles(),
    followUpInstruction: "Make the background color white while preserving the existing layout and content.",
  });
  assertFrozenStageBPayload("targetedFollowUp", deriveTargetedFollowUpFileProviderPayload(buildProviderPayload(targetedContext, MODEL)), { staged: false });

  const visualContext = generationContext({
    existingGeneratedFiles: followUpFiles(),
    followUpInstruction: "Make the background color white while preserving the existing layout.",
    visualReferences: [{ role: "visual-inspiration", inspirationId: "synthetic-reference", url: "data:image/png;base64,AA==" }],
  });
  assertFrozenStageBPayload("visualReferenceFollowUpStageA", makeStagedManifestPayload(
    buildProviderPayload(visualContext, MODEL),
    MODEL,
    getStagedGenerationLimits(),
    visualContext,
  ), { staged: false });
});

test("legacy Stage B projection is immutable, per-generation, and isolated across derived requests", () => {
  const fixture = stageBCharacterizationFixture();
  const limits = { ...getStagedGenerationLimits(), batchSize: 2, maxFileBytes: 200000, maxTotalBytes: 3000000 };
  const originalSerialized = JSON.stringify(fixture.basePayload);
  const projection = createStageBProjection(fixture.basePayload, fixture.manifest, fixture.context, fixture.context.assetManifest);
  const dependency = stageBFixtureSource(fixture.files.find((file) => file.path === "frontend/src/components/Hero.jsx"));
  const first = makeStagedFilePayload(fixture.basePayload, fixture.manifest, [fixture.files[6]], [dependency], new Map(), limits, false, [], [], fixture.context, { stageBProjection: projection });
  const second = makeStagedFilePayload(fixture.basePayload, fixture.manifest, [fixture.files[6]], [dependency], new Map(), limits, false, [], [], fixture.context, { stageBProjection: projection });
  assert.notStrictEqual(first, second);
  assert.notStrictEqual(first.messages, second.messages);
  assert.notStrictEqual(first.messages[1].content, second.messages[1].content);
  assert.notStrictEqual(first.response_format, second.response_format);
  assert.notStrictEqual(first.response_format.json_schema, second.response_format.json_schema);
  first.messages[1].content.push({ type: "text", text: "mutated request only" });
  first.response_format.json_schema.schema.properties.files.items.properties.path.type = "mutated";
  const firstContext = stageBContextFromPayload(first);
  const secondContext = stageBContextFromPayload(second);
  firstContext.manifestFileIndex[0].path = "mutated/path";
  firstContext.completedDependencyFiles[0].content = "mutated dependency";
  firstContext.completedDependencyFiles[0].nested = { changed: true };
  assert.doesNotMatch(JSON.stringify(second), /mutated request only|mutated\/path/);
  assert.equal(secondContext.completedDependencyFiles[0].content, dependency.content);
  assert.equal(Object.prototype.hasOwnProperty.call(secondContext.completedDependencyFiles[0], "nested"), false);
  assert.equal(dependency.content.includes("mutated dependency"), false);
  assert.doesNotMatch(JSON.stringify(projection), /mutated request only|mutated\/path/);
  assert.equal(JSON.stringify(fixture.basePayload), originalSerialized);
  assert.equal(stagedFileRequestMetadata(second, "projection-isolation").contractValid, true);
});

test("independent generation invocations receive independent Stage B projections", () => {
  const firstFixture = stageBCharacterizationFixture();
  const secondFixture = stageBCharacterizationFixture();
  secondFixture.context.project.name = "Independent Portfolio";
  secondFixture.manifest.project.name = "Independent Portfolio";
  secondFixture.basePayload = buildProviderPayload(secondFixture.context, MODEL);
  const firstProjection = createStageBProjection(firstFixture.basePayload, firstFixture.manifest, firstFixture.context, []);
  const secondProjection = createStageBProjection(secondFixture.basePayload, secondFixture.manifest, secondFixture.context, []);
  assert.notStrictEqual(firstProjection, secondProjection);
  const firstPayload = makeStagedFilePayload(firstFixture.basePayload, firstFixture.manifest, [firstFixture.files[0]], [], new Map(), getStagedGenerationLimits(), false, [], [], firstFixture.context, { stageBProjection: firstProjection });
  const secondPayload = makeStagedFilePayload(secondFixture.basePayload, secondFixture.manifest, [secondFixture.files[0]], [], new Map(), getStagedGenerationLimits(), false, [], [], secondFixture.context, { stageBProjection: secondProjection });
  assert.match(JSON.stringify(firstPayload), /Synthetic MERN Portfolio/);
  assert.match(JSON.stringify(secondPayload), /Independent Portfolio/);
  assert.doesNotMatch(JSON.stringify(firstPayload), /Independent Portfolio/);
  assert.doesNotMatch(JSON.stringify(secondPayload), /Synthetic MERN Portfolio/);
});

test("frontend asset batches and integrated backend scope preserve their separate context contracts", () => {
  const fixture = stageBCharacterizationFixture();
  const assetId = "portfolio-image-1";
  const asset = {
    assetId,
    filename: "portfolio.png",
    purpose: "portfolio-gallery",
    customPurpose: "Featured project image",
    placement: "Projects",
    placementDetails: "First project card",
    instructions: "Use the supplied image as project media.",
    trustedReference: "https://cdn.example.test/portfolio.png",
    source: "user-upload",
    content: "image-input",
  };
  const assetContext = {
    ...fixture.context,
    assetManifest: [asset],
    visualReferences: [{
      role: "content-asset",
      assetId,
      label: "portfolio.png",
      purpose: "portfolio-gallery",
      url: "data:image/png;base64,AA==",
    }],
  };
  const assetManifest = JSON.parse(JSON.stringify(fixture.manifest));
  assetManifest.files = assetManifest.files.map((file) => file.path === "frontend/src/components/Hero.jsx"
    ? { ...file, assetIds: [assetId] }
    : file);
  const assetPayload = buildProviderPayload(assetContext, MODEL);
  const imagePart = assetPayload.messages.flatMap((message) => Array.isArray(message.content) ? message.content : [])
    .find((part) => part.type === "image_url");
  const imageLabel = assetPayload.messages.flatMap((message) => Array.isArray(message.content) ? message.content : [])
    .find((part) => part.type === "text" && part.text.includes(`referenceId=${assetId}`));
  const imageReferences = new Map([[assetId, { label: imageLabel.text, image: imagePart }]]);
  const assetProjection = createStageBProjection(assetPayload, assetManifest, assetContext, [asset]);
  const limits = { ...getStagedGenerationLimits(), batchSize: 2, maxFileBytes: 200000, maxTotalBytes: 3000000 };
  const hero = assetManifest.files.find((file) => file.path === "frontend/src/components/Hero.jsx");
  const frontendPayload = makeStagedFilePayload(assetPayload, assetManifest, [hero], [], imageReferences, limits, false, [asset], [], assetContext, { stageBProjection: assetProjection });
  const frontendContext = stageBContextFromPayload(frontendPayload);
  assert.deepEqual(frontendContext.requestedAssets.map(({ assetId: id, trustedReference }) => ({ assetId: id, trustedReference })), [{ assetId, trustedReference: asset.trustedReference }]);
  assert.ok(frontendPayload.messages.flatMap((message) => Array.isArray(message.content) ? message.content : []).some((part) => part.type === "image_url" && part.image_url.url === "data:image/png;base64,AA=="));
  assert.match(textParts(frontendPayload).join("\n"), /RENDERABLE ASSET IMPLEMENTATION/);

  const secondAssetPayload = makeStagedFilePayload(assetPayload, assetManifest, [hero], [], imageReferences, limits, false, [asset], [], assetContext, { stageBProjection: assetProjection });
  frontendContext.requestedAssets[0].placement = "mutated-request-only";
  assert.equal(stageBContextFromPayload(secondAssetPayload).requestedAssets[0].placement, "Projects");
  const firstImagePart = frontendPayload.messages.flatMap((message) => Array.isArray(message.content) ? message.content : [])
    .find((part) => part.type === "image_url");
  const secondImagePart = secondAssetPayload.messages.flatMap((message) => Array.isArray(message.content) ? message.content : [])
    .find((part) => part.type === "image_url");
  assert.notStrictEqual(firstImagePart, secondImagePart);
  assert.notStrictEqual(firstImagePart.image_url, secondImagePart.image_url);
  const originalImageUrl = imagePart.image_url.url;
  firstImagePart.image_url.url = "data:image/png;base64,MUTATED";
  assert.equal(secondImagePart.image_url.url, originalImageUrl);
  assert.equal(imagePart.image_url.url, originalImageUrl);

  const server = assetManifest.files.find((file) => file.path === "backend/src/server.js");
  const backendPayload = makeStagedFilePayload(
    assetPayload,
    assetManifest,
    [server],
    [],
    imageReferences,
    limits,
    false,
    [asset],
    [],
    { ...assetContext, stageScope: "backend", backendFrontendExpectations: { status: "available", contract: { endpoints: [], features: [] } } },
  );
  const backendContext = stageBContextFromPayload(backendPayload);
  assert.deepEqual(backendPayload.response_format.json_schema.schema.required, ["files", "implementationContract"]);
  assert.deepEqual(backendContext.manifestFileIndex.map((file) => file.path), assetManifest.files.filter((file) => file.path.startsWith("backend/")).map((file) => file.path));
  assert.match(textParts(backendPayload).join("\n"), /Backend functional context/);
  assert.equal(backendPayload.messages.flatMap((message) => Array.isArray(message.content) ? message.content : []).some((part) => part.type === "image_url"), false);
});

