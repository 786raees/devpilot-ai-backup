const { REQUIRED_ENTRYPOINT_FILE_GROUPS } = require("../schemas/projectContract");
const { ALLOWED_LANGUAGES } = require("../schemas/generatedProjectSchema");
const { generationPlanRequiresBackend } = require("../planning/generationPlan");
const { validateGeneratedPath } = require("../validators/pathValidator");

const MAX_BACKEND_FILES = 80;
const MAX_BACKEND_TOTAL_BYTES = 3 * 1024 * 1024;
const MAX_DIAGNOSTICS = 24;
const MAX_FILE_DEPENDENCIES = 80;
const MAX_ASSET_IDS = 20;
const MAX_PURPOSE_LENGTH = 240;

const BACKEND_PACKAGE_PATH = "backend/package.json";
const BACKEND_ENTRYPOINT_GROUPS = Object.freeze({
  server: REQUIRED_ENTRYPOINT_FILE_GROUPS[2],
  app: REQUIRED_ENTRYPOINT_FILE_GROUPS[3],
});

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function boundedPath(value) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 180) : null;
}

function addDiagnostic(diagnostics, blockingDiagnostics, blocking, code, path, reason, details = {}) {
  const item = {
    code,
    path: boundedPath(path) || "manifest",
    reason,
    ...(blocking ? {} : { severity: "advisory" }),
    ...details,
  };
  const isDuplicate = diagnostics.some((diagnostic) => JSON.stringify(diagnostic) === JSON.stringify(item))
    || blockingDiagnostics.some((diagnostic) => JSON.stringify(diagnostic) === JSON.stringify(item));
  if (isDuplicate) return;
  if (blocking) blockingDiagnostics.push(item);
  if (diagnostics.length < MAX_DIAGNOSTICS) {
    diagnostics.push(item);
    return;
  }
  if (!blocking) return;
  const advisoryIndex = diagnostics.findIndex((diagnostic) => diagnostic.severity === "advisory");
  if (advisoryIndex >= 0) diagnostics[advisoryIndex] = item;
}

function hasRequiredFileKeys(file) {
  const required = ["path", "language", "purpose", "dependencies", "assetIds"];
  const allowed = new Set([...required, "content"]);
  return isPlainObject(file)
    && required.every((key) => Object.prototype.hasOwnProperty.call(file, key))
    && Object.keys(file).every((key) => allowed.has(key));
}

