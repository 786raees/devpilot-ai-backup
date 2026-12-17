const assert = require("node:assert/strict");
const test = require("node:test");

const {
  buildGenerationPlan,
  validateGenerationPlan,
  generationPlanRequiresBackend,
  GENERATION_PLAN_VERSION,
  MAX_GENERATION_PLAN_BYTES,
} = require("../src/generation/planning/generationPlan");
const { buildOptionalIntegrationContract } = require("../src/generation/contracts/integrationContract");
const { getProjectContract } = require("../src/generation/schemas/projectContract");

function requirements(overrides = {}) {
  return {
    projectType: "Portfolio",
    targetAudience: "Independent creative directors",
    pages: ["Home", "Portfolio", "Contact"],
    features: ["Search", "Authentication", "Custom editorial workflow"],
    devices: ["Desktop", "Tablet", "Mobile"],
    ...overrides,
  };
}

function plan(overrides = {}) {
  return buildGenerationPlan({
    project: { prompt: "Build a portfolio that helps prospective clients evaluate the work." },
    requirements: requirements(),
    ...overrides,
  });
}

test("builds the bounded version 2 functional blueprint with provided purpose and audience", () => {
  const value = plan();

  assert.equal(value.version, 2);
  assert.equal(value.version, GENERATION_PLAN_VERSION);
  assert.deepEqual(value.purpose, {
    statement: "Build a portfolio that helps prospective clients evaluate the work.",
    category: "Portfolio",
    status: "provided",
  });
  assert.deepEqual(value.audience, { description: "Independent creative directors", status: "provided" });
  assert.deepEqual(value.pages.map(({ id, name, route }) => ({ id, name, route })), [
    { id: "page-home", name: "Home", route: "/" },
    { id: "page-portfolio", name: "Portfolio", route: "/portfolio" },
    { id: "page-contact", name: "Contact", route: "/contact" },
  ]);
  assert.deepEqual(value.navigation.relationships[0].pageIds, value.pages.map((page) => page.id));
  assert.equal(validateGenerationPlan(value).valid, true);
  assert.ok(Buffer.byteLength(JSON.stringify(value), "utf8") <= MAX_GENERATION_PLAN_BYTES);
});

test("missing purpose and audience remain empty and explicitly unresolved", () => {
  const value = buildGenerationPlan({ requirements: { pages: [], features: [], devices: [] } });

  assert.deepEqual(value.purpose, { statement: "", category: "", status: "unresolved" });
  assert.deepEqual(value.audience, { description: "", status: "unresolved" });
  assert.ok(value.unresolved.some((item) => item.path === "purpose"));
  assert.ok(value.unresolved.some((item) => item.path === "audience"));
  assert.equal(validateGenerationPlan(value).valid, true);
});

test("stable IDs and routes are deterministic and collision safe", () => {
  const input = requirements({
    pages: ["Home", "About Us", "About-Us", "About_Us"],
    features: ["AI Chat", "AI-Chat", "AI_Chat"],
  });
  const first = buildGenerationPlan({ project: { prompt: "A stable plan" }, requirements: input });
  const second = buildGenerationPlan({ project: { prompt: "A stable plan" }, requirements: input });

  assert.deepEqual(first, second);
  assert.deepEqual(first.pages.map((page) => page.id), ["page-home", "page-about-us", "page-about-us-2", "page-about-us-3"]);
  assert.deepEqual(first.pages.map((page) => page.route), ["/", "/about-us", "/about-us-2", "/about-us-3"]);
  assert.deepEqual(first.features.map((feature) => feature.id), ["feature-ai-chat", "feature-ai-chat-2", "feature-ai-chat-3"]);
  assert.equal(validateGenerationPlan(first).valid, true);
});

test("preserves requested order and does not silently apply the future five-page policy", () => {
  const pages = ["Home", "About", "Services", "Pricing", "Portfolio", "Contact"];
  const value = plan({ requirements: requirements({ pages, features: [] }) });

  assert.deepEqual(value.pages.map((page) => page.name), pages);
  assert.equal(value.pages.length, 6);
  assert.ok(value.pages.every((page) => page.routeStatus === "deterministic-default"));
  assert.equal(validateGenerationPlan(value).valid, true);

  const homeLater = plan({ requirements: requirements({ pages: ["About", "Home"], features: [] }) });
  assert.deepEqual(homeLater.pages.map((page) => page.route), ["/about", "/"]);
});

