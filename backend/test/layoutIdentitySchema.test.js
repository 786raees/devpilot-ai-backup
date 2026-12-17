const assert = require("node:assert/strict");
const {
  validateLayoutIslands,
} = require("../src/generation/schemas/layoutIdentitySchema");

const valid = { version: 1, islands: [{
  containerId: "hero-section",
  sourceFile: "frontend/src/components/Hero.jsx",
  classification: "static-content",
  elements: [{ id: "hero-copy", tag: "p" }],
}] };

assert.deepEqual(validateLayoutIslands(undefined), { valid: true, issues: [], value: null });
assert.deepEqual(validateLayoutIslands({ version: 1, islands: [] }).value, { version: 1, islands: [] });
assert.equal(validateLayoutIslands(valid).valid, true);

assert.equal(validateLayoutIslands({ version: 1, islands: [
  ...valid.islands,
  { ...valid.islands[0], containerId: "hero-section" },
] }).issues.includes("DUPLICATE_OR_INVALID_CONTAINER_ID"), true);

assert.equal(validateLayoutIslands({ version: 1, islands: [{
  ...valid.islands[0],
  elements: [{ id: "hero-copy", tag: "p" }, { id: "hero-copy", tag: "span" }],
}] }).issues.includes("INVALID_OR_DUPLICATE_LAYOUT_ELEMENT"), true);

assert.equal(validateLayoutIslands({ version: 1, islands: [{
  ...valid.islands[0],
  sourceFile: "frontend/src/components/Hero.css",
}] }).issues.includes("INVALID_LAYOUT_SOURCE_FILE"), true);

console.log("Layout identity schema tests passed.");
