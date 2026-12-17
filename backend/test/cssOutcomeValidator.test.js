const assert = require("node:assert/strict");
const test = require("node:test");
const { validateCssOutcomes } = require("../src/generation/verification/cssOutcomeValidator");

function fixture({ wrapper = true, dynamic = false, css = ".homepage { background: #000; } .hero { background: transparent; min-height: 50vh; }" } = {}) {
  return [
    { path: "frontend/src/App.jsx", content: dynamic ? "export default function App(){ const pageClass = getPageClass(); return <main className={pageClass}><section className=\"hero\" /></main>; }" : `export default function App(){ return <main${wrapper ? ' className="homepage"' : ""}><section className="hero" /></main>; }` },
    { path: "frontend/src/styles/global.css", content: css },
  ];
}

function backgroundPlan() {
  return {
    instruction: "Change the homepage background color to white.",
    target: { pageScope: "homepage", authorizedFiles: ["frontend/src/App.jsx", "frontend/src/styles/global.css"] },
    preservation: [],
    criteria: [{ id: "style-background", kind: "css-property-change", mandatory: true, propertyGroup: "background", properties: ["background", "background-color"], expectedValue: "white", pageScope: "homepage", targetFiles: [], stylesheetFiles: ["frontend/src/styles/global.css"] }],
  };
}

function routedFixture({ sharedHero = false, dynamicRoute = false, homeCss = ".home-hero { background: #000; }", contactCss = ".hero { background: #000; }" } = {}) {
  const homeImport = sharedHero ? 'import Hero from "../Hero.jsx";' : '';
  const contactImport = sharedHero ? 'import Hero from "../Hero.jsx";' : '';
  const homeMarkup = sharedHero ? "<Hero />" : '<section className="home-hero" />';
  const contactMarkup = sharedHero ? "<Hero />" : '<section className="hero" />';
  return [
    { path: "frontend/src/main.jsx", content: 'import App from "./App.jsx"; import "./styles/global.css"; export default App;' },
    { path: "frontend/src/App.jsx", content: dynamicRoute
      ? 'import { Routes, Route } from "react-router-dom"; import Home from "./pages/Home.jsx"; export default function App(){ const page = <Home />; return <Routes><Route path="/" element={page} /></Routes>; }'
      : 'import { Routes, Route } from "react-router-dom"; import Home from "./pages/Home.jsx"; import Contact from "./pages/Contact.jsx"; export default function App(){ return <Routes><Route path="/" element={<Home />} /><Route path="/contact" element={<Contact />} /></Routes>; }' },
    { path: "frontend/src/pages/Home.jsx", content: `${homeImport} export default function Home(){ return <main className="homepage">${homeMarkup}</main>; }` },
    { path: "frontend/src/pages/Contact.jsx", content: `${contactImport} export default function Contact(){ return <main className="contact-page">${contactMarkup}</main>; }` },
    ...(sharedHero ? [{ path: "frontend/src/Hero.jsx", content: 'export default function Hero(){ return <section className="hero" />; }' }] : []),
    { path: "frontend/src/styles/global.css", content: `${homeCss} ${contactCss}` },
  ];
}

function routedBackgroundPlan() {
  return {
    instruction: "Change the homepage background color to white. Homepage only.",
    target: { pageScope: "homepage", authorizedFiles: ["frontend/src/styles/global.css"] },
    preservation: [],
    criteria: [{ id: "style-background", kind: "css-property-change", mandatory: true, propertyGroup: "background", properties: ["background", "background-color"], expectedValue: "white", pageScope: "homepage", targetFiles: [], stylesheetFiles: ["frontend/src/styles/global.css"] }],
  };
}

function customRoutedFixture() {
  return [
    { path: "frontend/src/main.jsx", content: 'import App from "./App.jsx"; import "./styles/global.css"; export default App;' },
    { path: "frontend/src/App.jsx", content: 'import Home from "./Home.jsx"; import Contact from "./Contact.jsx"; export default function App(){ return window.location.pathname === "/" ? <Home /> : <Contact />; }' },
    { path: "frontend/src/Home.jsx", content: 'export default function Home(){ return <main className="home-shell"><section className="home-hero" /></main>; }' },
    { path: "frontend/src/Contact.jsx", content: 'export default function Contact(){ return <main><section className="hero" /></main>; }' },
    { path: "frontend/src/styles/global.css", content: ".hero { background: #000; }" },
  ];
}