test("assigns feature ownership only from page-name evidence", () => {
  const value = plan({ requirements: requirements({ pages: ["Home", "Search"], features: ["Search", "Custom editorial workflow"] }) });
  const search = value.features.find((feature) => feature.name === "Search");
  const custom = value.features.find((feature) => feature.name === "Custom editorial workflow");

  assert.deepEqual(search.ownerPageIds, ["page-search"]);
  assert.equal(search.ownershipStatus, "deterministic-default");
  assert.deepEqual(custom.ownerPageIds, []);
  assert.equal(custom.ownershipStatus, "unresolved");
  assert.ok(value.unresolved.some((item) => item.path === `features.${custom.id}.ownerPageIds`));

  const legacySearch = value.featureAssignments.find((item) => item.feature === "Search");
  assert.deepEqual(legacySearch.pageNames, ["Search"]);
  assert.equal(legacySearch.status, "resolved-by-name-evidence");
});

test("requires strong page-name evidence before assigning feature ownership", () => {
  const value = plan({
    requirements: requirements({
      pages: ["Customer Dashboard"],
      features: ["Customer notifications", "Customer Dashboard notifications"],
    }),
  });
  const generic = value.features.find((feature) => feature.name === "Customer notifications");
  const strong = value.features.find((feature) => feature.name === "Customer Dashboard notifications");

  assert.deepEqual(generic.ownerPageIds, []);
  assert.equal(generic.ownershipStatus, "unresolved");
  assert.ok(value.unresolved.some((item) => item.path === `features.${generic.id}.ownerPageIds`));
  assert.deepEqual(strong.ownerPageIds, ["page-customer-dashboard"]);
  assert.equal(strong.ownershipStatus, "deterministic-default");
});

test("supported feature semantics are inferred while unsupported semantics stay unresolved", () => {
  const value = plan({ requirements: requirements({ pages: ["Home", "Search"], features: ["Search", "Custom editorial workflow"] }) });
  const search = value.features.find((feature) => feature.name === "Search");
  const custom = value.features.find((feature) => feature.name === "Custom editorial workflow");

  assert.equal(search.trigger.status, "inferred-from-supported-feature");
  assert.equal(search.expectedOutcome.status, "inferred-from-supported-feature");
  assert.deepEqual(search.uiStates.values, ["idle", "searching", "results", "empty", "error"]);
  assert.equal(custom.trigger.status, "unresolved");
  assert.equal(custom.expectedOutcome.status, "unresolved");
  assert.deepEqual(custom.uiStates.values, []);
  assert.ok(value.unresolved.some((item) => item.path === `features.${custom.id}.trigger`));
});

test("does not invent backend, authentication, or persistence requirements for an explicitly frontend-only website", () => {
  const value = buildGenerationPlan({
    project: { prompt: "Create a frontend-only static brochure site with no backend or database." },
    requirements: { projectType: "Business", targetAudience: "Local customers", pages: ["Home", "About"], features: [], devices: ["Mobile"] },
  });

  assert.deepEqual(value.features, []);
  assert.deepEqual(value.backendRequirements, []);
  assert.deepEqual(value.backendCapabilities, []);
  assert.equal(validateGenerationPlan(value).valid, true);
});

test("uses the default MERN starter contract unless frontend-only intent is explicit", () => {
  const defaultPlan = buildGenerationPlan({
    project: { prompt: "Create a university information portal." },
    requirements: { projectType: "Education", targetAudience: "Students", pages: ["Home"], features: [], devices: ["Desktop"] },
  });
  assert.deepEqual(defaultPlan.features, []);
  assert.equal(defaultPlan.acceptanceCriteria.some((criterion) => criterion.type === "feature-outcome"), false);
  assert.equal(generationPlanRequiresBackend(defaultPlan), true);
  assert.deepEqual(defaultPlan.backendRequirements.map(({ capability, status, featureId }) => ({ capability, status, featureId })), [
    { capability: "server-integration", status: "provided", featureId: null },
  ]);
  assert.equal(getProjectContract(defaultPlan).requiresBackend, true);

  const notesOnlyFrontendPlan = buildGenerationPlan({
    project: { prompt: "Create a university information portal." },
    requirements: { projectType: "Education", targetAudience: "Students", pages: ["Home"], features: [], devices: ["Desktop"], notes: "Frontend-only prototype; no backend is required." },
  });
  assert.equal(generationPlanRequiresBackend(notesOnlyFrontendPlan), false);
  assert.deepEqual(notesOnlyFrontendPlan.backendRequirements, []);
});

