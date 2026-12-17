const {
  MAX_DIAGNOSTICS,
  normalizeIntegrationContract,
} = require("./integrationContract");

const COMPARISON_DIAGNOSTIC_LIMIT = MAX_DIAGNOSTICS;

function boundedDiagnostics(items) {
  const result = [];
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item.code !== "string" || typeof item.path !== "string") continue;
    const diagnostic = {
      code: item.code.slice(0, 80),
      path: item.path.slice(0, 120),
      reason: typeof item.reason === "string" ? item.reason.slice(0, 240) : "Integration contract comparison failed.",
    };
    if (Array.isArray(item.validationCodes)) {
      diagnostic.validationCodes = [...new Set(item.validationCodes
        .filter((code) => typeof code === "string")
        .map((code) => code.slice(0, 80)))].slice(0, COMPARISON_DIAGNOSTIC_LIMIT);
    }
    const key = JSON.stringify(diagnostic);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(diagnostic);
    if (result.length >= COMPARISON_DIAGNOSTIC_LIMIT) break;
  }
  return result;
}

function invalidContractDiagnostic(role, validation) {
  const validationCodes = [...new Set((validation?.diagnostics || [])
    .map((item) => item?.code)
    .filter((code) => typeof code === "string"))]
    .slice(0, COMPARISON_DIAGNOSTIC_LIMIT);
  return {
    code: role === "frontend"
      ? "INTEGRATION_FRONTEND_CONTRACT_INVALID"
      : "INTEGRATION_BACKEND_CONTRACT_INVALID",
    path: `${role}Contract`,
    reason: `The ${role} integration contract failed bounded contract validation.`,
    validationCodes,
  };
}

