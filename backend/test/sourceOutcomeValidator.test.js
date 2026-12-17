const assert = require("node:assert/strict");
const test = require("node:test");
const { validateSourceOutcomes } = require("../src/generation/verification/sourceOutcomeValidator");

const file = (content) => [{ path: "frontend/src/App.jsx", content }];

test("verifies a unique requested literal text replacement", () => {
  const plan = { criteria: [{ id: "literal", kind: "literal-replacement", mandatory: true, from: "Old heading", to: "New heading", targetFiles: ["frontend/src/App.jsx"] }] };
  const result = validateSourceOutcomes(file("export default () => <h1>Old heading</h1>"), file("export default () => <h1>New heading</h1>"), plan, { changedFiles: ["frontend/src/App.jsx"] });
  assert.equal(result.status, "verified");
});

test("detects a missing or wrong literal text change", () => {
  const plan = { criteria: [{ id: "literal", kind: "literal-replacement", mandatory: true, from: "Old heading", to: "New heading", targetFiles: ["frontend/src/App.jsx"] }] };
  const result = validateSourceOutcomes(file("export default () => <><h1>Old heading</h1><p>Old heading</p></>"), file("export default () => <><h1>Old heading</h1><p>New heading</p></>"), plan);
  assert.equal(result.status, "inconclusive");
  assert.ok(result.findings.some((finding) => finding.code === "REQUESTED_TEXT_TARGET_AMBIGUOUS"));
});

test("detects removal of explicitly preserved literal content", () => {
  const plan = { criteria: [{ id: "preserve", kind: "literal-preserved", mandatory: true, value: "Call 555-0100", targetFiles: ["frontend/src/Contact.jsx"] }] };
  const original = [{ path: "frontend/src/Contact.jsx", content: "export default () => <p>Call 555-0100</p>" }];
  const candidate = [{ path: "frontend/src/Contact.jsx", content: "export default () => <p>Email us</p>" }];
  const result = validateSourceOutcomes(original, candidate, plan);
  assert.equal(result.status, "failed");
  assert.ok(result.findings.some((finding) => finding.code === "PRESERVED_LITERAL_REMOVED"));
});

test("preserves all statically observable target content when requested", () => {
  const plan = { criteria: [{ id: "content", kind: "static-content-preserved", mandatory: true, targetFiles: ["frontend/src/Contact.jsx"] }] };
  const original = [{ path: "frontend/src/Contact.jsx", content: 'export default () => <section><h2>Contact us</h2><input placeholder="Email" /><button>Send</button></section>' }];
  const candidate = [{ path: "frontend/src/Contact.jsx", content: 'export default () => <section><h2>Contact us</h2><input placeholder="Email" /><button>Submit</button></section>' }];
  const result = validateSourceOutcomes(original, candidate, plan);
  assert.equal(result.status, "failed");
  assert.ok(result.findings.some((finding) => finding.code === "PRESERVED_STATIC_CONTENT_CHANGED" && finding.evidence.includes("Send")));
});

test("verifies and rejects static routes deterministically", () => {
  const plan = { criteria: [{ id: "route", kind: "static-route-exists", mandatory: true, route: "/contact", targetFiles: ["frontend/src/App.jsx"] }] };
  assert.equal(validateSourceOutcomes(file('export default () => <Route path="/about" element={<div />} />'), file('export default () => <><Route path="/about" element={<div />} /><Route path="/contact" element={<div />} /></>'), plan).status, "verified");
  const missing = validateSourceOutcomes([], file('export default () => <Route path="/about" element={<div />} />'), plan);
  assert.equal(missing.status, "failed");
  assert.ok(missing.findings.some((finding) => finding.code === "REQUESTED_STATIC_ROUTE_MISSING"));
});

test("does not treat a pre-existing unchanged destination as a fulfilled navigation edit", () => {
  const plan = { criteria: [{ id: "route", kind: "static-route-exists", mandatory: true, route: "/contact", targetFiles: ["frontend/src/App.jsx"] }] };
  const original = file('export default () => <a href="/contact">Contact</a>');
  const candidate = file('export default () => <a className="button" href="/contact">Contact</a>');
  const result = validateSourceOutcomes(original, candidate, plan);
  assert.equal(result.status, "failed");
  assert.ok(result.findings.some((finding) => finding.code === "REQUESTED_ROUTE_TARGET_UNCHANGED"));
});

test("dynamic routes produce an inconclusive result", () => {
  const plan = { criteria: [{ id: "route", kind: "static-route-exists", mandatory: true, route: "/contact", targetFiles: ["frontend/src/App.jsx"] }] };
  const result = validateSourceOutcomes([], file("export default () => <Route path={destination} element={<div />} />"), plan);
  assert.equal(result.status, "inconclusive");
});

test("requires a uniquely identified target component to change", () => {
  const plan = { criteria: [{ id: "component", kind: "target-file-changed", mandatory: true, targetFiles: ["frontend/src/Hero.jsx"] }] };
  const result = validateSourceOutcomes([], [], plan, { changedFiles: ["frontend/src/Footer.jsx"] });
  assert.equal(result.status, "failed");
  assert.ok(result.findings.some((finding) => finding.code === "REQUEST_TARGET_UNCHANGED"));
});