test("classifies explicit backend intent from prompt, notes, feature selections, and extracted requirements text", () => {
  const promptPlan = buildGenerationPlan({
    project: { prompt: "Build a member portal with login and persistent user accounts." },
    requirements: { pages: ["Home"], features: [], devices: ["Desktop"] },
  });
  assert.equal(generationPlanRequiresBackend(promptPlan), true);
  assert.deepEqual(promptPlan.backendRequirements.map(({ capability, status }) => ({ capability, status })), [
    { capability: "authentication", status: "provided" },
    { capability: "data-persistence", status: "provided" },
  ]);
  assert.equal(getProjectContract(promptPlan).requiresBackend, true);

  const notesPlan = buildGenerationPlan({
    project: { prompt: "Build a records tool." },
    requirements: { pages: ["Home"], features: [], notes: "Use server-side CRUD for persistent records.", devices: ["Desktop"] },
  });
  assert.equal(generationPlanRequiresBackend(notesPlan), true);
  assert.ok(notesPlan.backendRequirements.some((requirement) => requirement.capability === "server-crud"));

  const featurePlan = buildGenerationPlan({
    project: { prompt: "Build a project workspace." },
    requirements: { pages: ["Home"], features: ["User authentication", "Persistent user data", "Server-side CRUD"], devices: ["Desktop"] },
  });
  assert.equal(generationPlanRequiresBackend(featurePlan), true);
  assert.deepEqual(featurePlan.backendRequirements.map(({ capability, status }) => ({ capability, status })), [
    { capability: "authentication", status: "provided" },
    { capability: "data-persistence", status: "provided" },
    { capability: "server-crud", status: "provided" },
  ]);

  const documentPlan = buildGenerationPlan({
    project: { prompt: "Build a website." },
    requirements: { pages: ["Home"], features: [], devices: ["Desktop"] },
    attachments: [{ extractedText: "The application must store customer records in a database." }],
  });
  assert.equal(generationPlanRequiresBackend(documentPlan), true);
  assert.ok(documentPlan.backendRequirements.some((requirement) => requirement.capability === "data-persistence"));
});

test("keeps coordinated negative backend exclusions frontend-only", () => {
  const value = buildGenerationPlan({
    project: {
      prompt: "No backend, Express, Node APIs, MongoDB, authentication, database persistence or external service integrations.",
    },
    requirements: { pages: ["Home"], features: [], devices: ["Desktop"] },
  });

  assert.equal(generationPlanRequiresBackend(value), false);
  assert.deepEqual(value.backendRequirements, []);
});

test("preserves a positive backend requirement after a negative exclusion list", () => {
  const value = buildGenerationPlan({
    project: {
      prompt: "No backend, Express, Node APIs, MongoDB, authentication, database persistence or external service integrations. However, users must be able to log in with accounts.",
    },
    requirements: { pages: ["Home"], features: [], devices: ["Desktop"] },
  });

  assert.equal(generationPlanRequiresBackend(value), true);
  assert.ok(value.backendRequirements.some((requirement) => requirement.capability === "authentication" && requirement.status === "provided"));
  assert.equal(value.backendRequirements.some((requirement) => requirement.capability === "data-persistence" && requirement.status === "provided"), false);
});

