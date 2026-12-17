const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const test = require("node:test");
const { extractPdfText } = require("../src/generation/context/assetContent");
const {
  buildProviderPayload,
  createProviderMessages,
  generateProject,
  modelSupportsImageInput,
  modelSupportsStructuredOutputs,
  isGpt61SolModel,
  summarizeProviderPayload,
  getMaxCompletionTokens,
  DEFAULT_MAX_COMPLETION_TOKENS,
  GPT_6_LUNA_MAX_COMPLETION_TOKENS,
  GPT_6_1_SOL_MAX_COMPLETION_TOKENS,
} = require("../src/services/projectGenerationService");

function createTextPdf(text) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(`BT /F1 12 Tf 72 720 Td (${text}) Tj ET`)} >>\nstream\nBT /F1 12 Tf 72 720 Td (${text}) Tj ET\nendstream`,
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach((offset) => { body += `${String(offset).padStart(10, "0")} 00000 n \n`; });
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(body);
}

test("extracts actual text from PDF attachments", async () => {
  const globalNames = ["DOMMatrix", "ImageData", "Path2D"];
  const previousGlobals = new Map(globalNames.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  globalNames.forEach((name) => { delete globalThis[name]; });
  try {
    const text = await extractPdfText(createTextPdf("Build a calm booking dashboard"));
    assert.match(text, /Build a calm booking dashboard/);
    globalNames.forEach((name) => assert.equal(typeof globalThis[name], "function", `${name} should be initialized by the pdf-parse worker entry`));
  } finally {
    for (const [name, descriptor] of previousGlobals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});

test("backend app startup does not load the PDF parser or native canvas", () => {
  const script = `
    const Module = require("node:module");
    const originalLoad = Module._load;
    Module._load = function(request, parent, isMain) {
      if (["pdf-parse", "pdf-parse/worker", "@napi-rs/canvas"].includes(request)) {
        throw new Error("PDF parser modules must remain lazy until a PDF is processed");
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    require("./src/app.js");
  `;
  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: path.resolve(__dirname, ".."),
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("sends selected visual references as Chat Completions image_url content parts", () => {
  const messages = createProviderMessages({
    project: { prompt: "Build a studio site" },
    attachments: [{ filename: "brief.pdf", extractedText: "Include booking and pricing" }],
    inspirations: [{ source: "userAsset", title: "Reference" }],
    visualReferences: [
      { role: "visual-inspiration", label: "Reference", mimeType: "image/png", url: "data:image/png;base64,cmVm" },
      { role: "content-asset", label: "Brand logo", mimeType: "image/png", url: "data:image/png;base64,dGVzdA==" },
    ],
  });
  const user = messages.find((message) => message.role === "user");
  assert.equal(Array.isArray(user.content), true);
  assert.match(user.content[0].text, /Include booking and pricing/);
  assert.match(user.content[0].text, /layout, hierarchy, palette, spacing, typography, and component style/i);
  assert.match(user.content[0].text, /logo: preserve the original mark/i);
  assert.match(user.content[0].text, /design-reference: inspect the supplied image/i);
  assert.match(user.content[0].text, /Convert each requested feature/i);
  assert.equal(user.content.slice(1).map((part) => part.type).join(","), "text,image_url,text,image_url");
  assert.match(user.content[1].text, /purpose=design-reference/);
  assert.match(user.content[3].text, /purpose=content-image/);
  assert.equal(user.content[2].image_url.url, "data:image/png;base64,cmVm");
  assert.equal(user.content[4].image_url.url, "data:image/png;base64,dGVzdA==");
});

test("final prompt carries per-project asset roles and instructions while image content reaches the provider", () => {
  const context = {
    project: { prompt: "Build a shop" }, requirements: {}, inspirations: [], attachments: [],
    assetManifest: [
      { assetId: "logo-id", filename: "mark.png", trustedReference: "https://res.cloudinary.com/demo/logo.png", mimeType: "image/png", size: 12, purpose: "logo", customPurpose: "Brand mark", placement: "header", placementDetails: "Top left", instructions: "Keep its proportions", content: "image-input" },
      { assetId: "pdf-id", filename: "spec.pdf", mimeType: "application/pdf", size: 10, purpose: "requirements-document", extractedText: "Add appointment booking" },
    ],
    visualReferences: [{ assetId: "logo-id", label: "mark.png", mimeType: "image/png", role: "content-asset", purpose: "logo", customPurpose: "Brand mark", placement: "header", placementDetails: "Top left", instructions: "Keep its proportions", url: "data:image/png;base64,bG9nbw==" }],
  };
  const payload = buildProviderPayload(context, "gpt-4.1-mini");
  const user = payload.messages.find((message) => message.role === "user");
  assert.match(user.content[0].text, /trustedReference/);
  assert.match(user.content[0].text, /trustedReference.*authoritative HTTPS delivery URL.*Cloudinary.*approved external provider/i);
  assert.match(user.content[0].text, /<img src=/i);
  assert.match(user.content[0].text, /Keep its proportions/);
  assert.match(user.content[0].text, /customPurpose.*Brand mark/);
  assert.match(user.content[0].text, /Add appointment booking/);
  assert.match(user.content[0].text, /design-reference.*do not render the reference screenshot/i);
  assert.match(user.content[0].text, /preview does not run Tailwind\/PostCSS utilities/i);
  assert.match(user.content.find((part) => part.type === "text" && part.text.startsWith("ASSET IMAGE")).text, /placement=header \(Top left\); instructions=Keep its proportions/);
  assert.ok(user.content.some((part) => part.type === "image_url" && part.image_url.url === "data:image/png;base64,bG9nbw=="));
});

test("provider environment contracts use validator-compatible safe placeholder examples", () => {
  const messages = createProviderMessages({
    project: { prompt: "Build a university events platform" },
    requirements: {},
    inspirations: [],
    attachments: [],
    visualReferences: [],
  });
  const system = messages.find((message) => message.role === "system").content;
  const user = messages.find((message) => message.role === "user").content[0].text;
  for (const example of [
    "MONGODB_URI=your_mongodb_connection_string_here",
    "JWT_SECRET=your_jwt_secret_here",
    "API_KEY=your_api_key_here",
  ]) {
    assert.ok(system.includes(example));
    assert.ok(user.includes(example));
  }
});

test("follow-up provider context preserves the original brief, bounded history, current files, and latest instruction", () => {
  const payload = buildProviderPayload({
    project: { prompt: "Build a cinematic video editor portfolio" },
    requirements: { pages: ["Home", "Work"], features: ["Showreel"] },
    existingGeneratedFiles: [{ path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() {}" }],
    conversation: [
      { role: "user", content: "Use black and gold", status: "completed" },
      { role: "assistant", content: "Applied the palette update.", status: "completed" },
    ],
    followUpInstruction: "Add a cinematic showreel section",
    inspirations: [],
    attachments: [],
    visualReferences: [],
  }, "gpt-4.1-mini");
  const user = payload.messages.find((message) => message.role === "user");
  const prompt = user.content[0].text;
  assert.match(prompt, /Build a cinematic video editor portfolio/);
  assert.match(prompt, /"pages":\["Home","Work"\]/);
  assert.match(prompt, /existingGeneratedFiles/);
  assert.match(prompt, /frontend\/src\/App\.jsx/);
  assert.match(prompt, /Use black and gold/);
  assert.match(prompt, /Applied the palette update\./);
  assert.match(prompt, /followUpEditing/);
  assert.match(prompt, /Add a cinematic showreel section/);
});

test("final serialized provider payload preserves image roles, UI asset URLs, and extracted PDF requirements", () => {
  const context = {
    project: { prompt: "Build a booking dashboard" },
    requirements: { features: ["Calendar booking"] },
    inspirations: [{ source: "devpilot", title: "Agency", referenceImage: { path: "/private/backend/path.png" } }],
    attachments: [{ id: "asset-pdf", filename: "brief.pdf", mimeType: "application/pdf", extraction: "text-extracted", extractedText: "Require recurring bookings and email confirmations" }, {
      id: "asset-logo", filename: "logo.png", mimeType: "image/png", role: "content-asset", assetUrl: "https://res.cloudinary.com/demo/image/upload/logo.png",
    }],
    visualReferences: [
      { inspirationId: "agency-1", category: "inspiration", role: "visual-inspiration", label: "Agency reference", mimeType: "image/png", url: "data:image/png;base64,aW5zcGlyYXRpb24=" },
      { assetId: "asset-logo", category: "requirements", role: "content-asset", label: "logo.png", mimeType: "image/png", url: "data:image/png;base64,bG9nbw==" },
    ],
  };
  const payload = buildProviderPayload(context, "gpt-4.1-mini");
  assert.equal(payload.max_completion_tokens, DEFAULT_MAX_COMPLETION_TOKENS);
  const serialized = JSON.stringify(payload);
  const user = payload.messages.find((message) => message.role === "user");
  assert.equal(user.content.filter((part) => part.type === "image_url").length, 2);
  assert.ok(serialized.includes("data:image/png;base64,aW5zcGlyYXRpb24="));
  assert.ok(serialized.includes("data:image/png;base64,bG9nbw=="));
  assert.ok(user.content[0].text.includes("Require recurring bookings and email confirmations"));
  assert.ok(user.content[0].text.includes("https://res.cloudinary.com/demo/image/upload/logo.png"));
  assert.ok(!user.content[0].text.includes("/private/backend/path.png"));
  const metadata = summarizeProviderPayload(payload, context);
  assert.deepEqual(metadata.contentPartTypes, ["text", "text", "image_url", "text", "image_url"]);
  assert.equal(metadata.imagePartCount, 2);
  assert.equal(metadata.attachmentCount, 2);
  assert.ok(!JSON.stringify(metadata).includes("recurring bookings"));
  assert.ok(!JSON.stringify(metadata).includes("base64"));
  assert.ok(!JSON.stringify(metadata).includes("asset-logo"));
  assert.ok(!JSON.stringify(metadata).includes("Agency reference"));
});

test("output-token limit is configurable and capped at the configured model maximum", () => {
  const previous = process.env.OPENAI_MAX_COMPLETION_TOKENS;
  try {
    delete process.env.OPENAI_MAX_COMPLETION_TOKENS;
    assert.equal(getMaxCompletionTokens(), 32768);
    process.env.OPENAI_MAX_COMPLETION_TOKENS = "24000";
    assert.equal(getMaxCompletionTokens(), 24000);
    process.env.OPENAI_MAX_COMPLETION_TOKENS = "999999";
    assert.equal(getMaxCompletionTokens(), 32768);
    assert.equal(buildProviderPayload({ visualReferences: [] }, "gpt-4.1-mini").max_completion_tokens, 32768);
    assert.equal(buildProviderPayload({ visualReferences: [] }, "gpt-4o-mini").max_completion_tokens, undefined);
  } finally {
    if (previous === undefined) delete process.env.OPENAI_MAX_COMPLETION_TOKENS;
    else process.env.OPENAI_MAX_COMPLETION_TOKENS = previous;
  }
});

test("GPT-6 Luna uses the compatible multimodal structured-output request policy", () => {
  const previous = process.env.OPENAI_MAX_COMPLETION_TOKENS;
  try {
    process.env.OPENAI_MAX_COMPLETION_TOKENS = "32768";
    const payload = buildProviderPayload({ visualReferences: [{
      role: "visual-inspiration",
      assetId: "luna-inspiration",
      label: "Selected inspiration",
      url: "data:image/png;base64,cmVm",
    }] }, "gpt-6-luna");
    assert.equal(modelSupportsImageInput("gpt-6-luna"), true);
    assert.equal(modelSupportsStructuredOutputs("gpt-6-luna"), true);
    assert.equal(payload.reasoning_effort, "medium");
    assert.equal(Object.prototype.hasOwnProperty.call(payload, "temperature"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(payload, "top_p"), false);
    assert.equal(payload.max_completion_tokens, 32768);
    const userMessage = payload.messages.find((message) => message.role === "user");
    assert.ok(userMessage.content.some((part) => part.type === "image_url" && part.image_url.url.startsWith("data:image/png;base64,")));

    process.env.OPENAI_MAX_COMPLETION_TOKENS = "999999";
    assert.equal(getMaxCompletionTokens("gpt-6-luna"), GPT_6_LUNA_MAX_COMPLETION_TOKENS);
    process.env.OPENAI_MAX_COMPLETION_TOKENS = "not-a-number";
    assert.equal(getMaxCompletionTokens("gpt-6-luna"), DEFAULT_MAX_COMPLETION_TOKENS);
    assert.equal(modelSupportsImageInput("gpt-3.5-turbo"), false);
    assert.equal(modelSupportsStructuredOutputs("gpt-3.5-turbo"), false);
  } finally {
    if (previous === undefined) delete process.env.OPENAI_MAX_COMPLETION_TOKENS;
    else process.env.OPENAI_MAX_COMPLETION_TOKENS = previous;
  }
});

test("GPT-6.1 Sol uses the documented multimodal reasoning policy", () => {
  const previous = process.env.OPENAI_MAX_COMPLETION_TOKENS;
  try {
    process.env.OPENAI_MAX_COMPLETION_TOKENS = "32768";
    const payload = buildProviderPayload({ visualReferences: [{
      role: "visual-inspiration",
      assetId: "sol-inspiration",
      label: "Selected inspiration",
      url: "data:image/png;base64,cmVm",
    }] }, "gpt-6.1-sol");
    assert.equal(isGpt61SolModel("gpt-6.1-sol"), true);
    assert.equal(modelSupportsImageInput("gpt-6.1-sol"), true);
    assert.equal(modelSupportsStructuredOutputs("gpt-6.1-sol"), true);
    assert.equal(payload.reasoning_effort, "medium");
    assert.equal(Object.prototype.hasOwnProperty.call(payload, "temperature"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(payload, "top_p"), false);
    assert.equal(payload.max_completion_tokens, 32768);
    const userMessage = payload.messages.find((message) => message.role === "user");
    assert.ok(userMessage.content.some((part) => part.type === "image_url" && part.image_url.url.startsWith("data:image/png;base64,")));

    process.env.OPENAI_MAX_COMPLETION_TOKENS = "999999";
    assert.equal(getMaxCompletionTokens("gpt-6.1-sol"), GPT_6_1_SOL_MAX_COMPLETION_TOKENS);
    process.env.OPENAI_MAX_COMPLETION_TOKENS = "not-a-number";
    assert.equal(getMaxCompletionTokens("gpt-6.1-sol"), DEFAULT_MAX_COMPLETION_TOKENS);
    assert.equal(modelSupportsImageInput("gpt-6.1-unknown"), false);
    assert.equal(modelSupportsStructuredOutputs("gpt-6.1-unknown"), false);
  } finally {
    if (previous === undefined) delete process.env.OPENAI_MAX_COMPLETION_TOKENS;
    else process.env.OPENAI_MAX_COMPLETION_TOKENS = previous;
  }
});

test("generateProject sends the verified multimodal payload to its configured Chat Completions endpoint", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  let requestUrl;
  let requestOptions;
  let diagnostic;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  global.fetch = async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return { ok: false, status: 400 };
  };
  console.info = (message, metadata) => {
    if (message === "Generation provider request prepared:") diagnostic = metadata;
  };
  try {
    await assert.rejects(generateProject({
      project: { prompt: "Build a booking dashboard" },
      requirements: { features: ["Calendar booking"] },
      inspirations: [],
      attachments: [{ id: "pdf-id", mimeType: "application/pdf", extraction: "text-extracted", extractedText: "Add recurring bookings" }],
      visualReferences: [{ assetId: "image-id", category: "inspiration", role: "visual-inspiration", label: "Reference", mimeType: "image/png", url: "data:image/png;base64,aW1hZ2U=" }],
    }), (error) => error.code === "PROVIDER_ERROR");
    assert.equal(requestUrl, "https://api.openai.com/v1/chat/completions");
    const sent = JSON.parse(requestOptions.body);
    const user = sent.messages.find((message) => message.role === "user");
    assert.equal(sent.model, "gpt-4.1-mini");
    assert.equal(sent.max_completion_tokens, 32768);
    assert.ok(user.content.some((part) => part.type === "image_url" && part.image_url.url === "data:image/png;base64,aW1hZ2U="));
    assert.ok(user.content[0].text.includes("Add recurring bookings"));
    assert.equal(diagnostic.imagePartCount, 1);
    assert.ok(diagnostic.contentPartTypes.includes("image_url"));
    assert.equal("imageReferences" in diagnostic, false);
    assert.equal(JSON.stringify(diagnostic).includes("base64"), false);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("generateProject sends GPT-6.1 Sol compatibility parameters through Chat Completions", async () => {
  const previous = {
    key: process.env.OPENAI_API_KEY,
    model: process.env.OPENAI_MODEL,
    limit: process.env.OPENAI_MAX_COMPLETION_TOKENS,
    fetch: global.fetch,
    info: console.info,
  };
  let requestOptions;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-6.1-sol";
  process.env.OPENAI_MAX_COMPLETION_TOKENS = "32768";
  console.info = () => {};
  global.fetch = async (_url, options) => {
    requestOptions = options;
    return { ok: false, status: 400, json: async () => ({ error: { type: "invalid_request_error" } }) };
  };
  try {
    await assert.rejects(generateProject({ project: { prompt: "Build a simple landing page" }, requirements: {} }), (error) => error.code === "PROVIDER_ERROR");
    const sent = JSON.parse(requestOptions.body);
    assert.equal(sent.model, "gpt-6.1-sol");
    assert.equal(sent.reasoning_effort, "medium");
    assert.equal(sent.max_completion_tokens, 32768);
    assert.equal(Object.prototype.hasOwnProperty.call(sent, "temperature"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(sent, "top_p"), false);
  } finally {
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous.key;
    if (previous.model === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previous.model;
    if (previous.limit === undefined) delete process.env.OPENAI_MAX_COMPLETION_TOKENS;
    else process.env.OPENAI_MAX_COMPLETION_TOKENS = previous.limit;
    global.fetch = previous.fetch;
    console.info = previous.info;
  }
});

test("provider diagnostics retain safe category and status without logging or returning raw provider messages", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const previousError = console.error;
  const logs = [];
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  console.error = (...args) => logs.push(args.join(" "));
  global.fetch = async () => ({ ok: false, status: 429, json: async () => ({ error: {
    type: "rate_limit_error", code: "rate_limit_exceeded", message: "private prompt text and sk-secret-value",
  } }) });
  try {
    await assert.rejects(generateProject({ project: { prompt: "private project prompt" } }, { generationId: "gen-test-1" }), (error) => {
      assert.equal(error.code, "PROVIDER_ERROR");
      assert.equal(error.upstreamStatus, 429);
      assert.equal(error.generationId, "gen-test-1");
      assert.equal(error.phase, "initial-generation");
      assert.equal(error.providerErrorCategory, "rate_limit");
      assert.equal(error.providerMessage, "Provider quota or rate limit reached.");
      return true;
    });
    const serializedLogs = logs.join("\n");
    assert.match(serializedLogs, /gen-test-1/);
    assert.match(serializedLogs, /rate_limit/);
    assert.match(serializedLogs, /429/);
    assert.doesNotMatch(serializedLogs, /private prompt|sk-secret-value|private project prompt/);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
    console.error = previousError;
  }
});

test("long provider Retry-After values are honored by not retrying early", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  global.fetch = async () => {
    calls += 1;
    return { ok: false, status: 429, headers: { get: (name) => name === "retry-after" ? "30" : null }, json: async () => ({ error: { type: "rate_limit_error" } }) };
  };
  try {
    await assert.rejects(generateProject({ project: { prompt: "Build a site" } }), (error) => error.code === "PROVIDER_ERROR" && error.upstreamStatus === 429);
    assert.equal(calls, 1);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("malformed provider content has a correlated phase diagnostic without content disclosure", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const previousError = console.error;
  const logs = [];
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  console.error = (...args) => logs.push(args.join(" "));
  global.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: "private generated source" } }] }) });
  try {
    await assert.rejects(generateProject({ project: { prompt: "private project prompt" } }, { generationId: "gen-malformed-1" }), (error) => {
      assert.equal(error.code, "MALFORMED_PROVIDER_RESPONSE");
      assert.equal(error.generationId, "gen-malformed-1");
      assert.equal(error.phase, "initial-generation");
      assert.equal(error.providerErrorCategory, "invalid_json");
      return true;
    });
    assert.match(logs.join("\n"), /gen-malformed-1.*invalid_json/);
    assert.doesNotMatch(logs.join("\n"), /private generated source|private project prompt/);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
    console.error = previousError;
  }
});

test("an image reference that cannot be encoded is rejected instead of omitted", () => {
  assert.throws(() => createProviderMessages({ visualReferences: [{
    role: "visual-inspiration", label: "broken image", mimeType: "image/png", url: "https://untrusted.example/image.png",
  }] }), (error) => error.code === "ASSET_PROCESSING_FAILED");
});

test("rejects generated output that silently omits a selected renderable image", () => {
  const { validateSelectedAssetUsage } = require("../src/services/projectGenerationService");
  const selected = { assetManifest: [{ filename: "Gemini_Generated_Image_50l8l850l8l850l8.jpg", purpose: "content-image", content: "image-input", trustedReference: "https://res.cloudinary.com/demo/image/upload/v123/Gemini_Generated_Image_50l8l850l8l850l8.jpg" }] };
  const reference = selected.assetManifest[0].trustedReference;
  const rejects = (generatedFiles) => assert.throws(() => validateSelectedAssetUsage(selected, generatedFiles), (error) => error.code === "ASSET_NOT_USED");
  rejects([{ path: "frontend/src/App.jsx", content: "const App = () => <div />" }]);
  rejects([{ path: "frontend/src/App.jsx", content: `// <img src="${reference}" />\nconst note = "${reference}"; export default () => <div />;` }]);
  rejects([
    { path: "frontend/src/assets.js", content: `const logoUrl = "${reference}";` },
    { path: "frontend/src/App.jsx", content: "export default () => <img src={logoUrl} />;" },
  ]);
  assert.doesNotThrow(() => validateSelectedAssetUsage(selected, [{ path: "frontend/src/App.jsx", content: `<img src="${reference}" alt="Brand" />` }]));
  assert.doesNotThrow(() => validateSelectedAssetUsage(selected, [{ path: "frontend/src/App.jsx", content: `const brandMark = new URL("${reference}"); export default () => <img src={brandMark} alt="Brand" />;` }]));
  assert.doesNotThrow(() => validateSelectedAssetUsage(selected, [{ path: "frontend/src/theme.css", content: `.hero { background-image: url("${reference}"); }` }]));
  assert.doesNotThrow(() => validateSelectedAssetUsage(selected, [
    { path: "frontend/src/assets.js", content: `export const logoUrl = "${reference}";` },
    { path: "frontend/src/App.jsx", content: 'import { logoUrl as mark } from "./assets.js"; export default () => <img src={mark} />;' },
  ]));
  assert.doesNotThrow(() => validateSelectedAssetUsage({ assetManifest: [{ ...selected.assetManifest[0], purpose: "design-reference" }] }, [{ path: "frontend/src/App.jsx", content: "const App = () => <div />" }]));
});