function normalizeManifestFiles(manifest, diagnostics, blockingDiagnostics) {
  if (!isPlainObject(manifest) || !Array.isArray(manifest.files) || !manifest.files.length) {
    addDiagnostic(diagnostics, blockingDiagnostics, true, "BACKEND_MANIFEST_FILES_INVALID", "manifest.files", "The backend selector requires a non-empty validated manifest file list.");
    return { files: [], byPath: new Map(), duplicatePathKeys: new Set(), totalBytes: 0 };
  }

  const files = [];
  const byPath = new Map();
  const duplicatePathKeys = new Set();
  let totalBytes = 0;

  manifest.files.forEach((file, index) => {
    const filePath = `manifest.files[${index}]`;
    if (!hasRequiredFileKeys(file)) {
      addDiagnostic(diagnostics, blockingDiagnostics, true, "BACKEND_MANIFEST_FILE_INVALID", filePath, "Manifest file entries must contain only the validated path, language, purpose, dependencies, and assetIds fields.");
      return;
    }

    const pathResult = validateGeneratedPath(file.path);
    if (!pathResult.valid) {
      addDiagnostic(diagnostics, blockingDiagnostics, true, "BACKEND_MANIFEST_PATH_INVALID", file.path, "A manifest file path is unsafe or outside the supported project roots.");
      return;
    }
    const path = pathResult.normalizedPath;
    const key = path.toLowerCase();
    if (byPath.has(key)) {
      duplicatePathKeys.add(key);
      addDiagnostic(diagnostics, blockingDiagnostics, true, "BACKEND_MANIFEST_PATH_AMBIGUOUS", path, "Manifest paths that differ only by case cannot be resolved safely.");
      return;
    }

    if (typeof file.language !== "string" || !ALLOWED_LANGUAGES.has(file.language.trim().toLowerCase())) {
      addDiagnostic(diagnostics, blockingDiagnostics, true, "BACKEND_MANIFEST_LANGUAGE_INVALID", path, "Manifest file language must use an allowed language identifier.");
    }
    if (typeof file.purpose !== "string" || !file.purpose.trim() || file.purpose.length > MAX_PURPOSE_LENGTH) {
      addDiagnostic(diagnostics, blockingDiagnostics, true, "BACKEND_MANIFEST_PURPOSE_INVALID", path, "Manifest file purpose must be a bounded non-empty string.");
    }
    if (!Array.isArray(file.dependencies) || file.dependencies.length > MAX_FILE_DEPENDENCIES
      || file.dependencies.some((dependency) => typeof dependency !== "string" || !dependency.trim())) {
      addDiagnostic(diagnostics, blockingDiagnostics, true, "BACKEND_MANIFEST_DEPENDENCIES_INVALID", path, "Manifest dependencies must be a bounded array of non-empty paths.");
    }
    if (!Array.isArray(file.assetIds) || file.assetIds.length > MAX_ASSET_IDS
      || file.assetIds.some((assetId) => typeof assetId !== "string" || !assetId.trim())) {
      addDiagnostic(diagnostics, blockingDiagnostics, true, "BACKEND_MANIFEST_ASSETS_INVALID", path, "Manifest assetIds must be a bounded array of non-empty identifiers.");
    }
    if (Object.prototype.hasOwnProperty.call(file, "content")) {
      if (typeof file.content !== "string") {
        addDiagnostic(diagnostics, blockingDiagnostics, true, "BACKEND_MANIFEST_CONTENT_INVALID", path, "Optional declared file content must be a string.");
      } else {
        totalBytes += Buffer.byteLength(file.content, "utf8");
      }
    }

    const normalized = {
      ...file,
      path,
      dependencies: Array.isArray(file.dependencies) ? [...file.dependencies] : file.dependencies,
      assetIds: Array.isArray(file.assetIds) ? [...file.assetIds] : file.assetIds,
    };
    files.push({ file: normalized, index, key });
    byPath.set(key, normalized);
  });

  return { files, byPath, duplicatePathKeys, totalBytes };
}

function findExactPath(filesByPath, path) {
  return filesByPath.get(path.toLowerCase())?.path === path ? path : null;
}

function resolveBackendDependencies(entries, byPath, diagnostics, blockingDiagnostics) {
  const dependencyMap = new Map();
  const backendEntries = entries.filter(({ file }) => file.path.startsWith("backend/"));

  for (const entry of backendEntries) {
    const dependencies = Array.isArray(entry.file.dependencies) ? entry.file.dependencies : [];
    const resolved = [];
    for (const rawDependency of dependencies) {
      const dependency = rawDependency.trim();
      const dependencyResult = validateGeneratedPath(dependency);
      if (!dependencyResult.valid) {
        addDiagnostic(diagnostics, blockingDiagnostics, true, "BACKEND_DEPENDENCY_INVALID", entry.file.path, "A backend dependency is not a safe project-relative path.");
        continue;
      }
      const dependencyKey = dependencyResult.normalizedPath.toLowerCase();
      const dependencyFile = byPath.get(dependencyKey);
      if (!dependencyFile) {
        addDiagnostic(diagnostics, blockingDiagnostics, true, "BACKEND_DEPENDENCY_MISSING", entry.file.path, "A declared backend dependency is missing from the manifest.", { dependency: boundedPath(dependencyResult.normalizedPath) });
        continue;
      }
      if (dependencyFile.path.toLowerCase() !== dependencyKey) {
        addDiagnostic(diagnostics, blockingDiagnostics, true, "BACKEND_DEPENDENCY_AMBIGUOUS", entry.file.path, "A backend dependency could not be matched to a canonical manifest path.", { dependency: boundedPath(dependency) });
        continue;
      }
      if (!dependencyFile.path.startsWith("backend/")) {
        const code = dependencyFile.path.startsWith("frontend/")
          ? "BACKEND_FRONTEND_DEPENDENCY_UNRESOLVED"
          : "BACKEND_SHARED_DEPENDENCY_UNRESOLVED";
        addDiagnostic(diagnostics, blockingDiagnostics, true, code, entry.file.path, "Backend selection cannot silently include a dependency outside the backend scope.", { dependency: boundedPath(dependencyFile.path) });
        continue;
      }
      resolved.push(dependencyFile.path);
    }
    dependencyMap.set(entry.file.path.toLowerCase(), [...new Set(resolved)]);
  }

  return { backendEntries, dependencyMap };
}