test("keeps client-side Campus Connect search frontend-only despite explicit backend exclusions", () => {
  const value = buildGenerationPlan({
    project: {
      prompt: "Build Campus Connect with Dashboard, Events, and Resources pages. Include meaningful navigation, Events and Resources browsing, client-side search and filtering, responsive menus. Frontend-only: no backend, authentication, database, APIs, or external integrations.",
    },
    requirements: {
      projectType: "Education",
      targetAudience: "University students",
      pages: ["Dashboard", "Events", "Resources"],
      features: ["Search"],
      devices: ["Desktop", "Mobile"],
      notes: "Frontend-only prototype; no backend functionality.",
    },
  });

  assert.equal(validateGenerationPlan(value).valid, true);
  assert.equal(generationPlanRequiresBackend(value), false);
  const search = value.features.find((item) => item.name === "Search");
  assert.deepEqual(search.ownerPageIds, ["page-events", "page-resources"]);
  assert.equal(search.ownershipStatus, "inferred-from-supported-feature");
  assert.deepEqual(value.featureAssignments.find((item) => item.feature === "Search")?.pageNames, ["Events", "Resources"]);
  assert.equal(value.featureAssignments.find((item) => item.feature === "Search")?.status, "resolved-by-explicit-page-intent");
  assert.equal(value.backendRequirements.some((item) => item.capability === "search"), false);
  assert.equal(value.features.find((item) => item.name === "Search")?.implementation.mode, "client-side");
  assert.deepEqual(value.features.find((item) => item.name === "Search")?.implementation.backendCapabilities, []);
  assert.equal(getProjectContract(value).requiresBackend, false);
});

test("keeps generic Search ownership unresolved without page-specific intent", () => {
  const value = buildGenerationPlan({
    project: { prompt: "Create a website with a search feature." },
    requirements: { projectType: "Education", targetAudience: "Students", pages: ["Dashboard", "Events", "Resources"], features: ["Search"], devices: ["Desktop"] },
  });

  const search = value.features.find((item) => item.name === "Search");
  assert.deepEqual(search.ownerPageIds, []);
  assert.equal(search.ownershipStatus, "unresolved");
  assert.ok(value.unresolved.some((item) => item.path === "features.feature-search.ownerPageIds"));
  assert.equal(generationPlanRequiresBackend(value), true);
  assert.equal(value.backendRequirements.find((item) => item.capability === "search")?.status, "unresolved");
  assert.equal(value.backendRequirements.find((item) => item.capability === "server-integration")?.status, "provided");
});

test("keeps client-side filtering and navigation frontend-only while preserving backend search intent", () => {
  const clientSide = buildGenerationPlan({
    project: { prompt: "Create a frontend-only events site with client-side filtering and navigation. No backend is needed." },
    requirements: { pages: ["Events"], features: ["Search"], devices: ["Desktop"] },
  });
  assert.equal(generationPlanRequiresBackend(clientSide), false);

  const databaseBacked = buildGenerationPlan({
    project: { prompt: "Create an events site with search over persistent database records." },
    requirements: { pages: ["Events"], features: [], devices: ["Desktop"] },
  });
  assert.equal(generationPlanRequiresBackend(databaseBacked), true);
  assert.ok(databaseBacked.backendRequirements.some((item) => item.capability === "search" && item.status === "provided"));

  const serverSide = buildGenerationPlan({
    project: { prompt: "Create an events site with server-side API search." },
    requirements: { pages: ["Events"], features: [], devices: ["Desktop"] },
  });
  assert.equal(generationPlanRequiresBackend(serverSide), true);
  assert.ok(serverSide.backendRequirements.some((item) => item.capability === "search" && item.status === "provided"));
});

