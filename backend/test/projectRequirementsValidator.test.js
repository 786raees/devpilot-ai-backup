const assert = require("node:assert/strict");
const test = require("node:test");

const { validateProjectRequirements } = require("../src/generation/validators/projectRequirementsValidator");

const validProject = (overrides = {}) => ({
  projectName: "University Life Hub",
  showcaseMode: false,
  assetsSkipped: true,
  assetSelections: [],
  inspirations: [{ source: "devpilot", inspirationId: "agency-1" }],
  requirements: {
    projectType: "Education",
    targetAudience: "University students",
    designPreferences: [
      "Style: Modern",
      "Primary Color: Blue (#2563EB)",
      "Secondary Color: Slate (#334155)",
    ],
    pages: ["Dashboard", "Events", "Resources"],
    features: ["Search"],
    devices: ["Desktop", "Mobile"],
    notes: "Frontend-only prototype.",
    assetIds: [],
  },
  ...overrides,
});

test("accepts a complete Requirements configuration including explicit skipped assets", () => {
  const result = validateProjectRequirements(validProject());
  assert.equal(result.valid, true);
  assert.deepEqual(result.issues, []);
});

test("accepts a complete Requirements configuration with no optional features", () => {
  const result = validateProjectRequirements(validProject({
    requirements: { ...validProject().requirements, features: [] },
  }));
  assert.equal(result.valid, true);
  assert.deepEqual(result.issues, []);
});

test("rejects each missing mandatory Requirements field", () => {
  const cases = [
    ["projectName", (project) => { project.projectName = ""; }, "MISSING_PROJECT_NAME"],
    ["projectType", (project) => { project.requirements.projectType = ""; }, "INVALID_PROJECT_TYPE"],
    ["targetAudience", (project) => { project.requirements.targetAudience = ""; }, "MISSING_TARGET_AUDIENCE"],
    ["designPreferences", (project) => { project.requirements.designPreferences = []; }, "INVALID_DESIGN_PREFERENCES"],
    ["notes", (project) => { project.requirements.notes = ""; project.noAdditionalNotes = false; }, "MISSING_NOTES_DECISION"],
    ["pages", (project) => { project.requirements.pages = []; }, "MISSING_PAGES"],
    ["devices", (project) => { project.requirements.devices = []; }, "MISSING_DEVICES"],
    ["assets", (project) => { project.assetsSkipped = false; project.requirements.assetIds = []; project.assetSelections = []; }, "MISSING_ASSET_DECISION"],
  ];

  for (const [field, mutate, issueCode] of cases) {
    const project = validProject();
    mutate(project);
    const result = validateProjectRequirements(project);
    assert.equal(result.valid, false, field);
    assert.ok(result.issues.some((issue) => issue.code === issueCode), field);
  }
});

test("rejects unsupported values and showcase configurations with multiple pages", () => {
  const result = validateProjectRequirements(validProject({
    showcaseMode: true,
    requirements: {
      ...validProject().requirements,
      projectType: "Unknown",
      designPreferences: ["Style: Loud", "Primary Color: Blue (#000000)", "Secondary Color: Slate (#334155)"],
      pages: ["Dashboard", "Events"],
      features: ["Unknown"],
      devices: ["Phone"],
    },
  }));

  assert.equal(result.valid, false);
  assert.ok(result.issues.some((issue) => issue.code === "INVALID_PROJECT_TYPE"));
  assert.ok(result.issues.some((issue) => issue.code === "INVALID_STYLE"));
  assert.ok(result.issues.some((issue) => issue.code === "INVALID_PRIMARY_COLOR"));
  assert.ok(result.issues.some((issue) => issue.code === "INVALID_FEATURES"));
  assert.ok(result.issues.some((issue) => issue.code === "INVALID_DEVICES"));
  assert.ok(result.issues.some((issue) => issue.code === "SHOWCASE_REQUIRES_ONE_PAGE"));
});

test("accepts selected assets and rejects a contradictory skip decision", () => {
  const selected = validProject({
    assetsSkipped: false,
    assetSelections: [{ assetId: "507f1f77bcf86cd799439011" }],
  });
  assert.equal(validateProjectRequirements(selected).valid, true);

  const contradictory = validProject({
    assetsSkipped: true,
    assetSelections: [{ assetId: "507f1f77bcf86cd799439011" }],
  });
  const result = validateProjectRequirements(contradictory);
  assert.ok(result.issues.some((issue) => issue.code === "ASSET_SKIP_CONFLICT"));
});

test("allows legacy completed projects with no persisted asset decision", () => {
  const legacyProject = validProject({ assetsSkipped: null, assetSelections: [] });
  assert.equal(validateProjectRequirements(legacyProject).valid, false);
  assert.equal(validateProjectRequirements(legacyProject, { allowLegacyEmptyAssets: true }).valid, true);
});

test("requires an inspiration selection at complete-configuration boundaries", () => {
  const withoutInspiration = validProject({ inspirations: [] });
  const result = validateProjectRequirements(withoutInspiration);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some((issue) => issue.code === "MISSING_INSPIRATION"));

  const partial = validateProjectRequirements({ requirements: {} }, {
    requireComplete: false,
    requireInspiration: true,
  });
  assert.equal(partial.valid, true);
});
