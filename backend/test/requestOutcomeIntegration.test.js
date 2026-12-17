const assert = require("node:assert/strict");
const test = require("node:test");
const { validateCandidate, verifyRequestOutcome, repairCandidateOnce } = require("../src/services/projectGenerationService");

const project = {
  name: "Outcome site",
  summary: "A deterministic request-verification fixture.",
  stack: ["React", "Vite", "Node.js", "Express", "MongoDB"],
  entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" },
};

function files({ wrapper = true, background = "#000", bodyHomepage = false, heroBackground = "transparent", heading = "Welcome", about = "About" } = {}) {
  return [
    { path: "frontend/package.json", language: "json", content: '{"name":"outcome-site","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0"}}' },
    { path: "frontend/index.html", language: "html", content: '<!doctype html><html><body><div id="root"></div></body></html>' },
    { path: "frontend/src/main.jsx", language: "jsx", content: 'import React from "react"; import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import "./styles/global.css"; createRoot(document.getElementById("root")).render(<App />);' },
    { path: "frontend/src/App.jsx", language: "jsx", content: `export default function App(){ return <main${wrapper ? ' className="homepage"' : ""}><section className="hero"><h1>${heading}</h1></section><section className="about">${about}</section></main>; }` },
    { path: "frontend/src/styles/global.css", language: "css", content: `${bodyHomepage ? `body.homepage { background: ${background}; }` : `.homepage { background: ${background}; }`} .hero { background: ${heroBackground}; min-height: 50vh; padding: 2rem; } .about { padding: 2rem; }` },
    { path: "backend/package.json", language: "json", content: '{"name":"outcome-api","version":"1.0.0","dependencies":{"express":"^5.0.0","mongoose":"^8.0.0"}}' },
    { path: "backend/src/server.js", language: "javascript", content: 'const app = require("./app"); app.listen(3000);' },
    { path: "backend/src/app.js", language: "javascript", content: 'module.exports = require("express")();' },
    { path: "README.md", language: "markdown", content: "# Outcome site" },
    { path: ".gitignore", language: "text", content: "node_modules" },
    { path: ".env.example", language: "text", content: "MONGO_URI=" },
  ];
}

function candidate(candidateFiles) {
  return { schemaVersion: 1, project, designProfiles: [], files: candidateFiles };
}

const scope = {
  reason: "global-style-change",
  requestedFiles: [{ path: "frontend/src/styles/global.css", language: "css" }],
};

function context(original) {
  return {
    followUpInstruction: "Change the homepage background color to white. Homepage only.",
    existingGeneratedFiles: original,
    project: { prompt: "Build a site" },
    requirements: { pages: ["Home"], devices: ["Desktop", "Mobile"] },
    visualReferences: [],
    assetManifest: [],
  };
}

function routedOutcomeFiles(css = ".home-hero { background: #000; } .hero { background: #000; }") {
  return [
    { path: "frontend/src/main.jsx", language: "jsx", content: 'import App from "./App.jsx"; import "./styles/global.css"; export default App;' },
    { path: "frontend/src/App.jsx", language: "jsx", content: 'import { Routes, Route } from "react-router-dom"; import Home from "./pages/Home.jsx"; import Contact from "./pages/Contact.jsx"; export default function App(){ return <Routes><Route path="/" element={<Home />} /><Route path="/contact" element={<Contact />} /></Routes>; }' },
    { path: "frontend/src/pages/Home.jsx", language: "jsx", content: 'export default function Home(){ return <main className="homepage"><section className="home-hero" /></main>; }' },
    { path: "frontend/src/pages/Contact.jsx", language: "jsx", content: 'export default function Contact(){ return <main className="contact-page"><section className="hero" /></main>; }' },
    { path: "frontend/src/styles/global.css", language: "css", content: css },
  ];
}

test("a meaningful reachable homepage background follow-up passes candidate acceptance", () => {
  const original = files();
  const updated = files({ background: "white" });
  const validation = validateCandidate(candidate(updated), context(original), { isFollowUp: true, followUpScope: scope });
  assert.equal(validation.valid, true, JSON.stringify(validation.blockingIssues));
  assert.equal(validation.requestVerification.status, "verified");
});

