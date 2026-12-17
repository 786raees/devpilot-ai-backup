import assert from 'node:assert/strict'
import test from 'node:test'
import { PREVIEW_VERIFIER_LIMITS, sanitizePreviewVerificationSummary, verifyGeneratedPreview } from '../e2e/previewBrowserVerifier.js'
import { collectFrameEvidence } from '../e2e/previewFrameEvidence.js'
import { hashGeneratedFiles, sanitizeDiagnosticText } from '../e2e/previewEvidenceSupport.js'

const DESKTOP = { name: 'Desktop', width: 1440, height: 900 }

function evidenceFixture() {
  return {
    mount: { rootExists: true, rootChildCount: 1 },
    frameViewport: { width: 1440, height: 900, devicePixelRatio: 1 },
    documentOverflow: { horizontal: false, vertical: false },
    navigation: { role: 'navigation', status: 'visible', matchCount: 1, visibleMatchCount: 1 },
    roles: [{ role: 'cta', status: 'visible', matchCount: 1, visibleMatchCount: 1 }],
    imageCount: 0,
    failedImageCount: 0,
  }
}

function createFakePreviewBrowser({ initialFiles, revalidatedFiles = initialFiles, revalidationResult, frameEvaluate = async () => evidenceFixture() } = {}) {
  const state = { pageClosed: false, contextClosed: false, browserClosed: false }
  const response = {
    url: () => 'http://localhost:5173/api/projects/project-1',
    request: () => ({ method: () => 'GET' }),
    ok: () => true,
    status: () => 200,
    json: async () => ({ project: { generatedFiles: initialFiles } }),
  }
  const frame = {
    evaluate: frameEvaluate,
    locator: () => ({ first: () => ({ waitFor: async () => {} }) }),
  }
  const page = {
    on: () => {},
    setViewportSize: async () => {},
    waitForResponse: async () => response,
    goto: async () => {},
    evaluate: async (source, projectId) => {
      state.hashRevalidationCalls = (state.hashRevalidationCalls || 0) + 1
      state.hashRevalidationSource = String(source)
      state.hashRevalidationProjectId = projectId
      return revalidationResult || { ok: true, status: 200, payload: { project: { generatedFiles: revalidatedFiles } } }
    },
    viewportSize: () => ({ width: 1440, height: 900 }),
    locator: (selector) => {
      if (selector.startsWith('iframe')) {
        return {
          waitFor: async () => {},
          elementHandle: async () => ({ contentFrame: async () => frame }),
        }
      }
      if (selector.includes('aria-live')) return { waitFor: async () => {}, isVisible: async () => false }
      return { isVisible: async () => false }
    },
    close: async () => { state.pageClosed = true },
  }
  const context = {
    newPage: async () => page,
    close: async () => { state.contextClosed = true },
  }
  const browser = {
    newContext: async () => context,
    close: async () => { state.browserClosed = true },
  }
  return { browser, state }
}

test('preview verification sanitization redacts sensitive diagnostics and query strings', () => {
  const result = sanitizePreviewVerificationSummary({
    projectId: 'project-1',
    generationId: 'generation-1',
    expectedGeneratedFilesSha256: 'a'.repeat(64),
    outcome: 'advisory',
    durationMs: 12,
    viewports: [{
      name: 'Desktop',
      outcome: 'advisory',
      browserViewport: { width: 1440, height: 900 },
      frameViewport: { width: 1440, height: 900 },
      mounted: true,
      readinessInference: { overlayHidden: true, inferredReady: true },
      navigation: { role: 'navigation', status: 'visible', matchCount: 1, visibleMatchCount: 1 },
      primaryCta: { role: 'cta', status: 'visible', matchCount: 1, visibleMatchCount: 1 },
      failedRequests: [{ method: 'GET', resourceType: 'script', url: 'https://example.test/app?token=secret', error: 'password=hidden' }],
      consoleErrors: [{ message: 'API_KEY=secret Authorization: Bearer bearer-secret' }],
      pageErrors: [{ message: 'Cookie: sid=cookie-secret; Path=/ Set-Cookie: sid=other-secret' }],
      runtimeErrors: ['refresh_token=refresh-secret'],
      responseFailures: [{ status: 500, method: 'GET', resourceType: 'fetch', url: 'https://example.test/api?secret=value' }],
    }],
  })

  assert.equal(result.outcome, 'advisory')
  assert.equal(result.advisory, true)
  assert.equal(result.viewports[0].failedRequests[0].url, 'https://example.test/app')
  assert.equal(result.viewports[0].failedRequests[0].error, 'password=[redacted]')
  assert.match(result.viewports[0].consoleErrors[0], /Authorization: \[redacted\]/)
  assert.doesNotMatch(result.viewports[0].consoleErrors[0], /secret|bearer-secret/)
  assert.doesNotMatch(result.viewports[0].pageErrors[0], /cookie-secret|other-secret/)
  assert.equal(result.viewports[0].runtimeErrors[0], 'refresh_token=[redacted]')
  assert.equal(result.viewports[0].responseFailures[0].url, 'https://example.test/api')
})

