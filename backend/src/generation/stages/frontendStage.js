const { validateDesignSystemArtifact } = require("../contracts/designSystemArtifact");
const { normalizeIntegrationContract } = require("../contracts/integrationContract");
const { randomUUID } = require("node:crypto");

const MAX_FRONTEND_FILES = 80;
const MAX_PAGES = 12;
const MAX_DIAGNOSTICS = 24;
const FRONTEND_REQUIRED_PATHS = Object.freeze([
  "frontend/package.json",
  "frontend/index.html",
]);
const FRONTEND_ENTRYPOINT_GROUPS = Object.freeze([
  Object.freeze(["frontend/src/main.jsx", "frontend/src/main.tsx"]),
  Object.freeze(["frontend/src/App.jsx", "frontend/src/App.tsx"]),
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function boundedString(value, limit = 240) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : null;
}

function diagnostic(code, path, reason, details = {}) {
  return { code, path: boundedString(path, 180), reason: boundedString(reason, 320), ...details };
}

function safeIntegrationContractDiagnostics(diagnostics) {
  return (Array.isArray(diagnostics) ? diagnostics : [])
    .slice(0, MAX_DIAGNOSTICS)
    .map((item) => diagnostic(
      typeof item?.code === "string" ? item.code : "INVALID_INTEGRATION_CONTRACT",
      typeof item?.path === "string"
        ? `integrationContract.${item.path.replace(/[^A-Za-z0-9_.[\]-]/g, "_")}`
        : "integrationContract",
      "The explicit frontend integration contract failed bounded validation.",
    ));
}

function unresolvedContextContract(context = {}) {
  const source = context?.integrationContract;
  if (!isPlainObject(source)) return null;
  try {
    const normalized = normalizeIntegrationContract(source).contract;
    if (!normalized) return null;
    const unresolvedCapabilities = normalized.capabilities.filter((item) => item.status === "unresolved");
    if (!unresolvedCapabilities.length && !normalized.unresolved.length) return null;
    return normalizeIntegrationContract({
      version: normalized.version,
      capabilities: unresolvedCapabilities,
      endpoints: [],
      models: [],
      environment: { frontend: [], server: [] },
      unresolved: normalized.unresolved,
    }).contract;
  } catch {
    return null;
  }
}

function normalizeFrontendStageContract({ integrationContract, context } = {}) {
  const hasExplicitContract = integrationContract !== undefined && integrationContract !== null;
  if (!hasExplicitContract) {
    return {
      valid: true,
      explicit: false,
      contract: unresolvedContextContract(context),
      diagnostics: [],
    };
  }
  try {
    const normalized = normalizeIntegrationContract(integrationContract);
    if (normalized.contract) {
      return { valid: true, explicit: true, contract: normalized.contract, diagnostics: [] };
    }
    return {
      valid: false,
      explicit: true,
      contract: null,
      diagnostics: safeIntegrationContractDiagnostics(normalized.diagnostics),
    };
  } catch {
    return {
      valid: false,
      explicit: true,
      contract: null,
      diagnostics: [diagnostic(
        "INVALID_INTEGRATION_CONTRACT",
        "integrationContract",
        "The explicit frontend integration contract could not be safely normalized.",
      )],
    };
  }
}

function normalizePath(value) {
  return typeof value === "string" ? value.trim().replace(/\\/g, "/") : "";
}

function isFrontendPath(path) {
  return path === "frontend/package.json"
    || path === "frontend/index.html"
    || path.startsWith("frontend/src/");
}

function isFrontendStageFile(file) {
  return isPlainObject(file) && typeof file.path === "string" && isFrontendPath(normalizePath(file.path));
}

function addUnique(list, value, limit = MAX_DIAGNOSTICS) {
  if (list.length >= limit || !value || list.some((item) => JSON.stringify(item) === JSON.stringify(value))) return;
  list.push(value);
}

function addPriorityDiagnostic(list, value) {
  if (!value || list.some((item) => JSON.stringify(item) === JSON.stringify(value))) return;
  if (list.length < MAX_DIAGNOSTICS) {
    list.push(value);
    return;
  }
  list[MAX_DIAGNOSTICS - 1] = value;
}

function buildPathIndex(files, diagnostics) {
  const byPath = new Map();
  for (const file of Array.isArray(files) ? files : []) {
    const path = normalizePath(file?.path);
    if (!path) {
      addUnique(diagnostics, diagnostic("FRONTEND_FILE_PATH_INVALID", "manifest.files", "Every frontend stage file needs a project-relative path."));
      continue;
    }
    const key = path.toLowerCase();
    if (byPath.has(key)) {
      addUnique(diagnostics, diagnostic("FRONTEND_FILE_PATH_AMBIGUOUS", path, "Manifest paths that differ only by case cannot be selected safely."));
      continue;
    }
    byPath.set(key, { ...file, path });
  }
  return byPath;
}

function buildOwnershipIndex(pageOwnership, manifestPaths, requestedPageNames, diagnostics) {
  const byPath = new Map();
  if (!Array.isArray(pageOwnership)) {
    addUnique(diagnostics, diagnostic("FRONTEND_OWNERSHIP_MISSING", "pageOwnership", "Frontend stage selection requires explicit page ownership metadata."));
    return byPath;
  }
  for (const entry of pageOwnership) {
    if (!isPlainObject(entry) || Object.keys(entry).length !== 3
      || typeof entry.path !== "string" || !["page", "shared"].includes(entry.role)
      || !Array.isArray(entry.pages) || !entry.pages.length) {
      addUnique(diagnostics, diagnostic("FRONTEND_OWNERSHIP_INVALID", "pageOwnership", "Ownership entries must contain one path, role, and non-empty pages list."));
      continue;
    }
    const path = normalizePath(entry.path);
    const key = path.toLowerCase();
    if (!manifestPaths.has(key) || !isFrontendPath(path)) {
      addUnique(diagnostics, diagnostic("FRONTEND_OWNERSHIP_INVALID", path, "Frontend ownership must reference a declared frontend file."));
      continue;
    }
    if (byPath.has(key)) {
      addUnique(diagnostics, diagnostic("FRONTEND_OWNERSHIP_AMBIGUOUS", path, "A frontend file cannot have multiple ownership entries."));
      continue;
    }
    const pages = [...new Set(entry.pages
      .filter((page) => typeof page === "string" && page.trim())
      .map((page) => page.trim()))];
    const requestedPageKeys = new Set(requestedPageNames.map((page) => page.toLowerCase()));
    if (!pages.length || (requestedPageKeys.size && pages.some((page) => !requestedPageKeys.has(page.toLowerCase())))
      || (entry.role === "page" && pages.length > 1)) {
      addUnique(diagnostics, diagnostic("FRONTEND_OWNERSHIP_AMBIGUOUS", path, "A page-owned file must resolve to one page; shared files must be explicitly shared."));
      continue;
    }
    byPath.set(key, { path, role: entry.role, pages });
  }
  return byPath;
}

function buildDependencyClosure(seedFiles, byPath, diagnostics) {
  const selected = new Map(seedFiles.map((file) => [normalizePath(file.path).toLowerCase(), file]));
  const unresolvedBackendDependencies = [];
  const queue = [...selected.values()];
  for (const file of queue) {
    const dependencies = Array.isArray(file.dependencies) ? file.dependencies : [];
    for (const dependencyValue of dependencies) {
      const dependency = normalizePath(dependencyValue);
      const dependencyKey = dependency.toLowerCase();
      const resolved = byPath.get(dependencyKey);
      if (!dependency || !resolved) {
        const unresolved = dependency.startsWith("backend/") ? unresolvedBackendDependencies : null;
        if (unresolved) unresolved.push(dependency);
        addUnique(diagnostics, diagnostic(
          unresolved ? "FRONTEND_BACKEND_DEPENDENCY_UNRESOLVED" : "FRONTEND_DEPENDENCY_UNRESOLVED",
          file.path,
          unresolved
            ? "Frontend files cannot depend on an unavailable backend source file."
            : "A frontend dependency is missing from the accepted manifest and cannot be guessed.",
          { dependency: boundedString(dependency, 180) },
        ));
        continue;
      }
      if (!isFrontendPath(resolved.path)) {
        unresolvedBackendDependencies.push(resolved.path);
        addUnique(diagnostics, diagnostic("FRONTEND_BACKEND_DEPENDENCY_UNRESOLVED", file.path, "Frontend stage excludes backend-only dependencies; use an explicit integration contract instead.", { dependency: boundedString(resolved.path, 180) }));
        continue;
      }
      const key = resolved.path.toLowerCase();
      if (!selected.has(key)) {
        selected.set(key, resolved);
        queue.push(resolved);
      }
    }
  }
  return { selected: [...selected.values()], unresolvedBackendDependencies: [...new Set(unresolvedBackendDependencies)].slice(0, 12) };
}

function buildPageCoverage(artifact, requestedPages, ownershipByPath, selectedFiles, diagnostics) {
  const selectedPaths = new Set(selectedFiles.map((file) => normalizePath(file.path).toLowerCase()));
  const pages = Array.isArray(artifact?.pages) ? artifact.pages : [];
  const pageCoverage = [];
  const orderedPages = requestedPages.length
    ? requestedPages.map((name) => pages.find((page) => page.page.toLowerCase() === name.toLowerCase())).filter(Boolean)
    : pages;
  for (const page of orderedPages) {
    const ownerFiles = [...ownershipByPath.values()]
      .filter((ownership) => ownership.pages.some((name) => name.toLowerCase() === page.page.toLowerCase()))
      .map((ownership) => ownership.path)
      .filter((path) => selectedPaths.has(path.toLowerCase()));
    if (!ownerFiles.some((path) => ownershipByPath.get(path.toLowerCase())?.role === "page")) {
      addUnique(diagnostics, diagnostic("FRONTEND_PAGE_OWNER_MISSING", `pages.${page.page}`, "Every requested page needs a selected page-owned renderer."));
    }
    pageCoverage.push({
      page: page.page,
      ownerFiles: ownerFiles.slice(0, MAX_FRONTEND_FILES),
      sectionIds: page.sections.map((section) => section.id).slice(0, 12),
    });
  }
  return pageCoverage;
}

function validateGeneratedFrontendOutput(files, selection) {
  const diagnostics = [];
  const expectedFiles = new Map((Array.isArray(selection?.files) ? selection.files : [])
    .map((file) => [normalizePath(file?.path), file]));
  const generatedPaths = new Set();

  if (!Array.isArray(files) || !files.length) {
    addUnique(diagnostics, diagnostic("FRONTEND_STAGE_OUTPUT_EMPTY", "files", "A successful frontend stage must generate every selected frontend file."));
  } else {
    for (const file of files) {
      const path = normalizePath(file?.path);
      const pathKey = path.toLowerCase();
      if (!isFrontendPath(path) || !expectedFiles.has(path) || generatedPaths.has(pathKey)) {
        addUnique(diagnostics, diagnostic(
          generatedPaths.has(pathKey) ? "FRONTEND_STAGE_OUTPUT_DUPLICATE" : "FRONTEND_STAGE_OUTPUT_UNEXPECTED",
          path || "files",
          "Frontend stage output must contain exactly the selected frontend paths once.",
        ));
      }
      if (expectedFiles.has(path) && typeof file?.content !== "string") {
        addUnique(diagnostics, diagnostic("FRONTEND_STAGE_OUTPUT_INVALID", path, "Every selected frontend file must contain source content."));
      } else if (expectedFiles.has(path) && !file.content.trim()) {
        addUnique(diagnostics, diagnostic("FRONTEND_STAGE_OUTPUT_EMPTY", path, "Every selected frontend file must contain non-empty source content."));
      }
      generatedPaths.add(pathKey);
    }
  }

  for (const expectedPath of expectedFiles.keys()) {
    if (!generatedPaths.has(expectedPath.toLowerCase())) {
      addUnique(diagnostics, diagnostic("FRONTEND_STAGE_OUTPUT_MISSING", expectedPath, "Every selected frontend file must be returned by the stage."));
    }
  }

  const pageCoverage = Array.isArray(selection?.pageCoverage) ? selection.pageCoverage : [];
  if (!pageCoverage.length) {
    addUnique(diagnostics, diagnostic("FRONTEND_STAGE_PAGE_COVERAGE_INVALID", "pageCoverage", "A successful frontend stage must report coverage for every selected page."));
  }
  for (const page of pageCoverage) {
    const ownerFiles = Array.isArray(page?.ownerFiles) ? page.ownerFiles : [];
    if (!ownerFiles.length) {
      addUnique(diagnostics, diagnostic("FRONTEND_STAGE_PAGE_COVERAGE_INVALID", `pages.${boundedString(page?.page, 120) || "unknown"}`, "Every selected page needs a generated page-owned renderer."));
      continue;
    }
    for (const ownerPath of ownerFiles) {
      if (!generatedPaths.has(normalizePath(ownerPath).toLowerCase())) {
        addUnique(diagnostics, diagnostic("FRONTEND_STAGE_PAGE_FILE_MISSING", ownerPath, "Every page-owned renderer must be present in the generated frontend output."));
      }
    }
  }

  return { valid: diagnostics.length === 0, diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS) };
}

