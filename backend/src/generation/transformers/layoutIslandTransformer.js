const parser = require("@babel/parser");
const { validateLayoutIslands } = require("../schemas/layoutIdentitySchema");
const { validateLayoutIslandsAgainstFiles } = require("../validators/layoutIdentityValidator");

const MAX_TRANSACTION_INDEX = 100;

function parsePlugins(filePath) {
  const extension = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
  if (extension === ".tsx") return ["typescript", "jsx"];
  if (extension === ".ts") return ["typescript"];
  return ["jsx"];
}

function attributeName(attribute) {
  return attribute?.name?.type === "JSXIdentifier" ? attribute.name.name : "";
}

function attributeValue(openingElement, name) {
  const attribute = (openingElement.attributes || []).find((item) => attributeName(item) === name);
  return attribute?.value?.type === "StringLiteral" ? attribute.value.value : null;
}

function jsxTagName(node) {
  return node?.type === "JSXIdentifier" ? node.name.toLowerCase() : "";
}

function locateIdentities(source, filePath) {
  const ast = parser.parse(source, { sourceType: "module", plugins: parsePlugins(filePath), errorRecovery: false });
  const containers = new Map();
  const elements = new Map();
  const visit = (node, parent = null) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "JSXElement") {
      const containerId = attributeValue(node.openingElement, "data-devpilot-container");
      const elementId = attributeValue(node.openingElement, "data-devpilot-element");
      const record = { node, parent, tag: jsxTagName(node.openingElement.name) };
      if (containerId) containers.set(containerId, record);
      if (elementId) elements.set(elementId, record);
      for (const child of node.children || []) visit(child, node);
      return;
    }
    if (node.type === "JSXFragment") {
      for (const child of node.children || []) visit(child, null);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end", "extra", "leadingComments", "trailingComments", "innerComments"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach((item) => visit(item, parent));
      else if (value && typeof value === "object") visit(value, parent);
    }
  };
  visit(ast);
  return { containers, elements };
}

function directChildren(node) {
  return (node?.children || []).filter((child) => child.type === "JSXElement");
}

function fingerprintMatches(record, fingerprint) {
  if (!fingerprint) return true;
  const id = attributeValue(record.node.openingElement, "id") || "";
  const classNames = attributeValue(record.node.openingElement, "className")
    || attributeValue(record.node.openingElement, "class") || "";
  return record.tag === String(fingerprint.tagName || "").toLowerCase()
    && (typeof fingerprint.id !== "string" || id === fingerprint.id)
    && (typeof fingerprint.classNames !== "string" || classNames === fingerprint.classNames);
}

function updateManifest(layoutIslands, sourceContainerId, destinationContainerId, elementId) {
  return {
    version: layoutIslands.version,
    islands: layoutIslands.islands.map((island) => {
      if (island.containerId === sourceContainerId) {
        return { ...island, elements: island.elements.filter((element) => element.id !== elementId) };
      }
      if (island.containerId === destinationContainerId) {
        const moved = layoutIslands.islands.find((item) => item.containerId === sourceContainerId)?.elements.find((element) => element.id === elementId);
        return moved ? { ...island, elements: [...island.elements, moved] } : island;
      }
      return island;
    }),
  };
}

function transformLayoutMove({ generatedFiles, layoutIslands, transaction }) {
  const checked = validateLayoutIslands(layoutIslands);
  if (!checked.valid || !checked.value?.islands?.length) throw new Error("Declared layout identity metadata is required.");
  if (!transaction || transaction.version !== 1 || transaction.mode !== "cross-container-move") throw new Error("Invalid layout move transaction.");
  const { elementId, sourceContainerId, destinationContainerId, sourceIndex, destinationIndex } = transaction;
  if (![elementId, sourceContainerId, destinationContainerId].every((value) => typeof value === "string" && value.length <= 64)
    || sourceContainerId === destinationContainerId
    || !Number.isInteger(sourceIndex) || sourceIndex < 0 || sourceIndex > MAX_TRANSACTION_INDEX
    || !Number.isInteger(destinationIndex) || destinationIndex < 0 || destinationIndex > MAX_TRANSACTION_INDEX) {
    throw new Error("Invalid layout move transaction.");
  }
  const sourceIsland = checked.value.islands.find((island) => island.containerId === sourceContainerId);
  const destinationIsland = checked.value.islands.find((island) => island.containerId === destinationContainerId);
  const element = sourceIsland?.elements.find((item) => item.id === elementId);
  if (!sourceIsland || !destinationIsland || !element || sourceIsland.sourceFile !== destinationIsland.sourceFile
    || sourceIsland.classification !== "static-content" || destinationIsland.classification !== "static-content"
    || ![sourceIsland.layoutMode, destinationIsland.layoutMode].every((mode) => mode === "flex" || mode === "grid-auto")) {
    throw new Error("The layout move is not supported by the declared layout islands.");
  }

  const files = Array.isArray(generatedFiles) ? generatedFiles : [];
  const file = files.find((item) => item?.path === sourceIsland.sourceFile);
  if (!file || typeof file.content !== "string") throw new Error("The declared layout source file is unavailable.");
  const located = locateIdentities(file.content, file.path);
  const source = located.containers.get(sourceContainerId);
  const destination = located.containers.get(destinationContainerId);
  const movable = located.elements.get(elementId);
  if (!source || !destination || !movable || movable.parent !== source.node || !destination.node.closingElement) {
    throw new Error("The layout move identity is stale or is not a direct-child move.");
  }
  if (!fingerprintMatches(movable, transaction.elementFingerprint)
    || !fingerprintMatches(source, transaction.sourceContainerFingerprint)
    || !fingerprintMatches(destination, transaction.destinationContainerFingerprint)) {
    throw new Error("The layout move identity fingerprint is stale.");
  }
  const sourceChildren = directChildren(source.node);
  const destinationChildren = directChildren(destination.node);
  if (sourceChildren.indexOf(movable.node) !== sourceIndex || destinationIndex > destinationChildren.length) {
    throw new Error("The layout move position is stale.");
  }
  if (destination.node.start >= movable.node.start && destination.node.end <= movable.node.end) {
    throw new Error("A layout element cannot contain its destination container.");
  }

  const movedSource = file.content.slice(movable.node.start, movable.node.end);
  const insertionTarget = destinationIndex < destinationChildren.length
    ? destinationChildren[destinationIndex]
    : destination.node.closingElement;
  const lineStart = file.content.lastIndexOf("\n", insertionTarget.start - 1) + 1;
  const indentation = (file.content.slice(lineStart, insertionTarget.start).match(/^[ \t]*/) || [""])[0];
  const insertion = `\n${indentation}${movedSource.trim()}`;
  const edits = [
    { start: movable.node.start, end: movable.node.end, text: "" },
    { start: insertionTarget.start, end: insertionTarget.start, text: insertion },
  ].sort((a, b) => b.start - a.start);
  let content = file.content;
  edits.forEach((edit) => { content = content.slice(0, edit.start) + edit.text + content.slice(edit.end); });
  const updatedFiles = files.map((item) => item.path === file.path ? { ...item, content } : item);
  const updatedLayoutIslands = updateManifest(checked.value, sourceContainerId, destinationContainerId, elementId);
  const sourceCheck = validateLayoutIslandsAgainstFiles(updatedLayoutIslands, updatedFiles);
  if (!sourceCheck.valid) throw new Error("The transformed source failed layout identity validation.");
  return { generatedFiles: updatedFiles, layoutIslands: sourceCheck.value };
}

module.exports = { transformLayoutMove };
