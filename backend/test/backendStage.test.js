const assert = require("node:assert/strict");
const test = require("node:test");

const {
  BACKEND_ENTRYPOINT_GROUPS,
  BACKEND_PACKAGE_PATH,
  MAX_BACKEND_FILES,
  MAX_BACKEND_TOTAL_BYTES,
  MAX_DIAGNOSTICS,
  buildBackendStageSelection,
} = require("../src/generation/stages/backendStage");

function file(path, dependencies = [], overrides = {}) {
  return {
    path,
    language: path.endsWith(".json") ? "json" : "javascript",
    purpose: `Backend file ${path}`,
    dependencies,
    assetIds: [],
    ...overrides,
  };
}

function manifest(files = []) {
  return {
    schemaVersion: 1,
    files,
  };
}

function validFiles() {
  return [
    file(BACKEND_PACKAGE_PATH),
    file("backend/src/server.js", ["backend/src/app.js"]),
    file("backend/src/app.js", ["backend/src/routes/index.js", "backend/src/config/database.js"]),
    file("backend/src/routes/index.js", ["backend/src/controllers/contactController.js"]),
    file("backend/src/controllers/contactController.js", ["backend/src/services/contactService.js"]),
    file("backend/src/services/contactService.js", ["backend/src/models/Contact.js"]),
    file("backend/src/models/Contact.js"),
    file("backend/src/config/database.js", ["backend/src/utils/env.js"]),
    file("backend/src/utils/env.js"),
    file("backend/src/middleware/auth.js"),
    file("frontend/src/App.jsx"),
    file("README.md", [], { language: "markdown" }),
    file(".env.example", [], { language: "text" }),
  ];
}

function select(files = validFiles(), options = {}) {
  return buildBackendStageSelection({ manifest: manifest(files), ...options });
}

test("selects all backend-owned files in deterministic dependency order", () => {
  const result = select();

  assert.equal(result.valid, true);
  assert.equal(result.status, "ready");
  assert.deepEqual(result.requiredEntrypoints, {
    package: "backend/package.json",
    server: ["backend/src/server.js"],
    app: ["backend/src/app.js"],
  });
  assert.deepEqual(result.selectedPaths, [
    "backend/package.json",
    "backend/src/models/Contact.js",
    "backend/src/services/contactService.js",
    "backend/src/controllers/contactController.js",
    "backend/src/routes/index.js",
    "backend/src/utils/env.js",
    "backend/src/config/database.js",
    "backend/src/app.js",
    "backend/src/server.js",
    "backend/src/middleware/auth.js",
  ]);
  assert.ok(result.selectedPaths.includes("backend/src/middleware/auth.js"), "unreachable backend files remain selected");
  assert.equal(result.counts.unreachableBackendFiles, 1);
  assert.ok(result.diagnostics.some((item) => item.code === "BACKEND_FILE_UNREACHABLE_INCLUDED"));
  assert.ok(result.selectedPaths.every((path) => path.startsWith("backend/")));
  assert.equal(result.selectedPaths.includes("frontend/src/App.jsx"), false);
  assert.equal(result.selectedPaths.includes("README.md"), false);
  assert.equal(result.selectedPaths.includes(".env.example"), false);
});

test("includes transitive backend dependencies and preserves repeated-call determinism", () => {
  const files = validFiles();
  const first = select(files);
  const second = select(files);
  assert.deepEqual(second, first);
  assert.ok(first.selectedPaths.indexOf("backend/src/models/Contact.js") < first.selectedPaths.indexOf("backend/src/services/contactService.js"));
  assert.ok(first.selectedPaths.indexOf("backend/src/services/contactService.js") < first.selectedPaths.indexOf("backend/src/controllers/contactController.js"));
});

test("rejects missing dependencies", () => {
  const files = validFiles();
  files.find((item) => item.path === "backend/src/app.js").dependencies.push("backend/src/routes/missing.js");
  const result = select(files);
  assert.equal(result.valid, false);
  assert.equal(result.status, "blocked");
  assert.deepEqual(result.files, []);
  assert.ok(result.diagnostics.some((item) => item.code === "BACKEND_DEPENDENCY_MISSING"));
});

test("rejects case-ambiguous paths and dependencies", () => {
  const files = validFiles();
  files.push(file("backend/src/Routes/index.js"));
  files.find((item) => item.path === "backend/src/app.js").dependencies = ["backend/src/routes/index.js"];
  const result = select(files);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((item) => item.code === "BACKEND_MANIFEST_PATH_AMBIGUOUS"));
  assert.deepEqual(result.files, []);
});