function buildFrontendStageSelection({ manifest, designSystemArtifact, requestedPages = [] } = {}) {
  const diagnostics = [];
  if (!isPlainObject(manifest)) {
    return { valid: false, files: [], pageCoverage: [], frontendAssetAssignments: [], unresolvedBackendDependencies: [], diagnostics: [diagnostic("FRONTEND_MANIFEST_INVALID", "manifest", "Frontend stage selection requires an accepted manifest.")] };
  }
  const pages = Array.isArray(requestedPages)
    ? [...new Set(requestedPages.filter((page) => typeof page === "string" && page.trim()).map((page) => page.trim()))]
    : [];
  const artifactCheck = validateDesignSystemArtifact(designSystemArtifact, { requestedPages: pages, showcaseMode: false });
  if (!artifactCheck.valid) {
    artifactCheck.diagnostics.forEach((item) => addUnique(diagnostics, { ...item }));
    return {
      valid: false,
      files: [],
      requestedPages: pages,
      pageCoverage: [],
      frontendAssetAssignments: [],
      unresolvedBackendDependencies: [],
      ownership: [],
      designSystemArtifact,
      diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
    };
  }
  const pathIndex = buildPathIndex(manifest.files, diagnostics);
  const frontendFiles = [...pathIndex.values()].filter(isFrontendStageFile);
  const selectedRequired = FRONTEND_REQUIRED_PATHS.every((path) => pathIndex.has(path.toLowerCase()));
  if (!selectedRequired) addUnique(diagnostics, diagnostic("FRONTEND_REQUIRED_FILE_MISSING", "manifest.files", "The frontend stage requires its package and HTML shell files."));
  for (const group of FRONTEND_ENTRYPOINT_GROUPS) {
    if (!group.some((path) => pathIndex.has(path.toLowerCase()))) {
      addUnique(diagnostics, diagnostic("FRONTEND_ENTRYPOINT_MISSING", group.join(" or "), "The frontend stage requires one declared entrypoint from each supported group."));
    }
  }
  const artifactPageNames = Array.isArray(designSystemArtifact?.pages)
    ? designSystemArtifact.pages.map((page) => page?.page).filter((page) => typeof page === "string")
    : [];
  const ownershipPageNames = pages.length ? pages : artifactPageNames;
  const normalizedOwnershipByPath = buildOwnershipIndex(
    manifest.pageOwnership,
    new Set([...pathIndex.keys()]),
    ownershipPageNames,
    diagnostics,
  );
  const requestedPageKeys = new Set((pages.length ? pages : artifactPageNames).map((page) => page.toLowerCase()));
  const requiredSeeds = frontendFiles.filter((file) => FRONTEND_REQUIRED_PATHS.includes(file.path)
    || FRONTEND_ENTRYPOINT_GROUPS.some((group) => group.includes(file.path)));
  const ownedSeeds = frontendFiles.filter((file) => {
    const ownership = normalizedOwnershipByPath.get(file.path.toLowerCase());
    return ownership?.pages.some((page) => requestedPageKeys.has(page.toLowerCase()));
  });
  const seedFiles = [...new Map([...requiredSeeds, ...ownedSeeds]
    .map((file) => [file.path.toLowerCase(), file])).values()];
  const closure = buildDependencyClosure(seedFiles, pathIndex, diagnostics);
  const frontendClosureFiles = closure.selected.filter(isFrontendStageFile);
  if (frontendClosureFiles.length > MAX_FRONTEND_FILES) {
    addPriorityDiagnostic(diagnostics, diagnostic(
      "FRONTEND_FILE_LIMIT_EXCEEDED",
      "manifest.files",
      `The frontend dependency closure contains ${frontendClosureFiles.length} files, exceeding the limit of ${MAX_FRONTEND_FILES}.`,
    ));
  }
  const pageCoverage = buildPageCoverage(designSystemArtifact, pages, normalizedOwnershipByPath, closure.selected, diagnostics);
  if (pages.length && pageCoverage.length !== pages.length) {
    addUnique(diagnostics, diagnostic("FRONTEND_PAGE_COVERAGE_INVALID", "designSystemArtifact.pages", "The frontend stage must cover every requested page in the accepted artifact."));
  }

  const selectedAssetIds = new Set(closure.selected.flatMap((file) => Array.isArray(file.assetIds) ? file.assetIds : []));
  const media = Array.isArray(designSystemArtifact?.media) ? designSystemArtifact.media : [];
  const frontendAssetAssignments = media
    .filter((slot) => !slot.assetId || selectedAssetIds.has(slot.assetId))
    .map((slot) => ({
      page: slot.page,
      sectionId: slot.sectionId,
      assetId: slot.assetId,
      purpose: slot.purpose,
      placement: slot.placement,
      aspectRatio: slot.aspectRatio,
    }))
    .slice(0, 24);
  for (const slot of media.filter((item) => item?.assetId)) {
    const assignedFiles = closure.selected.filter((file) => Array.isArray(file.assetIds) && file.assetIds.includes(slot.assetId));
    if (!assignedFiles.length) {
      addUnique(diagnostics, diagnostic("FRONTEND_MEDIA_ASSIGNMENT_MISSING", `media.${slot.assetId}`, "Every authoritative media asset must remain assigned to a selected frontend file."));
      continue;
    }
    const authorized = assignedFiles.some((file) => {
      const ownership = normalizedOwnershipByPath.get(file.path.toLowerCase());
      return ownership?.pages.some((page) => page.toLowerCase() === slot.page.toLowerCase());
    });
    if (!authorized) addUnique(diagnostics, diagnostic("FRONTEND_MEDIA_OWNERSHIP_INVALID", `media.${slot.assetId}`, "Media assignments must intersect the assigned file ownership page."));
  }

  const orderedFiles = frontendClosureFiles.length > MAX_FRONTEND_FILES ? [] : frontendClosureFiles;
  return {
    valid: diagnostics.length === 0,
    files: orderedFiles,
    requestedPages: pages,
    pageCoverage,
    frontendAssetAssignments,
    unresolvedBackendDependencies: closure.unresolvedBackendDependencies,
    ownership: [...normalizedOwnershipByPath.values()].filter((entry) => orderedFiles.some((file) => file.path.toLowerCase() === entry.path.toLowerCase())),
    designSystemArtifact,
    diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
  };
}

