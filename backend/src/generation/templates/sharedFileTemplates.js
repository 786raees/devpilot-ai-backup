const {
  MAX_FILES,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  validateGeneratedFileUpdates,
} = require("../validators/generatedProjectValidator");
const { validateGeneratedPath } = require("../validators/pathValidator");
const { validatePackageJson } = require("../validators/packageJsonValidator");
const { isPlainObject, isNonEmptyString } = require("../schemas/generatedProjectSchema");

const SHARED_FILE_PATHS = Object.freeze(["README.md", ".gitignore", ".env.example"]);
const MAX_DIAGNOSTICS = 24;
const MAX_ENVIRONMENT_ENTRIES = 24;
const MAX_MANIFEST_FILES = MAX_FILES;
const MAX_NAME_LENGTH = 240;
const MAX_SUMMARY_LENGTH = 2000;
const MAX_PURPOSE_LENGTH = 240;
const MAX_PAGE_COUNT = 32;
const ENVIRONMENT_NAME_PATTERN = /^[A-Z][A-Z0-9_]*$/;

const GITIGNORE_CONTENT = [
  "node_modules/",
  "frontend/node_modules/",
  "backend/node_modules/",
  "dist/",
  "frontend/dist/",
  "backend/dist/",
  ".env",
  ".env.*",
  "!.env.example",
  "*.log",
  "",
].join("\n");

function diagnostic(code, path, reason) {
  return { code, path, reason };
}

function boundedDiagnostics(items) {
  return items.slice(0, MAX_DIAGNOSTICS).map((item) => ({
    code: item.code.slice(0, 96),
    path: item.path.slice(0, 160),
    reason: item.reason.slice(0, 240),
  }));
}

