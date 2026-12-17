const GENERATION_PLAN_VERSION = 2;

const MAX_PAGES = 12;
const MAX_SECTIONS_PER_PAGE = 8;
const MAX_FEATURES = 32;
const MAX_BACKEND_REQUIREMENTS = 16;
const MAX_ASSETS = 20;
const MAX_ACCEPTANCE_CRITERIA = 48;
const MAX_UNRESOLVED_DECISIONS = 64;
const MAX_STRING_LENGTH = 160;
const MAX_PURPOSE_LENGTH = 3000;
const MAX_AUDIENCE_LENGTH = 240;
const MAX_ID_LENGTH = 64;
const MAX_INTENT_TEXT_LENGTH = 50000;
const MAX_GENERATION_PLAN_BYTES = 64 * 1024;

const PROVENANCE_STATUSES = Object.freeze([
  "provided",
  "deterministic-default",
  "inferred-from-supported-feature",
  "unresolved",
]);
const RESPONSIVE_TARGETS = Object.freeze(["Desktop", "Tablet", "Mobile"]);

const PAGE_PURPOSES = Object.freeze({
  about: "Explain the organization, story, or people behind the project.",
  blog: "Present readable editorial or article content.",
  contact: "Help visitors contact, inquire, or submit the requested information.",
  dashboard: "Present the authenticated or operational project workspace.",
  events: "Present requested events and help visitors understand relevant event details.",
  faq: "Answer common questions and reduce decision friction.",
  home: "Introduce the project and guide visitors toward the primary action.",
  portfolio: "Showcase selected work, projects, or case studies.",
  pricing: "Explain plans, value, and the appropriate conversion action.",
  resources: "Organize and present the requested resources for the intended audience.",
  services: "Explain the offered services and their value.",
});

// Compatibility only. Stage A visualSpecification remains authoritative for
// detailed visual sections, layout, imagery, responsive composition, and motion.
const SECTION_HINTS = Object.freeze({
  about: [["intro", "Introduce the organization or people."], ["story", "Explain the story, values, or approach."], ["cta", "Provide a relevant next step."]],
  blog: [["intro", "Establish the editorial purpose."], ["articles", "Present article or editorial content."], ["cta", "Provide a relevant subscription or contact action."]],
  contact: [["intro", "Set context for contacting the organization."], ["contact-form", "Provide the requested contact interaction."], ["contact-details", "Show useful contact or location information."]],
  dashboard: [["overview", "Summarize the user's workspace or current state."], ["activity", "Present the most relevant operational content."], ["actions", "Provide the primary workspace actions."]],
  events: [["intro", "Introduce the event offering."], ["events", "Present the requested event information."], ["cta", "Provide the relevant event action."]],
  faq: [["intro", "Frame the questions and audience need."], ["questions", "Present the requested questions and answers."], ["cta", "Provide a next step for unresolved questions."]],
  home: [["hero", "Introduce the project and primary action."], ["featured-content", "Present the most relevant proof, content, or offer."], ["cta", "Guide visitors toward the next meaningful action."]],
  portfolio: [["hero", "Introduce the work and its point of view."], ["work", "Present selected projects or case studies."], ["cta", "Provide a relevant inquiry or collaboration action."]],
  pricing: [["intro", "Explain the value of the available options."], ["plans", "Present plans or pricing choices."], ["faq", "Address common purchase or plan questions."]],
  resources: [["intro", "Establish the resource collection's purpose."], ["resources", "Present the requested resources."], ["cta", "Provide a relevant next step."]],
  services: [["intro", "Introduce the service offering."], ["services", "Explain the requested services and outcomes."], ["cta", "Provide a relevant inquiry or conversion action."]],
});

const BACKEND_CAPABILITY_RULES = Object.freeze([
  ["authentication", /\bauth(?:entication|orization)?\b|\blogin\b|\bsign\s*up\b/i],
  ["content-management", /\bcms\b|\bcontent management\b/i],
  ["payments", /\bpayment(?:s| integration)?\b|\bcheckout\b/i],
  ["ai-chat", /\bai chat\b|\bchatbot\b|\bassistant\b/i],
  ["admin", /\badmin(?: panel|istration)?\b/i],
  ["analytics", /\banalytics\b|\breporting\b/i],
  ["notifications", /\bnotifications?\b|\balerts?\b/i],
  ["search", /\bsearch\b/i],
  ["data-persistence", /\bpersistent\b|\bpersisted\b|\bdatabase\b|\bmongo(?:db)?\b/i],
  ["server-crud", /\bcrud\b|\bcreate\s+read\s+update\s+delete\b/i],
  ["server-integration", /\bserver[- ]side\b|\bbackend\b|\bapi\b|\bwebhook\b/i],
]);

const EXPLICIT_BACKEND_INTENT_RULES = Object.freeze([
  ["authentication", /\bauth(?:enticated|entication|orization)?\b|\bsigned[- ]in\b|\blogged[- ]in\b|\blog\s*in\b|\blogin\b|\bsign[- ]?up\b|\bsignup\b|\bregister(?:ed|ation)?\b|\baccount management\b|\buser accounts?\b|\bpassword reset\b|\bemail verification\b/i],
  ["content-management", /\bcontent management system\b|\bserver[- ]managed content\b/i],
  ["payments", /\bpayment(?:s| integration)?\b|\bcheckout\b/i],
  ["ai-chat", /\bai chat\b|\bchatbot\b|\bassistant\b/i],
  ["data-persistence", /\b(?:persistent|persisted|database[- ]backed|server[- ]managed|stored)\s+(?:user|account|customer|record|data|content|state|catalog|order|product)s?\b|\b(?:store|save|persist)\s+(?:user|account|customer|record|data|content|state|catalog|order|product)s?\b|\b(?:database|mongodb|mongo db)\b/i],
  ["server-crud", /\b(?:server[- ]side|backend|api[- ]backed)\s+(?:crud|create|read|update|delete|operations?)\b|\b(?:create|edit|update|delete|manag(?:e|ing|ement))\s+(?:users?|accounts?|records?|orders?|posts?|content|products?|items?)\b/i],
  ["server-integration", /\b(?:server[- ]side|backend)\s+(?:integration|api|service|webhook)\b|\bthird[- ]party integration\b|\b(?:send|deliver|schedule)\s+(?:email|emails|push|in[- ]app)?\s*notifications?\b/i],
  ["admin", /\badmin(?:istration)?(?:\s+(?:panel|dashboard|interface))?\b[\s\S]{0,90}\b(?:manag(?:e|ing|ement)|edit|delete|users?|records?|content)\b|\b(?:manag(?:e|ing|ement)|edit|delete)\b[\s\S]{0,90}\badmin(?:istration)?\b/i],
  ["analytics", /\banalytics?\b[\s\S]{0,90}\b(?:database|persistent|server|track|event|usage|stored)\b|\b(?:database|persistent|server|track|event|usage|stored)\b[\s\S]{0,90}\banalytics?\b/i],
  ["notifications", /\b(?:send|deliver|schedule|store|persist)\b[\s\S]{0,40}\bnotifications?\b|\bnotifications?\b[\s\S]{0,40}\b(?:send|deliver|schedule|store|persist|server|api)\b/i],
  ["search", /\b(?:search(?:es|ing)?)\b[\s\S]{0,90}\b(?:backend|database|persistent|server|api|records?|catalog|products?|users?|auth(?:enticated|entication)?|signed[- ]in|logged[- ]in)\b|\b(?:backend|database|persistent|server|api|records?|catalog|products?|users?|auth(?:enticated|entication)?|signed[- ]in|logged[- ]in)\b[\s\S]{0,90}\b(?:search(?:es|ing)?)\b/i],
]);