test('diagnostic sanitizer redacts bearer and cookie credentials while preserving labels', () => {
  const result = sanitizeDiagnosticText('Authorization: Bearer abc123 Cookie: sid=def456 Set-Cookie: sid=ghi789')
  assert.match(result, /Authorization: \[redacted\]/)
  assert.match(result, /Cookie: \[redacted\]/)
  assert.match(result, /Set-Cookie[:=]\[redacted\]/)
  assert.doesNotMatch(result, /abc123|def456|ghi789/)
})

test('preview verification diagnostics remain bounded', () => {
  const result = sanitizePreviewVerificationSummary({
    projectId: 'project-1',
    generationId: 'generation-1',
    expectedGeneratedFilesSha256: 'b'.repeat(64),
    outcome: 'advisory',
    viewports: Array.from({ length: 20 }, (_, viewportIndex) => ({
      name: `Viewport ${viewportIndex}`,
      outcome: 'advisory',
      runtimeErrors: Array.from({ length: 20 }, (_, index) => `runtime-${index}`),
      consoleErrors: Array.from({ length: 20 }, (_, index) => `console-${index}`),
      pageErrors: Array.from({ length: 20 }, (_, index) => `page-${index}`),
      failedRequests: Array.from({ length: 20 }, (_, index) => ({ url: `https://example.test/${index}`, error: 'failed' })),
      responseFailures: Array.from({ length: 20 }, (_, index) => ({ status: 500, url: `https://example.test/${index}` })),
      layoutBoundViolations: Array.from({ length: 20 }, (_, index) => ({ role: `role-${index}` })),
    })),
  })

  assert.equal(result.viewports.length, PREVIEW_VERIFIER_LIMITS.viewportCount)
  for (const viewport of result.viewports) {
    assert.equal(viewport.runtimeErrors.length, PREVIEW_VERIFIER_LIMITS.diagnosticItems)
    assert.equal(viewport.consoleErrors.length, PREVIEW_VERIFIER_LIMITS.diagnosticItems)
    assert.equal(viewport.pageErrors.length, PREVIEW_VERIFIER_LIMITS.diagnosticItems)
    assert.equal(viewport.failedRequests.length, PREVIEW_VERIFIER_LIMITS.diagnosticItems)
    assert.equal(viewport.responseFailures.length, PREVIEW_VERIFIER_LIMITS.diagnosticItems)
    assert.equal(viewport.layoutBoundViolations.length, PREVIEW_VERIFIER_LIMITS.diagnosticItems)
  }
})

test('browser startup failures are advisory and do not escape the verifier', async () => {
  const result = await verifyGeneratedPreview({
    projectId: 'project-1',
    generationId: 'generation-1',
    generatedFilesHash: 'c'.repeat(64),
    storageState: { cookies: [], origins: [] },
    browserFactory: async () => {
      throw new Error('password=hidden API_TOKEN=secret browser unavailable')
    },
  })

  assert.equal(result.outcome, 'inconclusive')
  assert.equal(result.advisory, true)
  assert.match(result.error, /password=\[redacted\]/)
  assert.doesNotMatch(result.error, /hidden|secret/)
  assert.equal(result.projectId, 'project-1')
  assert.equal(result.generationId, 'generation-1')
})

test('initial generated-files hash mismatch is inconclusive and cleans up resources', async () => {
  const files = [{ path: 'src/main.jsx', language: 'javascript', content: 'initial' }]
  const { browser, state } = createFakePreviewBrowser({ initialFiles: files })
  const result = await verifyGeneratedPreview({
    projectId: 'project-1',
    generationId: 'generation-1',
    generatedFilesHash: hashGeneratedFiles([{ ...files[0], content: 'expected' }]),
    storageState: { cookies: [], origins: [] },
    browserFactory: async () => browser,
    viewports: [DESKTOP],
  })

  assert.equal(result.outcome, 'inconclusive')
  assert.match(result.viewports[0].error, /changed before browser verification/)
  assert.equal(result.actualGeneratedFilesSha256, hashGeneratedFiles(files))
  assert.equal(state.pageClosed, true)
  assert.equal(state.contextClosed, true)
  assert.equal(state.browserClosed, true)
})

