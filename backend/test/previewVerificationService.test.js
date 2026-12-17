const assert = require("node:assert/strict");
const test = require("node:test");

const {
  hashGeneratedFiles,
  runPreviewVerification,
  schedulePostGenerationVerification,
  verificationEvent,
} = require("../src/services/previewVerificationService");

const files = [{ path: "src/App.jsx", language: "jsx", content: "export default function App() {}" }];
const changedFiles = [{ ...files[0], content: "export default function Changed() {}" }];

function projectModel(currentFiles) {
  return {
    findOne: async () => ({ generatedFiles: currentFiles }),
  };
}

function passedResult() {
  return {
    outcome: "passed",
    durationMs: 12,
    viewports: [
      { name: "Desktop", outcome: "passed" },
      { name: "Mobile", outcome: "passed" },
    ],
  };
}

test("verification failure is isolated and records a bounded advisory diagnostic", async () => {
  const persisted = [];
  const result = await runPreviewVerification({
    projectId: "507f1f77bcf86cd799439011",
    userId: "user-1",
    generationId: "generation-failure-1",
    generatedFilesHash: hashGeneratedFiles(files),
    verifier: async () => { throw new Error("browser unavailable"); },
    projectModel: projectModel(files),
    persistDiagnostic: async (details) => { persisted.push(details); },
  });

  assert.equal(result.status, "inconclusive");
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].event.outcome, "unknown");
  assert.ok(persisted[0].event.issueCodes.every((code) => /^[A-Z0-9_]{1,64}$/.test(code)));
});

test("stale project output prevents verification diagnostics from being persisted", async () => {
  const persisted = [];
  const result = await runPreviewVerification({
    projectId: "507f1f77bcf86cd799439012",
    userId: "user-1",
    generationId: "generation-stale-1",
    generatedFilesHash: hashGeneratedFiles(files),
    verifier: async () => passedResult(),
    projectModel: projectModel(changedFiles),
    persistDiagnostic: async (details) => { persisted.push(details); },
  });

  assert.equal(result.status, "stale");
  assert.equal(persisted.length, 0);
});

test("newer scheduled verification prevents an older result from persisting", async () => {
  const persisted = [];
  let releaseOlder;
  const olderBlocked = new Promise((resolve) => { releaseOlder = resolve; });
  const verifier = async ({ generationId }) => {
    if (generationId === "generation-older-1") await olderBlocked;
    return passedResult();
  };
  const options = {
    projectId: "507f1f77bcf86cd799439013",
    userId: "user-1",
    generatedFilesHash: hashGeneratedFiles(files),
    verifier,
    projectModel: projectModel(files),
    persistDiagnostic: async (details) => { persisted.push(details); },
  };

  assert.equal(schedulePostGenerationVerification({ ...options, generationId: "generation-older-1" }).scheduled, true);
  assert.equal(schedulePostGenerationVerification({ ...options, generationId: "generation-newer-1" }).scheduled, true);
  await new Promise((resolve) => setImmediate(resolve));
  releaseOlder();
  await new Promise((resolve) => setImmediate(() => setImmediate(resolve)));

  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].generationId, "generation-newer-1");
});

test("verification diagnostic mapping remains bounded and excludes raw runtime details", () => {
  const event = verificationEvent({
    outcome: "advisory",
    durationMs: 999999,
    error: "Authorization: Bearer secret",
    viewports: Array.from({ length: 20 }, (_, index) => ({ name: `Viewport ${index}`, outcome: "advisory" })),
  });

  assert.equal(event.outcome, "partial");
  assert.equal(event.issueCodes.length, 3);
  assert.ok(event.issueCodes.every((code) => code.length <= 64));
  assert.doesNotMatch(JSON.stringify(event), /secret|Authorization|Bearer/);
});

test("verification diagnostics retain safe generation, hash, viewport and timestamp metadata", () => {
  const event = verificationEvent({
    verificationVersion: 1,
    outcome: "advisory",
    durationMs: 40,
    viewports: [
      { name: "Desktop", outcome: "advisory", horizontalOverflow: true, runtimeErrors: ["private runtime text"] },
      { name: "Mobile", outcome: "passed" },
    ],
  }, {
    generationId: "generation-safe-1",
    generatedFilesHash: "a".repeat(64),
  });

  assert.equal(event.verificationGenerationId, "generation-safe-1");
  assert.equal(event.generatedFilesHash, "a".repeat(64));
  assert.equal(event.verificationOutcome, "advisory");
  assert.equal(event.verificationViewports.length, 2);
  assert.deepEqual(event.verificationViewports[0].issueCodes, ["BROWSER_HORIZONTAL_OVERFLOW", "BROWSER_RUNTIME_ERRORS"]);
  assert.match(event.verifiedAt, /^20/);
  assert.doesNotMatch(JSON.stringify(event), /private runtime text/);
});
