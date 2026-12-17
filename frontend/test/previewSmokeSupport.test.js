import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSmokeProject, classifyPreviewRequest, sanitizeSmokeResult, SMOKE_VIEWPORTS } from '../e2e/previewSmokeSupport.js'

test('smoke fixture remains bounded and uses the normalized generated-file shape', () => {
  const project = buildSmokeProject('overflow')
  assert.equal(project.generatedFiles.length, 4)
  assert.equal(project.generatedFiles.some((file) => file.path === 'frontend/src/main.jsx'), true)
  assert.match(project.generatedFiles.find((file) => file.path.endsWith('main.jsx')).content, /1400px/)
  assert.deepEqual(SMOKE_VIEWPORTS.map((viewport) => viewport.width), [1440, 768, 390])
})

test('smoke request classification keeps API blocks separate from dependency requests', () => {
  assert.equal(classifyPreviewRequest('https://preview.invalid/api/smoke'), 'blocked-api')
  assert.equal(classifyPreviewRequest('https://esm.sh/react@19.2.8'), 'external-dependency')
  assert.equal(classifyPreviewRequest('https://fonts.gstatic.com/font.woff2'), 'other')
})

test('smoke result sanitization bounds errors and measurements', () => {
  const result = sanitizeSmokeResult({
    viewport: 'x'.repeat(100),
    dependencyRequestCount: 1000,
    errors: Array.from({ length: 20 }, () => 'e'.repeat(500)),
    failedImageCount: 1000,
    layoutMeasurements: Array.from({ length: 20 }, () => ({ label: 'm'.repeat(100), width: 50000, height: -4 })),
    api: { attempted: true, blocked: true, cspBlocked: true },
  })
  assert.equal(result.errors.length, 8)
  assert.equal(result.layoutMeasurements.length, 8)
  assert.equal(result.failedImageCount, 32)
  assert.equal(result.dependencyRequestCount, 16)
  assert.equal(result.layoutMeasurements[0].width, 10000)
  assert.equal(result.layoutMeasurements[0].height, 0)
  assert.equal(result.api.blocked, true)
})