function hasExactKeys(value, keys) {
  return isPlainObject(value)
    && Object.keys(value).length === keys.length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function result(status, files, diagnostics, environmentStatus) {
  return {
    version: 1,
    stage: "shared-file-templates",
    status,
    valid: status === "success" ? true : status === "unavailable" ? null : false,
    environmentStatus,
    files,
    diagnostics: boundedDiagnostics(diagnostics),
    counts: {
      files: files.length,
      totalBytes: files.reduce((total, file) => total + Buffer.byteLength(file.content, "utf8"), 0),
    },
  };
}

function normalizeEnvironmentMetadata(environmentMetadata) {
  if (environmentMetadata === null || environmentMetadata === undefined) {
    return {
      status: "unavailable",
      entries: [],
      diagnostics: [diagnostic(
        "SHARED_ENVIRONMENT_METADATA_UNAVAILABLE",
        "environmentMetadata",
        "Authoritative environment declarations were not supplied.",
      )],
    };
  }

  if (!hasExactKeys(environmentMetadata, ["status", "entries"])
    || !["available", "unavailable"].includes(environmentMetadata.status)
    || !Array.isArray(environmentMetadata.entries)
    || environmentMetadata.entries.length > MAX_ENVIRONMENT_ENTRIES) {
    return {
      status: "invalid",
      entries: [],
      diagnostics: [diagnostic(
        "SHARED_ENVIRONMENT_METADATA_INVALID",
        "environmentMetadata",
        "Environment metadata must contain only a supported status and a bounded entries array.",
      )],
    };
  }

  if (environmentMetadata.status === "unavailable" && environmentMetadata.entries.length > 0) {
    return {
      status: "invalid",
      entries: [],
      diagnostics: [diagnostic(
        "SHARED_ENVIRONMENT_METADATA_INVALID",
        "environmentMetadata.entries",
        "Unavailable environment metadata cannot contain declarations.",
      )],
    };
  }

  const diagnostics = [];
  const entriesByName = new Map();
  environmentMetadata.entries.forEach((entry, index) => {
    const path = `environmentMetadata.entries[${index}]`;
    if (!hasExactKeys(entry, ["name", "required"])
      || typeof entry.name !== "string"
      || !entry.name.trim()
      || entry.name.length > 80
      || !ENVIRONMENT_NAME_PATTERN.test(entry.name.trim())
      || typeof entry.required !== "boolean") {
      diagnostics.push(diagnostic(
        "SHARED_ENVIRONMENT_METADATA_INVALID",
        path,
        "Environment declarations require exactly a safe name and boolean requiredness.",
      ));
      return;
    }
    const name = entry.name.trim();
    const existing = entriesByName.get(name);
    if (existing && existing.required !== entry.required) {
      diagnostics.push(diagnostic(
        "SHARED_ENVIRONMENT_METADATA_CONFLICT",
        `${path}.required`,
        "Environment declarations disagree about requiredness.",
      ));
      return;
    }
    if (!existing) entriesByName.set(name, { name, required: entry.required });
  });

  if (diagnostics.length) return { status: "invalid", entries: [], diagnostics };
  return {
    status: environmentMetadata.status,
    entries: [...entriesByName.values()].sort((left, right) => left.name.localeCompare(right.name)),
    diagnostics: [],
  };
}

function normalizeManifest(manifest) {
  const diagnostics = [];
  if (!isPlainObject(manifest) || !isPlainObject(manifest.project)) {
    return { valid: false, diagnostics: [diagnostic("SHARED_MANIFEST_INVALID", "manifest", "A validated manifest with project metadata is required.")] };
  }

  const project = manifest.project;
  if (!isNonEmptyString(project.name) || project.name.trim().length > MAX_NAME_LENGTH
    || !isNonEmptyString(project.summary) || project.summary.trim().length > MAX_SUMMARY_LENGTH
    || !Array.isArray(project.stack) || project.stack.length === 0
    || project.stack.length > 32 || project.stack.some((item) => !isNonEmptyString(item))) {
    diagnostics.push(diagnostic("SHARED_MANIFEST_INVALID", "manifest.project", "Manifest project metadata is incomplete or exceeds bounds."));
  }

  if (!Array.isArray(manifest.files) || manifest.files.length === 0 || manifest.files.length > MAX_MANIFEST_FILES) {
    diagnostics.push(diagnostic("SHARED_MANIFEST_INVALID", "manifest.files", "Manifest file metadata must be a bounded non-empty array."));
  }

  const paths = new Set();
  const files = [];
  if (Array.isArray(manifest.files)) {
    manifest.files.forEach((file, index) => {
      const path = `manifest.files[${index}]`;
      if (!isPlainObject(file) || typeof file.path !== "string" || !file.path.trim()
        || !isNonEmptyString(file.purpose) || file.purpose.length > MAX_PURPOSE_LENGTH) {
        diagnostics.push(diagnostic("SHARED_MANIFEST_INVALID", path, "Manifest file metadata requires a safe path and bounded purpose."));
        return;
      }
      const checkedPath = validateGeneratedPath(file.path);
      if (!checkedPath.valid) {
        diagnostics.push(diagnostic("SHARED_MANIFEST_INVALID", `${path}.path`, "Manifest file metadata contains an unsafe path."));
        return;
      }
      const normalizedPath = checkedPath.normalizedPath;
      const key = normalizedPath.toLowerCase();
      if (paths.has(key)) {
        diagnostics.push(diagnostic("SHARED_MANIFEST_INVALID", `${path}.path`, "Manifest file paths must be unique."));
        return;
      }
      paths.add(key);
      files.push({ path: normalizedPath, purpose: file.purpose.trim() });
    });
  }

  let pages = [];
  if (manifest.visualSpecification !== undefined) {
    if (!isPlainObject(manifest.visualSpecification) || !Array.isArray(manifest.visualSpecification.pages)
      || manifest.visualSpecification.pages.length > MAX_PAGE_COUNT) {
      diagnostics.push(diagnostic("SHARED_MANIFEST_INVALID", "manifest.visualSpecification.pages", "Declared page metadata is malformed or exceeds bounds."));
    } else {
      pages = manifest.visualSpecification.pages.map((page, index) => {
        if (!isPlainObject(page) || !isNonEmptyString(page.page) || page.page.length > MAX_NAME_LENGTH) {
          diagnostics.push(diagnostic("SHARED_MANIFEST_INVALID", `manifest.visualSpecification.pages[${index}]`, "Each declared page requires a bounded name."));
          return null;
        }
        return page.page.trim();
      }).filter(Boolean);
    }
  }

  if (diagnostics.length) return { valid: false, diagnostics };
  return {
    valid: true,
    diagnostics: [],
    project: {
      name: project.name.trim(),
      summary: project.summary.trim(),
      stack: project.stack.map((item) => item.trim()),
    },
    files: files.sort((left, right) => left.path.localeCompare(right.path)),
    pages: [...new Set(pages)].sort((left, right) => left.localeCompare(right)),
  };
}

function normalizePackageFiles(packageFiles) {
  if (packageFiles === undefined) return { valid: true, scripts: [], diagnostics: [] };
  if (!Array.isArray(packageFiles) || packageFiles.length > 2) {
    return { valid: false, scripts: [], diagnostics: [diagnostic("SHARED_PACKAGE_METADATA_INVALID", "packageFiles", "Package metadata must be an optional bounded array.")] };
  }

  const diagnostics = [];
  const seen = new Set();
  const scripts = [];
  for (const [index, file] of packageFiles.entries()) {
    const path = `packageFiles[${index}]`;
    if (!isPlainObject(file) || !["frontend/package.json", "backend/package.json"].includes(file.path)
      || file.language !== "json" || typeof file.content !== "string" || seen.has(file.path)) {
      diagnostics.push(diagnostic("SHARED_PACKAGE_METADATA_INVALID", path, "Package metadata must contain each supported package file at most once."));
      continue;
    }
    seen.add(file.path);
    const fileValidation = validateGeneratedFileUpdates([file]);
    if (!fileValidation.valid) {
      diagnostics.push(diagnostic("SHARED_PACKAGE_METADATA_INVALID", path, "Supplied package metadata is not a valid generated package file."));
      continue;
    }
    const packageErrors = validatePackageJson(file.content, file.path);
    if (packageErrors.length) {
      diagnostics.push(diagnostic("SHARED_PACKAGE_METADATA_INVALID", path, "Supplied package metadata does not satisfy package validation."));
      continue;
    }
    const parsed = JSON.parse(file.content);
    const names = isPlainObject(parsed.scripts) ? Object.keys(parsed.scripts).sort() : [];
    scripts.push({ scope: file.path.startsWith("frontend/") ? "frontend" : "backend", names });
  }
  return { valid: diagnostics.length === 0, scripts, diagnostics };
}

function buildReadme(manifest, packageScripts) {
  const lines = [`# ${manifest.project.name}`, "", manifest.project.summary, "", "## Technology stack"];
  lines.push(...manifest.project.stack.map((item) => `- ${item}`));
  if (manifest.pages.length) {
    lines.push("", "## Declared pages", ...manifest.pages.map((page) => `- ${page}`));
  }
  lines.push("", "## Project structure", ...manifest.files.map((file) => `- \`${file.path}\` — ${file.purpose}`));
  const scripts = packageScripts.filter((item) => item.names.length);
  if (scripts.length) {
    lines.push("", "## Package scripts");
    for (const group of scripts.sort((left, right) => left.scope.localeCompare(right.scope))) {
      lines.push(`### ${group.scope}`, ...group.names.map((name) => `- \`npm run ${name}\``));
    }
  }
  return `${lines.join("\n")}\n`;
}

function buildEnvironmentExample(entries) {
  if (!entries.length) return "# No environment variables are declared by the generated application.\n";
  const required = entries.filter((entry) => entry.required);
  const optional = entries.filter((entry) => !entry.required);
  const lines = ["# Safe placeholders for the generated application's environment."];
  if (required.length) {
    lines.push("", "# Required");
    required.forEach((entry) => lines.push(`${entry.name}=${"${"}${entry.name}}`));
  }
  if (optional.length) {
    lines.push("", "# Optional");
    optional.forEach((entry) => lines.push(`${entry.name}=${"${"}${entry.name}}`));
  }
  return `${lines.join("\n")}\n`;
}

function validateOutput(files) {
  const expected = SHARED_FILE_PATHS.join("\n");
  const actual = files.map((file) => file.path).join("\n");
  if (actual !== expected) {
    return [diagnostic("SHARED_FILE_OUTPUT_INVALID", "files", "Shared-file output must contain exactly the canonical files in deterministic order.")];
  }
  for (const file of files) {
    if (!validateGeneratedPath(file.path).valid) {
      return [diagnostic("SHARED_FILE_OUTPUT_INVALID", `files.${file.path}`, "Shared-file output contains an unsafe path.")];
    }
  }
  const checked = validateGeneratedFileUpdates(files);
  return checked.valid
    ? []
    : checked.errors.map((error) => diagnostic(error.code, error.path || "files", error.message || "Generated shared-file output is invalid."));
}

function createSharedFiles({ manifest, environmentMetadata, packageFiles } = {}) {
  const normalizedManifest = normalizeManifest(manifest);
  if (!normalizedManifest.valid) return result("invalid", [], normalizedManifest.diagnostics, "invalid");

  const normalizedPackages = normalizePackageFiles(packageFiles);
  if (!normalizedPackages.valid) return result("invalid", [], normalizedPackages.diagnostics, "available");

  const environment = normalizeEnvironmentMetadata(environmentMetadata);
  if (environment.status === "invalid") return result("invalid", [], environment.diagnostics, "invalid");
  if (environment.status === "unavailable") return result("unavailable", [], environment.diagnostics, "unavailable");

  const files = [
    { path: "README.md", language: "markdown", content: buildReadme(normalizedManifest, normalizedPackages.scripts) },
    { path: ".gitignore", language: "text", content: GITIGNORE_CONTENT },
    { path: ".env.example", language: "text", content: buildEnvironmentExample(environment.entries) },
  ];
  const outputDiagnostics = validateOutput(files);
  if (outputDiagnostics.length) return result("invalid", [], outputDiagnostics, "available");
  return result("success", files, [], "available");
}

module.exports = {
  GITIGNORE_CONTENT,
  SHARED_FILE_PATHS,
  createSharedFiles,
  MAX_FILES,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
};