function createFrontendStageResult({
  status = "blocked",
  files = [],
  selection = null,
  validation = {},
  diagnostics = [],
  unresolvedBackendDependencies = [],
  integrationContract = null,
  integrationContractValidation = { valid: true, explicit: false, diagnostics: [] },
  stageArtifact = null,
} = {}) {
  const normalizedStatus = ["success", "failed", "cancelled", "blocked"].includes(status) ? status : "failed";
  const boundedFiles = Array.isArray(files) && files.length <= MAX_FRONTEND_FILES ? files : [];
  const fileLimitDiagnostics = Array.isArray(files) && files.length > MAX_FRONTEND_FILES
    ? [diagnostic("FRONTEND_STAGE_FILES_INVALID", "files", `Frontend stage results cannot contain more than ${MAX_FRONTEND_FILES} files.`)]
    : [];
  return {
    version: 1,
    stage: "frontend",
    contractRole: "frontend-expectations",
    status: normalizedStatus,
    files: boundedFiles,
    ...(stageArtifact ? { stageArtifact } : {}),
    pageCoverage: Array.isArray(selection?.pageCoverage) ? selection.pageCoverage.slice(0, MAX_PAGES) : [],
    validation: {
      ...validation,
      selection: selection ? { valid: selection.valid, diagnostics: selection.diagnostics.slice(0, MAX_DIAGNOSTICS) } : { valid: false, diagnostics: [] },
      integrationContract: {
        valid: integrationContractValidation.valid === true,
        explicit: integrationContractValidation.explicit === true,
        diagnostics: Array.isArray(integrationContractValidation.diagnostics)
          ? integrationContractValidation.diagnostics.slice(0, MAX_DIAGNOSTICS)
          : [],
      },
    },
    integrationContract,
    diagnostics: [...(Array.isArray(diagnostics) ? diagnostics : []), ...fileLimitDiagnostics, ...(selection?.diagnostics || [])].slice(0, MAX_DIAGNOSTICS),
    unresolvedBackendDependencies: [...new Set([
      ...(Array.isArray(unresolvedBackendDependencies) ? unresolvedBackendDependencies : []),
      ...(selection?.unresolvedBackendDependencies || []),
    ])].filter((value) => typeof value === "string").slice(0, 12),
  };
}

