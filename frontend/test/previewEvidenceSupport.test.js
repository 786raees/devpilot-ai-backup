import assert from 'node:assert/strict'
import test from 'node:test'
import { createPreviewDiagnostics, EVIDENCE_VIEWPORTS, getEvidenceBrowserViewport, hashGeneratedFiles, sanitizeDiagnosticText, sanitizeDiagnosticUrl } from '../e2e/previewEvidenceSupport.js'

test('evidence viewports remain aligned with the Preview device contract', () => {
  assert.deepEqual(EVIDENCE_VIEWPORTS, [
    { name: 'Desktop', width: 1440, height: 900 },
    { name: 'Tablet', width: 768, height: 1024 },
    { name: 'Mobile', width: 390, height: 844 },
  ])
})

test('Tablet evidence uses a host viewport that can contain the internal 768px frame', () => {
  assert.deepEqual(getEvidenceBrowserViewport(EVIDENCE_VIEWPORTS[0]), { width: 1440, height: 900 })
  assert.deepEqual(getEvidenceBrowserViewport(EVIDENCE_VIEWPORTS[1]), { width: 1440, height: 1024 })
  assert.deepEqual(getEvidenceBrowserViewport(EVIDENCE_VIEWPORTS[2]), { width: 390, height: 844 })
})

test('generated-file evidence hashes are deterministic and content-sensitive', () => {
  const files = [
    { path: 'frontend/src/App.jsx', language: 'jsx', content: 'export default function App() { return <main /> }' },
    { path: 'frontend/src/style.css', language: 'css', content: 'main { color: #111; }' },
  ]
  const first = hashGeneratedFiles(files)
  assert.equal(first, hashGeneratedFiles(JSON.parse(JSON.stringify(files))))
  assert.equal(first.length, 64)
  assert.notEqual(first, hashGeneratedFiles([...files, { path: 'README.md', language: 'markdown', content: '# App' }]))
  assert.notEqual(first, hashGeneratedFiles(files.map((file) => ({ ...file, content: `${file.content}\n` }))))
})

test('preview diagnostics remain bounded and redact sensitive text and URL queries', () => {
  const recorder = createPreviewDiagnostics()
  recorder.recordLifecycle('test-event', { value: 1 })
  recorder.recordConsoleError('API_TOKEN=secret-value')
  for (let index = 0; index < 20; index += 1) recorder.recordLifecycle(`bounded-${index}`)

  assert.equal(recorder.diagnostics.lifecycle.length, 16)
  assert.equal(recorder.diagnostics.lifecycle[0].event, 'test-event')
  assert.match(recorder.diagnostics.consoleErrors[0].message, /API_TOKEN=\[redacted\]/)
  assert.equal(sanitizeDiagnosticUrl('https://preview.test/api/project?id=secret'), 'https://preview.test/api/project')
  assert.equal(sanitizeDiagnosticText('password: hidden-value'), 'password=[redacted]')
  assert.equal(recorder.diagnostics.observability.bundle.captured, false)
  assert.equal(recorder.diagnostics.observability.runtimeStages.captured, false)
})