function normalizedFieldList(fields) {
  return (Array.isArray(fields) ? fields : [])
    .map((field) => ({ name: field.name, type: field.type, required: field.required }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

function normalizedFieldSchema(schema) {
  return {
    contentType: schema?.contentType ?? null,
    fields: normalizedFieldList(schema?.fields),
  };
}

function normalizedErrorSchema(errors) {
  return (Array.isArray(errors) ? errors : [])
    .map((error) => ({ status: error.status, fields: normalizedFieldList(error.fields) }))
    .sort((left, right) => left.status - right.status);
}

function endpointShape(endpoint) {
  return {
    method: endpoint.method,
    path: endpoint.path,
    auth: endpoint.auth,
    request: normalizedFieldSchema(endpoint.request),
    success: {
      status: endpoint.success.status,
      fields: normalizedFieldList(endpoint.success.fields),
    },
    errors: normalizedErrorSchema(endpoint.errors),
  };
}

function sameValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function addComparisonDiagnostic(diagnostics, code, path, reason) {
  if (diagnostics.length >= COMPARISON_DIAGNOSTIC_LIMIT) return;
  diagnostics.push({ code, path, reason });
}

function compareEndpoint(frontendEndpoint, backendEndpoint, frontendIndex, backendIndex, diagnostics) {
  const path = `endpoints[${frontendIndex}]`;
  const frontendShape = endpointShape(frontendEndpoint);
  const backendShape = endpointShape(backendEndpoint);

  if (frontendShape.method !== backendShape.method || frontendShape.path !== backendShape.path) {
    addComparisonDiagnostic(
      diagnostics,
      "INTEGRATION_METHOD_PATH_MISMATCH",
      path,
      "The backend implementation does not expose the frontend operation at the same HTTP method and path.",
    );
  }
  if (frontendShape.auth !== backendShape.auth) {
    addComparisonDiagnostic(
      diagnostics,
      "INTEGRATION_AUTH_MISMATCH",
      path,
      "The frontend expectation and backend implementation require different authentication modes.",
    );
  }
  if (!sameValue(frontendShape.request, backendShape.request)) {
    addComparisonDiagnostic(
      diagnostics,
      "INTEGRATION_REQUEST_SCHEMA_MISMATCH",
      path,
      "The frontend request content type or fields do not match the backend implementation.",
    );
  }
  if (!sameValue(frontendShape.success, backendShape.success)) {
    addComparisonDiagnostic(
      diagnostics,
      "INTEGRATION_RESPONSE_SCHEMA_MISMATCH",
      path,
      "The frontend success response expectation does not match the backend implementation.",
    );
  }
  if (!sameValue(frontendShape.errors, backendShape.errors)) {
    addComparisonDiagnostic(
      diagnostics,
      "INTEGRATION_ERROR_SCHEMA_MISMATCH",
      path,
      "The frontend error response expectation does not match the backend implementation.",
    );
  }
}

function compareIntegrationContracts(frontendExpectations, backendImplementation) {
  const frontendResult = normalizeIntegrationContract(frontendExpectations);
  const backendResult = normalizeIntegrationContract(backendImplementation);
  const diagnostics = [];
  const advisories = [];

  if (!frontendResult.contract) diagnostics.push(invalidContractDiagnostic("frontend", frontendResult));
  if (!backendResult.contract) diagnostics.push(invalidContractDiagnostic("backend", backendResult));
  if (diagnostics.length) {
    return {
      valid: false,
      diagnostics: boundedDiagnostics(diagnostics),
      advisories: [],
      matches: [],
      frontendContract: frontendResult.contract,
      backendContract: backendResult.contract,
    };
  }

  const frontendEndpoints = frontendResult.contract.endpoints;
  const backendEndpoints = backendResult.contract.endpoints;
  const backendById = new Map(backendEndpoints.map((endpoint, index) => [endpoint.id, { endpoint, index }]));
  const backendByRoute = new Map(backendEndpoints.map((endpoint, index) => [`${endpoint.method} ${endpoint.path}`, { endpoint, index }]));
  const matchedBackendIndexes = new Set();
  const matches = [];

  frontendEndpoints.forEach((frontendEndpoint, frontendIndex) => {
    const byId = backendById.get(frontendEndpoint.id);
    const byRoute = backendByRoute.get(`${frontendEndpoint.method} ${frontendEndpoint.path}`);
    const match = byId || byRoute;
    if (!match) {
      addComparisonDiagnostic(
        diagnostics,
        "INTEGRATION_MISSING_BACKEND_ENDPOINT",
        `endpoints[${frontendIndex}]`,
        "An explicitly declared frontend operation has no matching backend implementation.",
      );
      return;
    }

    matchedBackendIndexes.add(match.index);
    matches.push({
      frontendIndex,
      backendIndex: match.index,
      strategy: byId ? "id" : "method-path",
    });
    if (!byId && match.endpoint.id !== frontendEndpoint.id) {
      advisories.push({
        code: "INTEGRATION_ENDPOINT_ID_MISMATCH",
        path: `endpoints[${frontendIndex}]`,
        reason: "The endpoint matched by exact method and path uses a different stable ID.",
      });
    }
    compareEndpoint(frontendEndpoint, match.endpoint, frontendIndex, match.index, diagnostics);
  });

  backendEndpoints.forEach((endpoint, backendIndex) => {
    if (matchedBackendIndexes.has(backendIndex)) return;
    advisories.push({
      code: "INTEGRATION_EXTRA_BACKEND_ENDPOINT",
      path: `backend.endpoints[${backendIndex}]`,
      reason: "The backend declares an endpoint with no frontend expectation; this is advisory only.",
    });
  });

  const unresolved = [
    ...frontendResult.contract.unresolved.map((_, index) => ({ role: "frontend", index })),
    ...backendResult.contract.unresolved.map((_, index) => ({ role: "backend", index })),
  ];
  for (const item of unresolved) {
    advisories.push({
      code: "INTEGRATION_UNRESOLVED_CAPABILITY",
      path: `${item.role}.unresolved[${item.index}]`,
      reason: "An unresolved capability is retained as advisory context and does not block endpoint comparison.",
    });
  }

  return {
    valid: diagnostics.length === 0,
    diagnostics: boundedDiagnostics(diagnostics),
    advisories: boundedDiagnostics(advisories),
    matches,
    frontendContract: frontendResult.contract,
    backendContract: backendResult.contract,
  };
}

module.exports = {
  COMPARISON_DIAGNOSTIC_LIMIT,
  compareIntegrationContracts,
};
