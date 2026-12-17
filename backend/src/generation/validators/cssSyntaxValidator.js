const postcss = require("postcss");
const { validateGeneratedPath } = require("./pathValidator");

const CSS_SOURCE_EXTENSION = ".css";
const MAX_SOURCE_FILES = 80;
const MAX_SOURCE_BYTES = 3 * 1024 * 1024;

function cssErrorCategory(error) {
  const reason = typeof error?.reason === "string" ? error.reason.toLowerCase() : "";
  if (/unclosed|unexpected end|end of input|eof/.test(reason)) return "unclosed-block";
  if (/declaration|semicolon|property|colon|unknown word/.test(reason)) return "invalid-declaration";
  return "css-syntax-error";
}

function safeDiagnosticPath(value) {
  if (typeof value !== "string" || value.length > 240 || /[\u0000-\u001f\u007f]/.test(value)) return "[invalid-path]";
  const checked = validateGeneratedPath(value);
  return checked.valid ? checked.normalizedPath : "[invalid-path]";
}

function validateCssSyntax(files) {
  const cssFiles = (Array.isArray(files) ? files : []).filter((file) => (
    file
    && typeof file.path === "string"
    && typeof file.content === "string"
    && file.path.toLowerCase().endsWith(CSS_SOURCE_EXTENSION)
  ));

  if (cssFiles.length > MAX_SOURCE_FILES) {
    return [{
      code: "CSS_VALIDATION_FILE_LIMIT_EXCEEDED",
      message: "Too many CSS files require syntax validation.",
    }];
  }

  const totalBytes = cssFiles.reduce((total, file) => total + Buffer.byteLength(file.content, "utf8"), 0);
  if (totalBytes > MAX_SOURCE_BYTES) {
    return [{
      code: "CSS_VALIDATION_SIZE_LIMIT_EXCEEDED",
      message: "CSS source is too large for syntax validation.",
    }];
  }

  const issues = [];
  for (const file of cssFiles) {
    try {
      postcss.parse(file.content);
    } catch (error) {
      issues.push({
        code: "CSS_SYNTAX_INVALID",
        file: safeDiagnosticPath(file.path),
        line: Number.isInteger(error?.line) ? error.line : null,
        column: Number.isInteger(error?.column) ? error.column : null,
        syntaxCategory: cssErrorCategory(error),
        message: "Generated CSS contains invalid syntax.",
      });
    }
  }
  return issues;
}

module.exports = {
  CSS_SOURCE_EXTENSION,
  validateCssSyntax,
};
