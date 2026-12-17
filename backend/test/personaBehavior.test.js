const assert = require("node:assert/strict");
const test = require("node:test");

const User = require("../src/models/User");
const Project = require("../src/models/Project");
const {
  canEditGeneratedFiles,
  canUseVisualEditor,
  moveLayoutElement,
  updateEditor,
} = require("../src/controllers/projectController");
const {
  buildProjectGenerationContext,
} = require("../src/generation/context/projectGenerationContext");
const {
  createProviderMessages,
} = require("../src/services/projectGenerationService");

const PROJECT_ID = "507f1f77bcf86cd799439011";

function makeProject() {
  return {
    _id: PROJECT_ID,
    user: "507f1f77bcf86cd799439099",
    projectName: "Persona test",
    prompt: "Build a safe test app",
    requirements: {},
    inspirations: [],
  };
}

function makeResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function makeEditorDesign() {
  return { pages: { "/": { elements: {} } } };
}

function makeLayout(elementSelector = "body>main:nth-of-type(1)>section:nth-of-type(2)") {
  return {
    version: 1,
    mode: "same-parent-order",
    elementSelector,
    parentSelector: "body>main:nth-of-type(1)",
    elementFingerprint: { tagName: "section", id: "", classNames: "card" },
    parentFingerprint: { tagName: "main", id: "", classNames: "layout" },
    originalIndex: 1,
    order: 0,
  };
}

test("generation context uses the backend persona and ignores a project override", async () => {
  const context = await buildProjectGenerationContext({
    ...makeProject(),
    userType: "technical",
  }, {
    userType: "designer",
    manifestLoader: async () => ({ inspirations: [] }),
    assetLoader: async () => [],
  });

  assert.deepEqual(context.persona, { userType: "designer" });
});

test("provider instructions are persona-specific", () => {
  const expected = {
    "non-technical": "beginner with little or no coding",
    designer: "UI/UX knowledge but little or no coding",
    technical: "strong coding knowledge and decent design knowledge",
  };
  const responseGuidance = {
    "non-technical": "plain language",
    designer: "visual outcomes",
    technical: "changed files",
  };

  for (const [userType, phrase] of Object.entries(expected)) {
    const messages = createProviderMessages({
      persona: { userType },
      project: { prompt: "Build a test app" },
      requirements: {},
      assetManifest: [],
      attachments: [],
      inspirations: [],
      visualReferences: [],
    });
    assert.match(messages[1].content[0].text, new RegExp(phrase, "i"));
    assert.match(messages[1].content[0].text, new RegExp(responseGuidance[userType], "i"));
  }
});

test("follow-up provider context includes the existing project and conversation", () => {
  const messages = createProviderMessages({
    persona: { userType: "designer" },
    project: { prompt: "Build a test app" },
    requirements: {},
    assetManifest: [],
    attachments: [],
    inspirations: [],
    visualReferences: [],
    followUpInstruction: "Make the buttons rounded",
    conversation: [{ role: "user", content: "Improve the hero" }],
    existingGeneratedFiles: [{ path: "frontend/src/App.jsx", content: "old", language: "javascript" }],
  });
  const text = messages[1].content[0].text;
  assert.match(text, /Make the buttons rounded/);
  assert.match(text, /frontend\/src\/App\.jsx/);
  assert.match(text, /Improve the hero/);
  assert.match(text, /complete updated project file collection/i);
});

test("persona editor permissions are explicit", () => {
  assert.equal(canUseVisualEditor("non-technical"), false);
  assert.equal(canUseVisualEditor("designer"), true);
  assert.equal(canUseVisualEditor("technical"), true);
  assert.equal(canEditGeneratedFiles("non-technical"), false);
  assert.equal(canEditGeneratedFiles("designer"), false);
  assert.equal(canEditGeneratedFiles("technical"), true);
});

test("visual editor endpoint blocks beginners and allows designers and technical users", async () => {
  const originalProjectFindOne = Project.findOne;
  const originalUserFindById = User.findById;
  try {
    Project.findOne = async () => ({
      ...makeProject(),
      generationStatus: "completed",
      save: async function save() { return this; },
    });

    for (const [userType, expectedStatus] of [["non-technical", 403], ["designer", 200], ["technical", 200]]) {
      User.findById = () => ({ select: async () => ({ userType }) });
      const response = makeResponse();
      await updateEditor({
        params: { id: PROJECT_ID },
        userId: "507f1f77bcf86cd799439099",
        body: { editorDesign: makeEditorDesign() },
      }, response);
      assert.equal(response.statusCode, expectedStatus, userType);
    }
  } finally {
    Project.findOne = originalProjectFindOne;
    User.findById = originalUserFindById;
  }
});

