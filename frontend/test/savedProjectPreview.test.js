import assert from 'node:assert/strict'
import test from 'node:test'
import { findGeneratedFrontendEntryPoint, normalizeGeneratedProjectFiles } from '../src/services/generatedProjectFiles.js'
import { getPreviewProjectFromResponse, PREVIEW_PROJECT_ID_KEY, resolvePreviewProjectId } from '../src/services/previewProjectState.js'

test('saved preview resolution prefers the project query parameter and falls back to session storage', () => {
  const storage = { getItem: (key) => key === PREVIEW_PROJECT_ID_KEY ? 'saved-project' : null }
  assert.equal(resolvePreviewProjectId(new URLSearchParams('project=query-project'), storage), 'query-project')
  assert.equal(resolvePreviewProjectId(new URLSearchParams(), storage), 'saved-project')
  assert.equal(resolvePreviewProjectId(new URLSearchParams(), { getItem: () => null }), null)
})

test('saved project response is unwrapped without mutating its generated files', () => {
  const generatedFiles = [
    { path: 'frontend/src/main.jsx', language: 'jsx', content: 'import App from "./App.jsx"; <App />' },
    { path: 'frontend/src/App.jsx', language: 'jsx', content: 'export default function App(){return <main />}' },
  ]
  const response = { data: { project: { generationStatus: 'completed', generatedFiles } } }
  const project = getPreviewProjectFromResponse(response)
  assert.strictEqual(project.generatedFiles, generatedFiles)
  assert.deepEqual(generatedFiles.map((file) => file.content), ['import App from "./App.jsx"; <App />', 'export default function App(){return <main />}'])
})

test('saved generated files enter the same normalization and entrypoint path used by preview bundling', () => {
  const normalized = normalizeGeneratedProjectFiles([
    { path: 'frontend/src/main.jsx', language: 'jsx', content: 'import App from "./App.jsx"; <App />' },
    { path: 'frontend/src/App.jsx', language: 'jsx', content: 'export default function App(){return <main />}' },
    { path: 'frontend/src/index.css', language: 'css', content: '.page { display: grid; }' },
    { path: 'frontend/index.html', language: 'html', content: '<div id="root"></div>' },
  ])
  assert.equal(findGeneratedFrontendEntryPoint(normalized), 'src/main.jsx')
  assert.equal(normalized.get('src/App.jsx').content.includes('function App'), true)
  assert.equal(normalized.get('src/index.css').content, '.page { display: grid; }')
})
