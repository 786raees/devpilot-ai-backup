const MAX_DIAGNOSTICS = 16;
const { validateGeneratedPath } = require("../validators/pathValidator");
const {
  MAX_FILES,
  MAX_TOTAL_BYTES,
  validateGeneratedFileUpdates,
} = require("../validators/generatedProjectValidator");
const { MAX_DIAGNOSTICS: MAX_COMPARISON_ITEMS } = require("./integrationContract");
const { validateStageArtifact } = require("./stageArtifact");

function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function diagnostic(code, path, reason) {
  return { code, path, reason };
}

function boundedDiagnostics(items) {
  return items.slice(0, MAX_DIAGNOSTICS);
}

function authorizationResult(diagnostics) {
  const bounded = boundedDiagnostics(diagnostics);
  const authorized = bounded.length === 0;
  return {
    version: 1,
    stage: "completion-authorization",
    status: authorized ? "authorized" : "denied",
    authorized,
    eligibleForCompletion: authorized,
    diagnostics: bounded,
  };
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function canonicalPath(value) {
  return value.trim().replace(/\\/g, "/").toLowerCase();
}

function inspectFileEvidence(value, { label, root = null, missingCode = "COMPLETION_AUTHORIZATION_FILES_INVALID" }) {
  const diagnostics = [];
  if (!Array.isArray(value)) {
    return {
      valid: false,
      diagnostics: [diagnostic(
        missingCode,
        `${label}.files`,
        "File evidence must be an explicit array.",
      )],
    };
  }
  if (value.length > MAX_FILES) {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_FILE_LIMIT_EXCEEDED",
      `${label}.files`,
      "File evidence exceeds the canonical file limit.",
    ));
  }

  const seen = new Set();
  let totalBytes = 0;
  value.forEach((file, index) => {
    const path = `${label}.files[${index}]`;
    const checkedFile = validateGeneratedFileUpdates([file]);
    if (!checkedFile.valid) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_FILE_INVALID",
        path,
        "File evidence does not satisfy the generated-file contract.",
      ));
    }
    if (!isPlainObject(file) || typeof file.path !== "string") return;

    const checkedPath = validateGeneratedPath(file.path);
    if (!checkedPath.valid) return;
    const normalizedPath = checkedPath.normalizedPath;
    if (root && !normalizedPath.startsWith(root)) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_FILE_OWNERSHIP_INVALID",
        path,
        "File evidence is outside the required stage ownership scope.",
      ));
    }
    const key = canonicalPath(normalizedPath);
    if (seen.has(key)) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_DUPLICATE_PATH",
        path,
        "File evidence contains a duplicate normalized path.",
      ));
    }
    seen.add(key);
    if (typeof file.content === "string") totalBytes += Buffer.byteLength(file.content, "utf8");
  });

  if (totalBytes > MAX_TOTAL_BYTES) {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_TOTAL_SIZE_EXCEEDED",
      `${label}.files`,
      "File evidence exceeds the canonical total byte limit.",
    ));
  }
  return { valid: diagnostics.length === 0, diagnostics };
}

function inspectDiagnosticField(container, key, path, { blocking, diagnostics }) {
  if (!hasOwn(container, key)) return;
  const entries = container[key];
  if (!Array.isArray(entries) || entries.some((item) => !isPlainObject(item) || typeof item.code !== "string" || !item.code.trim())) {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_DIAGNOSTICS_INVALID",
      path,
      "Diagnostic evidence must be a bounded array of coded diagnostic objects.",
    ));
    return;
  }
  if (blocking && entries.length > 0) {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_BLOCKING_DIAGNOSTICS",
      path,
      "Blocking diagnostic evidence prevents completion authorization.",
    ));
  }
}