const PROJECT_BACKEND_FEATURE_NAMES = Object.freeze({
  authentication: "Authentication",
  "content-management": "Content management",
  payments: "Payments",
  "ai-chat": "AI chat",
  "data-persistence": "Persistent data",
  "server-crud": "Server-side CRUD",
  "server-integration": "Server-side integration",
  admin: "Admin data management",
  analytics: "Server-backed analytics",
  notifications: "Server notifications",
  search: "Server-backed search",
});

const DEFAULT_MERN_CAPABILITY = "server-integration";

// Bounded user-visible semantics only. No endpoint, model, or persistence
// detail is inferred from these labels; unsupported labels remain unresolved.
const FEATURE_SEMANTICS = Object.freeze({
  auth: {
    trigger: "The user submits an authentication form.",
    outcome: "The interface reports an authenticated result or an actionable authentication error.",
    states: ["idle", "submitting", "authenticated", "error"],
    backendCapability: "authentication",
    backendStatus: "provided",
  },
  authentication: {
    trigger: "The user submits an authentication form.",
    outcome: "The interface reports an authenticated result or an actionable authentication error.",
    states: ["idle", "submitting", "authenticated", "error"],
    backendCapability: "authentication",
    backendStatus: "provided",
  },
  "contact form": {
    trigger: "The visitor submits the contact form.",
    outcome: "The interface reports a successful submission or actionable validation and submission errors.",
    states: ["idle", "submitting", "success", "error"],
  },
  search: {
    trigger: "The user submits or changes a search query.",
    outcome: "The interface presents matching results, an empty result, or an actionable error.",
    states: ["idle", "searching", "results", "empty", "error"],
    backendCapability: "search",
    backendStatus: "unresolved",
  },
  "payment integration": {
    trigger: "The user initiates the requested payment flow.",
    outcome: "The interface reports a successful, cancelled, or failed payment result.",
    states: ["idle", "processing", "success", "cancelled", "error"],
    backendCapability: "payments",
    backendStatus: "provided",
  },
  "ai chat": {
    trigger: "The user submits a chat message.",
    outcome: "The interface presents a response or an actionable failure state.",
    states: ["idle", "submitting", "responding", "error"],
    backendCapability: "ai-chat",
    backendStatus: "provided",
  },
});

const FEATURE_IMPLEMENTATION_MODES = Object.freeze(["client-side", "backend-powered", "unresolved"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function boundedString(value, fallback = "", limit = MAX_STRING_LENGTH) {
  if (typeof value !== "string") return fallback;
  return value.trim().slice(0, limit);
}

function normalizedName(value) {
  return boundedString(value).replace(/\s+/g, " ");
}

function normalizeStringList(value, limit) {
  if (!Array.isArray(value)) return [];
  const result = [];
  const seen = new Set();
  for (const item of value) {
    const normalized = normalizedName(item);
    const key = normalized.toLowerCase();
    if (!normalized || seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
    if (result.length >= limit) break;
  }
  return result;
}

function normalizeRequirementEntries(value, limit) {
  if (!Array.isArray(value)) return [];
  const result = [];
  const seen = new Set();
  const usedBoundedValues = new Set();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const normalized = item.trim().replace(/\s+/g, " ");
    const key = normalized.toLowerCase();
    if (!normalized || seen.has(key)) continue;
    seen.add(key);
    let boundedValue = normalized.slice(0, MAX_STRING_LENGTH);
    let suffix = 2;
    while (usedBoundedValues.has(boundedValue.toLowerCase())) {
      const ending = ` (${suffix})`;
      boundedValue = `${normalized.slice(0, MAX_STRING_LENGTH - ending.length).trimEnd()}${ending}`;
      suffix += 1;
    }
    usedBoundedValues.add(boundedValue.toLowerCase());
    result.push({
      value: boundedValue,
      status: normalized.length > MAX_STRING_LENGTH ? "unresolved" : "provided",
      truncated: normalized.length > MAX_STRING_LENGTH,
    });
    if (result.length >= limit) break;
  }
  return result;
}

function slugify(value, fallback, limit = MAX_ID_LENGTH) {
  const slug = boundedString(value, fallback, limit)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, limit);
  return slug || fallback;
}

function createStableAllocator(prefix = "", initialValues = []) {
  const used = new Set(initialValues);
  return (value, fallback) => {
    const prefixLength = prefix ? prefix.length + 1 : 0;
    const base = slugify(value, fallback, MAX_ID_LENGTH - prefixLength);
    let candidate = prefix ? `${prefix}-${base}` : base;
    let suffix = 2;
    while (used.has(candidate)) {
      const ending = `-${suffix}`;
      const available = Math.max(1, MAX_ID_LENGTH - prefixLength - ending.length);
      const shortened = base.slice(0, available).replace(/-+$/g, "") || fallback;
      candidate = `${prefix ? `${prefix}-` : ""}${shortened}${ending}`;
      suffix += 1;
    }
    used.add(candidate);
    return candidate;
  };
}

function pagePurpose(pageName) {
  const key = normalizedName(pageName).toLowerCase();
  return PAGE_PURPOSES[key] || `Provide the requested ${normalizedName(pageName) || "page"} experience.`;
}

function pageSections(pageName) {
  const key = normalizedName(pageName).toLowerCase();
  const hints = SECTION_HINTS[key] || [
    ["intro", `Introduce the requested ${normalizedName(pageName) || "page"} experience.`],
    ["content", "Present the primary page-specific content."],
    ["cta", "Provide a relevant next step."],
  ];
  return hints.slice(0, MAX_SECTIONS_PER_PAGE).map(([id, purpose], index) => ({
    id: slugify(id, `section-${index + 1}`),
    purpose: boundedString(purpose),
    order: index + 1,
  }));
}

function tokenSet(value) {
  return new Set(normalizedName(value).toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length > 2));
}

