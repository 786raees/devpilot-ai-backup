const { createRequestAcceptancePlan } = require("./requestAcceptancePlan");
const { validateCandidateDiff } = require("./candidateDiffValidator");
const { validateCssOutcomes } = require("./cssOutcomeValidator");
const { validateSourceOutcomes } = require("./sourceOutcomeValidator");

function verifyRequestOutcome(originalFiles, candidateFiles, context = {}, followUpScope = null) {
  const plan = createRequestAcceptancePlan(context, followUpScope);
  // Unsupported or ambiguous requests keep the established acceptance path,
  // but are reported honestly instead of being presented as outcome-verified.
  if (plan.status !== "planned") {
    return {
      status: plan.status,
      verificationLevel: plan.verificationLevel,
      requestCategory: plan.requestCategory || null,
      plan,
      findings: [],
      blockingFindings: [],
    };
  }
  const diff = validateCandidateDiff(originalFiles, candidateFiles, plan);
  const css = validateCssOutcomes(originalFiles, candidateFiles, plan);
  const source = validateSourceOutcomes(originalFiles, candidateFiles, plan, diff);
  const findings = [...diff.findings, ...css.findings, ...source.findings];
  // Once a deterministic mandatory criterion is planned, an inconclusive
  // result is unsafe to persist because the requested outcome was not proven.
  const blockingFindings = findings.filter((finding) => finding.mandatory && ["failed", "inconclusive"].includes(finding.status));
  return {
    status: blockingFindings.some((finding) => finding.status === "failed")
      ? "failed"
      : blockingFindings.length ? "inconclusive" : "verified",
    verificationLevel: plan.verificationLevel,
    requestCategory: plan.requestCategory,
    plan,
    findings,
    blockingFindings,
    changedFiles: diff.changedFiles,
    formattingOnlyFiles: diff.formattingOnlyFiles,
  };
}

module.exports = { verifyRequestOutcome };