function inspectOptionalExecutionBoundary(value, diagnostics) {
  if (hasOwn(value, "buildability")) {
    if (!isPlainObject(value.buildability)
      || value.buildability.status !== "passed"
      || value.buildability.valid === false) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_BUILDABILITY_INVALID",
        "buildability",
        "Frontend buildability must explicitly pass before completion authorization.",
      ));
    }
  }

  if (hasOwn(value, "persistence")) {
    const persistence = value.persistence;
    if (!isPlainObject(persistence)
      || persistence.status !== "ready"
      || persistence.leaseHeld !== true
      || persistence.cancellationRequested !== false
      || persistence.deadlineValid !== true
      || typeof persistence.generationId !== "string"
      || !persistence.generationId.trim()) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_PERSISTENCE_CONTEXT_INVALID",
        "persistence",
        "Persistence admission must confirm the active generation lease, cancellation state, and deadline.",
      ));
    }
    if (typeof value.generationId === "string"
      && typeof persistence?.generationId === "string"
      && value.generationId !== persistence.generationId) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_GENERATION_ID_MISMATCH",
        "persistence.generationId",
        "Persistence admission must belong to the authorized generation.",
      ));
    }
  }
}

function authorizeInitialCandidateCompletion(input = null) {
  const diagnostics = [];
  if (!isPlainObject(input)) {
    return authorizationResult([diagnostic(
      "COMPLETION_AUTHORIZATION_INPUT_INVALID",
      "initialCandidate",
      "Initial completion authorization requires a structured candidate result.",
    )]);
  }

  const isLegacyStaged = input.strategy === "legacy-staged";
  const isSimpleStaged = input.strategy === "simple-staged";
  const candidate = input.candidate;
  const simpleInput = input.simpleInput ?? input.stageArtifactInput;
  const simpleInputHash = input.simpleInputHash ?? input.inputHash;
  if (isSimpleStaged && simpleInput === undefined && typeof simpleInputHash !== "string") {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_SIMPLE_INPUT_MISSING",
      "simpleInput",
      "Simple staged completion requires the approved normalized input or its expected hash.",
    ));
  }
  if ((isLegacyStaged || isSimpleStaged) && !isPlainObject(input.stageArtifact)) {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_STAGE_ARTIFACT_MISSING",
      "stageArtifact",
      `${isSimpleStaged ? "Simple staged" : "Legacy staged"} completion requires a validated stage artifact.`,
    ));
  } else if (input.stageArtifact !== undefined && input.stageArtifact !== null) {
    const expectedSchemas = {
      "stage-b-files": "staged-file-batch-v1",
      "stage-b-backend": "staged-backend-files-v1",
    };
    const expectedStage = isSimpleStaged ? "simple-executor-files" : input.stageArtifact.stage;
    const expectedSchema = isSimpleStaged ? "simple-executor-files-v1" : expectedSchemas[input.stageArtifact.stage];
    const artifactCheck = validateStageArtifact(input.stageArtifact, {
      generationId: input.generationId,
      projectId: input.projectId,
      ...(isLegacyStaged && expectedSchema ? {
        stage: input.stageArtifact.stage,
        schemaFingerprint: expectedSchema,
      } : {}),
      ...(isSimpleStaged ? {
        stage: expectedStage,
        schemaFingerprint: expectedSchema,
        outputHashStrategy: "generated-files-v1",
        ...(simpleInput !== undefined ? { input: simpleInput } : {}),
        ...(typeof simpleInputHash === "string" ? { inputHash: simpleInputHash } : {}),
        ...(Array.isArray(candidate?.files) ? { output: candidate.files } : {}),
      } : {}),
    });
    const stageSchemaSupported = isLegacyStaged
      ? Boolean(expectedSchema)
        && input.stageArtifact.schemaFingerprint === expectedSchema
      : isSimpleStaged
        ? input.stageArtifact.stage === expectedStage
          && input.stageArtifact.schemaFingerprint === expectedSchema
          && input.stageArtifact.outputHashStrategy === "generated-files-v1"
      : true;
    if (!artifactCheck.valid || !stageSchemaSupported) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_STAGE_ARTIFACT_INVALID",
        "stageArtifact",
        `Stage B artifact identity is invalid (${[...artifactCheck.issues, ...(stageSchemaSupported ? [] : ["ARTIFACT_STAGE_SCHEMA_UNSUPPORTED"])].slice(0, 4).join(", ")}).`,
      ));
    }
    if (isLegacyStaged
      && (!isPlainObject(input.stageArtifact.completionCriteria)
        || input.stageArtifact.completionCriteria.responseEnvelopeValidated !== true
        || input.stageArtifact.completionCriteria.sourcePreflightValidated !== true
        || input.stageArtifact.completionCriteria.completeDeclaredSelection !== true)) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_STAGE_ARTIFACT_CRITERIA_INVALID",
        "stageArtifact.completionCriteria",
        "Legacy staged completion requires response-envelope validation, source preflight, and complete declared selection to be exactly true.",
      ));
    }
    if (isSimpleStaged) {
      const requiredCriteria = [
        "generationPlanValidated",
        "manifestValidated",
        "responseEnvelopeValidated",
        "sourcePreflightValidated",
        "completeDeclaredSelection",
        "templateAssemblyValidated",
        "finalCandidateValidated",
      ];
      const criteria = input.stageArtifact.completionCriteria;
      if (!isPlainObject(criteria) || requiredCriteria.some((key) => criteria[key] !== true)) {
        diagnostics.push(diagnostic(
          "COMPLETION_AUTHORIZATION_SIMPLE_CRITERIA_INVALID",
          "stageArtifact.completionCriteria",
          "Simple staged completion requires all seven completion criteria to be exactly true.",
        ));
      }
    }
  }

  if (!new Set(["whole-project", "legacy-staged", "simple-staged"]).has(input.strategy)) {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_STRATEGY_INVALID",
      "strategy",
      "Initial completion authorization requires a recognized generation strategy.",
    ));
  }
  if (input.isFollowUp === true) {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_FOLLOW_UP_INVALID",
      "isFollowUp",
      "The initial-generation completion contract cannot authorize a follow-up change.",
    ));
  }
  if (input.status !== "passed") {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_STATUS_INVALID",
      "status",
      "The initial candidate result is not passed.",
    ));
  }
  if (input.eligibleForCompletion !== true) {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_ELIGIBILITY_INVALID",
      "eligibleForCompletion",
      "The initial candidate result does not explicitly authorize completion eligibility.",
    ));
  }

  const candidateValidation = input.candidateValidation;
  if (!isPlainObject(candidateValidation) || candidateValidation.valid !== true) {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_CANDIDATE_VALIDATION_INVALID",
      "candidateValidation.valid",
      "Initial candidate validation did not explicitly succeed.",
    ));
  } else {
    if (!Array.isArray(candidateValidation.blockingIssues) || candidateValidation.blockingIssues.length > 0) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_CANDIDATE_VALIDATION_CONTRADICTORY",
        "candidateValidation.blockingIssues",
        "Initial candidate validation contains blocking evidence.",
      ));
    }
    if (!isPlainObject(candidateValidation.frontendBackendIntegrationEvidence)) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_INTEGRATION_EVIDENCE_MISSING",
        "candidateValidation.frontendBackendIntegrationEvidence",
        "Initial candidate validation did not retain frontend/backend integration evidence.",
      ));
    }
    if (!isPlainObject(candidateValidation.featureObligationEvidence)) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_FEATURE_EVIDENCE_MISSING",
        "candidateValidation.featureObligationEvidence",
        "Initial candidate validation did not retain feature-obligation evidence.",
      ));
    }
  }

  if (!isPlainObject(candidate) || !Array.isArray(candidate.files)) {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_CANDIDATE_MISSING",
      "candidate",
      "Initial completion requires the complete assembled candidate file array.",
    ));
  } else {
    diagnostics.push(...inspectFileEvidence(candidate.files, { label: "candidate" }).diagnostics);
  }

  if (!isPlainObject(input.buildability) || !isPlainObject(input.persistence)) {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_EXECUTION_CONTEXT_MISSING",
      "executionContext",
      "Initial completion requires buildability and guarded-persistence admission evidence.",
    ));
  }
  inspectOptionalExecutionBoundary(input, diagnostics);
  return authorizationResult(diagnostics);
}

