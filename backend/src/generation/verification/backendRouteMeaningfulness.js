function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// A route that only returns an empty object does not prove the requested
// backend capability. Keep this bounded and source-based; runtime behavior is
// intentionally outside the static acceptance contract.
function isPlaceholderBackendRoute(route, files = []) {
  if (!isPlainObject(route) || typeof route.routeFile !== "string") return false;
  const source = (Array.isArray(files) ? files : []).find((file) => file?.path === route.routeFile)?.content;
  if (typeof source !== "string") return false;
  const method = typeof route.method === "string" ? route.method.toLowerCase() : "";
  if (!method) return false;
  const methodCalls = [...source.matchAll(new RegExp(String.raw`\b(?:router|app)\s*\.\s*${method}\s*\(`, "g"))];
  if (methodCalls.length !== 1) return false;
  const emptyResponse = "(?:res|response)\\s*(?:\\.\\s*status\\s*\\(\\s*200\\s*\\)\\s*)?\\.\\s*json\\s*\\(\\s*\\{\\s*\\}\\s*\\)";
  const inlineHandler = new RegExp(String.raw`\b(?:router|app)\s*\.\s*${method}\s*\(\s*["'][^"']+["']\s*,\s*\([^)]*\)\s*=>\s*(?:\{\s*)?${emptyResponse}`);
  const functionHandler = new RegExp(String.raw`\b(?:router|app)\s*\.\s*${method}\s*\(\s*["'][^"']+["']\s*,\s*function\s*\([^)]*\)\s*\{\s*(?:return\s+)?${emptyResponse}`);
  return inlineHandler.test(source) || functionHandler.test(source);
}

module.exports = { isPlaceholderBackendRoute };