test("rejects backend dependencies on frontend and neutral files", () => {
  const frontendDependency = validFiles();
  frontendDependency.find((item) => item.path === "backend/src/app.js").dependencies = ["frontend/src/App.jsx"];
  const frontendResult = select(frontendDependency);
  assert.equal(frontendResult.valid, false);
  assert.ok(frontendResult.diagnostics.some((item) => item.code === "BACKEND_FRONTEND_DEPENDENCY_UNRESOLVED"));

  const neutralDependency = validFiles();
  neutralDependency.find((item) => item.path === "backend/src/app.js").dependencies = ["README.md"];
  const neutralResult = select(neutralDependency);
  assert.equal(neutralResult.valid, false);
  assert.ok(neutralResult.diagnostics.some((item) => item.code === "BACKEND_SHARED_DEPENDENCY_UNRESOLVED"));
});

test("rejects dependency cycles", () => {
  const files = validFiles();
  files.find((item) => item.path === "backend/src/app.js").dependencies = ["backend/src/routes/index.js"];
  files.find((item) => item.path === "backend/src/routes/index.js").dependencies = ["backend/src/app.js"];
  const result = select(files);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((item) => item.code === "BACKEND_DEPENDENCY_CYCLE"));
  assert.deepEqual(result.files, []);
});

test("retains a later blocking cycle after advisory diagnostics reach the cap", () => {
  const files = validFiles();
  files.find((item) => item.path === "backend/src/app.js").dependencies = ["backend/src/routes/index.js"];
  files.find((item) => item.path === "backend/src/routes/index.js").dependencies = ["backend/src/app.js"];
  for (let index = 0; index < MAX_DIAGNOSTICS; index += 1) {
    files.push(file(`backend/src/orphans/Orphan${index}.js`));
  }

  const result = select(files);

  assert.equal(result.valid, false);
  assert.equal(result.status, "blocked");
  assert.ok(result.blockingDiagnostics.some((item) => item.code === "BACKEND_DEPENDENCY_CYCLE"));
  assert.ok(result.diagnostics.some((item) => item.code === "BACKEND_DEPENDENCY_CYCLE"));
  assert.ok(result.diagnostics.length <= MAX_DIAGNOSTICS);
});

test("requires the canonical backend package and one entrypoint from each group", () => {
  const missing = validFiles().filter((item) => ![
    BACKEND_PACKAGE_PATH,
    "backend/src/server.js",
    "backend/src/app.js",
  ].includes(item.path));
  const result = select(missing);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((item) => item.code === "BACKEND_PACKAGE_MISSING"));
  assert.ok(result.diagnostics.some((item) => item.code === "BACKEND_SERVER_ENTRYPOINT_MISSING"));
  assert.ok(result.diagnostics.some((item) => item.code === "BACKEND_APP_ENTRYPOINT_MISSING"));
  assert.deepEqual(BACKEND_ENTRYPOINT_GROUPS.server, ["backend/src/server.js", "backend/src/server.ts"]);
});

test("retains a missing-entrypoint error even when unreachable advisories fill the diagnostic cap", () => {
  const files = validFiles().filter((item) => item.path !== "backend/src/server.js");
  for (let index = 0; index < MAX_DIAGNOSTICS; index += 1) {
    files.push(file(`backend/src/orphans/MissingServer${index}.js`));
  }

  const result = select(files);

  assert.equal(result.valid, false);
  assert.equal(result.status, "blocked");
  assert.ok(result.blockingDiagnostics.some((item) => item.code === "BACKEND_SERVER_ENTRYPOINT_MISSING"));
  assert.ok(result.diagnostics.some((item) => item.code === "BACKEND_SERVER_ENTRYPOINT_MISSING"));
  assert.ok(result.diagnostics.length <= MAX_DIAGNOSTICS);
});

test("rejects duplicate entrypoint variants", () => {
  const files = validFiles();
  files.push(file("backend/src/server.ts", [], { language: "typescript" }));
  files.push(file("backend/src/app.ts", [], { language: "typescript" }));
  const result = select(files);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((item) => item.code === "BACKEND_SERVER_ENTRYPOINT_AMBIGUOUS"));
  assert.ok(result.diagnostics.some((item) => item.code === "BACKEND_APP_ENTRYPOINT_AMBIGUOUS"));
});