test('authenticated initial and post-evidence hash retrieval use the existing token mechanism', async () => {
  const files = [{ path: 'src/main.jsx', language: 'javascript', content: 'initial' }]
  const { browser, state } = createFakePreviewBrowser({ initialFiles: files })
  const result = await verifyGeneratedPreview({
    projectId: 'project-1',
    generationId: 'generation-1',
    generatedFilesHash: hashGeneratedFiles(files),
    storageState: { cookies: [], origins: [] },
    browserFactory: async () => browser,
    viewports: [DESKTOP],
  })

  assert.equal(result.outcome, 'passed')
  assert.equal(state.hashRevalidationCalls, 1)
  assert.equal(state.hashRevalidationProjectId, 'project-1')
  assert.match(state.hashRevalidationSource, /localStorage\.getItem\('token'\)/)
  assert.match(state.hashRevalidationSource, /Authorization/)
  assert.match(state.hashRevalidationSource, /cache: 'no-store'/)
})

test('authenticated hash revalidation HTTP 401 is inconclusive', async () => {
  const files = [{ path: 'src/main.jsx', language: 'javascript', content: 'initial' }]
  const { browser, state } = createFakePreviewBrowser({
    initialFiles: files,
    revalidationResult: { ok: false, status: 401, payload: null },
  })
  const result = await verifyGeneratedPreview({
    projectId: 'project-1',
    generationId: 'generation-1',
    generatedFilesHash: hashGeneratedFiles(files),
    storageState: { cookies: [], origins: [] },
    browserFactory: async () => browser,
    viewports: [DESKTOP],
  })

  assert.equal(result.outcome, 'inconclusive')
  assert.match(result.viewports[0].error, /revalidation failed with HTTP 401/)
  assert.equal(state.pageClosed, true)
  assert.equal(state.contextClosed, true)
  assert.equal(state.browserClosed, true)
})

test('generated output changing after evidence collection is inconclusive', async () => {
  const initialFiles = [{ path: 'src/main.jsx', language: 'javascript', content: 'initial' }]
  const changedFiles = [{ ...initialFiles[0], content: 'changed' }]
  const { browser, state } = createFakePreviewBrowser({ initialFiles, revalidatedFiles: changedFiles })
  const result = await verifyGeneratedPreview({
    projectId: 'project-1',
    generationId: 'generation-1',
    generatedFilesHash: hashGeneratedFiles(initialFiles),
    storageState: { cookies: [], origins: [] },
    browserFactory: async () => browser,
    viewports: [DESKTOP],
  })

  assert.equal(result.outcome, 'inconclusive')
  assert.match(result.viewports[0].error, /changed during browser verification/)
  assert.equal(result.actualGeneratedFilesSha256, hashGeneratedFiles(changedFiles))
  assert.equal(state.pageClosed, true)
  assert.equal(state.contextClosed, true)
  assert.equal(state.browserClosed, true)
})

test('frame evidence collection is bounded when frame evaluation hangs', async () => {
  await assert.rejects(
    () => collectFrameEvidence({ evaluate: () => new Promise(() => {}) }, 10),
    /Frame evidence collection timed out after 10 ms/,
  )
})

test('evidence timeout is isolated and still cleans up browser resources', async () => {
  const files = [{ path: 'src/main.jsx', language: 'javascript', content: 'initial' }]
  const { browser, state } = createFakePreviewBrowser({
    initialFiles: files,
    frameEvaluate: () => new Promise(() => {}),
  })
  const result = await verifyGeneratedPreview({
    projectId: 'project-1',
    generationId: 'generation-1',
    generatedFilesHash: hashGeneratedFiles(files),
    storageState: { cookies: [], origins: [] },
    browserFactory: async () => browser,
    viewports: [DESKTOP],
    timeouts: { frameEvidence: 10, cleanup: 50 },
  })

  assert.equal(result.outcome, 'inconclusive')
  assert.match(result.viewports[0].error, /Frame evidence collection timed out/)
  assert.equal(state.pageClosed, true)
  assert.equal(state.contextClosed, true)
  assert.equal(state.browserClosed, true)
})
