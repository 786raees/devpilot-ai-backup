const assert = require("assert");
const test = require("node:test");

const {
  GITIGNORE_CONTENT,
  SHARED_FILE_PATHS,
  createSharedFiles,
} = require("../src/generation/templates/sharedFileTemplates");

function manifest(overrides = {}) {
  return {
    project: {
      name: "Evidence Portal",
      summary: "A bounded generated project.",
      stack: ["React", "Vite", "Node.js", "Express", "MongoDB"],
      ...overrides.project,
    },
    files: overrides.files || [
      { path: "frontend/package.json", purpose: "Frontend package configuration" },
      { path: "frontend/src/App.jsx", purpose: "Application shell" },
      { path: "backend/package.json", purpose: "Backend package configuration" },
      { path: "backend/src/server.js", purpose: "Backend server entrypoint" },
    ],
    ...(overrides.visualSpecification ? { visualSpecification: overrides.visualSpecification } : {}),
  };
}

function environment(entries = [
  { name: "JWT_SECRET", required: true },
  { name: "MONGO_URI", required: true },
  { name: "CLIENT_URL", required: false },
]) {
  return { status: "available", entries };
}

function packageFile(path, scripts) {
  return {
    path,
    language: "json",
    content: JSON.stringify({
      name: path.startsWith("frontend/") ? "generated-frontend" : "generated-backend",
      version: "1.0.0",
      scripts,
      dependencies: {},
    }),
  };
}

test("creates exactly the three canonical shared files with the required languages", () => {
  const result = createSharedFiles({ manifest: manifest(), environmentMetadata: environment() });
  assert.equal(result.status, "success");
  assert.equal(result.valid, true);
  assert.deepEqual(result.files.map((file) => file.path), SHARED_FILE_PATHS);
  assert.deepEqual(result.files.map((file) => file.language), ["markdown", "text", "text"]);
});

test("output and ordering are deterministic without mutating inputs", () => {
  const input = { manifest: manifest(), environmentMetadata: environment(), packageFiles: [
    packageFile("backend/package.json", { start: "node src/server.js" }),
    packageFile("frontend/package.json", { build: "vite build", dev: "vite" }),
  ] };
  const before = JSON.parse(JSON.stringify(input));
  const first = createSharedFiles(input);
  const second = createSharedFiles(input);
  assert.deepEqual(first, second);
  assert.deepEqual(input, before);
});

test("README uses supplied manifest data and only supplied package scripts", () => {
  const result = createSharedFiles({
    manifest: manifest({
      visualSpecification: { pages: [{ page: "Home" }, { page: "Contact" }] },
    }),
    environmentMetadata: environment([]),
    packageFiles: [
      packageFile("frontend/package.json", { dev: "vite", build: "vite build" }),
      packageFile("backend/package.json", { start: "node src/server.js" }),
    ],
  });
  const readme = result.files[0].content;
  assert.match(readme, /# Evidence Portal/);
  assert.match(readme, /A bounded generated project\./);
  assert.match(readme, /Home/);
  assert.match(readme, /backend\/src\/server\.js/);
  assert.match(readme, /npm run dev/);
  assert.match(readme, /npm run start/);
  assert.doesNotMatch(readme, /npm run preview/);
  assert.doesNotMatch(readme, /Dashboard|Checkout/);
});

test("uses the stable gitignore policy", () => {
  const result = createSharedFiles({ manifest: manifest(), environmentMetadata: environment([]) });
  assert.equal(result.files[1].content, GITIGNORE_CONTENT);
  assert.match(result.files[1].content, /node_modules\//);
  assert.match(result.files[1].content, /!\.env\.example/);
});

test("renders sorted required and optional environment placeholders without values", () => {
  const result = createSharedFiles({ manifest: manifest(), environmentMetadata: environment() });
  const env = result.files[2].content;
  assert.match(env, /JWT_SECRET=\$\{JWT_SECRET\}/);
  assert.match(env, /MONGO_URI=\$\{MONGO_URI\}/);
  assert.match(env, /CLIENT_URL=\$\{CLIENT_URL\}/);
  assert.ok(env.indexOf("JWT_SECRET") < env.indexOf("MONGO_URI"));
  assert.ok(!env.includes("password") && !env.includes("credential"));
});

test("deduplicates identical environment declarations deterministically", () => {
  const result = createSharedFiles({
    manifest: manifest(),
    environmentMetadata: environment([
      { name: "MONGO_URI", required: true },
      { name: "MONGO_URI", required: true },
    ]),
  });
  assert.equal(result.status, "success");
  assert.equal(result.files[2].content.match(/MONGO_URI=/g).length, 1);
});

test("rejects conflicting, malformed, secret-like, and unexpected environment metadata", () => {
  const cases = [
    [{ name: "MONGO_URI", required: true }, { name: "MONGO_URI", required: false }],
    [{ name: "mongo_uri", required: true }],
    [{ name: "MONGO_URI", required: true, value: "real-secret" }],
  ];
  for (const entries of cases) {
    const result = createSharedFiles({ manifest: manifest(), environmentMetadata: environment(entries) });
    assert.equal(result.status, "invalid");
    assert.equal(result.valid, false);
    assert.equal(result.files.length, 0);
  }
  const extra = createSharedFiles({
    manifest: manifest(),
    environmentMetadata: { ...environment([]), secret: "do-not-copy" },
  });
  assert.equal(extra.status, "invalid");
});

test("distinguishes unavailable environment metadata from valid empty metadata", () => {
  const unavailable = createSharedFiles({ manifest: manifest() });
  assert.equal(unavailable.status, "unavailable");
  assert.equal(unavailable.valid, null);
  assert.deepEqual(unavailable.files, []);
  assert.ok(unavailable.diagnostics.some((item) => item.code === "SHARED_ENVIRONMENT_METADATA_UNAVAILABLE"));

  const empty = createSharedFiles({ manifest: manifest(), environmentMetadata: environment([]) });
  assert.equal(empty.status, "success");
  assert.match(empty.files[2].content, /No environment variables are declared/);
});

test("rejects unsafe manifest paths and unsupported package metadata paths", () => {
  const unsafeManifest = createSharedFiles({
    manifest: manifest({ files: [{ path: "../README.md", purpose: "unsafe" }] }),
    environmentMetadata: environment([]),
  });
  assert.equal(unsafeManifest.status, "invalid");

  const wrongPackage = createSharedFiles({
    manifest: manifest(),
    environmentMetadata: environment([]),
    packageFiles: [packageFile("README.md", { dev: "unsafe" })],
  });
  assert.equal(wrongPackage.status, "invalid");
});

test("rejects duplicate package metadata and malformed package content", () => {
  const duplicate = createSharedFiles({
    manifest: manifest(),
    environmentMetadata: environment([]),
    packageFiles: [
      packageFile("frontend/package.json", { dev: "vite" }),
      packageFile("frontend/package.json", { build: "vite build" }),
    ],
  });
  assert.equal(duplicate.status, "invalid");

  const malformed = createSharedFiles({
    manifest: manifest(),
    environmentMetadata: environment([]),
    packageFiles: [{ path: "frontend/package.json", language: "json", content: "{}" }],
  });
  assert.equal(malformed.status, "invalid");
});

test("rejects oversized manifest metadata before producing shared files", () => {
  const files = Array.from({ length: 81 }, (_, index) => ({
    path: `frontend/src/Component${index}.jsx`,
    purpose: "component",
  }));
  const result = createSharedFiles({ manifest: manifest({ files }), environmentMetadata: environment([]) });
  assert.equal(result.status, "invalid");
  assert.equal(result.files.length, 0);
});