function topologicalBackendOrder(backendEntries, dependencyMap, diagnostics, blockingDiagnostics) {
  const byKey = new Map(backendEntries.map((entry) => [entry.file.path.toLowerCase(), entry]));
  const indegree = new Map(backendEntries.map((entry) => [entry.file.path.toLowerCase(), 0]));
  const dependents = new Map(backendEntries.map((entry) => [entry.file.path.toLowerCase(), []]));

  for (const entry of backendEntries) {
    const ownerKey = entry.file.path.toLowerCase();
    for (const dependency of dependencyMap.get(ownerKey) || []) {
      const dependencyKey = dependency.toLowerCase();
      if (!byKey.has(dependencyKey)) continue;
      indegree.set(ownerKey, indegree.get(ownerKey) + 1);
      dependents.get(dependencyKey).push(ownerKey);
    }
  }

  const sortByManifestOrder = (left, right) => byKey.get(left).index - byKey.get(right).index;
  const ready = [...indegree.entries()].filter(([, degree]) => degree === 0).map(([key]) => key).sort(sortByManifestOrder);
  const orderedKeys = [];
  while (ready.length) {
    const key = ready.shift();
    orderedKeys.push(key);
    for (const dependent of dependents.get(key) || []) {
      const nextDegree = indegree.get(dependent) - 1;
      indegree.set(dependent, nextDegree);
      if (nextDegree === 0) {
        ready.push(dependent);
        ready.sort(sortByManifestOrder);
      }
    }
  }

  if (orderedKeys.length !== backendEntries.length) {
    const cyclePaths = backendEntries
      .filter((entry) => !orderedKeys.includes(entry.file.path.toLowerCase()))
      .sort((left, right) => left.index - right.index)
      .map((entry) => entry.file.path)
      .slice(0, 12);
    addDiagnostic(diagnostics, blockingDiagnostics, true, "BACKEND_DEPENDENCY_CYCLE", "manifest.files", "Backend file dependencies must form an acyclic graph.", { cyclePaths });
    return [];
  }

  return orderedKeys.map((key) => byKey.get(key).file);
}

function collectReachableBackendPaths(entrypointPaths, dependencyMap) {
  const reachable = new Set();
  const visit = (path) => {
    const key = path.toLowerCase();
    if (reachable.has(key)) return;
    reachable.add(key);
    for (const dependency of dependencyMap.get(key) || []) visit(dependency);
  };
  entrypointPaths.filter(Boolean).forEach(visit);
  return reachable;
}

function selectRequiredEntrypoints(byPath) {
  const selectGroup = (group) => group.filter((path) => findExactPath(byPath, path));
  return {
    package: findExactPath(byPath, BACKEND_PACKAGE_PATH),
    server: selectGroup(BACKEND_ENTRYPOINT_GROUPS.server),
    app: selectGroup(BACKEND_ENTRYPOINT_GROUPS.app),
  };
}

function cloneSelectedFile(file) {
  return {
    ...file,
    ...(Array.isArray(file.dependencies) ? { dependencies: [...file.dependencies] } : {}),
    ...(Array.isArray(file.assetIds) ? { assetIds: [...file.assetIds] } : {}),
  };
}

