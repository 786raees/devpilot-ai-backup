const assert = require("node:assert/strict");
const test = require("node:test");
const {
  STAGE_ARTIFACT_VERSION,
  createStageArtifact,
  validateStageArtifact,
  MAX_PAYLOAD_BYTES,
  MAX_COMPLETION_CRITERIA_BYTES,
  OUTPUT_HASH_STRATEGY_GENERATED_FILES,
  hashGeneratedFiles,
} = require("../src/generation/contracts/stageArtifact");

function fixture() {
  const input = { projectId: "project-1", requestedPaths: ["frontend/src/App.jsx"] };
  const output = [{ path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() {}" }];
  const artifact = createStageArtifact({
    stage: "stage-b-files",
    generationId: "generation-1",
    projectId: "project-1",
    input,
    output,
    schemaFingerprint: "staged-file-batch-v1",
    payload: { requestedFiles: ["frontend/src/App.jsx"], fileCount: 1 },
    diagnostics: [{ code: "SOURCE_PREFLIGHT_PASSED", reason: "credential=not-a-secret" }],
    completionCriteria: { responseEnvelopeValidated: true, sourcePreflightValidated: true },
  });
  return { artifact, input, output };
}

test("StageArtifact binds normalized identity and hashes", () => {
  const { artifact, input, output } = fixture();
  assert.equal(artifact.version, STAGE_ARTIFACT_VERSION);
  assert.match(artifact.inputHash, /^[a-f0-9]{64}$/);
  assert.match(artifact.outputHash, /^[a-f0-9]{64}$/);
  assert.match(artifact.artifactId, /^[a-f0-9]{48}$/);
  assert.equal(validateStageArtifact(artifact, {
    stage: "stage-b-files",
    generationId: "generation-1",
    projectId: "project-1",
    input,
    output,
    schemaFingerprint: "staged-file-batch-v1",
  }).valid, true);
  assert.equal(artifact.diagnostics[0].reason, "credential=[redacted]");
});

test("StageArtifact rejects stale or mismatched identity", () => {
  const { artifact, input, output } = fixture();
  const cases = [
    ["generation", { generationId: "other-generation" }, "ARTIFACT_GENERATION_ID_MISMATCH"],
    ["project", { projectId: "other-project" }, "ARTIFACT_PROJECT_ID_MISMATCH"],
    ["version", { version: STAGE_ARTIFACT_VERSION + 1 }, "ARTIFACT_VERSION_MISMATCH"],
    ["input", { input: { ...input, requestedPaths: ["frontend/src/Other.jsx"] } }, "ARTIFACT_INPUT_HASH_INVALID"],
    ["output", { output: [...output, { path: "frontend/src/Other.jsx", language: "jsx", content: "export default 1" }] }, "ARTIFACT_OUTPUT_HASH_INVALID"],
    ["input-hash", { inputHash: "0".repeat(64) }, "ARTIFACT_INPUT_HASH_MISMATCH"],
    ["output-hash", { outputHash: "0".repeat(64) }, "ARTIFACT_OUTPUT_HASH_MISMATCH"],
    ["schema", { schemaFingerprint: "other-schema-v1" }, "ARTIFACT_SCHEMA_FINGERPRINT_MISMATCH"],
  ];
  for (const [, expected, issue] of cases) {
    const result = validateStageArtifact(artifact, {
      stage: "stage-b-files",
      generationId: expected.generationId || "generation-1",
      projectId: expected.projectId || "project-1",
      version: expected.version || STAGE_ARTIFACT_VERSION,
      input: expected.input || input,
      inputHash: expected.inputHash,
      output: expected.output || output,
      outputHash: expected.outputHash,
      schemaFingerprint: expected.schemaFingerprint || "staged-file-batch-v1",
    });
    assert.equal(result.valid, false, issue);
    assert.ok(result.issues.includes(issue), `${issue}: ${result.issues.join(", ")}`);
  }
  assert.equal(validateStageArtifact({ ...artifact, payload: null }, { generationId: "generation-1" }).valid, false);
  const missingMetadata = { ...artifact };
  delete missingMetadata.stage;
  delete missingMetadata.projectId;
  assert.equal(validateStageArtifact(missingMetadata).valid, false);
  assert.ok(validateStageArtifact(missingMetadata).issues.includes("ARTIFACT_STAGE_INVALID"));
});

test("StageArtifact recomputes the canonical artifact ID and rejects tampering", () => {
  const { artifact } = fixture();
  for (const field of ["stage", "generationId", "projectId", "schemaFingerprint", "inputHash", "outputHash"]) {
    const tampered = { ...artifact, [field]: field.endsWith("Hash") ? "f".repeat(64) : `${artifact[field]}-tampered` };
    const result = validateStageArtifact(tampered);
    assert.equal(result.valid, false, field);
    assert.ok(result.issues.includes("ARTIFACT_ID_MISMATCH"), `${field}: ${result.issues.join(", ")}`);
  }
  const tamperedId = { ...artifact, artifactId: "0".repeat(48) };
  assert.ok(validateStageArtifact(tamperedId).issues.includes("ARTIFACT_ID_MISMATCH"));
});

test("StageArtifact rejects oversized payloads, criteria, and malformed diagnostics", () => {
  assert.throws(() => createStageArtifact({
    stage: "stage-a-manifest",
    generationId: "generation-1",
    projectId: "project-1",
    input: {}, output: {}, schemaFingerprint: "manifest-v1",
    payload: { content: "x".repeat(MAX_PAYLOAD_BYTES + 1) },
  }), /payload exceeds/);
  assert.throws(() => createStageArtifact({
    stage: "stage-a-manifest",
    generationId: "generation-1",
    projectId: "project-1",
    input: {}, output: {}, schemaFingerprint: "manifest-v1", payload: {},
    completionCriteria: { content: "x".repeat(MAX_COMPLETION_CRITERIA_BYTES + 1) },
  }), /completionCriteria exceeds/);
  assert.throws(() => createStageArtifact({
    stage: "stage-a-manifest",
    generationId: "generation-1",
    projectId: "project-1",
    input: {}, output: {}, schemaFingerprint: "manifest-v1", payload: {},
    diagnostics: [{ code: "BAD", reason: "x".repeat(241) }],
  }), /diagnostics contain malformed/);

  const { artifact } = fixture();
  const oversized = { ...artifact, payload: { content: "x".repeat(MAX_PAYLOAD_BYTES + 1) } };
  assert.ok(validateStageArtifact(oversized).issues.includes("ARTIFACT_PAYLOAD_TOO_LARGE"));
  const malformedDiagnostics = { ...artifact, diagnostics: [{ code: "BAD", reason: "secret=value" }] };
  assert.ok(validateStageArtifact(malformedDiagnostics).issues.includes("ARTIFACT_DIAGNOSTIC_INVALID"));
});

test("generated-files-v1 is exactly parity with the preview hash and preserves legacy defaults", () => {
  const { artifact, input, output } = fixture();
  const legacyAgain = createStageArtifact({
    stage: artifact.stage,
    generationId: artifact.generationId,
    projectId: artifact.projectId,
    input,
    output,
    schemaFingerprint: artifact.schemaFingerprint,
    payload: artifact.payload,
    diagnostics: artifact.diagnostics,
    completionCriteria: artifact.completionCriteria,
  });
  assert.equal(legacyAgain.artifactId, artifact.artifactId);
  const simple = createStageArtifact({
    stage: "simple-executor-files",
    generationId: "generation-1",
    projectId: "project-1",
    input,
    output,
    schemaFingerprint: "simple-executor-files-v1",
    outputHashStrategy: OUTPUT_HASH_STRATEGY_GENERATED_FILES,
    payload: { fileCount: output.length },
    completionCriteria: {
      generationPlanValidated: true,
      manifestValidated: true,
      responseEnvelopeValidated: true,
      sourcePreflightValidated: true,
      completeDeclaredSelection: true,
      templateAssemblyValidated: true,
      finalCandidateValidated: true,
    },
  });
  assert.equal(simple.outputHash, hashGeneratedFiles(output));
  assert.equal(validateStageArtifact(simple, {
    stage: "simple-executor-files",
    generationId: "generation-1",
    projectId: "project-1",
    input,
    output,
    schemaFingerprint: "simple-executor-files-v1",
    outputHashStrategy: OUTPUT_HASH_STRATEGY_GENERATED_FILES,
  }).valid, true);
  assert.notEqual(simple.artifactId, artifact.artifactId);
  const reordered = [...output, { path: "frontend/src/Other.jsx", language: "jsx", content: "export default 1;" }];
  assert.notEqual(hashGeneratedFiles(reordered), hashGeneratedFiles([...reordered].reverse()));
});

test("output hash strategy is allowlisted and tamper-resistant", () => {
  assert.throws(() => createStageArtifact({
    stage: "simple-executor-files", generationId: "generation-1", projectId: "project-1",
    input: {}, output: [], schemaFingerprint: "simple-executor-files-v1",
    outputHashStrategy: "arbitrary-v2", payload: {},
  }), /outputHashStrategy/);
  const { artifact, input, output } = fixture();
  const simple = createStageArtifact({
    stage: "simple-executor-files", generationId: "generation-1", projectId: "project-1",
    input, output, schemaFingerprint: "simple-executor-files-v1",
    outputHashStrategy: OUTPUT_HASH_STRATEGY_GENERATED_FILES, payload: {},
  });
  const tampered = { ...simple, outputHashStrategy: undefined };
  assert.equal(validateStageArtifact(tampered, { output }).valid, false);
  assert.ok(validateStageArtifact(tampered, { output }).issues.includes("ARTIFACT_ID_MISMATCH"));
  const changedOutput = [...output, { path: "frontend/src/Other.jsx", language: "jsx", content: "x" }];
  assert.ok(validateStageArtifact(simple, { output: changedOutput, outputHashStrategy: OUTPUT_HASH_STRATEGY_GENERATED_FILES }).issues.includes("ARTIFACT_OUTPUT_HASH_INVALID"));
});
