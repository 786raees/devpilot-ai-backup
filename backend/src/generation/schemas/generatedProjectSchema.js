const ALLOWED_LANGUAGES = new Set([
  "javascript",
  "jsx",
  "typescript",
  "tsx",
  "json",
  "html",
  "css",
  "markdown",
  "svg",
  "text",
]);

const FRONTEND_REQUIRED_STACK = ["react", "vite"];
const BACKEND_REQUIRED_STACK = ["node", "express", "mongodb"];
const REQUIRED_STACK = [...FRONTEND_REQUIRED_STACK, ...BACKEND_REQUIRED_STACK];

const STACK_ALIASES = new Map([
  ["react", "react"],
  ["react.js", "react"],
  ["vite", "vite"],
  ["node", "node"],
  ["node.js", "node"],
  ["nodejs", "node"],
  ["express", "express"],
  ["express.js", "express"],
  ["mongodb", "mongodb"],
  ["mongo", "mongodb"],
  ["mongo db", "mongodb"],
]);

function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeStackValue(value) {
  const normalized = value.trim().toLowerCase().replace(/\s+/g, " ");
  return STACK_ALIASES.get(normalized) || normalized;
}

function normalizeStack(stack) {
  return stack.map(normalizeStackValue);
}

function getRequiredStack(backendRequired = true) {
  return backendRequired ? [...REQUIRED_STACK] : [...FRONTEND_REQUIRED_STACK];
}

module.exports = {
  ALLOWED_LANGUAGES,
  FRONTEND_REQUIRED_STACK,
  BACKEND_REQUIRED_STACK,
  REQUIRED_STACK,
  isPlainObject,
  isNonEmptyString,
  normalizeStack,
  getRequiredStack,
};