function buildBackendStageSelection({ manifest, generationPlan = null, maxFiles = MAX_BACKEND_FILES, maxTotalBytes = MAX_BACKEND_TOTAL_BYTES } = {}) {
  const diagnostics = [];
  const blocking = [];
  const add = (code, path, reason, details) => {
    addDiagnostic(diagnostics, blocking, true, code, path, reason, details);
  };
  const addAdvisory = (code, path, reason, details) => addDiagnostic(diagnostics, blocking, false, code, path, reason, details);
  const effectiveMaxFiles = Number.isInteger(maxFiles) && maxFiles > 0
    ? Math.min(maxFiles, MAX_BACKEND_FILES)
    : MAX_BACKEND_FILES;
  const effectiveMaxBytes = Number.isInteger(maxTotalBytes) && maxTotalBytes > 0
    ? Math.min(maxTotalBytes, MAX_BACKEND_TOTAL_BYTES)
    : MAX_BACKEND_TOTAL_BYTES;

  const planBackendRequirement = generationPlanRequiresBackend(generationPlan);
  if (planBackendRequirement === false) {
    return createSelectionResult({
      valid: true,
      status: "skipped",
      diagnostics: [],
      blocking: [],
      files: [],
      requiredEntrypoints: { package: null, server: [], app: [] },
      declaredCount: Array.isArray(manifest?.files) ? manifest.files.length : 0,
      backendCount: 0,
      totalBytes: 0,
      maxFiles: effectiveMaxFiles,
      maxTotalBytes: effectiveMaxBytes,
      skipped: true,
    });
  }

  if (!isPlainObject(manifest)) {
    add("BACKEND_MANIFEST_INVALID", "manifest", "Backend selection requires an object manifest that has already passed manifest validation.");
    return createSelectionResult({ diagnostics, blocking, files: [], requiredEntrypoints: { package: null, server: [], app: [] }, declaredCount: 0, backendCount: 0, totalBytes: 0 });
  }

  const normalized = normalizeManifestFiles(manifest, diagnostics, blocking);
  normalized.files.forEach((entry) => {
    if (diagnostics.some((item) => item.code === "BACKEND_MANIFEST_PATH_AMBIGUOUS" && item.path === entry.file.path)) return;
  });
  const backendEntries = normalized.files.filter(({ file }) => file.path.startsWith("backend/"));
  const requiredEntrypoints = selectRequiredEntrypoints(normalized.byPath);
  const requiredEntryPaths = [requiredEntrypoints.package, ...requiredEntrypoints.server, ...requiredEntrypoints.app].filter(Boolean);

  if (!requiredEntrypoints.package) add("BACKEND_PACKAGE_MISSING", BACKEND_PACKAGE_PATH, "The backend package configuration is required for an independent backend selection.");
  if (requiredEntrypoints.server.length === 0) add("BACKEND_SERVER_ENTRYPOINT_MISSING", BACKEND_ENTRYPOINT_GROUPS.server.join(" or "), "One canonical backend server entrypoint is required.");
  if (requiredEntrypoints.server.length > 1) add("BACKEND_SERVER_ENTRYPOINT_AMBIGUOUS", BACKEND_ENTRYPOINT_GROUPS.server.join(" or "), "Only one backend server entrypoint variant may be selected.");
  if (requiredEntrypoints.app.length === 0) add("BACKEND_APP_ENTRYPOINT_MISSING", BACKEND_ENTRYPOINT_GROUPS.app.join(" or "), "One canonical backend app entrypoint is required.");
  if (requiredEntrypoints.app.length > 1) add("BACKEND_APP_ENTRYPOINT_AMBIGUOUS", BACKEND_ENTRYPOINT_GROUPS.app.join(" or "), "Only one backend app entrypoint variant may be selected.");
  if (backendEntries.length > effectiveMaxFiles) add("BACKEND_FILE_LIMIT_EXCEEDED", "manifest.files", `The backend selection contains ${backendEntries.length} files, exceeding the limit of ${effectiveMaxFiles}.`);
  const dependencyResult = resolveBackendDependencies(normalized.files, normalized.byPath, diagnostics, blocking);
  const backendPathSet = new Set(dependencyResult.backendEntries.map((entry) => entry.file.path.toLowerCase()));
  const selectedBackendPaths = new Set(backendPathSet);
  const backendContentBytes = dependencyResult.backendEntries.reduce((total, entry) => (
    typeof entry.file.content === "string" ? total + Buffer.byteLength(entry.file.content, "utf8") : total
  ), 0);
  if (backendContentBytes > effectiveMaxBytes) add("BACKEND_TOTAL_SIZE_EXCEEDED", "manifest.files", `Declared backend content exceeds the limit of ${effectiveMaxBytes} bytes.`);
  requiredEntryPaths.forEach((path) => {
    if (!backendPathSet.has(path.toLowerCase())) add("BACKEND_REQUIRED_FILE_SCOPE_INVALID", path, "A required backend entrypoint must be declared under the backend project scope.");
  });

  const reachable = collectReachableBackendPaths(
    [...requiredEntrypoints.server, ...requiredEntrypoints.app],
    dependencyResult.dependencyMap,
  );
  const unreachableBackendPaths = dependencyResult.backendEntries
    .filter((entry) => entry.file.path !== BACKEND_PACKAGE_PATH && !reachable.has(entry.file.path.toLowerCase()))
    .sort((left, right) => left.index - right.index)
    .map((entry) => entry.file.path);
  unreachableBackendPaths.forEach((path) => addAdvisory(
    "BACKEND_FILE_UNREACHABLE_INCLUDED",
    path,
    "The declared backend file is not reachable from a canonical entrypoint; it remains selected because backend-owned manifest files are authoritative.",
  ));

  const orderedFiles = topologicalBackendOrder(dependencyResult.backendEntries, dependencyResult.dependencyMap, diagnostics, blocking);
  const valid = blocking.length === 0 && diagnostics.every((item) => item.severity === "advisory");
  const files = valid ? orderedFiles.map(cloneSelectedFile) : [];
  return createSelectionResult({
    valid,
    diagnostics,
    blocking,
    files,
    requiredEntrypoints,
    declaredCount: normalized.files.length,
    backendCount: dependencyResult.backendEntries.length,
    totalBytes: backendContentBytes,
    reachableBackendPaths: [...reachable].filter((path) => selectedBackendPaths.has(path)),
    unreachableBackendPaths,
    maxFiles: effectiveMaxFiles,
    maxTotalBytes: effectiveMaxBytes,
  });
}

