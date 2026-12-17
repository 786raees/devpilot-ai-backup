const test = require("node:test");
const assert = require("node:assert/strict");

const { authorizeCompletion } = require("../src/generation/contracts/completionAuthorization");

function validResult() {
  return {
    version: 1,
    stage: "staged-integration-orchestration",
    status: "passed",
    eligibleForCompletion: true,
    frontendStageResult: {
      status: "success",
      contractRole: "frontend-expectations",
      files: [],
    },
    backendStageResult: {
      status: "success",
      contractRole: "backend-implementation",
      files: [],
    },
    candidate: { files: [] },
    candidateValidation: { valid: true, blockingIssues: [] },
    finalIntegration: {
      status: "passed",
      eligibleForCompletion: true,
      comparison: { status: "passed", valid: true, matches: [], diagnostics: [], advisories: [] },
    },
  };
}

function file(path, language, content = "export default function File() {}") {
  return { path, language, content };
}

function validInitialResult(strategy = "whole-project") {
  return {
    authorizationKind: "initial-candidate",
    strategy,
    status: "passed",
    eligibleForCompletion: true,
    generationId: "initial-run-1",
    candidate: {
      project: { name: "Initial fixture" },
      files: [file("frontend/src/App.jsx", "jsx")],
    },
    candidateValidation: {
      valid: true,
      blockingIssues: [],
      frontendBackendIntegrationEvidence: { frontend: {}, backend: {}, results: [] },
      featureObligationEvidence: { complete: true, status: "proven", features: [] },
    },
    buildability: { status: "passed", valid: true },
    persistence: {
      status: "ready",
      generationId: "initial-run-1",
      leaseHeld: true,
      cancellationRequested: false,
      deadlineValid: true,
    },
  };
}

test("authorizes a fully valid passed orchestration result", () => {
  const result = authorizeCompletion(validResult());
  assert.deepEqual(result, {
    version: 1,
    stage: "completion-authorization",
    status: "authorized",
    authorized: true,
    eligibleForCompletion: true,
    diagnostics: [],
  });
});

test("authorizes whole-project and legacy staged initial candidates through the same contract", () => {
  for (const strategy of ["whole-project", "legacy-staged"]) {
    const result = authorizeCompletion(validInitialResult(strategy));
    assert.equal(result.authorized, true, strategy);
    assert.deepEqual(result.diagnostics, []);
  }
});

test("authorizes initial completion while retaining unverified feature evidence as an advisory", () => {
  const input = validInitialResult();
  input.candidateValidation.featureObligationEvidence = {
    complete: false,
    status: "inconclusive",
    features: [{ featureId: "feature-search", status: "inconclusive" }],
    ambiguities: [{ featureId: "feature-search", code: "UNSUPPORTED_NATIVE_ELEMENT_CHILD" }],
  };
  input.candidateValidation.advisoryIssues = [{
    code: "FEATURE_OBLIGATION_NOT_PROVEN",
    category: "feature-obligation",
    verificationStatus: "unverified",
  }];
  const result = authorizeCompletion(input);
  assert.equal(result.authorized, true);
  assert.deepEqual(result.diagnostics, []);
});