test("records explicit Search implementation intent without inventing backend work", () => {
  const makePlan = (prompt) => buildGenerationPlan({
    project: { prompt },
    requirements: { projectType: "Education", targetAudience: "Students", pages: ["Events"], features: ["Search"], devices: ["Desktop"] },
  });

  const clientSide = makePlan("Build a frontend-only events site with client-side search and filtering. No backend, database, persistence, API, or authentication.");
  assert.equal(clientSide.features[0].implementation.mode, "client-side");
  assert.deepEqual(clientSide.features[0].implementation.backendCapabilities, []);
  assert.equal(clientSide.features[0].persistence.required, false);
  assert.equal(clientSide.backendRequirements.some((item) => item.capability === "search"), false);

  const backendPowered = makePlan("Build an events site with backend API search.");
  assert.equal(backendPowered.features[0].implementation.mode, "backend-powered");
  assert.deepEqual(backendPowered.features[0].implementation.backendCapabilities, ["search"]);
  assert.equal(backendPowered.backendRequirements.find((item) => item.capability === "search")?.status, "provided");

  const persistent = makePlan("Build an events site with persistent saved searches in a database.");
  assert.equal(persistent.features[0].implementation.persistence.required, true);
  assert.ok(persistent.features[0].implementation.backendCapabilities.includes("data-persistence"));
  assert.ok(persistent.backendRequirements.some((item) => item.capability === "data-persistence" && item.status === "provided"));

  const authenticated = makePlan("Build an events site with authenticated search for signed-in users.");
  assert.equal(authenticated.features[0].implementation.authentication.required, true);
  assert.ok(authenticated.features[0].implementation.backendCapabilities.includes("authentication"));
  assert.ok(authenticated.backendRequirements.some((item) => item.capability === "authentication" && item.status === "provided"));

  const ambiguous = makePlan("Build an events site with a search feature.");
  assert.equal(ambiguous.features[0].implementation.mode, "unresolved");
  assert.ok(ambiguous.unresolved.some((item) => item.path === "features.feature-search.implementation"));
});

test("recognizes frontend-state Search notes and keeps the generic MERN starter separate", () => {
  const value = buildGenerationPlan({
    project: { prompt: "Build Campus Events Hub with Home, Events, and About pages." },
    requirements: {
      projectType: "Education",
      targetAudience: "University students",
      pages: ["Home", "Events", "About"],
      features: ["Search"],
      devices: ["Desktop", "Mobile"],
      notes: "Search events by title. Category filtering using frontend state. Allow users to reset filters.",
    },
  });

  const search = value.features.find((feature) => feature.name === "Search");
  assert.deepEqual(search.ownerPageIds, ["page-events"]);
  assert.equal(search.implementation.mode, "client-side");
  assert.equal(search.implementation.persistence.required, false);
  assert.deepEqual(search.backendRequirementIds, []);
  assert.equal(value.backendRequirements.some((requirement) => requirement.capability === "search"), false);
  assert.ok(value.backendRequirements.some((requirement) => requirement.capability === "server-integration" && requirement.featureId === null));
  assert.equal(value.unresolved.some((item) => item.path.startsWith("features.feature-search") || item.path.startsWith("backendRequirements.backend-search")), false);
});

test("keeps ambiguous UI labels frontend-only when the project explicitly excludes backend infrastructure", () => {
  const staticPlan = buildGenerationPlan({
    project: { prompt: "Create a frontend-only static portfolio with a client-side search UI, admin dashboard mockup, analytics cards, and notification styling; no backend or database." },
    requirements: { projectType: "Portfolio", targetAudience: "Creative directors", pages: ["Home"], features: ["Search", "Admin panel", "Analytics", "Notifications"], devices: ["Desktop"] },
  });

  assert.equal(generationPlanRequiresBackend(staticPlan), false);
  assert.ok(staticPlan.backendRequirements.every((requirement) => requirement.status === "unresolved"));
  assert.equal(getProjectContract(staticPlan).requiresBackend, false);

  const explicitlyFrontendOnly = buildGenerationPlan({
    project: { prompt: "Frontend-only static brochure site; no backend or database is needed." },
    requirements: { pages: ["Home"], features: [], devices: ["Desktop"] },
  });
  assert.equal(generationPlanRequiresBackend(explicitlyFrontendOnly), false);

  const explicitPlan = buildGenerationPlan({
    project: { prompt: "Create an admin dashboard for managing users and server-backed analytics." },
    requirements: { pages: ["Home"], features: ["Admin panel", "Analytics"], devices: ["Desktop"] },
  });
  assert.equal(generationPlanRequiresBackend(explicitPlan), true);
  assert.ok(explicitPlan.backendRequirements.some((requirement) => requirement.status === "provided" && requirement.capability === "admin"));
  assert.ok(explicitPlan.backendRequirements.some((requirement) => requirement.status === "provided" && requirement.capability === "analytics"));
});