test("only technical users can update generated source files", async () => {
  const originalProjectFindOne = Project.findOne;
  const originalUserFindById = User.findById;
  try {
    Project.findOne = async () => ({
      ...makeProject(),
      generationStatus: "completed",
      save: async function save() { return this; },
    });

    for (const [userType, expectedStatus] of [["non-technical", 403], ["designer", 403], ["technical", 200]]) {
      User.findById = () => ({ select: async () => ({ userType }) });
      const response = makeResponse();
      await updateEditor({
        params: { id: PROJECT_ID },
        userId: "507f1f77bcf86cd799439099",
        body: { generatedFiles: [{ path: "frontend/src/App.jsx", content: "export default function App() {}", language: "javascript" }] },
      }, response);
      assert.equal(response.statusCode, expectedStatus, userType);
    }
  } finally {
    Project.findOne = originalProjectFindOne;
    User.findById = originalUserFindById;
  }
});

test("same-parent layout records are validated and persisted for visual personas", async () => {
  const originalProjectFindOne = Project.findOne;
  const originalUserFindById = User.findById;
  let savedProject;
  try {
    Project.findOne = async () => ({
      ...makeProject(),
      generationStatus: "completed",
      save: async function save() { savedProject = this; return this; },
    });
    User.findById = () => ({ select: async () => ({ userType: "designer" }) });
    const selector = "body>main:nth-of-type(1)>section:nth-of-type(2)";
    const response = makeResponse();
    await updateEditor({
      params: { id: PROJECT_ID },
      userId: "507f1f77bcf86cd799439099",
      body: { editorDesign: { pages: { "/": { elements: { [selector]: { layout: makeLayout(selector) } } } } } },
    }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(savedProject.editorDesign.pages["/"].elements[selector].layout.order, 0);
  } finally {
    Project.findOne = originalProjectFindOne;
    User.findById = originalUserFindById;
  }
});

test("malformed or stale layout selectors are rejected", async () => {
  const originalProjectFindOne = Project.findOne;
  const originalUserFindById = User.findById;
  try {
    Project.findOne = async () => ({
      ...makeProject(),
      generationStatus: "completed",
      save: async function save() { throw new Error("save should not run"); },
    });
    User.findById = () => ({ select: async () => ({ userType: "technical" }) });
    for (const layout of [
      { ...makeLayout(), elementSelector: "body>main:nth-of-type(1)>section:nth-of-type(2)", parentSelector: "body>aside:nth-of-type(1)" },
      { ...makeLayout(), version: 2 },
      { ...makeLayout(), order: 501 },
    ]) {
      const response = makeResponse();
      await updateEditor({
        params: { id: PROJECT_ID },
        userId: "507f1f77bcf86cd799439099",
        body: { editorDesign: { pages: { "/": { elements: { [layout.elementSelector]: { layout } } } } } },
      }, response);
      assert.equal(response.statusCode, 400);
    }
  } finally {
    Project.findOne = originalProjectFindOne;
    User.findById = originalUserFindById;
  }
});

test("cross-container layout moves enforce persona, ownership, and atomic persistence", async () => {
  const originalProjectFindOne = Project.findOne;
  const originalProjectFindOneAndUpdate = Project.findOneAndUpdate;
  const originalUserFindById = User.findById;
  const source = '<main><section data-devpilot-container="source-section"><p data-devpilot-element="hero-copy">Hello</p></section><section data-devpilot-container="destination-section"><span data-devpilot-element="destination-copy">World</span></section></main>';
  const manifest = { version: 1, islands: [
    { containerId: "source-section", sourceFile: "frontend/src/App.jsx", classification: "static-content", layoutMode: "flex", elements: [{ id: "hero-copy", tag: "p" }] },
    { containerId: "destination-section", sourceFile: "frontend/src/App.jsx", classification: "static-content", layoutMode: "grid-auto", elements: [{ id: "destination-copy", tag: "span" }] },
  ] };
  const transaction = { version: 1, mode: "cross-container-move", elementId: "hero-copy", sourceContainerId: "source-section", destinationContainerId: "destination-section", sourceIndex: 0, destinationIndex: 1 };
  try {
    let persisted = false;
    Project.findOne = async () => ({ ...makeProject(), generationStatus: "completed", updatedAt: new Date(0), layoutIslands: manifest, generatedFiles: [{ path: "frontend/src/App.jsx", language: "jsx", content: source }], editorDesign: { pages: { "/": { elements: {} } } } });
    Project.findOneAndUpdate = async () => { persisted = true; return null; };
    for (const [userType, expectedStatus] of [["non-technical", 403], ["designer", 409], ["technical", 409]]) {
      User.findById = () => ({ select: async () => ({ userType }) });
      const response = makeResponse();
      await moveLayoutElement({ params: { id: PROJECT_ID }, userId: "507f1f77bcf86cd799439099", body: { pagePath: "/", transaction } }, response);
      assert.equal(response.statusCode, expectedStatus, userType);
    }
    assert.equal(persisted, true);
    Project.findOne = async () => null;
    User.findById = () => ({ select: async () => ({ userType: "designer" }) });
    const notFound = makeResponse();
    await moveLayoutElement({ params: { id: PROJECT_ID }, userId: "other-user", body: { pagePath: "/", transaction } }, notFound);
    assert.equal(notFound.statusCode, 404);
  } finally {
    Project.findOne = originalProjectFindOne;
    Project.findOneAndUpdate = originalProjectFindOneAndUpdate;
    User.findById = originalUserFindById;
  }
});