test("rejects an unreachable body.homepage selector", () => {
  const original = fixture({ wrapper: false, css: "body { background: #000; }" });
  const candidate = fixture({ wrapper: false, css: "body { background: #000; } body.homepage { background: white; }" });
  const result = validateCssOutcomes(original, candidate, backgroundPlan());
  assert.equal(result.status, "failed");
  assert.ok(result.findings.some((finding) => finding.code === "CSS_SELECTOR_UNREACHABLE"));
});

test("accepts a requested value on a rendered homepage wrapper", () => {
  const original = fixture();
  const candidate = fixture({ css: ".homepage { background: white; } .hero { background: transparent; min-height: 50vh; }" });
  assert.equal(validateCssOutcomes(original, candidate, backgroundPlan()).status, "verified");
});

test("rejects an unchanged requested color", () => {
  const original = fixture();
  const result = validateCssOutcomes(original, fixture(), backgroundPlan());
  assert.ok(result.findings.some((finding) => finding.code === "REQUESTED_CSS_PROPERTY_UNCHANGED"));
});

test("detects an opaque full-viewport child masking the requested page background", () => {
  const original = fixture({ css: ".homepage { background: #000; } .hero { background: #000; min-height: 100vh; }" });
  const candidate = fixture({ css: ".homepage { background: white; } .hero { background: #000; min-height: 100vh; }" });
  const result = validateCssOutcomes(original, candidate, backgroundPlan());
  assert.equal(result.status, "failed");
  assert.ok(result.findings.some((finding) => finding.code === "REQUESTED_BACKGROUND_MASKED"));
});

test("rejects shared token changes for a homepage-only request", () => {
  const original = fixture({ css: ":root { --surface: #000; } .homepage { background: #000; }" });
  const candidate = fixture({ css: ":root { --surface: #fff; } .homepage { background: var(--surface); }" });
  const result = validateCssOutcomes(original, candidate, backgroundPlan());
  assert.ok(result.findings.some((finding) => finding.code === "HOMEPAGE_REQUEST_CHANGED_SHARED_TOKEN"));
});

test("rejects unrelated color changes when colors are explicitly preserved", () => {
  const original = fixture({ css: ".homepage { background: #000; } .hero { color: #fff; background: transparent; }" });
  const candidate = fixture({ css: ".homepage { background: white; } .hero { color: red; background: transparent; }" });
  const plan = backgroundPlan();
  plan.preservation = [{ kind: "preserve-unrelated-colors" }];
  const result = validateCssOutcomes(original, candidate, plan);
  assert.ok(result.findings.some((finding) => finding.code === "PRESERVED_COLOR_CHANGED"));
});

test("dynamic selector ownership is inconclusive rather than falsely verified", () => {
  const original = fixture({ dynamic: true, wrapper: false, css: ".surface-dark { background: #000; }" });
  const candidate = fixture({ dynamic: true, wrapper: false, css: ".surface-dark { background: #000; } .homepage { background: white; }" });
  const result = validateCssOutcomes(original, candidate, backgroundPlan());
  assert.equal(result.status, "inconclusive");
  assert.ok(result.findings.some((finding) => finding.code === "CSS_SELECTOR_REACHABILITY_INCONCLUSIVE"));
});

test("static attribute selectors must exist in the rendered source", () => {
  const original = fixture({ css: ".homepage { background: #000; }" });
  const candidate = fixture({ css: ".homepage { background: #000; } [data-page=\"home\"] { background: white; }" });
  const result = validateCssOutcomes(original, candidate, backgroundPlan());
  assert.equal(result.status, "failed");
  assert.ok(result.findings.some((finding) => finding.code === "CSS_SELECTOR_UNREACHABLE"));
});