test("feature-linked backend intent remains unresolved instead of inventing endpoints, models, or persistence", () => {
  const value = plan({ requirements: requirements({ pages: ["Home", "Authentication"], features: ["Authentication", "Search"] }) });
  const authentication = value.features.find((feature) => feature.name === "Authentication");
  const search = value.features.find((feature) => feature.name === "Search");
  const backend = value.backendRequirements[0];

  assert.deepEqual(authentication.backendRequirementIds, [backend.id]);
  assert.equal(backend.featureId, authentication.id);
  assert.equal(backend.capability, "authentication");
  assert.deepEqual(backend.endpoints, []);
  assert.deepEqual(backend.models, []);
  assert.deepEqual(backend.authentication, { required: true, status: "provided" });
  assert.deepEqual(authentication.persistence, { required: null, status: "unresolved" });
  const searchBackend = value.backendRequirements.find((item) => item.featureId === search.id);
  assert.deepEqual(search.backendRequirementIds, [searchBackend.id]);
  assert.equal(searchBackend.capability, "search");
  assert.equal(searchBackend.status, "unresolved");
  assert.deepEqual(searchBackend.endpoints, []);
  assert.deepEqual(searchBackend.models, []);
  assert.deepEqual(searchBackend.authentication, { required: null, status: "unresolved" });
  assert.deepEqual(search.persistence, { required: null, status: "unresolved" });
  assert.ok(value.unresolved.some((item) => item.path === `backendRequirements.${backend.id}.endpoints`));
});

test("uses one conservative backend decision for v2 and legacy compatibility projections", () => {
  const ambiguousFeatures = ["Search", "CMS", "Admin panel", "Analytics", "Notifications"];
  const value = plan({ requirements: requirements({ pages: ["Home"], features: ambiguousFeatures }) });

  assert.deepEqual(value.backendRequirements.map(({ capability, status }) => ({ capability, status })), [
    { capability: "search", status: "unresolved" },
    { capability: "content-management", status: "unresolved" },
    { capability: "admin", status: "unresolved" },
    { capability: "analytics", status: "unresolved" },
    { capability: "notifications", status: "unresolved" },
    { capability: "server-integration", status: "provided" },
  ]);
  assert.deepEqual(value.backendCapabilities.map(({ name, status }) => ({ name, status })), [
    { name: "search", status: "unresolved" },
    { name: "content-management", status: "unresolved" },
    { name: "admin", status: "unresolved" },
    { name: "analytics", status: "unresolved" },
    { name: "notifications", status: "unresolved" },
    { name: "server-integration", status: "known" },
  ]);
  assert.deepEqual(value.requestedCapabilities, []);
  assert.deepEqual(buildOptionalIntegrationContract({ backendCapabilities: value.backendCapabilities }).contract?.capabilities, [
    { id: "server-integration", status: "unresolved", sourceFeature: "Default MERN starter" },
  ]);

  const withKnownAuthentication = plan({
    requirements: requirements({ pages: ["Authentication"], features: ["Authentication", ...ambiguousFeatures] }),
  });
  const contract = buildOptionalIntegrationContract({ backendCapabilities: withKnownAuthentication.backendCapabilities }).contract;
  assert.deepEqual(contract?.capabilities, [{ id: "authentication", status: "unresolved", sourceFeature: "Authentication" }]);
});

test("preserves provided purpose through 3000 characters and marks oversized input unresolved", () => {
  for (const length of [1201, 3000]) {
    const value = buildGenerationPlan({ project: { prompt: "p".repeat(length) }, requirements: requirements() });
    assert.equal(value.purpose.statement.length, length);
    assert.equal(value.purpose.status, "provided");
    assert.equal(validateGenerationPlan(value).valid, true);
  }

  const oversized = buildGenerationPlan({ project: { prompt: "p".repeat(3001) }, requirements: requirements() });
  assert.equal(oversized.purpose.statement.length, 3000);
  assert.equal(oversized.purpose.status, "unresolved");
  assert.ok(oversized.unresolved.some((item) => item.path === "purpose.statement" && /exceeded 3000/.test(item.reason)));
  assert.equal(validateGenerationPlan(oversized).valid, true);
});

