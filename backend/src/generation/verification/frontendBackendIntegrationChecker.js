const { collectBackendRouteFacts } = require("../contracts/backendImplementationContract");
const { collectFrontendRequestFacts } = require("../validators/frontendQualityValidator");
const { isPlaceholderBackendRoute } = require("./backendRouteMeaningfulness");

const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const EXPRESS_PARAMETER = /^:[A-Za-z_][A-Za-z0-9_]*$/;

function stripOneTrailingSlash(value) {
  return value.length > 1 && value.endsWith("/") ? value.slice(0, -1) : value;
}

function comparePathSegments(frontendPath, backendPath) {
  if (typeof frontendPath !== "string" || typeof backendPath !== "string"
    || !frontendPath.startsWith("/") || !backendPath.startsWith("/")) return "ambiguous";
  if (/[*?()[\]\\+{}^$|]/.test(backendPath) || /\s/.test(frontendPath) || /\s/.test(backendPath)) return "ambiguous";
  const backendSegments = backendPath.split("/");
  if (backendSegments.some((segment) => segment.includes(":") && !EXPRESS_PARAMETER.test(segment))) return "ambiguous";
  if (frontendPath === backendPath) return "match";

  const frontendSegments = frontendPath.split("/");
  if (frontendSegments.length !== backendSegments.length) return "different";
  for (let index = 0; index < backendSegments.length; index += 1) {
    const expected = backendSegments[index];
    const actual = frontendSegments[index];
    if (expected.startsWith(":")) {
      if (!EXPRESS_PARAMETER.test(expected)) return "ambiguous";
      if (!actual) return "different";
      continue;
    }
    if (actual !== expected) {
      if (actual.toLowerCase() === expected.toLowerCase()) return "ambiguous";
      return "different";
    }
  }
  return "match";
}

function compareRoutePath(frontendPath, backendPath) {
  const direct = comparePathSegments(frontendPath, backendPath);
  if (direct === "match" || direct === "ambiguous") return direct;
  const frontendWithoutSlash = stripOneTrailingSlash(frontendPath);
  const backendWithoutSlash = stripOneTrailingSlash(backendPath);
  if (frontendWithoutSlash !== frontendPath || backendWithoutSlash !== backendPath) {
    const withoutTrailingSlash = comparePathSegments(frontendWithoutSlash, backendWithoutSlash);
    if (withoutTrailingSlash === "match" || withoutTrailingSlash === "ambiguous") return "ambiguous";
  }
  return "different";
}

function reconciliationResult(status, request, reason, details = {}) {
  return { status, request, reason, ...details };
}

function reconcileFrontendRequests(frontendEvidence = {}, backendEvidence = {}, files = []) {
  const backendRoutes = Array.isArray(backendEvidence.routes) ? backendEvidence.routes : [];
  const results = [];
  for (const ambiguity of Array.isArray(frontendEvidence.ambiguities) ? frontendEvidence.ambiguities : []) {
    results.push({
      status: "inconclusive_frontend",
      request: null,
      ambiguity,
      reason: ambiguity.reason || "Frontend request evidence is incomplete or unsupported.",
    });
  }

  for (const request of Array.isArray(frontendEvidence.requests) ? frontendEvidence.requests : []) {
    if (!HTTP_METHODS.has(request?.method) || typeof request?.path !== "string") {
      results.push(reconciliationResult(
        "inconclusive_frontend",
        request,
        "The frontend request does not have one supported static HTTP method and path.",
      ));
      continue;
    }

    const comparisons = backendRoutes.map((route) => ({ route, comparison: compareRoutePath(request.path, route.path) }));
    const matches = comparisons.filter(({ route, comparison }) => comparison === "match" && route.method === request.method)
      .map(({ route }) => route);
    const meaningfulMatches = matches.filter((route) => !isPlaceholderBackendRoute(route, files));
    if (meaningfulMatches.length) {
      results.push(reconciliationResult(
        "matched",
        request,
        "The proven frontend request has at least one compatible proven backend route.",
        { matchedRoutes: meaningfulMatches },
      ));
      continue;
    }
    if (matches.length) {
      results.push(reconciliationResult(
        "inconclusive_backend",
        request,
        "The compatible backend route is only a placeholder handler and does not prove meaningful integration.",
        { candidateRoutes: matches },
      ));
      continue;
    }

    const ambiguousRoutes = comparisons.filter(({ comparison }) => comparison === "ambiguous").map(({ route }) => route);
    if (ambiguousRoutes.length) {
      results.push(reconciliationResult(
        "ambiguous_path",
        request,
        "Backend path evidence differs only by an unsupported or configuration-dependent path pattern.",
        { candidateRoutes: ambiguousRoutes },
      ));
      continue;
    }

    const otherMethods = comparisons.filter(({ comparison }) => comparison === "match").map(({ route }) => route);
    if (backendEvidence.absenceComplete !== true) {
      results.push(reconciliationResult(
        "inconclusive_backend",
        request,
        "The backend route inventory is not absence-safe, so a compatible route cannot be proven missing.",
        {
          candidateRoutes: otherMethods,
          backendAmbiguities: Array.isArray(backendEvidence.ambiguities) ? backendEvidence.ambiguities : [],
          absenceDiagnostics: Array.isArray(backendEvidence.absenceDiagnostics) ? backendEvidence.absenceDiagnostics : [],
        },
      ));
      continue;
    }

    if (otherMethods.length) {
      results.push(reconciliationResult(
        "method_mismatch",
        request,
        "The absence-safe backend inventory exposes the requested path only under other HTTP methods.",
        { candidateRoutes: otherMethods },
      ));
      continue;
    }

    results.push(reconciliationResult(
      "missing",
      request,
      "The absence-safe backend inventory contains no compatible route for the proven frontend request.",
    ));
  }
  return results;
}

function collectFrontendBackendIntegrationEvidence({ files = [], frontendEntrypoint = null, backendEntrypoint = null } = {}) {
  const frontend = collectFrontendRequestFacts(files, frontendEntrypoint);
  const backend = collectBackendRouteFacts({ files, backendEntrypoint });
  const results = reconcileFrontendRequests(frontend, backend, files);
  const summary = results.reduce((counts, result) => {
    counts[result.status] = (counts[result.status] || 0) + 1;
    return counts;
  }, {});
  return { frontend, backend, results, summary };
}

module.exports = {
  collectFrontendBackendIntegrationEvidence,
  compareRoutePath,
  reconcileFrontendRequests,
};
