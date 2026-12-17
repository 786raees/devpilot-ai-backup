const {
  FRONTEND_REQUIRED_STACK,
  BACKEND_REQUIRED_STACK,
} = require("./generatedProjectSchema");
const { generationPlanRequiresBackend } = require("../planning/generationPlan");

// Canonical required paths for generated projects and staged manifests.
// Final validation may accept the documented TypeScript entrypoint variants.
const FRONTEND_REQUIRED_PROJECT_FILES = Object.freeze([
  "frontend/package.json",
  "frontend/index.html",
  "frontend/src/main.jsx",
  "frontend/src/App.jsx",
]);

const BACKEND_REQUIRED_PROJECT_FILES = Object.freeze([
  "backend/package.json",
  "backend/src/server.js",
  "backend/src/app.js",
]);

const SHARED_REQUIRED_PROJECT_FILES = Object.freeze([
  "README.md",
  ".gitignore",
  ".env.example",
]);

const FRONTEND_ENTRYPOINT_FILE_GROUPS = Object.freeze([
  Object.freeze(["frontend/src/main.jsx", "frontend/src/main.tsx"]),
  Object.freeze(["frontend/src/App.jsx", "frontend/src/App.tsx"]),
]);

const BACKEND_ENTRYPOINT_FILE_GROUPS = Object.freeze([
  Object.freeze(["backend/src/server.js", "backend/src/server.ts"]),
  Object.freeze(["backend/src/app.js", "backend/src/app.ts"]),
]);

const CANONICAL_REQUIRED_PROJECT_FILES = Object.freeze([
  ...FRONTEND_REQUIRED_PROJECT_FILES,
  ...BACKEND_REQUIRED_PROJECT_FILES,
  ...SHARED_REQUIRED_PROJECT_FILES,
]);

const REQUIRED_ENTRYPOINT_FILE_GROUPS = Object.freeze([
  ...FRONTEND_ENTRYPOINT_FILE_GROUPS,
  ...BACKEND_ENTRYPOINT_FILE_GROUPS,
]);

function resolveBackendRequirement(generationPlan) {
  return generationPlanRequiresBackend(generationPlan);
}

// A missing plan keeps the legacy full-stack contract so callers cannot
// accidentally weaken validation before the authoritative plan is available.
function getProjectContract(generationPlan) {
  const resolvedBackendRequirement = resolveBackendRequirement(generationPlan);
  const requiresBackend = resolvedBackendRequirement === null ? true : resolvedBackendRequirement;
  const requiredFiles = requiresBackend
    ? CANONICAL_REQUIRED_PROJECT_FILES
    : Object.freeze([
      ...FRONTEND_REQUIRED_PROJECT_FILES,
      ...SHARED_REQUIRED_PROJECT_FILES,
    ]);
  const entrypointFileGroups = requiresBackend
    ? REQUIRED_ENTRYPOINT_FILE_GROUPS
    : FRONTEND_ENTRYPOINT_FILE_GROUPS;
  return Object.freeze({
    requiresBackend,
    planIsAuthoritative: resolvedBackendRequirement !== null,
    requiredStack: Object.freeze([
      ...FRONTEND_REQUIRED_STACK,
      ...(requiresBackend ? BACKEND_REQUIRED_STACK : []),
    ]),
    requiredFiles,
    entrypointFileGroups,
    frontendEntrypointFileGroups: FRONTEND_ENTRYPOINT_FILE_GROUPS,
    // Keep the canonical backend variants available for optional metadata
    // validation; `requiresBackend` controls whether they are mandatory.
    backendEntrypointFileGroups: BACKEND_ENTRYPOINT_FILE_GROUPS,
  });
}

module.exports = {
  BACKEND_ENTRYPOINT_FILE_GROUPS,
  BACKEND_REQUIRED_PROJECT_FILES,
  CANONICAL_REQUIRED_PROJECT_FILES,
  FRONTEND_ENTRYPOINT_FILE_GROUPS,
  FRONTEND_REQUIRED_PROJECT_FILES,
  getProjectContract,
  REQUIRED_ENTRYPOINT_FILE_GROUPS,
  SHARED_REQUIRED_PROJECT_FILES,
};
