import fs from 'node:fs'
import { chromium } from '@playwright/test'
import { boundedError, createPreviewDiagnostics, EVIDENCE_VIEWPORTS, getEvidenceBrowserViewport, hashGeneratedFiles, sanitizeDiagnosticText, sanitizeDiagnosticUrl } from './previewEvidenceSupport.js'
import { collectFrameEvidence, FRAME_EVIDENCE_TIMEOUT_MS } from './previewFrameEvidence.js'

export const PREVIEW_VERIFIER_VIEWPORTS = Object.freeze(
  EVIDENCE_VIEWPORTS.filter((viewport) => viewport.name === 'Desktop' || viewport.name === 'Mobile'),
)

export const PREVIEW_VERIFIER_LIMITS = Object.freeze({
  viewportCount: 2,
  diagnosticItems: 8,
  layoutViolations: 8,
  errorLength: 240,
})

export const PREVIEW_VERIFIER_TIMEOUTS = Object.freeze({
  browserStartup: 10_000,
  contextCreation: 10_000,
  pageCreation: 5_000,
  navigation: 20_000,
  runtime: 20_000,
  root: 5_000,
  frameEvidence: FRAME_EVIDENCE_TIMEOUT_MS,
  hashRevalidation: 5_000,
  cleanup: 2_000,
})

function withTimeout(operation, timeout, message, onLateValue = null) {
  const boundedTimeout = Math.max(1, Number.isFinite(timeout) ? timeout : 1)
  let timer = null
  let settled = false
  const source = Promise.resolve().then(operation)

  return new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      if (settled) return
      settled = true
      source.then((value) => onLateValue?.(value)).catch(() => {})
      reject(new Error(message))
    }, boundedTimeout)
    source.then((value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }, (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
  })
}

async function closeResource(resource, timeout, message) {
  if (!resource || typeof resource.close !== 'function') return
  await withTimeout(() => resource.close(), timeout, message).catch(() => {})
}

function safeCorrelation(value, limit = 120) {
  if (value === null || value === undefined || value === '') return ''
  return sanitizeDiagnosticText(value, limit)
}

function boundedInteger(value, maximum = 10000) {
  if (!Number.isFinite(value)) return null
  return Math.max(0, Math.min(maximum, Math.round(value)))
}

function boundedViewport(value) {
  if (!value || typeof value !== 'object') return null
  const width = boundedInteger(value.width)
  const height = boundedInteger(value.height)
  return width === null || height === null ? null : { width, height }
}

function boundedRect(value) {
  if (!value || typeof value !== 'object') return null
  const fields = ['x', 'y', 'width', 'height', 'right', 'bottom']
  const rect = Object.fromEntries(fields.map((field) => [field, Number.isFinite(value[field]) ? Math.round(value[field] * 100) / 100 : 0]))
  return rect
}

function sanitizeRoleEvidence(value) {
  const role = value?.role || 'unknown'
  const status = ['visible', 'not-visible', 'not-found'].includes(value?.status) ? value.status : 'not-found'
  return {
    role: safeCorrelation(role, 32),
    status,
    matchCount: boundedInteger(value?.matchCount, 8) || 0,
    visibleMatchCount: boundedInteger(value?.visibleMatchCount, 8) || 0,
    intersectsViewport: value?.intersectsViewport === true,
    clippedByAncestor: value?.clippedByAncestor === true,
    rect: boundedRect(value?.rect),
  }
}

function layoutBoundViolations(evidence) {
  const candidates = [evidence?.navigation, ...(Array.isArray(evidence?.roles) ? evidence.roles : [])]
  return candidates
    .filter((role) => role?.status === 'visible' && (role.intersectsViewport === false || role.clippedByAncestor === true))
    .slice(0, PREVIEW_VERIFIER_LIMITS.layoutViolations)
    .map((role) => ({
      role: safeCorrelation(role.role, 32),
      intersectsViewport: role.intersectsViewport === true,
      clippedByAncestor: role.clippedByAncestor === true,
      rect: boundedRect(role.rect),
    }))
}

function hasViewportAdvisories(summary) {
  return Boolean(
    summary.error
      || summary.horizontalOverflow
      || summary.failedImageCount > 0
      || summary.layoutBoundViolations.length
      || summary.navigation.status !== 'visible'
      || summary.primaryCta.status !== 'visible'
      || summary.runtimeErrors.length
      || summary.consoleErrors.length
      || summary.failedRequests.length
      || summary.responseFailures.length,
  )
}

function sanitizeDiagnosticList(values, mapper = (value) => sanitizeDiagnosticText(value, PREVIEW_VERIFIER_LIMITS.errorLength)) {
  return (Array.isArray(values) ? values : []).slice(0, PREVIEW_VERIFIER_LIMITS.diagnosticItems).map((value) => mapper(
    value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'message') ? value.message : value,
  ))
}

