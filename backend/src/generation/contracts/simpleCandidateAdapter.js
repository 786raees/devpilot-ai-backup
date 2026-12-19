const {
  SIMPLE_GENERATION_INPUT_VERSION,
} = require("./simpleGenerationInput");
const {
  validateGeneratedFileUpdates,
} = require("../validators/generatedProjectValidator");
const { validateGeneratedPath } = require("../validators/pathValidator");

const MAX_CANDIDATE_FILES = 80;
const MAX_CANDIDATE_TOTAL_BYTES = 3 * 1024 * 1024;
const MAX_FAILURE_CODES = 12;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonicalize(value[key])]),
  );
}

function cloneValue(value) {
  return canonicalize(value);
}

function failure(code, issueCodes = []) {
  const codes = [...new Set((Array.isArray(issueCodes) ? issueCodes : [])
    .filter((value) => typeof value === "string" && /^[A-Z0-9_]{1,80}$/.test(value)))]
    .slice(0, MAX_FAILURE_CODES);
  return {
    valid: false,
    error: {
      code,
      issueCodes: codes.length ? codes : [code],
    },
  };
}

function validateInputShape(input) {
  if (!isPlainObject(input) || input.adapterVersion !== SIMPLE_GENERATION_INPUT_VERSION) {
    return failure("INVALID_SIMPLE_GENERATION_INPUT", ["UNSUPPORTED_ADAPTER_VERSION"]);
  }
  if (!isPlainObject(input.contract)
    || !["mern", "frontend-only"].includes(input.contract.kind)
    || typeof input.contract.requiresBackend !== "boolean"
    || input.contract.inspirationRequired !== true
    || input.contract.optionalFeaturesAllowed !== true
    || !Array.isArray(input.contract.responsiveTargets)) {
    return failure("INVALID_SIMPLE_GENERATION_INPUT", ["INVALID_ADAPTER_CONTRACT"]);
  }
  if (!isPlainObject(input.generationPlan)
    || input.generationPlan.version !== 2
    || !Array.isArray(input.generationPlan.pages)
    || !Array.isArray(input.generationPlan.features)
    || !Array.isArray(input.generationPlan.navigation?.items)
    || !Array.isArray(input.generationPlan.backendRequirements)
    || !Array.isArray(input.generationPlan.acceptanceCriteria)) {
    return failure("INVALID_SIMPLE_GENERATION_INPUT", ["INVALID_ADAPTER_PLAN"]);
  }
  if (!isPlainObject(input.stageA)
    || input.stageA.schemaVersion !== 1
    || !isPlainObject(input.stageA.project)
    || !isPlainObject(input.stageA.project.entrypoints)
    || !isPlainObject(input.stageA.packageConfiguration)
    || !Array.isArray(input.stageA.files)
    || !Array.isArray(input.stageA.declaredPaths)
    || !Array.isArray(input.stageA.generationOrder)) {
    return failure("INVALID_SIMPLE_GENERATION_INPUT", ["INVALID_STAGE_A_PROJECTION"]);
  }
  const hasBackendEntrypoint = Object.prototype.hasOwnProperty.call(input.stageA.project.entrypoints, "backend");
  if (hasBackendEntrypoint !== input.contract.requiresBackend
    || (input.contract.kind === "mern") !== input.contract.requiresBackend
    || (!input.contract.requiresBackend && Object.prototype.hasOwnProperty.call(input.stageA.packageConfiguration, "backendDependencies"))) {
    return failure("INVALID_SIMPLE_GENERATION_INPUT", ["ADAPTER_SCOPE_MISMATCH"]);
  }
  if (input.stageA.files.length === 0
    || input.stageA.files.length > MAX_CANDIDATE_FILES
    || input.stageA.files.length !== input.stageA.declaredPaths.length
    || input.stageA.files.length !== input.stageA.generationOrder.length) {
    return failure("INVALID_SIMPLE_GENERATION_INPUT", ["INVALID_STAGE_A_FILE_SET"]);
  }
  const declaredPaths = input.stageA.files.map((file) => file?.path);
  const declaredPathSet = new Set(declaredPaths.filter((path) => typeof path === "string"));
  const hasBackendFiles = [...declaredPathSet].some((path) => path.startsWith("backend/"));
  const requiredPaths = [
    "frontend/src/main.jsx",
    "frontend/src/App.jsx",
    ...(input.contract.requiresBackend ? ["backend/src/server.js", "backend/src/app.js"] : []),
  ];
  if (hasBackendFiles !== input.contract.requiresBackend
    || requiredPaths.some((path) => !declaredPathSet.has(path))) {
    return failure("INVALID_SIMPLE_GENERATION_INPUT", ["ADAPTER_SCOPE_MISMATCH"]);
  }
  if (declaredPaths.some((path) => typeof path !== "string")
    || JSON.stringify(declaredPaths) !== JSON.stringify(input.stageA.declaredPaths)
    || new Set(declaredPaths.map((path) => path.toLowerCase())).size !== declaredPaths.length
    || input.stageA.generationOrder.some((path) => typeof path !== "string")
    || new Set(input.stageA.generationOrder.map((path) => String(path).toLowerCase())).size !== input.stageA.generationOrder.length
    || new Set(input.stageA.generationOrder.map((path) => path.toLowerCase())).size !== declaredPaths.length
    || declaredPaths.some((path) => !input.stageA.generationOrder.some((orderedPath) => orderedPath === path))) {
    return failure("INVALID_SIMPLE_GENERATION_INPUT", ["INVALID_STAGE_A_FILE_SET"]);
  }
  return { valid: true };
}