test("bounded trusted asset recognition resolves static data and CSS variables without accepting false positives", () => {
  const { validateSelectedAssetUsage } = require("../src/services/projectGenerationService");
  const reference = "https://res.cloudinary.com/demo/image/upload/v1/portfolio.jpg";
  const selected = {
    assetManifest: [{
      assetId: "asset-portfolio",
      filename: "portfolio.jpg",
      purpose: "portfolio-gallery",
      content: "image-input",
      trustedReference: reference,
    }],
  };
  const accepts = (generatedFiles) => assert.doesNotThrow(() => validateSelectedAssetUsage(selected, generatedFiles));
  const rejects = (generatedFiles) => assert.throws(() => validateSelectedAssetUsage(selected, generatedFiles), (error) => error.code === "ASSET_NOT_USED");

  accepts([{ path: "frontend/src/Portfolio.jsx", content: `const projects = [{ image: "${reference}" }]; export default () => projects.map((project) => <img src={project.image} alt="" />);` }]);
  accepts([{ path: "frontend/src/Portfolio.jsx", content: `export default function Portfolio(){ const projects = [{ image: "${reference}" }]; return projects.map((project) => <img src={project.image} alt="" />); }` }]);
  accepts([{ path: "frontend/src/Portfolio.jsx", content: `const projects = [{ image: "${reference}" }]; export default () => projects.map(({ image }) => <img src={image} alt="" />);` }]);
  accepts([{ path: "frontend/src/Portfolio.jsx", content: `function ProjectCard({ image }) { return <img src={image} alt="" />; } export default () => <ProjectCard image="${reference}" />;` }]);
  accepts([
    { path: "frontend/src/ProjectCard.jsx", content: "export function ProjectCard({ image }) { return <img src={image} alt=\"\" />; }" },
    { path: "frontend/src/Portfolio.jsx", content: `import { ProjectCard } from "./ProjectCard.jsx"; export default () => <ProjectCard image="${reference}" />;` },
  ]);
  accepts([{ path: "frontend/src/Portfolio.jsx", content: `export default () => <img srcSet="${reference} 1x, https://example.com/other.jpg 2x" alt="" />;` }]);
  accepts([
    { path: "frontend/src/data.js", content: `export const projects = [{ image: "${reference}" }];` },
    { path: "frontend/src/Portfolio.jsx", content: 'import { projects } from "./data.js"; export default () => projects.map((project) => <img src={project.image} alt="" />);' },
  ]);
  accepts([{ path: "frontend/src/theme.css", content: `:root { --portfolio-image: url("${reference}"); } .hero { background-image: var(--portfolio-image); }` }]);
  accepts([{ path: "frontend/src/theme.css", content: `.hero { --portfolio-image: url("${reference}"); background: var(--portfolio-image); }` }]);
  accepts([{ path: "frontend/index.html", content: `<img src="${reference}" alt="Portfolio" />` }]);
  accepts([{ path: "frontend/src/mark.svg", content: `<svg><image href="${reference}" /></svg>` }]);

  rejects([{ path: "frontend/src/Portfolio.jsx", content: `const App = () => <div src="${reference}" />;` }]);
  rejects([{ path: "frontend/src/Portfolio.jsx", content: `const App = () => <PortfolioCard image="${reference}" />;` }]);
  rejects([{ path: "frontend/src/Portfolio.jsx", content: `function ProjectCard({ image }) { return <article>{image}</article>; } export default () => <ProjectCard image="${reference}" />;` }]);
  rejects([{ path: "frontend/src/Portfolio.jsx", content: `function Unused(){ return <img src="${reference}" alt="" />; } export default () => <main />;` }]);
  rejects([{ path: "frontend/src/Portfolio.jsx", content: `export function Unused(){ return <img src="${reference}" alt="" />; } export default () => <main />;` }]);
  rejects([{ path: "frontend/src/Portfolio.jsx", content: `const unused = { image: "${reference}" }; export default () => <main />;` }]);
  rejects([{ path: "frontend/src/Portfolio.jsx", content: `function Hidden(){ const hidden = "${reference}"; return <main />; } export default () => <img src={hidden} alt="" />;` }]);
  rejects([{ path: "frontend/src/Portfolio.jsx", content: `const image = "${reference}"; export default function App(image){ return <img src={image} alt="" />; }` }]);
  rejects([{ path: "frontend/src/Portfolio.jsx", content: `const image = "${reference}"; export default function App(){ const image = getImage(); return <img src={image} alt="" />; }` }]);
  rejects([{ path: "frontend/src/Portfolio.jsx", content: `const image = \`${reference}-transformed\`; export default () => <img src={image} alt="" />;` }]);
  rejects([{ path: "frontend/src/Portfolio.jsx", content: `let image = "${reference}"; image = getImage(); export default () => <img src={image} alt="" />;` }]);
  rejects([{ path: "frontend/src/Portfolio.jsx", content: `const image = getImage("${reference}"); export default () => <img src={image} alt="" />;` }]);
  rejects([{ path: "frontend/src/theme.css", content: `.hero { background-image: url("${reference.toUpperCase()}"); }` }]);
  rejects([{ path: "frontend/src/theme.css", content: `:root { --portfolio-image: url("${reference}"); } .hero { color: var(--portfolio-image); }` }]);
  rejects([
    { path: "frontend/src/tokens.css", content: `:root { --portfolio-image: url("${reference}"); }` },
    { path: "frontend/src/theme.css", content: ".hero { background-image: var(--portfolio-image); }" },
  ]);
});

test("default model supports image input and text-only models are detected", () => {
  assert.equal(modelSupportsImageInput("gpt-4.1-mini"), true);
  assert.equal(modelSupportsImageInput("gpt-4o-mini"), true);
  assert.equal(modelSupportsImageInput("gpt-3.5-turbo"), false);
});

test("a model without image input is rejected before any provider request", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  let fetchCalled = false;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-3.5-turbo";
  global.fetch = async () => { fetchCalled = true; throw new Error("unexpected provider request"); };
  try {
    await assert.rejects(generateProject({ visualReferences: [{ role: "visual-inspiration", url: "data:image/png;base64,dGVzdA==" }] }), (error) => error.code === "VISION_MODEL_REQUIRED");
    assert.equal(fetchCalled, false);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
  }
});