function featurePageMatches(feature, pages) {
  const featureTokens = tokenSet(feature);
  if (!featureTokens.size) return [];
  return pages.filter((page) => {
    if (page.nameStatus === "unresolved") return false;
    const pageTokens = tokenSet(page.name);
    return pageTokens.size > 0 && [...pageTokens].every((token) => featureTokens.has(token));
  });
}

function explicitSearchPageMatches(feature, pages, intentText = "") {
  if (normalizedName(feature).toLowerCase() !== "search" || typeof intentText !== "string") return [];
  const clauses = intentText
    .split(/[.!?;\n]+/)
    .map((clause) => clause.trim())
    .filter((clause) => /\b(?:search(?:es|ing)?|filter(?:ing|able)?|searchable|filterable)\b/i.test(clause));
  if (!clauses.length) return [];

  return pages.filter((page) => {
    if (page.nameStatus === "unresolved") return false;
    const pageTokens = tokenSet(page.name);
    return pageTokens.size > 0 && clauses.some((clause) => {
      const clauseTokens = tokenSet(clause);
      return [...pageTokens].every((token) => clauseTokens.has(token));
    });
  });
}

function resolveFeaturePageOwnership(feature, pages, intentText = "") {
  const nameMatches = featurePageMatches(feature, pages);
  if (nameMatches.length) return { pages: nameMatches, status: "deterministic-default" };
  const explicitSearchMatches = explicitSearchPageMatches(feature, pages, intentText);
  if (explicitSearchMatches.length) {
    return { pages: explicitSearchMatches, status: "inferred-from-supported-feature" };
  }
  return { pages: [], status: "unresolved" };
}

function buildPages(pageEntries, showcaseMode, unresolved) {
  const allocatePageId = createStableAllocator("page");
  const allocateRoute = createStableAllocator();
  return pageEntries.map((entry, index) => {
    const name = entry.value;
    const homeRoute = normalizedName(name).toLowerCase() === "home";
    const routeSlug = allocateRoute(name, `page-${index + 1}`);
    const route = showcaseMode || homeRoute ? "/" : `/${routeSlug}`;
    const responsibility = pagePurpose(name);
    const page = {
      id: allocatePageId(name, `page-${index + 1}`),
      name,
      nameStatus: entry.status,
      route,
      routeStatus: "deterministic-default",
      responsibility,
      responsibilityStatus: entry.truncated ? "unresolved" : "deterministic-default",
      purpose: responsibility,
      sections: pageSections(name),
    };
    if (entry.truncated) addUnresolved(unresolved, `pages.${page.id}.name`, `The requested page name exceeded ${MAX_STRING_LENGTH} characters and was retained in bounded form.`);
    return page;
  });
}

function buildNavigation(pages, showcaseMode, unresolved) {
  const items = pages.map((page) => {
    if (showcaseMode) {
      unresolved.push({
        path: `navigation.items.${page.id}.target`,
        reason: "The one-page navigation target depends on Stage A section planning.",
        status: "unresolved",
      });
      return { pageId: page.id, label: page.name, target: null, status: "unresolved" };
    }
    return { pageId: page.id, label: page.name, target: page.route, status: "deterministic-default" };
  });
  return {
    mode: showcaseMode ? "in-page" : "multi-page",
    items,
    relationships: pages.length ? [{
      id: "primary-navigation",
      type: showcaseMode ? "in-page-navigation" : "global-navigation",
      pageIds: pages.map((page) => page.id),
      status: "deterministic-default",
    }] : [],
  };
}

function buildFeatureAssignments(featureEntries, pages, intentText = "") {
  return featureEntries.slice(0, MAX_FEATURES).map((entry) => {
    const feature = entry.value;
    const ownership = entry.truncated ? { pages: [], status: "unresolved" } : resolveFeaturePageOwnership(feature, pages, intentText);
    const matchedPages = ownership.pages;
    return {
      feature,
      pageNames: matchedPages.map((page) => page.name),
      scope: matchedPages.length ? "page" : "project",
      status: matchedPages.length
        ? ownership.status === "deterministic-default" ? "resolved-by-name-evidence" : "resolved-by-explicit-page-intent"
        : "unresolved-page-ownership",
    };
  });
}

function boundedIntentText(value) {
  return typeof value === "string" ? value.trim().slice(0, MAX_INTENT_TEXT_LENGTH) : "";
}

function collectBackendIntentText(project, requirements, attachments, assetManifest, featureNames) {
  const documentText = [
    ...(Array.isArray(attachments) ? attachments : []),
    ...(Array.isArray(assetManifest) ? assetManifest.filter((asset) => normalizedName(asset?.purpose).toLowerCase() === "requirements-document") : []),
  ]
    .map((attachment) => boundedIntentText(attachment?.extractedText))
    .filter(Boolean);
  return [
    boundedIntentText(project?.prompt),
    boundedIntentText(requirements?.notes),
    ...normalizeStringList(featureNames, MAX_FEATURES),
    ...documentText,
  ].filter(Boolean).join("\n").slice(0, MAX_INTENT_TEXT_LENGTH);
}

function explicitBackendCapabilities(text) {
  const capabilities = new Map();
  const source = boundedIntentText(text);
  const frontendOnlyIntent = hasExplicitFrontendOnlyIntent(source);
  for (const [capability, pattern] of EXPLICIT_BACKEND_INTENT_RULES) {
    // A resolved client-side Search contract is authoritative for that
    // feature. Do not reintroduce a project-level server-search requirement
    // from the generic capability scan; mixed intent remains unresolved.
    if (capability === "search" && resolveFeatureImplementationIntent("Search", source)?.mode === "client-side") continue;
    const matcher = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    let match;
    while ((match = matcher.exec(source))) {
      const searchIntentIsPositive = capability !== "search" || isPositiveSearchIntent(source, match);
      const frontendOnlyOverride = !frontendOnlyIntent || hasPositiveBackendContext(source, match.index);
      if (searchIntentIsPositive && frontendOnlyOverride && !isNegatedBackendIntent(source, match.index)) {
        capabilities.set(capability, match[0].slice(0, MAX_STRING_LENGTH));
        break;
      }
      if (!match[0]) matcher.lastIndex += 1;
    }
  }
  return capabilities;
}