test("rejects unsafe paths and malformed file entries", () => {
  const unsafe = validFiles();
  unsafe.push(file("backend/src/../secrets.js"));
  const result = select(unsafe);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((item) => item.code === "BACKEND_MANIFEST_PATH_INVALID"));

  const malformed = validFiles();
  malformed.push({ path: "backend/src/broken.js", language: "javascript", purpose: "broken" });
  const malformedResult = select(malformed);
  assert.equal(malformedResult.valid, false);
  assert.ok(malformedResult.diagnostics.some((item) => item.code === "BACKEND_MANIFEST_FILE_INVALID"));
});

test("enforces backend file and declared-content byte limits", () => {
  const tooMany = validFiles();
  for (let index = 0; index < MAX_BACKEND_FILES; index += 1) {
    tooMany.push(file(`backend/src/generated/Extra${index}.js`));
  }
  const countResult = select(tooMany);
  assert.equal(countResult.valid, false);
  assert.ok(countResult.diagnostics.some((item) => item.code === "BACKEND_FILE_LIMIT_EXCEEDED"));

  const bytes = validFiles().map((item) => ({ ...item, content: "x".repeat(1024) }));
  const byteResult = select(bytes, { maxTotalBytes: 100 });
  assert.equal(byteResult.valid, false);
  assert.ok(byteResult.diagnostics.some((item) => item.code === "BACKEND_TOTAL_SIZE_EXCEEDED"));
  assert.equal(MAX_BACKEND_TOTAL_BYTES, 3 * 1024 * 1024);
});

test("clamps or defaults caller-supplied limits without exceeding canonical limits", () => {
  const valid = select();
  assert.equal(valid.counts.maxFiles, MAX_BACKEND_FILES);
  assert.equal(valid.counts.maxTotalBytes, MAX_BACKEND_TOTAL_BYTES);

  const excessive = select(validFiles(), {
    maxFiles: MAX_BACKEND_FILES + 100,
    maxTotalBytes: MAX_BACKEND_TOTAL_BYTES + 100,
  });
  assert.equal(excessive.counts.maxFiles, MAX_BACKEND_FILES);
  assert.equal(excessive.counts.maxTotalBytes, MAX_BACKEND_TOTAL_BYTES);

  const invalid = select(validFiles(), { maxFiles: -1, maxTotalBytes: -1 });
  assert.equal(invalid.counts.maxFiles, MAX_BACKEND_FILES);
  assert.equal(invalid.counts.maxTotalBytes, MAX_BACKEND_TOTAL_BYTES);
  const nonInteger = select(validFiles(), { maxFiles: 1.5, maxTotalBytes: 1.5 });
  assert.equal(nonInteger.counts.maxFiles, MAX_BACKEND_FILES);
  assert.equal(nonInteger.counts.maxTotalBytes, MAX_BACKEND_TOTAL_BYTES);

  const smallerFiles = select(validFiles(), { maxFiles: 3 });
  assert.equal(smallerFiles.counts.maxFiles, 3);
  assert.equal(smallerFiles.valid, false);
  assert.ok(smallerFiles.diagnostics.some((item) => item.code === "BACKEND_FILE_LIMIT_EXCEEDED"));

  const contentFiles = validFiles().map((item) => ({ ...item, content: "x" }));
  const smallerBytes = select(contentFiles, { maxTotalBytes: 1 });
  assert.equal(smallerBytes.counts.maxTotalBytes, 1);
  assert.equal(smallerBytes.valid, false);
  assert.ok(smallerBytes.diagnostics.some((item) => item.code === "BACKEND_TOTAL_SIZE_EXCEEDED"));
});

test("does not mutate the manifest and returns bounded diagnostics", () => {
  const value = manifest(validFiles());
  const snapshot = JSON.parse(JSON.stringify(value));
  const result = buildBackendStageSelection({ manifest: value, maxFiles: 1 });
  assert.equal(result.valid, false);
  assert.deepEqual(value, snapshot);
  assert.ok(result.diagnostics.length <= 24);
  assert.ok(result.blockingDiagnostics.length <= 24);
});

test("handles malformed roots without throwing", () => {
  for (const value of [null, [], "manifest", 42]) {
    assert.doesNotThrow(() => buildBackendStageSelection({ manifest: value }));
    const result = buildBackendStageSelection({ manifest: value });
    assert.equal(result.valid, false);
    assert.equal(result.status, "blocked");
  }
});