function normalizeGeneratedInput(generatedFiles, stageFiles) {
  if (Array.isArray(generatedFiles)) return generatedFiles.map((file) => ({ ...file }));
  if (!isPlainObject(generatedFiles)) return null;
  const declaredByPath = new Map(stageFiles.map((file) => [file.path, file]));
  return Object.entries(generatedFiles).map(([path, value]) => {
    if (typeof value === "string") {
      return { path, language: declaredByPath.get(path)?.language, content: value };
    }
    if (isPlainObject(value)) return { path, ...value };
    return { path, content: value };
  });
}

function parsePackageDependencies(file, expectedDependencies) {
  if (!file) return { valid: false, code: "MISSING_PACKAGE_FILE" };
  let packageJson;
  try {
    packageJson = JSON.parse(file.content);
  } catch {
    return { valid: false, code: "INVALID_PACKAGE_METADATA" };
  }
  if (!isPlainObject(packageJson) || !isPlainObject(packageJson.dependencies)) {
    return { valid: false, code: "INVALID_PACKAGE_METADATA" };
  }
  if (JSON.stringify(canonicalize(packageJson.dependencies)) !== JSON.stringify(canonicalize(expectedDependencies))) {
    return { valid: false, code: "PACKAGE_DEPENDENCY_MISMATCH" };
  }
  return { valid: true };
}

function buildCanonicalCandidate(simpleInput, generatedFiles) {
  const shape = validateInputShape(simpleInput);
  if (!shape.valid) return shape;
  const stageFiles = simpleInput.stageA.files;
  const normalizedInput = normalizeGeneratedInput(generatedFiles, stageFiles);
  if (!normalizedInput || normalizedInput.length === 0 || normalizedInput.length > MAX_CANDIDATE_FILES) {
    return failure("INVALID_GENERATED_FILE_INPUT", ["INVALID_GENERATED_FILE_COLLECTION"]);
  }

  const updateValidation = validateGeneratedFileUpdates(normalizedInput);
  if (!updateValidation.valid) {
    return failure("INVALID_GENERATED_FILE_INPUT", updateValidation.errors.map((error) => error.code));
  }
  const normalizedFiles = updateValidation.value;
  const expectedPaths = new Set(stageFiles.map((file) => file.path));
  const actualPaths = new Set(normalizedFiles.map((file) => file.path));
  const missing = [...expectedPaths].filter((path) => !actualPaths.has(path));
  const unexpected = [...actualPaths].filter((path) => !expectedPaths.has(path));
  if (missing.length) return failure("MISSING_DECLARED_FILE", ["MISSING_DECLARED_FILE"]);
  if (unexpected.length) return failure("UNEXPECTED_GENERATED_FILE", ["UNEXPECTED_GENERATED_FILE"]);
  if (normalizedFiles.length !== expectedPaths.size) return failure("DUPLICATE_GENERATED_FILE", ["DUPLICATE_GENERATED_FILE"]);

  const stageByPath = new Map(stageFiles.map((file) => [file.path, file]));
  for (const file of normalizedFiles) {
    const declaration = stageByPath.get(file.path);
    if (!declaration || file.language !== declaration.language.toLowerCase()) {
      return failure("GENERATED_FILE_LANGUAGE_MISMATCH", ["GENERATED_FILE_LANGUAGE_MISMATCH"]);
    }
  }

  const orderedFiles = [];
  for (const path of simpleInput.stageA.generationOrder) {
    const file = normalizedFiles.find((entry) => entry.path === path);
    if (!file) return failure("INVALID_STAGE_A_ORDER", ["INVALID_STAGE_A_ORDER"]);
    orderedFiles.push(file);
  }

  const frontendPackage = orderedFiles.find((file) => file.path === "frontend/package.json");
  const frontendPackageCheck = parsePackageDependencies(
    frontendPackage,
    simpleInput.stageA.packageConfiguration.frontendDependencies,
  );
  if (!frontendPackageCheck.valid) return failure(frontendPackageCheck.code, [frontendPackageCheck.code]);
  if (simpleInput.contract.requiresBackend) {
    const backendPackage = orderedFiles.find((file) => file.path === "backend/package.json");
    const backendPackageCheck = parsePackageDependencies(
      backendPackage,
      simpleInput.stageA.packageConfiguration.backendDependencies,
    );
    if (!backendPackageCheck.valid) return failure(backendPackageCheck.code, [backendPackageCheck.code]);
  }

  const totalBytes = orderedFiles.reduce((sum, file) => sum + Buffer.byteLength(file.content, "utf8"), 0);
  if (totalBytes > MAX_CANDIDATE_TOTAL_BYTES) return failure("CANDIDATE_SIZE_EXCEEDED", ["CANDIDATE_SIZE_EXCEEDED"]);

  const candidate = {
    schemaVersion: 1,
    project: cloneValue(simpleInput.stageA.project),
    files: orderedFiles.map((file) => ({
      path: file.path,
      language: file.language,
      content: file.content,
    })),
    ...(Array.isArray(simpleInput.stageA.designProfiles) ? { designProfiles: cloneValue(simpleInput.stageA.designProfiles) } : {}),
    ...(Array.isArray(simpleInput.stageA.pageOwnership) ? { pageOwnership: cloneValue(simpleInput.stageA.pageOwnership) } : {}),
    ...(isPlainObject(simpleInput.stageA.visualSpecification) ? { visualSpecification: cloneValue(simpleInput.stageA.visualSpecification) } : {}),
    ...(Object.prototype.hasOwnProperty.call(simpleInput.stageA, "layoutIslands")
      ? { layoutIslands: cloneValue(simpleInput.stageA.layoutIslands) }
      : {}),
  };
  return { valid: true, value: candidate };
}

module.exports = {
  MAX_CANDIDATE_FILES,
  MAX_CANDIDATE_TOTAL_BYTES,
  buildCanonicalCandidate,
  validateSimpleGenerationInputShape: validateInputShape,
};