function createSelectionResult({
  valid = false,
  diagnostics = [],
  blocking = [],
  files = [],
  requiredEntrypoints,
  declaredCount = 0,
  backendCount = 0,
  totalBytes = 0,
  reachableBackendPaths = [],
  unreachableBackendPaths = [],
  maxFiles = MAX_BACKEND_FILES,
  maxTotalBytes = MAX_BACKEND_TOTAL_BYTES,
  skipped = false,
} = {}) {
  const selectedPaths = files.map((file) => file.path);
  return {
    valid,
    status: valid ? "ready" : "blocked",
    ...(skipped ? { status: "skipped", skipped: true } : {}),
    files,
    selectedPaths,
    requiredEntrypoints,
    diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
    counts: {
      declaredFiles: declaredCount,
      declaredBackendFiles: backendCount,
      selectedFiles: files.length,
      reachableBackendFiles: reachableBackendPaths.length,
      unreachableBackendFiles: unreachableBackendPaths.length,
      declaredContentBytes: totalBytes,
      maxFiles,
      maxTotalBytes,
    },
    reachableBackendPaths: [...reachableBackendPaths],
    unreachableBackendPaths: [...unreachableBackendPaths],
    blockingDiagnostics: blocking.slice(0, MAX_DIAGNOSTICS),
  };
}

function createSkippedBackendStageSelection({ manifest, maxFiles = MAX_BACKEND_FILES, maxTotalBytes = MAX_BACKEND_TOTAL_BYTES } = {}) {
  return createSelectionResult({
    valid: true,
    skipped: true,
    files: [],
    requiredEntrypoints: { package: null, server: [], app: [] },
    declaredCount: Array.isArray(manifest?.files) ? manifest.files.length : 0,
    backendCount: 0,
    totalBytes: 0,
    maxFiles,
    maxTotalBytes,
  });
}

module.exports = {
  BACKEND_ENTRYPOINT_GROUPS,
  BACKEND_PACKAGE_PATH,
  MAX_BACKEND_FILES,
  MAX_BACKEND_TOTAL_BYTES,
  MAX_DIAGNOSTICS,
  buildBackendStageSelection,
  createSkippedBackendStageSelection,
};