test("marks bounded long page and feature names unresolved without losing deterministic identity", () => {
  const longPage = `Page ${"p".repeat(180)}`;
  const longFeature = `Feature ${"f".repeat(180)}`;
  const value = buildGenerationPlan({
    project: { prompt: "Plan bounded names." },
    requirements: requirements({ pages: [longPage], features: [longFeature] }),
  });

  assert.equal(value.pages[0].name.length, 160);
  assert.equal(value.pages[0].nameStatus, "unresolved");
  assert.equal(value.pages[0].responsibilityStatus, "unresolved");
  assert.equal(value.features[0].name.length, 160);
  assert.equal(value.features[0].requirementStatus, "unresolved");
  assert.deepEqual(value.features[0].ownerPageIds, []);
  assert.ok(value.unresolved.some((item) => item.path === `pages.${value.pages[0].id}.name`));
  assert.ok(value.unresolved.some((item) => item.path === `features.${value.features[0].id}.name`));
  assert.equal(validateGenerationPlan(value).valid, true);
});

test("allocates collision-safe acceptance criterion IDs and validates uniqueness", () => {
  const sharedPrefix = "Feature ".concat("x".repeat(90));
  const value = plan({
    requirements: requirements({ pages: ["Home"], features: [`${sharedPrefix} alpha`, `${sharedPrefix} beta`] }),
  });
  const criteria = value.acceptanceCriteria.filter((criterion) => criterion.type === "feature-outcome");

  assert.equal(new Set(criteria.map((criterion) => criterion.id)).size, 2);
  assert.ok(criteria.every((criterion) => criterion.id.length <= 64));
  assert.equal(validateGenerationPlan(value).valid, true);

  const duplicate = structuredClone(value);
  duplicate.acceptanceCriteria.at(-1).id = duplicate.acceptanceCriteria.at(-2).id;
  assert.ok(validateGenerationPlan(duplicate).issues.includes("INVALID_GENERATION_PLAN_ACCEPTANCE"));
});

test("rejects empty provided purpose and audience provenance while allowing unresolved absence", () => {
  const value = plan();
  const emptyStatement = structuredClone(value);
  emptyStatement.purpose.statement = "   ";
  assert.ok(validateGenerationPlan(emptyStatement).issues.includes("INVALID_GENERATION_PLAN_PURPOSE"));

  const emptyCategory = structuredClone(value);
  emptyCategory.purpose.category = "   ";
  assert.ok(validateGenerationPlan(emptyCategory).issues.includes("INVALID_GENERATION_PLAN_PURPOSE"));

  const emptyAudience = structuredClone(value);
  emptyAudience.audience.description = "   ";
  assert.ok(validateGenerationPlan(emptyAudience).issues.includes("INVALID_GENERATION_PLAN_AUDIENCE"));

  const unresolved = structuredClone(value);
  unresolved.purpose = { statement: "", category: "", status: "unresolved" };
  unresolved.audience = { description: "", status: "unresolved" };
  assert.equal(validateGenerationPlan(unresolved).valid, true);
});

test("validation rejects broken page, backend, and acceptance references", () => {
  const value = plan({ requirements: requirements({ pages: ["Home", "Authentication"], features: ["Authentication"] }) });

  const badPage = structuredClone(value);
  badPage.features[0].ownerPageIds = ["page-missing"];
  assert.ok(validateGenerationPlan(badPage).issues.includes("INVALID_GENERATION_PLAN_FEATURE"));

  const badBackend = structuredClone(value);
  badBackend.features[0].backendRequirementIds = ["backend-missing"];
  assert.ok(validateGenerationPlan(badBackend).issues.includes("INVALID_GENERATION_PLAN_FEATURE_BACKEND_REFERENCE"));

  const badAcceptance = structuredClone(value);
  badAcceptance.acceptanceCriteria.find((item) => item.type === "feature-outcome").featureId = "feature-missing";
  assert.ok(validateGenerationPlan(badAcceptance).issues.includes("INVALID_GENERATION_PLAN_ACCEPTANCE_REFERENCE"));
});