function validateFrontendStageResult(result, { expectedFiles = [], expectedPages = [] } = {}) {
  const diagnostics = [];
  if (!isPlainObject(result) || result.version !== 1 || result.stage !== "frontend"
    || result.contractRole !== "frontend-expectations"
    || !["success", "failed", "cancelled", "blocked"].includes(result.status)) {
    diagnostics.push(diagnostic("FRONTEND_STAGE_RESULT_INVALID", "result", "Frontend stage results must use the bounded versioned result contract."));
    return { valid: false, diagnostics };
  }
  const hasIntegrationContract = result.integrationContract !== null && result.integrationContract !== undefined;
  let topLevelContractValid = !hasIntegrationContract;
  if (result.integrationContract !== null && result.integrationContract !== undefined) {
    try {
      const contractValidation = normalizeIntegrationContract(result.integrationContract);
      topLevelContractValid = Boolean(contractValidation.contract);
      if (!contractValidation.contract) {
        diagnostics.push(...safeIntegrationContractDiagnostics(contractValidation.diagnostics));
      }
    } catch {
      diagnostics.push(diagnostic(
        "FRONTEND_STAGE_INTEGRATION_CONTRACT_INVALID",
        "integrationContract",
        "The frontend stage integration contract could not be safely validated.",
      ));
    }
  }
  const contractMetadata = result.validation?.integrationContract;
  const hasContractMetadata = contractMetadata !== null && contractMetadata !== undefined;
  if (!hasContractMetadata) {
    if (hasIntegrationContract) {
      diagnostics.push(diagnostic(
        "FRONTEND_STAGE_CONTRACT_METADATA_INVALID",
        "validation.integrationContract",
        "A frontend integration contract must have matching validation metadata.",
      ));
    }
  } else if (!isPlainObject(contractMetadata)
    || typeof contractMetadata.valid !== "boolean"
    || typeof contractMetadata.explicit !== "boolean") {
    diagnostics.push(diagnostic(
      "FRONTEND_STAGE_CONTRACT_METADATA_INVALID",
      "validation.integrationContract",
      "Frontend integration-contract validation metadata is malformed or contradictory.",
    ));
  } else if (contractMetadata.valid !== topLevelContractValid
    || (!hasIntegrationContract && contractMetadata.explicit !== false)) {
    diagnostics.push(diagnostic(
      "FRONTEND_STAGE_CONTRACT_METADATA_INVALID",
      "validation.integrationContract",
      "Frontend integration-contract validation metadata must match the returned contract.",
    ));
  }
  if (!Array.isArray(result.files) || result.files.length > MAX_FRONTEND_FILES) {
    diagnostics.push(diagnostic("FRONTEND_STAGE_FILES_INVALID", "result.files", "Frontend stage files must be a bounded array."));
  } else {
    const paths = new Set();
    for (const file of result.files) {
      const path = normalizePath(file?.path);
      if (!isFrontendPath(path) || typeof file?.content !== "string" || !file.content.trim() || paths.has(path.toLowerCase())) {
        diagnostics.push(diagnostic("FRONTEND_STAGE_FILES_INVALID", path || "result.files", "Frontend stage results may contain only unique frontend files with source content."));
      }
      paths.add(path.toLowerCase());
    }
  }
  const hasFilesArray = Array.isArray(result.files);
  const hasPageCoverageArray = Array.isArray(result.pageCoverage);
  if (result.status === "success") {
    if (!hasFilesArray || !result.files.length) {
      diagnostics.push(diagnostic("FRONTEND_STAGE_RESULT_INVALID", "files", "A successful frontend stage must contain generated files."));
    }
    if (!hasPageCoverageArray || !result.pageCoverage.length) {
      diagnostics.push(diagnostic("FRONTEND_STAGE_RESULT_INVALID", "pageCoverage", "A successful frontend stage must contain page coverage."));
    }
    if (result.validation?.stagedGeneration?.valid !== true) {
      diagnostics.push(diagnostic("FRONTEND_STAGE_RESULT_INVALID", "validation.stagedGeneration", "A successful frontend stage must report successful staged-output validation."));
    }
  }
  if (Array.isArray(expectedFiles) && expectedFiles.length) {
    const expected = new Set(expectedFiles.map((file) => normalizePath(file?.path)));
    const actual = new Set(hasFilesArray ? result.files.map((file) => normalizePath(file?.path)) : []);
    if (expected.size !== actual.size || [...expected].some((path) => !actual.has(path))) {
      diagnostics.push(diagnostic("FRONTEND_STAGE_RESULT_INVALID", "files", "Generated frontend paths must exactly match the selected frontend paths."));
    }
  }
  if (Array.isArray(expectedPages) && expectedPages.length) {
    const actualPages = new Set(hasPageCoverageArray
      ? result.pageCoverage.map((page) => typeof page?.page === "string" ? page.page.toLowerCase() : "")
      : []);
    if (expectedPages.some((page) => !actualPages.has(page.toLowerCase())) || actualPages.size !== expectedPages.length) {
      diagnostics.push(diagnostic("FRONTEND_STAGE_RESULT_INVALID", "pageCoverage", "Generated frontend output must cover every requested page exactly once."));
    }
  }
  if (hasPageCoverageArray) {
    const generatedPathKeys = new Set(hasFilesArray
      ? result.files.map((file) => normalizePath(file?.path).toLowerCase())
      : []);
    for (const page of result.pageCoverage) {
      const ownerFiles = Array.isArray(page?.ownerFiles) ? page.ownerFiles : [];
      if (!ownerFiles.length) {
        diagnostics.push(diagnostic(
          "FRONTEND_STAGE_RESULT_INVALID",
          `pages.${boundedString(page?.page, 120) || "unknown"}`,
          "Every page coverage entry must contain a page-owner file.",
        ));
        continue;
      }
      const ownerPathKeys = new Set();
      for (const ownerPathValue of ownerFiles) {
        const ownerPath = normalizePath(ownerPathValue);
        const ownerPathKey = ownerPath.toLowerCase();
        if (!isFrontendPath(ownerPath)) {
          diagnostics.push(diagnostic("FRONTEND_STAGE_RESULT_INVALID", ownerPath || "pageCoverage.ownerFiles", "Page-owner paths must be valid frontend paths."));
        }
        if (ownerPathKeys.has(ownerPathKey)) {
          diagnostics.push(diagnostic("FRONTEND_STAGE_RESULT_INVALID", ownerPath, "A page cannot list the same owner path more than once."));
        }
        if (!generatedPathKeys.has(ownerPathKey)) {
          diagnostics.push(diagnostic("FRONTEND_STAGE_RESULT_INVALID", ownerPath, "Every page-owner path must exist in the generated frontend file set."));
        }
        ownerPathKeys.add(ownerPathKey);
      }
    }
  }
  if (!Array.isArray(result.pageCoverage) || !Array.isArray(result.diagnostics) || !Array.isArray(result.unresolvedBackendDependencies)) {
    diagnostics.push(diagnostic("FRONTEND_STAGE_RESULT_INVALID", "result", "Frontend stage result collections are malformed."));
  }
  return { valid: diagnostics.length === 0, diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS) };
}