function inspectComparison(comparison, diagnostics) {
  if (!isPlainObject(comparison)
    || comparison.valid !== true
    || comparison.status !== "passed"
    || !Array.isArray(comparison.matches)
    || comparison.matches.length > MAX_COMPARISON_ITEMS
    || !Array.isArray(comparison.diagnostics)
    || comparison.diagnostics.length > MAX_COMPARISON_ITEMS
    || !Array.isArray(comparison.advisories)
    || comparison.advisories.length > MAX_COMPARISON_ITEMS) {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_COMPARISON_INVALID",
      "finalIntegration.comparison",
      "Final integration comparison evidence is missing, malformed, or not a passed compatibility result.",
    ));
    return;
  }
  const seenMatches = new Set();
  for (const match of comparison.matches) {
    if (!isPlainObject(match)
      || Object.keys(match).length !== 3
      || !Number.isInteger(match.frontendIndex)
      || match.frontendIndex < 0
      || !Number.isInteger(match.backendIndex)
      || match.backendIndex < 0
      || !["id", "method-path"].includes(match.strategy)) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_COMPARISON_INVALID",
        "finalIntegration.comparison.matches",
        "Final integration comparison matches are malformed.",
      ));
      return;
    }
    const key = `${match.frontendIndex}:${match.backendIndex}:${match.strategy}`;
    if (seenMatches.has(key)) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_COMPARISON_INVALID",
        "finalIntegration.comparison.matches",
        "Final integration comparison matches contain duplicates.",
      ));
      return;
    }
    seenMatches.add(key);
  }
  inspectDiagnosticField(comparison, "diagnostics", "finalIntegration.comparison.diagnostics", { blocking: true, diagnostics });
  inspectDiagnosticField(comparison, "advisories", "finalIntegration.comparison.advisories", { blocking: false, diagnostics });
  for (const key of ["diagnostics", "advisories"]) {
    const entries = comparison[key];
    if (entries.some((item) => !isPlainObject(item)
      || Object.keys(item).length !== 3
      || typeof item.code !== "string" || !item.code.trim()
      || typeof item.path !== "string" || !item.path.trim()
      || typeof item.reason !== "string" || !item.reason.trim()
      || item.code.length > 96 || item.path.length > 160 || item.reason.length > 240)) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_COMPARISON_INVALID",
        `finalIntegration.comparison.${key}`,
        "Final integration comparison diagnostics are malformed.",
      ));
    }
  }
}

