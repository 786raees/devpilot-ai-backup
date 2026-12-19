const { createHash } = require("node:crypto");

/**
 * Canonical hash used by persistence/preview for generated files.
 * Ordering is significant; only the public file identity fields participate.
 */
function hashGeneratedFiles(files) {
  const canonicalFiles = (Array.isArray(files) ? files : []).map((file) => ({
    path: typeof file?.path === "string" ? file.path : "",
    language: typeof file?.language === "string" ? file.language : "",
    content: typeof file?.content === "string" ? file.content : "",
  }));
  return createHash("sha256")
    .update(JSON.stringify(canonicalFiles), "utf8")
    .digest("hex");
}

module.exports = { hashGeneratedFiles };