async function generateFrontendStage({
  context = {},
  manifest,
  designSystemArtifact,
  providerPayload,
  fileProviderPayload = providerPayload,
  apiKey,
  generationId = randomUUID(),
  deadlineAt,
  signal = null,
  callBudget = null,
  limits,
  downstreamReserve = null,
  sharedRequestBudget = null,
  onAssetHandoff = null,
  integrationContract = null,
} = {}) {
  const generationService = require("../../services/projectGenerationService");
  const effectiveLimits = limits || generationService.getStagedGenerationLimits();
  const effectiveDeadline = Number.isFinite(deadlineAt)
    ? deadlineAt
    : Date.now() + generationService.getGenerationBudgetMs();
  let selection = null;
  let integrationContractResult = {
    valid: true,
    explicit: false,
    contract: null,
    diagnostics: [],
  };
  try {
    integrationContractResult = normalizeFrontendStageContract({ integrationContract, context });
    if (!integrationContractResult.valid) {
      return createFrontendStageResult({
        status: "blocked",
        integrationContractValidation: {
          valid: false,
          explicit: true,
          diagnostics: integrationContractResult.diagnostics,
        },
        diagnostics: [
          diagnostic(
            "FRONTEND_INTEGRATION_CONTRACT_INVALID",
            "integrationContract",
            "The explicit frontend integration contract is invalid; frontend stage execution was blocked.",
          ),
          ...integrationContractResult.diagnostics,
        ],
      });
    }
    selection = buildFrontendStageSelection({
      manifest,
      designSystemArtifact,
      requestedPages: context.requirements?.pages,
    });
    if (!selection.valid) {
      return createFrontendStageResult({
        status: "blocked",
        selection,
        integrationContract: integrationContractResult.contract,
        integrationContractValidation: integrationContractResult,
        diagnostics: [{
          code: "FRONTEND_STAGE_SELECTION_BLOCKED",
          reason: "The accepted manifest cannot be safely scoped to an independent frontend stage.",
        }],
      });
    }
    if (!providerPayload || !Array.isArray(providerPayload.messages)) {
      return createFrontendStageResult({
        status: "blocked",
        selection,
        integrationContract: integrationContractResult.contract,
        integrationContractValidation: integrationContractResult,
        diagnostics: [{
          code: "FRONTEND_PROVIDER_PAYLOAD_MISSING",
          reason: "Frontend stage execution requires the existing provider payload context.",
        }],
      });
    }

    // Keep the accepted full manifest for the existing targeted staged path;
    // only the requested file scope is narrowed. The accepted artifact is the
    // sole visual source passed to the Stage B handoff.
    const stageManifest = { ...manifest, visualSpecification: selection.designSystemArtifact };
    const stageCandidate = await generationService.generateProjectStaged({
      context,
      providerPayload,
      fileProviderPayload,
      apiKey,
      generationId,
      deadlineAt: effectiveDeadline,
      signal: signal || new AbortController().signal,
      callBudget: callBudget || generationService.createProviderCallBudget(generationId, effectiveLimits.maxCalls),
      limits: effectiveLimits,
      downstreamReserve: downstreamReserve || generationService.createDownstreamReservePolicy(context),
      sharedRequestBudget,
      reservationScope: "frontend-stage",
      followUpScope: {
        manifest: stageManifest,
        requestedFiles: selection.files,
        requiresStageAManifest: false,
      },
      onAssetHandoff,
    });
    const result = createFrontendStageResult({
      status: "success",
      files: stageCandidate?.files || [],
      stageArtifact: stageCandidate?.stageArtifact || null,
      selection,
      integrationContract: integrationContractResult.contract,
      integrationContractValidation: integrationContractResult,
      validation: {
        stagedGeneration: {
          valid: false,
          diagnostics: [],
          scope: "frontend-output-and-page-coverage",
        },
      },
      unresolvedBackendDependencies: selection.unresolvedBackendDependencies,
    });
    const outputCheck = validateGeneratedFrontendOutput(stageCandidate?.files, selection);
    result.validation.stagedGeneration = {
      valid: outputCheck.valid,
      diagnostics: outputCheck.diagnostics,
      scope: "frontend-output-and-page-coverage",
    };
    const resultCheck = validateFrontendStageResult(result, {
      expectedFiles: selection.files,
      expectedPages: selection.requestedPages,
    });
    if (!resultCheck.valid) {
      return createFrontendStageResult({
        status: "failed",
        files: result.files,
        selection,
        integrationContract: integrationContractResult.contract,
        integrationContractValidation: integrationContractResult,
        validation: { result: resultCheck },
        diagnostics: [...outputCheck.diagnostics, ...resultCheck.diagnostics],
        unresolvedBackendDependencies: selection.unresolvedBackendDependencies,
      });
    }
    return result;
  } catch (error) {
    return createFrontendStageResult({
      status: error?.code === "GENERATION_CANCELLED" ? "cancelled" : "failed",
      selection,
      integrationContract: integrationContractResult.contract,
      integrationContractValidation: integrationContractResult,
      validation: { execution: { valid: false, diagnostics: [] } },
      diagnostics: [{
        code: error?.code || "FRONTEND_STAGE_FAILED",
        reason: "The independent frontend stage did not complete.",
      }],
      unresolvedBackendDependencies: selection?.unresolvedBackendDependencies || [],
    });
  }
}

module.exports = {
  buildFrontendStageSelection,
  createFrontendStageResult,
  validateFrontendStageResult,
  generateFrontendStage,
};