export function sanitizePreviewVerificationSummary(value = {}) {
  const viewports = (Array.isArray(value.viewports) ? value.viewports : [])
    .slice(0, PREVIEW_VERIFIER_LIMITS.viewportCount)
    .map((viewport) => {
      const summary = {
        name: safeCorrelation(viewport?.name, 24),
        outcome: ['passed', 'advisory', 'inconclusive'].includes(viewport?.outcome) ? viewport.outcome : 'inconclusive',
        browserViewport: boundedViewport(viewport?.browserViewport),
        frameViewport: boundedViewport(viewport?.frameViewport),
        mounted: viewport?.mounted === true,
        readinessInference: {
          method: 'runtime-overlay-hidden-and-root-mounted',
          overlayHidden: viewport?.readinessInference?.overlayHidden === true,
          exactReadyEventObserved: false,
          inferredReady: viewport?.readinessInference?.inferredReady === true,
        },
        horizontalOverflow: viewport?.horizontalOverflow === true,
        navigation: sanitizeRoleEvidence(viewport?.navigation),
        primaryCta: sanitizeRoleEvidence(viewport?.primaryCta),
        imageCount: boundedInteger(viewport?.imageCount, 1000) || 0,
        failedImageCount: boundedInteger(viewport?.failedImageCount, 1000) || 0,
        layoutBoundViolations: sanitizeDiagnosticList(viewport?.layoutBoundViolations, (item) => ({
          role: safeCorrelation(item?.role, 32),
          intersectsViewport: item?.intersectsViewport === true,
          clippedByAncestor: item?.clippedByAncestor === true,
          rect: boundedRect(item?.rect),
        })),
        runtimeErrors: sanitizeDiagnosticList(viewport?.runtimeErrors),
        consoleErrors: sanitizeDiagnosticList(viewport?.consoleErrors),
        pageErrors: sanitizeDiagnosticList(viewport?.pageErrors),
        failedRequests: sanitizeDiagnosticList(viewport?.failedRequests, (item) => ({
          method: safeCorrelation(item?.method, 12),
          resourceType: safeCorrelation(item?.resourceType, 24),
          url: sanitizeDiagnosticUrl(item?.url, 320),
          error: sanitizeDiagnosticText(item?.error, PREVIEW_VERIFIER_LIMITS.errorLength),
        })),
        responseFailures: sanitizeDiagnosticList(viewport?.responseFailures, (item) => ({
          status: boundedInteger(item?.status, 999) || 0,
          method: safeCorrelation(item?.method, 12),
          resourceType: safeCorrelation(item?.resourceType, 24),
          url: sanitizeDiagnosticUrl(item?.url, 320),
        })),
        durationMs: boundedInteger(viewport?.durationMs, 120_000) || 0,
      }
      if (viewport?.error) summary.error = sanitizeDiagnosticText(viewport.error, PREVIEW_VERIFIER_LIMITS.errorLength)
      return summary
    })

  const outcome = ['passed', 'advisory', 'inconclusive'].includes(value.outcome) ? value.outcome : 'inconclusive'
  const result = {
    verificationVersion: 1,
    projectId: safeCorrelation(value.projectId),
    generationId: safeCorrelation(value.generationId),
    expectedGeneratedFilesSha256: safeCorrelation(value.expectedGeneratedFilesSha256, 64),
    actualGeneratedFilesSha256: safeCorrelation(value.actualGeneratedFilesSha256, 64) || null,
    outcome,
    advisory: outcome !== 'passed',
    durationMs: boundedInteger(value.durationMs, 300_000) || 0,
    viewports,
  }
  if (value.error) result.error = sanitizeDiagnosticText(value.error, PREVIEW_VERIFIER_LIMITS.errorLength)
  return result
}

function previewApiResponse(response, projectId) {
  try {
    const url = new URL(response.url())
    return response.request().method() === 'GET'
      && url.pathname.replace(/\/$/, '').endsWith(`/api/projects/${encodeURIComponent(projectId)}`)
  } catch {
    return false
  }
}

function attachDiagnostics(page, recorder) {
  page.on('console', (message) => {
    if (message.type() === 'error') recorder.recordConsoleError(message.text())
  })
  page.on('pageerror', (error) => recorder.recordPageError(error))
  page.on('requestfailed', (request) => recorder.recordFailedRequest(request))
  page.on('response', (response) => {
    if (response.status() >= 400) recorder.recordResponseFailure(response)
  })
}

function diagnosticsFromRecorder(diagnostics) {
  return {
    consoleErrors: diagnostics.consoleErrors,
    pageErrors: diagnostics.pageErrors,
    failedRequests: diagnostics.failedRequests,
    responseFailures: diagnostics.responseFailures,
  }
}

