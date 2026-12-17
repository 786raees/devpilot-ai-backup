const assert = require("node:assert/strict");
const test = require("node:test");
const { describeRepairFailure, ProjectGenerationError } = require("../src/services/projectGenerationService");

test("budget exhaustion with null repair details preserves the original diagnostics", () => {
  const error = new ProjectGenerationError("budget exhausted", "GENERATION_BUDGET_EXHAUSTED", {
    generationId: "budget-test",
    stage: "provider-budget",
    phase: "quality-repair",
    providerErrorCategory: "execution_budget_exhausted",
  });
  const result = describeRepairFailure(error, null);
  assert.equal(result.code, "GENERATION_BUDGET_EXHAUSTED");
  assert.equal(result.stage, "provider-budget");
  assert.equal(result.phase, "quality-repair");
  assert.equal(result.generationId, "budget-test");
});

test("call-limit exhaustion with null repair details is not masked", () => {
  const error = new ProjectGenerationError("call limit", "GENERATION_CALL_LIMIT_EXCEEDED", {
    generationId: "call-limit-test",
    stage: "provider-budget",
    phase: "quality-repair",
  });
  const result = describeRepairFailure(error, null);
  assert.equal(result.code, "GENERATION_CALL_LIMIT_EXCEEDED");
  assert.equal(result.type, "execution-budget-exhausted");
  assert.equal(result.phase, "quality-repair");
});

test("unexpected repair errors with null details return a safe generic result", () => {
  const result = describeRepairFailure(new Error("unexpected repair failure"), null);
  assert.equal(result.code, "REPAIR_FAILED");
  assert.equal(result.stage, "repair-validation");
  assert.equal(describeRepairFailure(new Error("unexpected repair failure"), undefined).code, "REPAIR_FAILED");
  assert.equal(describeRepairFailure(new Error("unexpected repair failure"), []).code, "REPAIR_FAILED");
});

test("populated repair details retain validation diagnostics", () => {
  const result = describeRepairFailure(new Error("repair output invalid"), {
    validationIssues: [{ code: "MISSING_REQUIRED_FILE" }],
  });
  assert.equal(result.code, "INVALID_GENERATED_PROJECT");
  assert.deepEqual(result.issueCodes, ["MISSING_REQUIRED_FILE"]);
});
