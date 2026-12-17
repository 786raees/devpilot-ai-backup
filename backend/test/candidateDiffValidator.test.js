const assert = require("node:assert/strict");
const test = require("node:test");
const { compareCandidateFiles, validateCandidateDiff } = require("../src/generation/verification/candidateDiffValidator");

const plan = {
  status: "planned",
  target: { authorizedFiles: ["frontend/src/Hero.jsx", "frontend/src/hero.css"] },
  criteria: [{ kind: "target-file-changed", targetFiles: ["frontend/src/Hero.jsx"] }],
};
const original = [
  { path: "frontend/src/Hero.jsx", content: "export default function Hero(){return <h1>Hello</h1>}" },
  { path: "frontend/src/hero.css", content: ".hero { color: red; }" },
  { path: "frontend/src/Footer.jsx", content: "export default function Footer(){ return <footer>Bye</footer>; }" },
];

test("detects an entirely unchanged candidate", () => {
  const result = validateCandidateDiff(original, original.map((file) => ({ ...file })), plan);
  assert.equal(result.status, "failed");
  assert.ok(result.findings.some((finding) => finding.code === "REQUEST_OUTCOME_NO_CHANGE"));
});

test("treats formatting-only JavaScript and CSS changes as unchanged", () => {
  const candidate = original.map((file) => ({ ...file }));
  candidate[0].content = "export default function Hero() { return <h1>Hello</h1>; }";
  candidate[1].content = ".hero{color:red}";
  const result = compareCandidateFiles(original, candidate);
  assert.deepEqual(result.changedFiles, []);
  assert.deepEqual(new Set(result.formattingOnlyFiles), new Set(["frontend/src/Hero.jsx", "frontend/src/hero.css"]));
});

test("accepts one meaningful target change while unchanged files remain", () => {
  const candidate = original.map((file) => ({ ...file }));
  candidate[0].content = "export default function Hero(){return <h1>Welcome</h1>}";
  const result = validateCandidateDiff(original, candidate, plan);
  assert.equal(result.status, "verified");
  assert.deepEqual(result.changedFiles, ["frontend/src/Hero.jsx"]);
});

test("rejects a change outside the authorized targeted scope", () => {
  const candidate = original.map((file) => ({ ...file }));
  candidate[0].content = "export default function Hero(){return <h1>Welcome</h1>}";
  candidate[2].content = "export default function Footer(){ return <footer>Changed</footer>; }";
  const result = validateCandidateDiff(original, candidate, plan);
  assert.ok(result.findings.some((finding) => finding.code === "REQUEST_SCOPE_VIOLATION" && finding.affectedFiles.includes("frontend/src/Footer.jsx")));
});