async function readGeneratedFilesHash(page, projectId, timeout) {
  const result = await withTimeout(
    () => page.evaluate(async (id) => {
      const token = window.localStorage.getItem('token')
      const response = await fetch(`/api/projects/${encodeURIComponent(id)}?previewVerifierHash=${Date.now()}`, {
        method: 'GET',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        cache: 'no-store',
      })
      const payload = await response.json().catch(() => null)
      return { ok: response.ok, status: response.status, payload }
    }, projectId),
    timeout,
    'Generated-files hash revalidation timed out.',
  )
  if (!result?.ok) throw new Error(`Generated-files hash revalidation failed with HTTP ${result?.status || 'unknown'}.`)
  const project = result.payload?.project || result.payload?.data?.project || result.payload?.data
  if (!project || !Array.isArray(project.generatedFiles)) throw new Error('Hash revalidation response did not contain generated files.')
  return hashGeneratedFiles(project.generatedFiles)
}

async function verifyViewport(context, projectId, expectedHash, viewport, timeouts) {
  const startedAt = Date.now()
  const recorder = createPreviewDiagnostics()
  const { diagnostics } = recorder
  const browserViewport = getEvidenceBrowserViewport(viewport)
  let page = null
  let actualHash = null
  let runtimeErrors = []

  try {
    page = await withTimeout(
      () => context.newPage(),
      timeouts.pageCreation,
      'Preview verifier page creation timed out.',
      (latePage) => closeResource(latePage, timeouts.cleanup, 'Late page cleanup timed out.'),
    )
    attachDiagnostics(page, recorder)
    await withTimeout(() => page.setViewportSize(browserViewport), timeouts.pageCreation, 'Preview verifier viewport setup timed out.')
    const projectResponsePromise = page.waitForResponse((response) => previewApiResponse(response, projectId), { timeout: timeouts.navigation })
      .catch((error) => ({ captureError: boundedError(error) }))
    await page.goto(`/preview?project=${encodeURIComponent(projectId)}`, { waitUntil: 'domcontentloaded', timeout: timeouts.navigation })

    const projectResponse = await projectResponsePromise
    if (projectResponse.captureError) throw new Error(`Existing project preview response was unavailable: ${projectResponse.captureError}`)
    if (!projectResponse.ok()) throw new Error(`Existing project preview request failed with HTTP ${projectResponse.status()}.`)
    const payload = await projectResponse.json()
    const project = payload?.project || payload?.data?.project || payload?.data
    if (!project || !Array.isArray(project.generatedFiles)) throw new Error('Preview response did not contain generated files for the existing project.')
    actualHash = hashGeneratedFiles(project.generatedFiles)
    if (expectedHash && actualHash !== expectedHash) throw new Error('Generated files changed before browser verification completed.')

    const iframe = page.locator('iframe[title="Isolated generated application preview"]')
    await iframe.waitFor({ state: 'visible', timeout: timeouts.navigation })
    const runtimeOverlay = page.locator('[role="status"][aria-live="polite"]')
    await runtimeOverlay.waitFor({ state: 'hidden', timeout: timeouts.runtime })
    const runtimeError = page.locator('[role="alert"]')
    if (await runtimeError.isVisible().catch(() => false)) {
      runtimeErrors = [await runtimeError.innerText().catch(() => 'Preview runtime reported an error.')]
    }

    const frameHandle = await iframe.elementHandle()
    const frame = await frameHandle?.contentFrame()
    if (!frame) throw new Error('The Preview iframe content frame was not available.')
    await frame.locator('#root > *').first().waitFor({ state: 'attached', timeout: timeouts.root })
    const evidence = await collectFrameEvidence(frame, timeouts.frameEvidence)
    const revalidatedHash = await readGeneratedFilesHash(page, projectId, timeouts.hashRevalidation)
    actualHash = revalidatedHash
    if (revalidatedHash !== expectedHash) throw new Error('Generated files changed during browser verification.')
    const mounted = evidence?.mount?.rootExists === true && evidence.mount.rootChildCount > 0
    const layoutViolations = layoutBoundViolations(evidence)
    const summary = {
      name: viewport.name,
      outcome: 'passed',
      browserViewport: page.viewportSize() || browserViewport,
      frameViewport: evidence?.frameViewport || null,
      mounted,
      readinessInference: {
        overlayHidden: true,
        inferredReady: mounted && runtimeErrors.length === 0,
      },
      horizontalOverflow: evidence?.documentOverflow?.horizontal === true,
      navigation: evidence?.navigation,
      primaryCta: evidence?.roles?.find((role) => role?.role === 'cta') || null,
      imageCount: evidence?.imageCount,
      failedImageCount: evidence?.failedImageCount,
      layoutBoundViolations: layoutViolations,
      runtimeErrors,
      ...diagnosticsFromRecorder(diagnostics),
      durationMs: Date.now() - startedAt,
    }
    if (!mounted) summary.outcome = 'inconclusive'
    else if (hasViewportAdvisories(summary)) summary.outcome = 'advisory'
    return { summary, actualHash }
  } catch (error) {
    return {
      actualHash,
      summary: {
        name: viewport.name,
        outcome: 'inconclusive',
        browserViewport: page?.viewportSize?.() || browserViewport,
        frameViewport: null,
        mounted: false,
        readinessInference: { overlayHidden: false, inferredReady: false },
        horizontalOverflow: false,
        navigation: null,
        primaryCta: null,
        imageCount: 0,
        failedImageCount: 0,
        layoutBoundViolations: [],
        runtimeErrors,
        ...diagnosticsFromRecorder(diagnostics),
        durationMs: Date.now() - startedAt,
        error: boundedError(error),
      },
    }
  } finally {
    await closeResource(page, timeouts.cleanup, 'Preview verifier page cleanup timed out.')
  }
}

