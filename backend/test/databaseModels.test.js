const assert = require("node:assert/strict");
const test = require("node:test");

const User = require("../src/models/User");
const Project = require("../src/models/Project");
const Asset = require("../src/models/Asset");
const GenerationRun = require("../src/models/GenerationRun");

test("active model collection mappings remain explicit and stable", () => {
  assert.deepEqual({
    User: { modelName: User.modelName, collection: User.collection.name },
    Project: { modelName: Project.modelName, collection: Project.collection.name },
    Asset: { modelName: Asset.modelName, collection: Asset.collection.name },
    GenerationRun: { modelName: GenerationRun.modelName, collection: GenerationRun.collection.name },
  }, {
    User: { modelName: "User", collection: "users" },
    Project: { modelName: "Project", collection: "projects" },
    Asset: { modelName: "Asset", collection: "assets" },
    GenerationRun: { modelName: "GenerationRun", collection: "generationruns" },
  });
  assert.notEqual(GenerationRun.collection.name, "generation_runs");
});

test("database indexes preserve uniqueness, ownership lookup, history lookup, and TTL cleanup", () => {
  const userIndexes = User.schema.indexes();
  const projectIndexes = Project.schema.indexes();
  const assetIndexes = Asset.schema.indexes();
  const generationRunIndexes = GenerationRun.schema.indexes();

  assert.ok(userIndexes.some(([key, options]) => key.email === 1 && options.unique === true));
  assert.ok(projectIndexes.some(([key]) => key.user === 1));
  assert.ok(assetIndexes.some(([key, options]) => key.publicId === 1 && options.unique === true));
  assert.ok(assetIndexes.some(([key]) => key.owner === 1));
  assert.ok(generationRunIndexes.some(([key, options]) => key.generationId === 1 && options.unique === true));
  assert.ok(generationRunIndexes.some(([key]) => key.projectId === 1 && key.userId === 1 && key.startedAt === -1));
  assert.ok(generationRunIndexes.some(([key, options]) => key.expiresAt === 1 && options.expireAfterSeconds === 0));
});

test("generation-run persistence fields keep bounded diagnostics and expiration semantics", () => {
  assert.equal(GenerationRun.schema.path("generationId").options.unique, true);
  assert.equal(GenerationRun.schema.path("expiresAt").options.required, true);
  assert.equal(GenerationRun.schema.path("diagnostics.events").options.default instanceof Array, true);
  assert.equal(Project.schema.path("generationRunId").options.select, false);
  assert.equal(Project.schema.path("generationCancellationRequested").options.select, false);
});