test("an ineffective unreachable CSS follow-up is rejected", () => {
  const original = files({ wrapper: false });
  const updated = files({ wrapper: false, bodyHomepage: true, background: "white" });
  const validation = validateCandidate(candidate(updated), context(original), { isFollowUp: true, followUpScope: scope });
  assert.equal(validation.valid, false);
  assert.ok(validation.blockingIssues.some((issue) => issue.category === "outcome" && issue.code === "CSS_SELECTOR_UNREACHABLE"));
});

test("an unchanged follow-up cannot be treated as successful", () => {
  const original = files();
  const verification = verifyRequestOutcome(original, original.map((file) => ({ ...file })), context(original), scope);
  assert.equal(verification.status, "failed");
  assert.ok(verification.blockingFindings.some((finding) => finding.code === "REQUEST_OUTCOME_NO_CHANGE"));
});

test("changes outside the authorized targeted scope are rejected", () => {
  const original = files();
  const updated = files({ background: "white", about: "Changed unrelated content" });
  const verification = verifyRequestOutcome(original, updated, context(original), scope);
  assert.ok(verification.blockingFindings.some((finding) => finding.code === "REQUEST_SCOPE_VIOLATION" && finding.affectedFiles.includes("frontend/src/App.jsx")));
});

test("initial generation behavior does not run follow-up outcome checks", () => {
  const validation = validateCandidate(candidate(files()), { requirements: { devices: ["Desktop"] }, assetManifest: [] }, { isFollowUp: false });
  assert.equal(validation.requestVerification.status, "not_applicable");
  assert.equal(validation.blockingIssues.some((issue) => issue.category === "outcome"), false);
});

test("the existing bounded repair path can repair and revalidate an outcome failure", async () => {
  const original = files();
  const unchangedCandidate = candidate(files());
  const requestContext = context(original);
  const validation = validateCandidate(unchangedCandidate, requestContext, { isFollowUp: true, followUpScope: scope });
  assert.ok(validation.blockingIssues.some((issue) => issue.category === "outcome"));
  const previousFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ files: [{ path: "frontend/src/styles/global.css", content: ".homepage { background: white; } .hero { background: transparent; min-height: 50vh; padding: 2rem; } .about { padding: 2rem; }" }] }) } }] }),
    };
  };
  try {
    const repaired = await repairCandidateOnce(unchangedCandidate, validation, requestContext, {
      providerPayload: { model: "gpt-4.1-mini", messages: [{ role: "system", content: "test" }, { role: "user", content: "test" }] },
      apiKey: "test-key",
      generationId: "outcome-repair-test",
      deadlineAt: Date.now() + 30000,
    });
    assert.equal(calls, 1);
    const repairedValidation = validateCandidate(repaired, requestContext, { isFollowUp: true, followUpScope: scope });
    assert.equal(repairedValidation.valid, true);
    assert.equal(repairedValidation.requestVerification.status, "verified");
  } finally {
    global.fetch = previousFetch;
  }
});

test("verifyRequestOutcome does not accept a homepage style change owned only by another route", () => {
  const original = routedOutcomeFiles();
  const candidate = original.map((file) => ({ ...file }));
  candidate.find((file) => file.path.endsWith("global.css")).content = ".home-hero { background: #000; } .hero { background: white; }";
  const result = verifyRequestOutcome(
    original,
    candidate,
    {
      ...context(original),
      followUpInstruction: "Change the homepage background color to white. Homepage only.",
    },
    { reason: "global-style-change", requestedFiles: [{ path: "frontend/src/styles/global.css", language: "css" }] },
  );
  assert.notEqual(result.status, "verified");
  assert.ok(result.blockingFindings.some((finding) => ["CSS_SELECTOR_UNREACHABLE", "CSS_SELECTOR_REACHABILITY_INCONCLUSIVE"].includes(finding.code)));
});