function hasPositiveBackendContext(source, matchIndex) {
  const start = Math.max(
    source.lastIndexOf(".", matchIndex),
    source.lastIndexOf("!", matchIndex),
    source.lastIndexOf("?", matchIndex),
    source.lastIndexOf(";", matchIndex),
    source.lastIndexOf("\n", matchIndex),
  ) + 1;
  const nextBoundaries = [".", "!", "?", ";", "\n"]
    .map((boundary) => source.indexOf(boundary, matchIndex))
    .filter((index) => index >= 0);
  const end = nextBoundaries.length ? Math.min(...nextBoundaries) : source.length;
  const clause = source.slice(start, end);
  return /\b(?:backend|server(?:[- ]side)?|database|mongodb|persistent|persisted|stored|save|store|api|webhook)\b/i.test(clause)
    || /\b(?:but|however|except|although|unless|requires?|needs?|must|should)\b/i.test(clause);
}

function isPositiveSearchIntent(source, match) {
  const anchor = /\b(?:backend|database|persistent|server|api|records?|catalog|products?|users?|auth(?:enticated|entication)?|signed[- ]in|logged[- ]in)\b/i.exec(match?.[0] || "");
  if (!anchor || !Number.isInteger(match?.index)) return false;
  return !isNegatedBackendIntent(source, match.index + anchor.index);
}

