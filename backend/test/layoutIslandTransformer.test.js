const assert = require("node:assert/strict");
const { transformLayoutMove } = require("../src/generation/transformers/layoutIslandTransformer");

const source = `export default function App() {
  return <main>
    <section data-devpilot-container="source-section">
      <p data-devpilot-element="hero-copy">Hello</p>
    </section>
    <section data-devpilot-container="destination-section">
      <span data-devpilot-element="destination-copy">World</span>
    </section>
  </main>;
}`;

const files = [{ path: "frontend/src/App.jsx", language: "jsx", content: source }];
const manifest = {
  version: 1,
  islands: [
    { containerId: "source-section", sourceFile: "frontend/src/App.jsx", classification: "static-content", layoutMode: "flex", elements: [{ id: "hero-copy", tag: "p" }] },
    { containerId: "destination-section", sourceFile: "frontend/src/App.jsx", classification: "static-content", layoutMode: "grid-auto", elements: [{ id: "destination-copy", tag: "span" }] },
  ],
};

const transaction = {
  version: 1,
  mode: "cross-container-move",
  elementId: "hero-copy",
  sourceContainerId: "source-section",
  destinationContainerId: "destination-section",
  sourceIndex: 0,
  destinationIndex: 1,
};

const result = transformLayoutMove({ generatedFiles: files, layoutIslands: manifest, transaction });
assert.match(result.generatedFiles[0].content, /destination-copy[\s\S]*hero-copy/);
const sourceSection = result.generatedFiles[0].content.match(/<section data-devpilot-container="source-section">[\s\S]*?<\/section>/)?.[0] || "";
assert.doesNotMatch(sourceSection, /hero-copy/);
assert.deepEqual(result.layoutIslands.islands[0].elements, []);
assert.deepEqual(result.layoutIslands.islands[1].elements.map((element) => element.id), ["destination-copy", "hero-copy"]);

const firstResult = transformLayoutMove({ generatedFiles: files, layoutIslands: manifest, transaction: { ...transaction, destinationIndex: 0 } });
assert.ok(firstResult.generatedFiles[0].content.indexOf("hero-copy") < firstResult.generatedFiles[0].content.indexOf("destination-copy"));

assert.throws(() => transformLayoutMove({
  generatedFiles: files,
  layoutIslands: manifest,
  transaction: { ...transaction, sourceIndex: 1 },
}), /stale/);

assert.throws(() => transformLayoutMove({
  generatedFiles: files,
  layoutIslands: manifest,
  transaction: { ...transaction, destinationContainerId: "missing-section" },
}), /supported/);

console.log("Layout island transformer tests passed.");