test("applies the same buildability and persistence boundary to integrated completion", () => {
  const input = {
    ...validResult(),
    generationId: "integrated-run-1",
    buildability: { status: "passed", valid: true },
    persistence: {
      status: "ready",
      generationId: "integrated-run-1",
      leaseHeld: true,
      cancellationRequested: false,
      deadlineValid: true,
    },
  };
  assert.equal(authorizeCompletion(input).authorized, true);

  input.persistence.leaseHeld = false;
  const denied = authorizeCompletion(input);
  assert.equal(denied.authorized, false);
  assert.ok(denied.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_PERSISTENCE_CONTEXT_INVALID"));
});

test("denies initial completion when candidate evidence, buildability, or persistence admission is incomplete", () => {
  const missingFeatureEvidence = validInitialResult();
  delete missingFeatureEvidence.candidateValidation.featureObligationEvidence;
  let result = authorizeCompletion(missingFeatureEvidence);
  assert.equal(result.authorized, false);
  assert.ok(result.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_FEATURE_EVIDENCE_MISSING"));

  const blockedCandidate = validInitialResult();
  blockedCandidate.candidateValidation.blockingIssues = [{ code: "FEATURE_OBLIGATION_NOT_PROVEN" }];
  result = authorizeCompletion(blockedCandidate);
  assert.equal(result.authorized, false);
  assert.ok(result.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_CANDIDATE_VALIDATION_CONTRADICTORY"));

  const failedBuildability = validInitialResult();
  failedBuildability.buildability.status = "failed";
  result = authorizeCompletion(failedBuildability);
  assert.equal(result.authorized, false);
  assert.ok(result.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_BUILDABILITY_INVALID"));

  const lostLease = validInitialResult();
  lostLease.persistence.leaseHeld = false;
  result = authorizeCompletion(lostLease);
  assert.equal(result.authorized, false);
  assert.ok(result.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_PERSISTENCE_CONTEXT_INVALID"));
});

test("initial completion authorization cannot authorize follow-up work", () => {
  const input = validInitialResult();
  input.isFollowUp = true;
  const result = authorizeCompletion(input);
  assert.equal(result.authorized, false);
  assert.ok(result.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_FOLLOW_UP_INVALID"));
});

test("denies every non-passed overall status", () => {
  for (const status of ["blocked", "incomplete", "failed", "cancelled", "success"]) {
    const result = authorizeCompletion({ ...validResult(), status });
    assert.equal(result.authorized, false, status);
    assert.ok(result.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_STATUS_INVALID"));
  }
});

test("requires boolean overall completion eligibility", () => {
  for (const eligibleForCompletion of [undefined, false, "true", 1, null]) {
    const input = validResult();
    if (eligibleForCompletion === undefined) delete input.eligibleForCompletion;
    else input.eligibleForCompletion = eligibleForCompletion;
    const result = authorizeCompletion(input);
    assert.equal(result.authorized, false);
    assert.ok(result.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_ELIGIBILITY_INVALID"));
  }
});

test("requires passed final integration and exact final eligibility", () => {
  for (const status of ["blocked", "incomplete", "failed", "cancelled", undefined]) {
    const input = validResult();
    if (status === undefined) delete input.finalIntegration.status;
    else input.finalIntegration.status = status;
    const result = authorizeCompletion(input);
    assert.equal(result.authorized, false);
  }
  for (const eligibleForCompletion of [undefined, false, "true", 1, null]) {
    const input = validResult();
    if (eligibleForCompletion === undefined) delete input.finalIntegration.eligibleForCompletion;
    else input.finalIntegration.eligibleForCompletion = eligibleForCompletion;
    const result = authorizeCompletion(input);
    assert.equal(result.authorized, false);
    assert.ok(result.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_FINAL_ELIGIBILITY_INVALID"));
  }
});

test("requires complete passed final integration comparison evidence", () => {
  const missing = validResult();
  delete missing.finalIntegration.comparison;
  assert.equal(authorizeCompletion(missing).authorized, false);

  for (const comparison of [
    null,
    [],
    "comparison",
    {},
    { status: "passed", matches: [], diagnostics: [], advisories: [] },
    { valid: true, matches: [], diagnostics: [], advisories: [] },
    { status: "passed", valid: false, matches: [], diagnostics: [], advisories: [] },
    { status: "passed", valid: "true", matches: [], diagnostics: [], advisories: [] },
    { status: "blocked", valid: false, matches: [], diagnostics: [{ code: "MISSING_ENDPOINT" }], advisories: [] },
    { status: "failed", valid: true, matches: [], diagnostics: [], advisories: [] },
  ]) {
    const input = validResult();
    input.finalIntegration.comparison = comparison;
    const result = authorizeCompletion(input);
    assert.equal(result.authorized, false);
    assert.ok(result.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_COMPARISON_INVALID"));
  }
});

test("rejects malformed comparison arrays and entries", () => {
  for (const comparison of [
    { status: "passed", valid: true, matches: "invalid", diagnostics: [], advisories: [] },
    { status: "passed", valid: true, matches: [], diagnostics: "invalid", advisories: [] },
    { status: "passed", valid: true, matches: [], diagnostics: [], advisories: "invalid" },
    { status: "passed", valid: true, matches: [{ frontendIndex: 0 }], diagnostics: [], advisories: [] },
    { status: "passed", valid: true, matches: [], diagnostics: [{ code: "MISSING" }], advisories: [] },
  ]) {
    const result = authorizeCompletion({
      ...validResult(),
      finalIntegration: { ...validResult().finalIntegration, comparison },
    });
    assert.equal(result.authorized, false);
    assert.ok(result.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_COMPARISON_INVALID"));
  }
});

test("requires explicit successful candidate validation", () => {
  for (const candidateValidation of [null, {}, { valid: false }, { valid: "true" }, { valid: true, blockingIssues: [{ code: "BLOCKED" }] }, { valid: true, blockingIssues: "none" }]) {
    const result = authorizeCompletion({ ...validResult(), candidateValidation });
    assert.equal(result.authorized, false);
  }
});

test("requires a complete candidate object with a file array", () => {
  for (const candidate of [null, undefined, {}, [], { files: null }, { files: "files" }]) {
    const input = validResult();
    if (candidate === undefined) delete input.candidate;
    else input.candidate = candidate;
    const result = authorizeCompletion(input);
    assert.equal(result.authorized, false);
    assert.ok(result.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_CANDIDATE_MISSING"));
  }
});

test("requires successful, correctly identified frontend and backend stages", () => {
  for (const path of ["frontendStageResult", "backendStageResult"]) {
    for (const status of ["failed", "blocked", "incomplete", "cancelled", undefined]) {
      const input = validResult();
      if (status === undefined) delete input[path].status;
      else input[path].status = status;
      const result = authorizeCompletion(input);
      assert.equal(result.authorized, false);
    }
    const wrongRole = validResult();
    wrongRole[path].contractRole = "wrong-role";
    const wrongRoleResult = authorizeCompletion(wrongRole);
    assert.equal(wrongRoleResult.authorized, false);
    assert.ok(wrongRoleResult.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_STAGE_ROLE_INVALID"));
  }
});

test("rejects successful stages with missing or malformed file evidence", () => {
  for (const path of ["frontendStageResult", "backendStageResult"]) {
    for (const files of [undefined, null, {}, "files"]) {
      const input = validResult();
      if (files === undefined) delete input[path].files;
      else input[path].files = files;
      const result = authorizeCompletion(input);
      assert.equal(result.authorized, false);
      assert.ok(result.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_STAGE_FILES_INVALID"));
    }
  }
});

test("rejects unsafe and incorrectly owned frontend and backend paths", () => {
  const frontendUnsafe = validResult();
  frontendUnsafe.frontendStageResult.files = [file("../frontend/src/App.jsx", "jsx")];
  assert.equal(authorizeCompletion(frontendUnsafe).authorized, false);

  const backendUnsafe = validResult();
  backendUnsafe.backendStageResult.files = [file("/backend/src/app.js", "javascript", "module.exports = {};" )];
  assert.equal(authorizeCompletion(backendUnsafe).authorized, false);

  const frontendOwner = validResult();
  frontendOwner.frontendStageResult.files = [file("backend/src/app.js", "javascript", "module.exports = {};" )];
  assert.equal(authorizeCompletion(frontendOwner).authorized, false);

  const backendOwner = validResult();
  backendOwner.backendStageResult.files = [file("frontend/src/App.jsx", "jsx")];
  assert.equal(authorizeCompletion(backendOwner).authorized, false);
});

test("rejects malformed stage entries and duplicate normalized stage paths", () => {
  const missingFields = validResult();
  missingFields.frontendStageResult.files = [{ path: "frontend/src/App.jsx" }];
  assert.equal(authorizeCompletion(missingFields).authorized, false);

  const duplicate = validResult();
  duplicate.backendStageResult.files = [
    file("backend/src/app.js", "javascript", "module.exports = {};"),
    file("backend/src/App.js", "javascript", "module.exports = {};"),
  ];
  assert.equal(authorizeCompletion(duplicate).authorized, false);
});

test("rejects unsafe, malformed, and duplicate candidate files", () => {
  for (const candidate of [
    { files: [file("../package.json", "json", "{} ")] },
    { files: [{ path: "package.json", language: "json" }] },
    { files: [file("frontend/src/App.jsx", "jsx"), file("frontend/src/app.jsx", "jsx")] },
  ]) {
    const result = authorizeCompletion({ ...validResult(), candidate });
    assert.equal(result.authorized, false);
    assert.ok(result.diagnostics.length > 0);
  }
});

test("rejects blocking diagnostics even when parent statuses report success", () => {
  const finalDiagnostic = validResult();
  finalDiagnostic.finalIntegration.diagnostics = [{ code: "FINAL_INTEGRATION_BLOCKED" }];
  assert.equal(authorizeCompletion(finalDiagnostic).authorized, false);

  const comparison = validResult();
  comparison.finalIntegration.comparison = {
    status: "blocked",
    valid: false,
    diagnostics: [{ code: "INTEGRATION_ENDPOINT_MISSING" }],
    advisories: [],
  };
  assert.equal(authorizeCompletion(comparison).authorized, false);

  const candidate = validResult();
  candidate.candidateValidation = { valid: true, blockingIssues: [{ code: "CANDIDATE_INVALID" }] };
  assert.equal(authorizeCompletion(candidate).authorized, false);

  for (const path of ["frontendStageResult", "backendStageResult"]) {
    const stage = validResult();
    stage[path].diagnostics = [{ code: "STAGE_BLOCKED" }];
    assert.equal(authorizeCompletion(stage).authorized, false);
  }
});

test("malformed diagnostic structures fail closed", () => {
  const finalDiagnostic = validResult();
  finalDiagnostic.finalIntegration.diagnostics = { code: "MALFORMED" };
  assert.equal(authorizeCompletion(finalDiagnostic).authorized, false);

  const candidateDiagnostic = validResult();
  candidateDiagnostic.candidateValidation.diagnostics = "malformed";
  assert.equal(authorizeCompletion(candidateDiagnostic).authorized, false);

  const comparisonDiagnostic = validResult();
  comparisonDiagnostic.finalIntegration.comparison = {
    status: "passed",
    valid: true,
    diagnostics: [],
    advisories: "malformed",
  };
  assert.equal(authorizeCompletion(comparisonDiagnostic).authorized, false);
});

test("non-blocking advisory evidence does not deny valid authorization", () => {
  const input = validResult();
  input.finalIntegration.comparison = {
    status: "passed",
    valid: true,
    matches: [],
    diagnostics: [],
    advisories: [{ code: "INTEGRATION_EXTRA_ENDPOINT", path: "backend.endpoints[0]", reason: "Extra backend endpoint is advisory only." }],
  };
  input.finalIntegration.advisories = [{ code: "FINAL_INTEGRATION_BACKEND_PARTIAL" }];
  input.frontendStageResult.advisories = [{ code: "FRONTEND_ADVISORY" }];
  input.backendStageResult.advisoryIssues = [{ code: "BACKEND_ADVISORY" }];
  input.candidateValidation.advisoryIssues = [{ code: "CANDIDATE_ADVISORY" }];
  const result = authorizeCompletion(input);
  assert.equal(result.authorized, true);
  assert.deepEqual(result.diagnostics, []);
});

test("contradictory evidence cannot authorize completion", () => {
  const result = authorizeCompletion({
    ...validResult(),
    finalIntegration: { status: "passed", eligibleForCompletion: true },
    candidateValidation: { valid: true, blockingIssues: [{ code: "BLOCKING" }] },
  });
  assert.equal(result.authorized, false);
  assert.ok(result.diagnostics.some((item) => item.code === "COMPLETION_AUTHORIZATION_CANDIDATE_VALIDATION_CONTRADICTORY"));
});

test("malformed input never throws or authorizes", () => {
  for (const input of [null, undefined, [], "passed", 42, () => {}]) {
    assert.doesNotThrow(() => authorizeCompletion(input));
    const result = authorizeCompletion(input);
    assert.equal(result.authorized, false);
    assert.equal(result.eligibleForCompletion, false);
  }
});

test("repeated evaluation is deterministic and does not mutate input", () => {
  const input = validResult();
  const before = JSON.parse(JSON.stringify(input));
  const first = authorizeCompletion(input);
  const second = authorizeCompletion(input);
  assert.deepEqual(first, second);
  assert.deepEqual(input, before);
});