function authorizeCompletion(stagedIntegrationResult = null) {
  if (stagedIntegrationResult?.authorizationKind === "initial-candidate") {
    return authorizeInitialCandidateCompletion(stagedIntegrationResult);
  }

  const diagnostics = [];

  if (!isPlainObject(stagedIntegrationResult)) {
    diagnostics.push(diagnostic(
      "COMPLETION_AUTHORIZATION_INPUT_INVALID",
      "stagedIntegrationResult",
      "Completion authorization requires a structured staged integration result.",
    ));
  } else {
    const backendRequired = stagedIntegrationResult.backendRequired !== false;
    if (stagedIntegrationResult.status !== "passed") {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_STATUS_INVALID",
        "status",
        "The staged integration result is not passed.",
      ));
    }
    if (stagedIntegrationResult.eligibleForCompletion !== true) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_ELIGIBILITY_INVALID",
        "eligibleForCompletion",
        "The staged integration result does not explicitly authorize completion eligibility.",
      ));
    }

    const finalIntegration = stagedIntegrationResult.finalIntegration;
    if (!isPlainObject(finalIntegration) || finalIntegration.status !== "passed") {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_FINAL_INTEGRATION_INVALID",
        "finalIntegration.status",
        "Final integration evidence is not passed.",
      ));
    }
    if (!isPlainObject(finalIntegration) || finalIntegration.eligibleForCompletion !== true) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_FINAL_ELIGIBILITY_INVALID",
        "finalIntegration.eligibleForCompletion",
        "Final integration does not explicitly authorize completion eligibility.",
      ));
    }
    if (isPlainObject(finalIntegration)) {
      inspectDiagnosticField(finalIntegration, "diagnostics", "finalIntegration.diagnostics", { blocking: true, diagnostics });
      inspectDiagnosticField(finalIntegration, "advisories", "finalIntegration.advisories", { blocking: false, diagnostics });
    }
    inspectComparison(isPlainObject(finalIntegration) ? finalIntegration.comparison : null, diagnostics);

    const candidateValidation = stagedIntegrationResult.candidateValidation;
    if (!isPlainObject(candidateValidation) || candidateValidation.valid !== true) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_CANDIDATE_VALIDATION_INVALID",
        "candidateValidation.valid",
        "Complete candidate validation did not explicitly succeed.",
      ));
    } else if (candidateValidation.blockingIssues !== undefined
      && (!Array.isArray(candidateValidation.blockingIssues) || candidateValidation.blockingIssues.length > 0)) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_CANDIDATE_VALIDATION_CONTRADICTORY",
        "candidateValidation.blockingIssues",
        "Candidate validation contains contradictory blocking evidence.",
      ));
    }
    if (isPlainObject(candidateValidation)) {
      inspectDiagnosticField(candidateValidation, "diagnostics", "candidateValidation.diagnostics", { blocking: true, diagnostics });
      inspectDiagnosticField(candidateValidation, "advisoryIssues", "candidateValidation.advisoryIssues", { blocking: false, diagnostics });
    }

    const candidate = stagedIntegrationResult.candidate;
    if (!isPlainObject(candidate) || !Array.isArray(candidate.files)) {
      diagnostics.push(diagnostic(
        "COMPLETION_AUTHORIZATION_CANDIDATE_MISSING",
        "candidate",
        "A complete assembled candidate with a file array is required.",
      ));
    } else {
      const candidateFiles = inspectFileEvidence(stagedIntegrationResult.candidate.files, { label: "candidate" });
      diagnostics.push(...candidateFiles.diagnostics);
    }

    for (const [path, expectedRole] of [
      ["frontendStageResult", "frontend-expectations"],
      ["backendStageResult", "backend-implementation"],
    ]) {
      const stageResult = stagedIntegrationResult[path];
      if (path === "backendStageResult" && !backendRequired) {
        if (!isPlainObject(stageResult)
          || stageResult.status !== "skipped"
          || stageResult.contractRole !== expectedRole
          || !Array.isArray(stageResult.files)
          || stageResult.files.length !== 0) {
          diagnostics.push(diagnostic(
            "COMPLETION_AUTHORIZATION_BACKEND_SKIP_INVALID",
            `${path}`,
            "A frontend-only plan must explicitly report a skipped backend stage with no backend files.",
          ));
        }
        continue;
      }
      if (!isPlainObject(stageResult) || stageResult.status !== "success") {
        diagnostics.push(diagnostic(
          "COMPLETION_AUTHORIZATION_STAGE_INVALID",
          `${path}.status`,
          "Both independent stages must report successful execution.",
        ));
      } else {
        const stageFiles = inspectFileEvidence(stageResult.files, {
          label: path,
          root: path === "frontendStageResult" ? "frontend/" : "backend/",
          missingCode: "COMPLETION_AUTHORIZATION_STAGE_FILES_INVALID",
        });
        diagnostics.push(...stageFiles.diagnostics);
        if (stageResult.contractRole !== expectedRole) {
          diagnostics.push(diagnostic(
            "COMPLETION_AUTHORIZATION_STAGE_ROLE_INVALID",
            `${path}.contractRole`,
            "The stage result does not identify its required contract role.",
          ));
        }
        inspectDiagnosticField(stageResult, "diagnostics", `${path}.diagnostics`, { blocking: true, diagnostics });
        inspectDiagnosticField(stageResult, "advisories", `${path}.advisories`, { blocking: false, diagnostics });
        inspectDiagnosticField(stageResult, "advisoryIssues", `${path}.advisoryIssues`, { blocking: false, diagnostics });
      }
    }

    inspectOptionalExecutionBoundary(stagedIntegrationResult, diagnostics);
  }

  return authorizationResult(diagnostics);
}

module.exports = {
  authorizeCompletion,
  authorizeInitialCandidateCompletion,
};