test("media-query overrides are considered instead of falsely verifying every viewport", () => {
  const original = fixture();
  const candidate = fixture({ css: ".homepage { background: white; } .hero { background: transparent; min-height: 50vh; } @media (max-width: 600px) { .homepage { background: black; } }" });
  const result = validateCssOutcomes(original, candidate, backgroundPlan());
  assert.equal(result.status, "inconclusive");
  assert.ok(result.findings.some((finding) => finding.code === "CSS_OUTCOME_OVERRIDE_CONFLICT"));
});

test("higher-specificity and important overrides make the outcome inconclusive", () => {
  const original = fixture({ css: ".homepage { background: #000; } .homepage.theme-dark { background: #000 !important; }" });
  original[0].content = 'export default function App(){ return <main className="homepage theme-dark"><section className="hero" /></main>; }';
  const candidate = original.map((file) => ({ ...file }));
  candidate[1].content = ".homepage { background: white; } .homepage.theme-dark { background: #000 !important; }";
  const result = validateCssOutcomes(original, candidate, backgroundPlan());
  assert.equal(result.status, "inconclusive");
  assert.ok(result.findings.some((finding) => finding.code === "CSS_OUTCOME_OVERRIDE_CONFLICT"));
});

test("component typography and spacing changes require reachable component selectors", () => {
  const original = [
    { path: "frontend/src/Hero.jsx", content: "export default function Hero(){ return <section className=\"hero\"><h1>Hi</h1></section>; }" },
    { path: "frontend/src/hero.css", content: ".hero { padding: 1rem; } .hero h1 { font-size: 2rem; }" },
  ];
  const candidate = original.map((file) => ({ ...file, content: file.path.endsWith(".css") ? ".hero { padding: 2rem; } .hero h1 { font-size: 3rem; }" : file.content }));
  const plan = {
    instruction: "Improve Hero typography and spacing.",
    target: { pageScope: "component" },
    preservation: [],
    criteria: [
      { id: "typography", kind: "css-property-change", mandatory: true, propertyGroup: "typography", properties: ["font-size"], expectedValue: null, pageScope: "component", targetFiles: ["frontend/src/Hero.jsx"], stylesheetFiles: ["frontend/src/hero.css"] },
      { id: "spacing", kind: "css-property-change", mandatory: true, propertyGroup: "spacing", properties: ["padding"], expectedValue: null, pageScope: "component", targetFiles: ["frontend/src/Hero.jsx"], stylesheetFiles: ["frontend/src/hero.css"] },
    ],
  };
  assert.equal(validateCssOutcomes(original, candidate, plan).status, "verified");
});

test("accepts a static inline style change and treats dynamic inline styling as inconclusive", () => {
  const original = [{ path: "frontend/src/Hero.jsx", content: 'export default function Hero(){ return <section style={{ backgroundColor: "black" }}>Hero</section>; }' }];
  const candidate = [{ path: "frontend/src/Hero.jsx", content: 'export default function Hero(){ return <section style={{ backgroundColor: "white" }}>Hero</section>; }' }];
  const plan = {
    instruction: "Change Hero background to white.", target: { pageScope: "component" }, preservation: [],
    criteria: [{ id: "background", kind: "css-property-change", mandatory: true, propertyGroup: "background", properties: ["background", "background-color"], expectedValue: "white", pageScope: "component", targetFiles: ["frontend/src/Hero.jsx"], stylesheetFiles: [] }],
  };
  assert.equal(validateCssOutcomes(original, candidate, plan).status, "verified");
  const dynamic = [{ path: "frontend/src/Hero.jsx", content: "export default function Hero(){ const styles = getStyles(); return <section style={styles}>Hero</section>; }" }];
  assert.equal(validateCssOutcomes(original, dynamic, plan).status, "inconclusive");
});