test("retains renderable asset intent without inventing page or section destinations", () => {
  const assetManifest = [
    { assetId: "content-1", purpose: "portfolio-gallery", customPurpose: "Selected work", placement: "gallery", placementDetails: "Portfolio grid", instructions: "Keep the original crop" },
    { assetId: "content-2", purpose: "content-image", placement: "hero", page: "Home", sectionId: "hero" },
    { assetId: "reference-1", purpose: "design-reference", placement: "ai" },
    { assetId: "requirements-1", purpose: "requirements-document", placement: "ai" },
  ];
  const value = plan({ assetManifest });

  assert.deepEqual(value.assetAssignments.map((asset) => asset.assetId), ["content-1", "content-2"]);
  assert.deepEqual({ page: value.assetAssignments[0].page, sectionId: value.assetAssignments[0].sectionId, status: value.assetAssignments[0].status }, { page: null, sectionId: null, status: "stage-a-required" });
  assert.deepEqual({ page: value.assetAssignments[1].page, sectionId: value.assetAssignments[1].sectionId, status: value.assetAssignments[1].status }, { page: "Home", sectionId: "hero", status: "provided-assignment" });
});

test("one-page showcase keeps one root route and defers section navigation targets", () => {
  const value = buildGenerationPlan({
    project: { prompt: "Build one public showcase." },
    requirements: { pages: ["Portfolio"], features: [], devices: ["Mobile"] },
    showcaseMode: true,
  });
  assert.equal(value.scope.showcaseMode, true);
  assert.equal(value.pages[0].route, "/");
  assert.equal(value.navigation.mode, "in-page");
  assert.deepEqual(value.navigation.items[0], { pageId: "page-portfolio", label: "Portfolio", target: null, status: "unresolved" });
  assert.ok(value.unresolved.some((item) => item.path === "navigation.items.page-portfolio.target"));
  assert.equal(validateGenerationPlan(value).valid, true);

  const invalid = buildGenerationPlan({ requirements: { pages: ["Home", "About"], features: [], devices: [] }, showcaseMode: true });
  assert.ok(validateGenerationPlan(invalid).issues.includes("INVALID_GENERATION_PLAN_SHOWCASE_SCOPE"));
});

test("functional acceptance criteria reference stable feature IDs while v1 projections remain compatible", () => {
  const value = plan();
  const outcomeCriteria = value.acceptanceCriteria.filter((criterion) => criterion.type === "feature-outcome");

  assert.deepEqual(value.acceptanceCriteria.slice(0, 5).map((criterion) => criterion.type), [
    "page-coverage", "feature-coverage", "responsive-targets", "asset-integrity", "showcase-scope",
  ]);
  assert.deepEqual(outcomeCriteria.map((criterion) => criterion.featureId), value.features.map((feature) => feature.id));
  assert.ok(value.pages.every((page) => page.purpose && page.sections.length));
  assert.ok(Array.isArray(value.featureAssignments));
  assert.ok(Array.isArray(value.requestedCapabilities));
  assert.ok(Array.isArray(value.backendCapabilities));
});

test("enforces count and serialized-size bounds without mutating planner inputs", () => {
  const source = requirements({
    pages: Array.from({ length: 20 }, (_, index) => `Page ${index + 1}`),
    features: Array.from({ length: 40 }, (_, index) => `Custom feature ${index + 1}`),
  });
  const assets = Array.from({ length: 25 }, (_, index) => ({ assetId: `asset-${index + 1}`, purpose: "content-image", placement: "hero" }));
  const sourceSnapshot = structuredClone(source);
  const assetsSnapshot = structuredClone(assets);
  const value = buildGenerationPlan({ project: { prompt: "Bound the plan." }, requirements: source, assetManifest: assets });

  assert.equal(value.pages.length, 12);
  assert.equal(value.features.length, 32);
  assert.equal(value.assetAssignments.length, 20);
  assert.ok(value.unresolved.length <= 64);
  assert.ok(Buffer.byteLength(JSON.stringify(value), "utf8") <= MAX_GENERATION_PLAN_BYTES);
  assert.equal(validateGenerationPlan(value).valid, true);
  assert.deepEqual(source, sourceSnapshot);
  assert.deepEqual(assets, assetsSnapshot);

  const oversized = structuredClone(value);
  oversized.audience.description = "x".repeat(241);
  assert.ok(validateGenerationPlan(oversized).issues.includes("INVALID_GENERATION_PLAN_AUDIENCE"));
});
