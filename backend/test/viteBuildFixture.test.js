const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const frontendRoot = path.resolve(__dirname, "../../frontend");
const viteBin = path.join(frontendRoot, "node_modules", "vite", "bin", "vite.js");

function createFixture({ invalid = false } = {}) {
  const fixtureRoot = fs.mkdtempSync(path.join(frontendRoot, ".vite-build-fixture-"));
  fs.mkdirSync(path.join(fixtureRoot, "src"));
  fs.writeFileSync(path.join(fixtureRoot, "package.json"), JSON.stringify({
    name: "generated-build-fixture",
    private: true,
    version: "1.0.0",
  }));
  fs.writeFileSync(path.join(fixtureRoot, "index.html"), "<!doctype html><html><body><div id=\"root\"></div><script type=\"module\" src=\"/src/main.jsx\"></script></body></html>");
  fs.writeFileSync(path.join(fixtureRoot, "src", "main.jsx"), "import React from \"react\"; import { createRoot } from \"react-dom/client\"; import App from \"./App.jsx\"; createRoot(document.getElementById(\"root\")).render(<App />);");
  fs.writeFileSync(path.join(fixtureRoot, "src", "App.jsx"), invalid
    ? "export default function App( { return <main>Broken</main>; }"
    : "import \"./styles.css\"; import logo from \"./logo.svg\"; export default function App(){ return <main><img src={logo} alt=\"Fixture\"/><h1>Generated fixture</h1></main>; }");
  fs.writeFileSync(path.join(fixtureRoot, "src", "styles.css"), "main { min-height: 100vh; padding: 2rem; color: #172033; }");
  fs.writeFileSync(path.join(fixtureRoot, "src", "logo.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 8 8\"><rect width=\"8\" height=\"8\" fill=\"#2563eb\"/></svg>");
  fs.writeFileSync(path.join(fixtureRoot, "vite.config.mjs"), [
    "import { defineConfig } from 'vite';",
    "import react from '@vitejs/plugin-react';",
    `export default defineConfig({ root: ${JSON.stringify(fixtureRoot)}, plugins: [react()] });`,
  ].join("\n"));
  return fixtureRoot;
}

function runViteBuild(fixtureRoot) {
  return spawnSync(process.execPath, [viteBin, "build", "--config", path.join(fixtureRoot, "vite.config.mjs")], {
    cwd: frontendRoot,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
}

test("a representative generated React/CSS fixture passes the real Vite production build", () => {
  assert.equal(fs.existsSync(viteBin), true, "frontend Vite dependency must be installed for this deterministic build test");
  const fixtureRoot = createFixture();
  try {
    const result = runViteBuild(fixtureRoot);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(fs.existsSync(path.join(fixtureRoot, "dist", "index.html")), true);
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test("the real Vite build rejects malformed generated JSX with a file-specific diagnostic", () => {
  const fixtureRoot = createFixture({ invalid: true });
  try {
    const result = runViteBuild(fixtureRoot);
    const output = `${result.stdout}\n${result.stderr}`;
    assert.notEqual(result.status, 0, output);
    assert.match(output, /App\.jsx|Unexpected|failed/i);
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});