test("does not verify a homepage request when the changed class belongs only to another route", () => {
  const original = routedFixture();
  const candidate = original.map((file) => ({ ...file }));
  candidate.find((file) => file.path.endsWith("global.css")).content = ".home-hero { background: #000; } .hero { background: white; }";
  const result = validateCssOutcomes(original, candidate, routedBackgroundPlan());
  assert.notEqual(result.status, "verified");
  assert.ok(result.findings.some((finding) => ["CSS_SELECTOR_UNREACHABLE", "CSS_SELECTOR_REACHABILITY_INCONCLUSIVE"].includes(finding.code)));
});

test("does not verify a wrong-route-only selector for a homepage change", () => {
  const original = routedFixture({ homeCss: ".home-hero { background: #000; }", contactCss: ".contact-only { background: #000; }" });
  const candidate = original.map((file) => ({ ...file }));
  candidate.find((file) => file.path.endsWith("global.css")).content = ".home-hero { background: #000; } .contact-only { background: white; }";
  const result = validateCssOutcomes(original, candidate, routedBackgroundPlan());
  assert.notEqual(result.status, "verified");
});

test("does not verify an unscoped shared selector used by homepage and contact routes", () => {
  const original = routedFixture({ sharedHero: true, homeCss: ".hero { background: #000; }", contactCss: "" });
  const candidate = original.map((file) => ({ ...file }));
  candidate.find((file) => file.path.endsWith("global.css")).content = ".hero { background: white; }";
  const result = validateCssOutcomes(original, candidate, routedBackgroundPlan());
  assert.equal(result.status, "inconclusive");
  assert.ok(result.findings.some((finding) => finding.code === "CSS_SELECTOR_REACHABILITY_INCONCLUSIVE"));
});

test("accepts a shared component style only after adding a homepage-specific scope", () => {
  const original = routedFixture({ sharedHero: true, homeCss: ".hero { background: #000; }", contactCss: "" });
  const candidate = original.map((file) => ({ ...file }));
  candidate.find((file) => file.path.endsWith("global.css")).content = ".hero { background: #000; } .homepage .hero { background: white; }";
  assert.equal(validateCssOutcomes(original, candidate, routedBackgroundPlan()).status, "verified");
});

test("verifies a selector owned uniquely by the homepage route", () => {
  const original = routedFixture();
  const candidate = original.map((file) => ({ ...file }));
  candidate.find((file) => file.path.endsWith("global.css")).content = ".home-hero { background: white; } .hero { background: #000; }";
  assert.equal(validateCssOutcomes(original, candidate, routedBackgroundPlan()).status, "verified");
});

test("returns inconclusive when route composition is dynamic", () => {
  const original = routedFixture({ dynamicRoute: true, homeCss: ".homepage { background: #000; }", contactCss: "" });
  const candidate = original.map((file) => ({ ...file }));
  candidate.find((file) => file.path.endsWith("global.css")).content = ".homepage { background: white; }";
  const result = validateCssOutcomes(original, candidate, routedBackgroundPlan());
  assert.equal(result.status, "inconclusive");
  assert.ok(result.findings.some((finding) => finding.code === "CSS_SELECTOR_REACHABILITY_INCONCLUSIVE"));
});

test("does not treat custom pathname routing as homepage ownership", () => {
  const original = customRoutedFixture();
  const candidate = original.map((file) => ({ ...file }));
  candidate.find((file) => file.path.endsWith("global.css")).content = ".hero { background: white; }";
  const result = validateCssOutcomes(original, candidate, routedBackgroundPlan());
  assert.equal(result.status, "inconclusive");
  assert.ok(result.findings.some((finding) => finding.code === "CSS_SELECTOR_REACHABILITY_INCONCLUSIVE"));
});

test("keeps site-wide CSS verification independent from route ownership", () => {
  const original = routedFixture();
  const candidate = original.map((file) => ({ ...file }));
  candidate.find((file) => file.path.endsWith("global.css")).content = ".home-hero { background: #000; } .hero { background: white; }";
  const plan = routedBackgroundPlan();
  plan.instruction = "Change the site-wide background color to white.";
  plan.target.pageScope = "site-wide";
  plan.criteria[0].pageScope = "site-wide";
  assert.equal(validateCssOutcomes(original, candidate, plan).status, "verified");
});
