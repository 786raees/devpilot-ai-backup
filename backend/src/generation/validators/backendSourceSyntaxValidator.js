const parser = require("@babel/parser");

const BACKEND_SOURCE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".ts", ".tsx"]);
const MAX_SOURCE_FILES = 80;
const MAX_SOURCE_BYTES = 3 * 1024 * 1024;
const MAX_MESSAGE_LENGTH = 240;

function parserPlugins(filePath) {
  const extension = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
  if (extension === ".tsx") return ["typescript", "jsx"];
  if (extension === ".ts") return ["typescript"];
  return ["jsx"];
}

function safeParserMessage(error) {
  const message = typeof error?.message === "string" ? error.message.split("\n", 1)[0] : "Backend source could not be parsed.";
  return message
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/(?:[A-Za-z]:[\\/]|\.{0,2}[\\/])[^\s)]{1,160}/g, "[path]")
    .slice(0, MAX_MESSAGE_LENGTH);
}

function validateBackendSourceSyntax(files) {
  const sourceFiles = (Array.isArray(files) ? files : []).filter((file) => {
    if (!file || typeof file.path !== "string" || typeof file.content !== "string") return false;
    if (!file.path.startsWith("backend/")) return false;
    const extension = file.path.slice(file.path.lastIndexOf(".")).toLowerCase();
    return BACKEND_SOURCE_EXTENSIONS.has(extension);
  });

  if (sourceFiles.length > MAX_SOURCE_FILES) {
    return [{ code: "BACKEND_SOURCE_VALIDATION_FILE_LIMIT_EXCEEDED", message: "Too many backend source files require syntax validation." }];
  }

  const totalBytes = sourceFiles.reduce((total, file) => total + Buffer.byteLength(file.content, "utf8"), 0);
  if (totalBytes > MAX_SOURCE_BYTES) {
    return [{ code: "BACKEND_SOURCE_VALIDATION_SIZE_LIMIT_EXCEEDED", message: "Backend source is too large for syntax validation." }];
  }

  const issues = [];
  for (const file of sourceFiles) {
    try {
      parser.parse(file.content, {
        sourceType: "unambiguous",
        plugins: parserPlugins(file.path),
        errorRecovery: false,
      });
    } catch (error) {
      issues.push({
        code: "BACKEND_SOURCE_PARSE_FAILED",
        file: file.path,
        line: error.loc?.line || null,
        column: error.loc?.column ?? null,
        message: safeParserMessage(error),
      });
    }
  }
  return issues;
}

module.exports = {
  BACKEND_SOURCE_EXTENSIONS,
  validateBackendSourceSyntax,
};