function isNegatedBackendIntent(source, matchIndex) {
  const prefix = source.slice(Math.max(0, matchIndex - 240), matchIndex);
  const boundaryIndex = Math.max(
    prefix.lastIndexOf("."),
    prefix.lastIndexOf("!"),
    prefix.lastIndexOf("?"),
    prefix.lastIndexOf(";"),
    prefix.lastIndexOf("\n"),
  );
  const clause = prefix.slice(boundaryIndex + 1);
  const negation = /\b(?:no|without|not|never|avoid|doesn['’]?t\s+need|do\s+not\s+(?:need|use))\b/i.exec(clause);
  if (!negation) return false;

  const between = clause.slice(negation.index + negation[0].length);
  if (/\b(?:but|except|however|although|unless|requires?|needs?|must|should)\b/i.test(between)) return false;
  return !/[.!?;\n]/.test(between);
}

function containsPositiveIntent(source, expression) {
  const matcher = new RegExp(expression.source, expression.flags.includes("g") ? expression.flags : `${expression.flags}g`);
  let match;
  while ((match = matcher.exec(source))) {
    if (!isNegatedBackendIntent(source, match.index)) return true;
    if (!match[0]) matcher.lastIndex += 1;
  }
  return false;
}

function resolveFeatureImplementationIntent(feature, intentText = "") {
  if (normalizedName(feature).toLowerCase() !== "search") return null;
  const source = boundedIntentText(intentText);
  const relevantText = source
    .split(/[.!?;\n]+/)
    .map((clause) => clause.trim())
    .filter((clause) => /\b(?:search(?:es|ing)?|filter(?:ing|able)?|searchable|filterable)\b/i.test(clause))
    .join(" ");
  const clientSide = /\b(?:client[- ]side|frontend[- ]only|(?:frontend|client|ui)[- ]state|local(?:ly)?|in[- ]memory|browser[- ]side|static(?:\s+(?:data|dataset))?)\b/i.test(relevantText)
    || (hasExplicitFrontendOnlyIntent(source) && !containsPositiveIntent(relevantText, /\b(?:backend|server(?:[- ]side)?|api|endpoint|remote|database|mongodb|mongo\s*db|persistent|persisted|saved?|store(?:d|s)?)\b/i));
  const persistence = containsPositiveIntent(relevantText, /\b(?:persistent|persisted|saved?|store(?:d|s)?|database|mongodb|mongo\s*db)\b/i);
  const authentication = containsPositiveIntent(relevantText, /\b(?:auth(?:enticated|entication|orization)?|signed[- ]in|logged[- ]in|login|sign[- ]in|user accounts?)\b/i);
  const backend = containsPositiveIntent(relevantText, /\b(?:backend|server(?:[- ]side)?|api|endpoint|remote)\b/i)
    || persistence
    || authentication;
  const mode = backend && clientSide
    ? "unresolved"
    : backend
      ? "backend-powered"
      : clientSide
        ? "client-side"
        : "unresolved";
  const resolved = mode !== "unresolved";
  return {
    mode,
    status: resolved ? "inferred-from-supported-feature" : "unresolved",
    backendCapabilities: mode === "backend-powered"
      ? ["search", ...(persistence ? ["data-persistence"] : []), ...(authentication ? ["authentication"] : [])]
      : [],
    persistence: {
      required: mode === "backend-powered" ? persistence : mode === "client-side" ? false : null,
      status: resolved ? "inferred-from-supported-feature" : "unresolved",
    },
    authentication: {
      required: mode === "backend-powered" ? authentication : mode === "client-side" ? false : null,
      status: resolved ? "inferred-from-supported-feature" : "unresolved",
    },
  };
}

function hasExplicitFrontendOnlyIntent(text) {
  const source = boundedIntentText(text);
  if (!source) return false;
  return /\bfrontend[- ]only\b/i.test(source)
    || /\b(?:no|without|omit|exclude|excluding)\s+(?:a\s+)?(?:backend|server|database|mongodb|mongo\s+db|api(?:s)?|express|node(?:\.js)?)\b/i.test(source)
    || /\b(?:backend|server|database|mongodb|mongo\s+db|api(?:s)?|express|node(?:\.js)?)\s+(?:is\s+)?(?:not\s+)?(?:required|needed|wanted)\b/i.test(source);
}

function featureExplicitCapabilities(feature) {
  return explicitBackendCapabilities(feature).keys();
}

function buildBackendCapabilityDecisions(features, explicitCapabilities = new Map(), intentText = "") {
  return features.map((feature) => {
    const semantic = FEATURE_SEMANTICS[normalizedName(feature).toLowerCase()] || null;
    const rule = BACKEND_CAPABILITY_RULES.find(([, pattern]) => pattern.test(feature));
    const explicitFeatureCapabilities = [...featureExplicitCapabilities(feature)];
    const capability = rule?.[0] || explicitFeatureCapabilities[0];
    if (!capability) return null;
    const implementationIntent = resolveFeatureImplementationIntent(feature, intentText);
    if (capability === "search" && implementationIntent?.mode === "client-side") return null;
    const supported = capability === "search" && implementationIntent?.mode === "unresolved"
      ? false
      : (semantic?.backendCapability === capability && semantic?.backendStatus === "provided")
        || (capability === "search" && implementationIntent?.mode === "backend-powered")
        || explicitCapabilities.has(capability)
      || explicitFeatureCapabilities.includes(capability);
    return {
      feature,
      capability,
      status: supported ? "provided" : "unresolved",
    };
  });
}

function buildBackendCapabilities(decisions) {
  const capabilities = [];
  const byName = new Map();
  for (const decision of decisions) {
    if (!decision) continue;
    const existing = byName.get(decision.capability);
    if (existing && (existing.status === "known" || decision.status !== "provided")) continue;
    const capability = {
      name: decision.capability,
      sourceFeature: decision.feature,
      status: decision.status === "provided" ? "known" : "unresolved",
    };
    if (existing) capabilities[capabilities.indexOf(existing)] = capability;
    else capabilities.push(capability);
    byName.set(decision.capability, capability);
  }
  return capabilities;
}

function appendProjectBackendRequirements(backendRequirements, intentCapabilities, capabilityDecisions, unresolved, { defaultBackendRequired = false } = {}) {
  const representedCapabilities = new Set(capabilityDecisions.filter(Boolean).map((decision) => decision.capability));
  const existingCapabilities = new Set(backendRequirements.map((requirement) => requirement.capability));
  const allocateBackendId = createStableAllocator("backend", backendRequirements.map((requirement) => requirement.id));

  for (const capability of intentCapabilities.keys()) {
    if (representedCapabilities.has(capability) || existingCapabilities.has(capability)) continue;
    const sourceFeature = PROJECT_BACKEND_FEATURE_NAMES[capability] || `${capability} capability`;
    const id = allocateBackendId(capability, `requirement-${backendRequirements.length + 1}`);
    backendRequirements.push({
      id,
      featureId: null,
      capability,
      status: "provided",
      endpoints: [],
      models: [],
      authentication: { required: null, status: "unresolved" },
    });
    addUnresolved(unresolved, `backendRequirements.${id}.endpoints`, `The ${sourceFeature.toLowerCase()} intent is explicit, but no authoritative HTTP method, path, or payload contract was provided.`);
    addUnresolved(unresolved, `backendRequirements.${id}.authentication`, "The project-level backend intent does not establish an authentication requirement.");
    existingCapabilities.add(capability);
  }

  if (defaultBackendRequired
    && !intentCapabilities.size
    && !capabilityDecisions.some((decision) => decision?.status === "provided")) {
    const id = allocateBackendId(DEFAULT_MERN_CAPABILITY, `requirement-${backendRequirements.length + 1}`);
    backendRequirements.push({
      id,
      featureId: null,
      capability: DEFAULT_MERN_CAPABILITY,
      status: "provided",
      endpoints: [],
      models: [],
      authentication: { required: null, status: "unresolved" },
    });
    addUnresolved(unresolved, `backendRequirements.${id}.endpoints`, "The default MERN starter requires a concrete backend endpoint contract from the generated implementation.");
    addUnresolved(unresolved, `backendRequirements.${id}.authentication`, "The default MERN starter does not establish an authentication requirement.");
  }
}

function buildRequestedCapabilities(features, decisions) {
  const classifiedFeatures = new Set(decisions.filter(Boolean).map((item) => item.feature.toLowerCase()));
  return features
    .filter((feature) => !classifiedFeatures.has(feature.toLowerCase()))
    .map((feature) => ({ name: feature, status: "requested-unclassified" }));
}

function addUnresolved(unresolved, path, reason) {
  if (unresolved.length >= MAX_UNRESOLVED_DECISIONS) return;
  unresolved.push({ path, reason: boundedString(reason, "Additional implementation evidence is required.", 320), status: "unresolved" });
}

function buildFeatures(featureEntries, pages, capabilityDecisions, unresolved, intentText = "") {
  const allocateFeatureId = createStableAllocator("feature");
  const allocateBackendId = createStableAllocator("backend");
  const backendRequirements = [];
  const plannedFeatures = featureEntries.map((entry, index) => {
    const name = entry.value;
    const id = allocateFeatureId(name, `feature-${index + 1}`);
    const ownership = entry.truncated ? { pages: [], status: "unresolved" } : resolveFeaturePageOwnership(name, pages, intentText);
    const matchedPages = ownership.pages;
    const semantic = FEATURE_SEMANTICS[normalizedName(name).toLowerCase()] || null;
    const implementationIntent = resolveFeatureImplementationIntent(name, intentText);
    const backendRequirementIds = [];

    if (entry.truncated) addUnresolved(unresolved, `features.${id}.name`, `The requested feature name exceeded ${MAX_STRING_LENGTH} characters and was retained in bounded form.`);
    if (!matchedPages.length) addUnresolved(unresolved, `features.${id}.ownerPageIds`, "The feature name does not provide sufficient evidence to assign it to a requested page.");
    if (!semantic) {
      addUnresolved(unresolved, `features.${id}.trigger`, "The feature is not in the bounded supported-semantics catalog.");
      addUnresolved(unresolved, `features.${id}.expectedOutcome`, "The feature is not in the bounded supported-semantics catalog.");
      addUnresolved(unresolved, `features.${id}.uiStates`, "The feature is not in the bounded supported-semantics catalog.");
    }
    if (!implementationIntent) {
      addUnresolved(unresolved, `features.${id}.persistence`, "The saved requirements do not establish whether this feature needs persistent data.");
    } else if (implementationIntent.mode === "unresolved") {
      addUnresolved(unresolved, `features.${id}.implementation`, "The saved requirements do not establish whether this Search feature is client-side or backend-powered.");
    }

    const capabilityDecision = capabilityDecisions[index];
    if (capabilityDecision && backendRequirements.length < MAX_BACKEND_REQUIREMENTS) {
      const backendId = allocateBackendId(capabilityDecision.capability, `requirement-${backendRequirements.length + 1}`);
      backendRequirementIds.push(backendId);
      const authenticationRequired = capabilityDecision.status === "provided" && capabilityDecision.capability === "authentication" ? true : null;
      backendRequirements.push({
        id: backendId,
        featureId: id,
        capability: capabilityDecision.capability,
        status: capabilityDecision.status,
        endpoints: [],
        models: [],
        authentication: {
          required: authenticationRequired,
          status: authenticationRequired === true ? "provided" : "unresolved",
        },
      });
      if (capabilityDecision.status === "unresolved") addUnresolved(unresolved, `backendRequirements.${backendId}`, `The feature suggests ${capabilityDecision.capability} behavior, but the saved requirements do not establish a backend implementation requirement.`);
      addUnresolved(unresolved, `backendRequirements.${backendId}.endpoints`, "No authoritative HTTP method, path, or payload contract was provided.");
      if (authenticationRequired !== true) addUnresolved(unresolved, `backendRequirements.${backendId}.authentication`, "The feature does not establish an authentication requirement.");
    }

    return {
      id,
      name,
      requirementStatus: entry.status,
      ownerPageIds: matchedPages.map((page) => page.id),
      ownershipStatus: matchedPages.length ? ownership.status : "unresolved",
      trigger: { description: semantic?.trigger || "", status: semantic ? "inferred-from-supported-feature" : "unresolved" },
      expectedOutcome: { description: semantic?.outcome || "", status: semantic ? "inferred-from-supported-feature" : "unresolved" },
      uiStates: { values: semantic ? [...semantic.states] : [], status: semantic ? "inferred-from-supported-feature" : "unresolved" },
      persistence: implementationIntent?.persistence || { required: null, status: "unresolved" },
      ...(implementationIntent ? { implementation: implementationIntent } : {}),
      backendRequirementIds,
    };
  });
  return { features: plannedFeatures, backendRequirements };
}

function buildAssetAssignments(assetManifest) {
  if (!Array.isArray(assetManifest)) return [];
  return assetManifest
    .filter((asset) => isPlainObject(asset)
      && typeof asset.assetId === "string"
      && asset.assetId.trim()
      && !["design-reference", "requirements-document"].includes(normalizedName(asset.purpose).toLowerCase()))
    .slice(0, MAX_ASSETS)
    .map((asset) => {
      const page = normalizedName(asset.page) || null;
      const sectionId = slugify(asset.sectionId, "") || null;
      return {
        assetId: asset.assetId.trim().slice(0, MAX_STRING_LENGTH),
        purpose: boundedString(asset.purpose, "content-image"),
        customPurpose: boundedString(asset.customPurpose),
        placement: boundedString(asset.placement, "ai"),
        placementDetails: boundedString(asset.placementDetails),
        instructions: boundedString(asset.instructions, "", 240),
        page,
        sectionId,
        status: page && sectionId ? "provided-assignment" : "stage-a-required",
      };
    });
}

function buildAcceptanceCriteria({ pages, features, assetAssignments, responsiveTargets, showcaseMode }) {
  const fixed = [
    { id: "page-coverage", type: "page-coverage", required: pages.length > 0, targetCount: pages.length },
    { id: "feature-coverage", type: "feature-coverage", required: features.length > 0, targetCount: features.length },
    { id: "responsive-targets", type: "responsive-targets", required: responsiveTargets.length > 0, targets: responsiveTargets },
    { id: "asset-integrity", type: "asset-integrity", required: assetAssignments.length > 0, targetCount: assetAssignments.length },
    { id: "showcase-scope", type: "showcase-scope", required: showcaseMode === true, targetPageCount: showcaseMode === true ? 1 : null },
  ];
  const allocateCriterionId = createStableAllocator("", fixed.map((criterion) => criterion.id));
  return [
    ...fixed,
    ...features.map((feature) => ({
      id: allocateCriterionId(`${feature.id}-outcome`, "feature-outcome"),
      type: "feature-outcome",
      required: true,
      featureId: feature.id,
    })),
  ].slice(0, MAX_ACCEPTANCE_CRITERIA);
}

function buildPurpose(project, requirements, unresolved) {
  const rawStatement = typeof project?.prompt === "string" ? project.prompt.trim() : "";
  const statement = rawStatement.slice(0, MAX_PURPOSE_LENGTH);
  const category = boundedString(requirements?.projectType);
  const truncated = rawStatement.length > MAX_PURPOSE_LENGTH;
  const status = statement && category && !truncated ? "provided" : "unresolved";
  if (!statement && !category) addUnresolved(unresolved, "purpose", "The saved project does not provide a prompt or project type.");
  else {
    if (!statement) addUnresolved(unresolved, "purpose.statement", "The saved project does not provide a purpose statement.");
    if (!category) addUnresolved(unresolved, "purpose.category", "The saved requirements do not provide a project type.");
    if (truncated) addUnresolved(unresolved, "purpose.statement", `The submitted purpose exceeded ${MAX_PURPOSE_LENGTH} characters and was retained in bounded form.`);
  }
  return { statement, category, status };
}

function buildAudience(requirements, unresolved) {
  const description = boundedString(requirements?.targetAudience, "", MAX_AUDIENCE_LENGTH);
  const status = description ? "provided" : "unresolved";
  if (!description) addUnresolved(unresolved, "audience", "The saved requirements do not identify a target audience.");
  return { description, status };
}

function buildGenerationPlan({ project = {}, requirements = {}, assetManifest = [], attachments = [], showcaseMode = false } = {}) {
  const source = isPlainObject(requirements) ? requirements : {};
  const normalizedProject = isPlainObject(project) ? project : {};
  const pageEntries = normalizeRequirementEntries(source.pages, MAX_PAGES);
  const featureEntries = normalizeRequirementEntries(source.features, MAX_FEATURES);
  const pageNames = pageEntries.map((entry) => entry.value);
  const featureNames = featureEntries.map((entry) => entry.value);
  const backendIntentText = collectBackendIntentText(normalizedProject, source, attachments, assetManifest, featureNames);
  const intentCapabilities = explicitBackendCapabilities(backendIntentText);
  const explicitFrontendOnly = hasExplicitFrontendOnlyIntent(backendIntentText);
  const hasGenerationPurpose = typeof normalizedProject.prompt === "string"
    && normalizedProject.prompt.trim().length > 0
    && typeof source.projectType === "string"
    && source.projectType.trim().length > 0;
  const responsiveTargets = normalizeStringList(source.devices, MAX_FEATURES)
    .map((target) => RESPONSIVE_TARGETS.find((known) => known.toLowerCase() === target.toLowerCase()))
    .filter(Boolean);
  const unresolved = [];
  const pages = buildPages(pageEntries, showcaseMode === true, unresolved);
  const navigation = buildNavigation(pages, showcaseMode === true, unresolved);
  const capabilityDecisions = buildBackendCapabilityDecisions(featureNames, intentCapabilities, backendIntentText);
  const planned = buildFeatures(featureEntries, pages, capabilityDecisions, unresolved, backendIntentText);
  appendProjectBackendRequirements(planned.backendRequirements, intentCapabilities, capabilityDecisions, unresolved, {
    defaultBackendRequired: hasGenerationPurpose && !explicitFrontendOnly,
  });
  const featureAssignments = buildFeatureAssignments(featureEntries, pages, backendIntentText);
  const projectCapabilityDecisions = [...intentCapabilities.keys()]
    .filter((capability) => !capabilityDecisions.some((decision) => decision?.capability === capability))
    .map((capability) => ({ feature: PROJECT_BACKEND_FEATURE_NAMES[capability] || capability, capability, status: "provided" }));
  if (hasGenerationPurpose && !explicitFrontendOnly
    && !intentCapabilities.size
    && !capabilityDecisions.some((decision) => decision?.status === "provided")) {
    projectCapabilityDecisions.push({
      feature: "Default MERN starter",
      capability: DEFAULT_MERN_CAPABILITY,
      status: "provided",
    });
  }
  const backendCapabilities = buildBackendCapabilities([...capabilityDecisions, ...projectCapabilityDecisions]);
  const assetAssignments = buildAssetAssignments(assetManifest);

  return {
    version: GENERATION_PLAN_VERSION,
    purpose: buildPurpose(normalizedProject, source, unresolved),
    audience: buildAudience(source, unresolved),
    pages,
    navigation,
    features: planned.features,
    backendRequirements: planned.backendRequirements,
    unresolved,
    // Plan v1 compatibility projections retained for current consumers.
    featureAssignments,
    requestedCapabilities: buildRequestedCapabilities(featureNames, capabilityDecisions),
    assetAssignments,
    responsive: { targets: responsiveTargets },
    backendCapabilities,
    acceptanceCriteria: buildAcceptanceCriteria({ pages, features: planned.features, assetAssignments, responsiveTargets, showcaseMode }),
    scope: { showcaseMode: showcaseMode === true },
  };
}

function validStatus(value) {
  return PROVENANCE_STATUSES.includes(value);
}

function validateGenerationPlan(plan) {
  const issues = [];
  if (!isPlainObject(plan) || plan.version !== GENERATION_PLAN_VERSION) return { valid: false, issues: ["INVALID_GENERATION_PLAN"] };
  try {
    if (Buffer.byteLength(JSON.stringify(plan), "utf8") > MAX_GENERATION_PLAN_BYTES) issues.push("GENERATION_PLAN_TOO_LARGE");
  } catch {
    issues.push("INVALID_GENERATION_PLAN");
  }

  if (!isPlainObject(plan.purpose) || !validStatus(plan.purpose.status)
    || typeof plan.purpose.statement !== "string" || plan.purpose.statement.length > MAX_PURPOSE_LENGTH
    || typeof plan.purpose.category !== "string" || plan.purpose.category.length > MAX_STRING_LENGTH
    || (plan.purpose.status === "provided" && (!plan.purpose.statement.trim() || !plan.purpose.category.trim()))) issues.push("INVALID_GENERATION_PLAN_PURPOSE");
  if (!isPlainObject(plan.audience) || !validStatus(plan.audience.status)
    || typeof plan.audience.description !== "string" || plan.audience.description.length > MAX_AUDIENCE_LENGTH
    || (plan.audience.status === "provided" && !plan.audience.description.trim())) issues.push("INVALID_GENERATION_PLAN_AUDIENCE");

  if (!Array.isArray(plan.pages) || plan.pages.length > MAX_PAGES) issues.push("INVALID_GENERATION_PLAN_PAGES");
  const pageIds = new Set();
  const pageKeys = new Set();
  const routes = new Set();
  for (const page of Array.isArray(plan.pages) ? plan.pages : []) {
    const key = normalizedName(page?.name).toLowerCase();
    const id = normalizedName(page?.id);
    if (!id || id.length > MAX_ID_LENGTH || pageIds.has(id) || !key || page.name.length > MAX_STRING_LENGTH || pageKeys.has(key)
      || !validStatus(page.nameStatus)
      || typeof page.route !== "string" || !page.route.startsWith("/") || routes.has(page.route)
      || !validStatus(page.routeStatus) || !validStatus(page.responsibilityStatus)
      || !boundedString(page.responsibility)
      || !Array.isArray(page.sections) || !page.sections.length || page.sections.length > MAX_SECTIONS_PER_PAGE) {
      issues.push("INVALID_GENERATION_PLAN_PAGE");
      continue;
    }
    pageIds.add(id);
    pageKeys.add(key);
    routes.add(page.route);
    const sectionIds = new Set();
    for (const [index, section] of page.sections.entries()) {
      const sectionId = normalizedName(section?.id).toLowerCase();
      if (!sectionId || sectionIds.has(sectionId) || section.order !== index + 1 || !boundedString(section.purpose)) issues.push("INVALID_GENERATION_PLAN_SECTION");
      sectionIds.add(sectionId);
    }
  }

  if (!isPlainObject(plan.navigation) || !["multi-page", "in-page"].includes(plan.navigation.mode)
    || !Array.isArray(plan.navigation.items) || !Array.isArray(plan.navigation.relationships)) {
    issues.push("INVALID_GENERATION_PLAN_NAVIGATION");
  } else {
    const navigationPageIds = plan.navigation.items.map((item) => item?.pageId);
    if (navigationPageIds.length !== pageIds.size || new Set(navigationPageIds).size !== navigationPageIds.length
      || [...pageIds].some((id) => !navigationPageIds.includes(id))) issues.push("INVALID_GENERATION_PLAN_NAVIGATION");
    for (const item of plan.navigation.items) {
      if (!pageIds.has(item?.pageId) || typeof item.label !== "string" || !validStatus(item.status)
        || (item.target !== null && (typeof item.target !== "string" || !item.target.startsWith("/")))) issues.push("INVALID_GENERATION_PLAN_NAVIGATION");
    }
    for (const relationship of plan.navigation.relationships) {
      if (!normalizedName(relationship?.id) || !validStatus(relationship?.status)
        || !Array.isArray(relationship.pageIds) || relationship.pageIds.some((id) => !pageIds.has(id))) issues.push("INVALID_GENERATION_PLAN_NAVIGATION");
    }
  }

  if (!Array.isArray(plan.features) || plan.features.length > MAX_FEATURES) issues.push("INVALID_GENERATION_PLAN_FEATURES");
  const featureIds = new Set();
  for (const feature of Array.isArray(plan.features) ? plan.features : []) {
    const id = normalizedName(feature?.id);
    if (!id || id.length > MAX_ID_LENGTH || featureIds.has(id) || !normalizedName(feature?.name) || feature.name.length > MAX_STRING_LENGTH
      || !validStatus(feature.requirementStatus) || !validStatus(feature.ownershipStatus)
      || !Array.isArray(feature.ownerPageIds) || feature.ownerPageIds.some((pageId) => !pageIds.has(pageId))
      || !isPlainObject(feature.trigger) || !validStatus(feature.trigger.status) || typeof feature.trigger.description !== "string"
      || !isPlainObject(feature.expectedOutcome) || !validStatus(feature.expectedOutcome.status) || typeof feature.expectedOutcome.description !== "string"
      || !isPlainObject(feature.uiStates) || !validStatus(feature.uiStates.status) || !Array.isArray(feature.uiStates.values)
      || feature.uiStates.values.length > 8 || feature.uiStates.values.some((state) => !normalizedName(state))
      || !isPlainObject(feature.persistence) || !validStatus(feature.persistence.status)
      || ![null, true, false].includes(feature.persistence.required)
      || (feature.implementation !== undefined && (!isPlainObject(feature.implementation)
        || !FEATURE_IMPLEMENTATION_MODES.includes(feature.implementation.mode)
        || !validStatus(feature.implementation.status)
        || !Array.isArray(feature.implementation.backendCapabilities)
        || feature.implementation.backendCapabilities.length > 8
        || feature.implementation.backendCapabilities.some((capability) => !normalizedName(capability))
        || !isPlainObject(feature.implementation.persistence)
        || !validStatus(feature.implementation.persistence.status)
        || ![null, true, false].includes(feature.implementation.persistence.required)
        || !isPlainObject(feature.implementation.authentication)
        || !validStatus(feature.implementation.authentication.status)
        || ![null, true, false].includes(feature.implementation.authentication.required)))
      || !Array.isArray(feature.backendRequirementIds)) {
      issues.push("INVALID_GENERATION_PLAN_FEATURE");
      continue;
    }
    featureIds.add(id);
  }

  if (!Array.isArray(plan.backendRequirements) || plan.backendRequirements.length > MAX_BACKEND_REQUIREMENTS) issues.push("INVALID_GENERATION_PLAN_BACKEND_REQUIREMENTS");
  const backendIds = new Set();
  for (const requirement of Array.isArray(plan.backendRequirements) ? plan.backendRequirements : []) {
    const id = normalizedName(requirement?.id);
    if (!id || backendIds.has(id) || (requirement?.featureId !== null && !featureIds.has(requirement?.featureId))
      || !normalizedName(requirement?.capability) || !validStatus(requirement?.status)
      || !Array.isArray(requirement.endpoints) || !Array.isArray(requirement.models)
      || !isPlainObject(requirement.authentication) || !validStatus(requirement.authentication.status)) {
      issues.push("INVALID_GENERATION_PLAN_BACKEND_REQUIREMENT");
      continue;
    }
    backendIds.add(id);
  }
  for (const feature of Array.isArray(plan.features) ? plan.features : []) {
    if (feature?.backendRequirementIds?.some((id) => !backendIds.has(id))) issues.push("INVALID_GENERATION_PLAN_FEATURE_BACKEND_REFERENCE");
  }
  for (const requirement of Array.isArray(plan.backendRequirements) ? plan.backendRequirements : []) {
    if (requirement?.featureId === null) continue;
    const feature = (Array.isArray(plan.features) ? plan.features : []).find((item) => item?.id === requirement?.featureId);
    if (!feature?.backendRequirementIds?.includes(requirement?.id)) issues.push("INVALID_GENERATION_PLAN_FEATURE_BACKEND_REFERENCE");
  }

  if (!Array.isArray(plan.unresolved) || plan.unresolved.length > MAX_UNRESOLVED_DECISIONS
    || plan.unresolved.some((item) => !normalizedName(item?.path) || !boundedString(item?.reason, "", 320) || item?.status !== "unresolved")) issues.push("INVALID_GENERATION_PLAN_UNRESOLVED");
  if (!isPlainObject(plan.responsive) || !Array.isArray(plan.responsive.targets)
    || plan.responsive.targets.some((target) => !RESPONSIVE_TARGETS.includes(target))) issues.push("INVALID_GENERATION_PLAN_RESPONSIVE");
  if (!Array.isArray(plan.featureAssignments) || plan.featureAssignments.length > MAX_FEATURES) issues.push("INVALID_GENERATION_PLAN_FEATURE_ASSIGNMENTS");
  if (!Array.isArray(plan.requestedCapabilities) || plan.requestedCapabilities.length > MAX_FEATURES) issues.push("INVALID_GENERATION_PLAN_CAPABILITIES");
  if (!Array.isArray(plan.backendCapabilities) || plan.backendCapabilities.length > BACKEND_CAPABILITY_RULES.length) issues.push("INVALID_GENERATION_PLAN_BACKEND_CAPABILITIES");
  if (!Array.isArray(plan.assetAssignments) || plan.assetAssignments.length > MAX_ASSETS) issues.push("INVALID_GENERATION_PLAN_ASSETS");
  if (!Array.isArray(plan.acceptanceCriteria) || plan.acceptanceCriteria.length > MAX_ACCEPTANCE_CRITERIA) issues.push("INVALID_GENERATION_PLAN_ACCEPTANCE");
  else {
    const acceptanceIds = plan.acceptanceCriteria.map((criterion) => normalizedName(criterion?.id));
    const outcomeFeatureIds = plan.acceptanceCriteria.filter((criterion) => criterion?.type === "feature-outcome").map((criterion) => criterion.featureId);
    if (acceptanceIds.some((id) => !id || id.length > MAX_ID_LENGTH)
      || new Set(acceptanceIds).size !== acceptanceIds.length) issues.push("INVALID_GENERATION_PLAN_ACCEPTANCE");
    if (outcomeFeatureIds.some((id) => !featureIds.has(id)) || new Set(outcomeFeatureIds).size !== featureIds.size
      || [...featureIds].some((id) => !outcomeFeatureIds.includes(id))) issues.push("INVALID_GENERATION_PLAN_ACCEPTANCE_REFERENCE");
  }
  if (!isPlainObject(plan.scope) || typeof plan.scope.showcaseMode !== "boolean") issues.push("INVALID_GENERATION_PLAN_SCOPE");
  if (plan.scope?.showcaseMode === true && (!Array.isArray(plan.pages) || plan.pages.length !== 1)) issues.push("INVALID_GENERATION_PLAN_SHOWCASE_SCOPE");
  return { valid: issues.length === 0, issues: [...new Set(issues)] };
}

// Backend scope is authorized only by a fully validated plan. An unresolved
// capability hint is intentionally not enough to trigger backend generation.
function generationPlanRequiresBackend(plan) {
  if (!validateGenerationPlan(plan).valid) return null;
  return plan.backendRequirements.some((requirement) => requirement.status === "provided");
}

module.exports = {
  GENERATION_PLAN_VERSION,
  MAX_GENERATION_PLAN_BYTES,
  buildGenerationPlan,
  validateGenerationPlan,
  generationPlanRequiresBackend,
};
