const assert = require("node:assert/strict");
const test = require("node:test");
const { createRequestAcceptancePlan } = require("../src/generation/verification/requestAcceptancePlan");

const files = [
  { path: "frontend/src/App.jsx", content: "export default function App(){ return <main />; }" },
  { path: "frontend/src/components/Hero.jsx", content: "export default function Hero(){ return <section className=\"hero\" />; }" },
  { path: "frontend/src/styles/global.css", content: ".hero { background: black; }" },
];
const scope = (...paths) => ({ reason: "named-component-style-change", requestedFiles: paths.map((path) => ({ path })) });
const context = (instruction) => ({ followUpInstruction: instruction, existingGeneratedFiles: files });

test("plans homepage background separately from site-wide background", () => {
  const home = createRequestAcceptancePlan(context("Change the homepage background color to white. Homepage only."), scope("frontend/src/styles/global.css"));
  const site = createRequestAcceptancePlan(context("Change the site-wide background color to white."), scope("frontend/src/styles/global.css"));
  assert.equal(home.status, "planned");
  assert.equal(home.target.pageScope, "homepage");
  assert.equal(home.criteria[0].expectedValue, "white");
  assert.ok(home.preservation.some((item) => item.kind === "authorized-files-only"));
  assert.equal(site.target.pageScope, "site-wide");
});

test("uses the directed color value and does not turn preservation language into a change criterion", () => {
  const color = createRequestAcceptancePlan(context("Change the homepage background from black back to white while preserving the existing typography and colors."), scope("frontend/src/styles/global.css"));
  assert.equal(color.criteria.find((item) => item.propertyGroup === "background").expectedValue, "white");
  assert.equal(color.criteria.some((item) => item.propertyGroup === "typography"), false);
  assert.ok(color.preservation.some((item) => item.kind === "preserve-typography"));

  const spacing = createRequestAcceptancePlan(context("Improve Hero spacing. Preserve the existing typography style and color palette."), scope("frontend/src/components/Hero.jsx", "frontend/src/styles/global.css"));
  assert.deepEqual(spacing.criteria.filter((item) => item.kind === "css-property-change").map((item) => item.propertyGroup), ["spacing"]);
});

test("plans unique named component styling and content replacement", () => {
  const styling = createRequestAcceptancePlan(context("Improve the Hero typography and spacing."), scope("frontend/src/components/Hero.jsx", "frontend/src/styles/global.css"));
  assert.equal(styling.status, "planned");
  assert.equal(styling.verificationLevel, "partial");
  assert.deepEqual(styling.target.componentPaths, ["frontend/src/components/Hero.jsx"]);
  assert.deepEqual(styling.criteria.map((item) => item.propertyGroup), ["typography", "spacing"]);

  const content = createRequestAcceptancePlan(context('Replace "Old heading" with "New heading".'), scope("frontend/src/components/Hero.jsx"));
  assert.equal(content.criteria[0].kind, "literal-replacement");
  assert.equal(content.criteria[0].from, "Old heading");
  assert.equal(content.criteria[0].to, "New heading");
});

test("plans supported static navigation routes", () => {
  const plan = createRequestAcceptancePlan(context("Update the navigation link to /contact"), scope("frontend/src/components/Hero.jsx"));
  assert.equal(plan.criteria[0].kind, "static-route-exists");
  assert.equal(plan.criteria[0].route, "/contact");
});

test("returns inconclusive for ambiguous ownership and subjective design requests", () => {
  const ambiguous = createRequestAcceptancePlan(context("Change the homepage background color to white."), null);
  assert.equal(ambiguous.status, "inconclusive");
  assert.equal(ambiguous.reason, "target-ownership-unresolved");

  const subjective = createRequestAcceptancePlan(context("Make the Hero look more professional and beautiful."), scope("frontend/src/components/Hero.jsx"));
  assert.equal(subjective.status, "inconclusive");
  assert.equal(subjective.objectivelyVerifiable, false);
});

test("unsupported dynamic requests are not invented as objective criteria", () => {
  const plan = createRequestAcceptancePlan(context("Make the runtime behavior adapt intelligently to every user."), scope("frontend/src/App.jsx"));
  assert.equal(plan.status, "not_applicable");
  assert.equal(plan.criteria.length, 0);
});
