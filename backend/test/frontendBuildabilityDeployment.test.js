const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const repositoryRoot = path.resolve(__dirname, "../..");
const vercelConfig = JSON.parse(fs.readFileSync(path.join(repositoryRoot, "vercel.json"), "utf8"));
const functionConfig = vercelConfig.functions?.["api/index.js"] || {};
const includedFiles = new Set(functionConfig.includeFiles || []);

test("Vercel function explicitly includes the worker and its local runtime dependencies", () => {
  for (const file of [
    "backend/src/services/frontendBuildabilityWorker.js",
    "backend/src/services/frontendBuildabilityService.js",
    "backend/src/generation/validators/pathValidator.js",
    "backend/src/generation/validators/frontendDependencyValidator.js",
    "backend/src/generation/validators/cssSyntaxValidator.js",
  ]) {
    assert.equal(includedFiles.has(file), true, `${file} must be included in the serverless function`);
  }
  assert.match(vercelConfig.installCommand, /npm --prefix backend ci/);
});

test("the locked native esbuild package is available to the backend deployment", () => {
  const packageJson = require("../package.json");
  const lockJson = require("../package-lock.json");
  assert.equal(packageJson.dependencies.esbuild, "0.28.2");
  assert.equal(lockJson.packages["node_modules/esbuild"]?.version, "0.28.2");
  assert.equal(lockJson.packages["node_modules/esbuild"]?.engines?.node, ">=18");
});