function overallOutcome(viewports, error = null) {
  if (error || !viewports.length || viewports.some((viewport) => viewport.outcome === 'inconclusive')) return 'inconclusive'
  return viewports.some((viewport) => viewport.outcome === 'advisory') ? 'advisory' : 'passed'
}

export async function verifyGeneratedPreview({
  projectId,
  generationId,
  generatedFilesHash,
  baseURL = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173',
  storageStatePath = process.env.DEVPILOT_E2E_STORAGE_STATE,
  storageState,
  browserFactory = () => chromium.launch({ headless: true }),
  contextOptions = {},
  viewports = PREVIEW_VERIFIER_VIEWPORTS,
  timeouts = PREVIEW_VERIFIER_TIMEOUTS,
} = {}) {
  const startedAt = Date.now()
  const effectiveTimeouts = { ...PREVIEW_VERIFIER_TIMEOUTS, ...(timeouts || {}) }
  const expectedViewports = (Array.isArray(viewports) ? viewports : PREVIEW_VERIFIER_VIEWPORTS)
    .filter((viewport) => PREVIEW_VERIFIER_VIEWPORTS.some((supported) => supported.name === viewport?.name))
    .slice(0, PREVIEW_VERIFIER_LIMITS.viewportCount)
  const baseResult = {
    projectId,
    generationId,
    expectedGeneratedFilesSha256: generatedFilesHash,
    actualGeneratedFilesSha256: null,
    viewports: [],
  }

  if (!String(projectId || '').trim() || !String(generationId || '').trim() || !String(generatedFilesHash || '').trim()) {
    return sanitizePreviewVerificationSummary({ ...baseResult, outcome: 'inconclusive', error: 'Project ID, generation ID, and generated-files hash are required.', durationMs: Date.now() - startedAt })
  }
  if (!expectedViewports.length) {
    return sanitizePreviewVerificationSummary({ ...baseResult, outcome: 'inconclusive', error: 'No supported verification viewports were selected.', durationMs: Date.now() - startedAt })
  }
  if (storageState === undefined && (!storageStatePath || !fs.existsSync(storageStatePath))) {
    return sanitizePreviewVerificationSummary({ ...baseResult, outcome: 'inconclusive', error: 'Authenticated Playwright storage state is unavailable.', durationMs: Date.now() - startedAt })
  }

  let browser = null
  let context = null
  try {
    browser = await withTimeout(
      () => browserFactory(),
      effectiveTimeouts.browserStartup,
      'Preview verifier browser startup timed out.',
      (lateBrowser) => closeResource(lateBrowser, effectiveTimeouts.cleanup, 'Late browser cleanup timed out.'),
    )
    context = await withTimeout(
      () => browser.newContext({
      baseURL,
      ...(storageState !== undefined ? { storageState } : { storageState: storageStatePath }),
      ...contextOptions,
      }),
      effectiveTimeouts.contextCreation,
      'Preview verifier context creation timed out.',
      (lateContext) => closeResource(lateContext, effectiveTimeouts.cleanup, 'Late context cleanup timed out.'),
    )
    const results = []
    for (const viewport of expectedViewports) {
      const result = await verifyViewport(context, projectId, generatedFilesHash, viewport, effectiveTimeouts)
      results.push(result.summary)
      if (result.actualHash) baseResult.actualGeneratedFilesSha256 = result.actualHash
    }
    baseResult.viewports = results
    baseResult.outcome = overallOutcome(results)
  } catch (error) {
    baseResult.outcome = 'inconclusive'
    baseResult.error = boundedError(error)
  } finally {
    await closeResource(context, effectiveTimeouts.cleanup, 'Preview verifier context cleanup timed out.')
    await closeResource(browser, effectiveTimeouts.cleanup, 'Preview verifier browser cleanup timed out.')
  }

  baseResult.durationMs = Date.now() - startedAt
  return sanitizePreviewVerificationSummary(baseResult)
}
