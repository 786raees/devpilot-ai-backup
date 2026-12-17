import fs from 'node:fs'
import { test, expect } from '@playwright/test'
import { boundedError, createPreviewDiagnostics, EVIDENCE_VIEWPORTS, getEvidenceBrowserViewport, hashGeneratedFiles } from './previewEvidenceSupport.js'
import { collectFrameEvidence } from './previewFrameEvidence.js'

const projectId = process.env.DEVPILOT_E2E_PROJECT_ID?.trim()
const storageStatePath = process.env.DEVPILOT_E2E_STORAGE_STATE?.trim()
const EVIDENCE_TEST_TIMEOUT = 45_000
const FINALIZATION_READ_TIMEOUT = 2_000
const FINALIZATION_SCREENSHOT_TIMEOUT = 6_000

function preconditionFailure() {
  if (!projectId) return 'Set DEVPILOT_E2E_PROJECT_ID to an existing saved project.'
  if (!storageStatePath || !fs.existsSync(storageStatePath)) return 'Set DEVPILOT_E2E_STORAGE_STATE to an existing authenticated Playwright state file.'
  return null
}

function previewApiResponse(response, id) {
  try {
    const url = new URL(response.url())
    return response.request().method() === 'GET'
      && url.pathname.replace(/\/$/, '').endsWith(`/api/projects/${encodeURIComponent(id)}`)
  } catch {
    return false
  }
}

async function installIframeLifecycleObserver(page) {
  await page.addInitScript(() => {
    const key = '__DEVPILOT_PREVIEW_EVIDENCE__'
    const state = window[key] || { iframeEvents: [] }
    window[key] = state
    const observed = new WeakSet()

    function observe() {
      document.querySelectorAll('iframe[title="Isolated generated application preview"]').forEach((iframe) => {
        if (observed.has(iframe)) return
        observed.add(iframe)
        const record = (event) => {
          if (state.iframeEvents.length >= 16) return
          state.iframeEvents.push({
            event,
            timestamp: new Date().toISOString(),
            contentWindowAvailable: Boolean(iframe.contentWindow),
          })
        }
        record('attached')
        iframe.addEventListener('load', () => record('load'))
        if (iframe.contentWindow) record('content-window-available')
      })
    }

    const observer = new MutationObserver(observe)
    observer.observe(document.documentElement, { childList: true, subtree: true })
    observe()
  })
}

async function readPreviewState(page, iframe) {
  const state = { overlayVisible: false, runtimeErrorVisible: false, rootCount: 0, rootChildCount: 0, iframeContentWindowAvailable: false }
  try { state.overlayVisible = await page.locator('[role="status"][aria-live="polite"]').isVisible() } catch { /* page may be closing */ }
  try { state.runtimeErrorVisible = await page.locator('[role="alert"]').isVisible() } catch { /* page may be closing */ }
  try { state.iframeContentWindowAvailable = await iframe.evaluate((node) => Boolean(node.contentWindow)) } catch { /* iframe may not exist */ }
  try {
    const frame = await (await iframe.elementHandle())?.contentFrame()
    if (frame) {
      state.rootCount = await frame.locator('#root').count()
      state.rootChildCount = await frame.locator('#root > *').count()
    }
  } catch { /* frame may not be initialized */ }
  return state
}

async function readInjectedIframeEvents(page) {
  try {
    return await page.evaluate(() => window.__DEVPILOT_PREVIEW_EVIDENCE__?.iframeEvents || [])
  } catch {
    return []
  }
}

async function readTabletFrameMeasurements(iframe, previousMeasurements) {
  const measurements = {
    iframeBoundingBox: previousMeasurements.iframeBoundingBox,
    innerViewport: previousMeasurements.innerViewport,
  }
  const boundingBox = await iframe.boundingBox()
  if (boundingBox) measurements.iframeBoundingBox = boundingBox

  const iframeHandle = await iframe.elementHandle()
  if (!iframeHandle) return measurements
  const frame = await iframeHandle.contentFrame()
  if (!frame) return measurements

  measurements.innerViewport = await frame.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
  return measurements
}

async function selectTabletPreviewFrame(page, iframe, viewport) {
  const tabletButton = page.getByRole('button', { name: viewport.name, exact: true })
  let observedMeasurements = { iframeBoundingBox: null, innerViewport: null }
  let measurementError = null

  try {
    await expect(tabletButton).toBeVisible({ timeout: 10_000 })
    await tabletButton.click()
    await expect(tabletButton).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(async () => {
      try {
        observedMeasurements = await readTabletFrameMeasurements(iframe, observedMeasurements)
        measurementError = null
        return observedMeasurements.innerViewport || { width: null, height: null }
      } catch (error) {
        measurementError = error
        throw error
      }
    }, {
      timeout: 10_000,
      message: `The ${viewport.name} preview frame did not reach the requested ${viewport.width}px content width.`,
    }).toMatchObject({ width: viewport.width })
  } catch (error) {
    const innerViewport = observedMeasurements.innerViewport
    const iframeBoundingBox = observedMeasurements.iframeBoundingBox
    const measurementFailure = measurementError ? ` Measurement error: ${boundedError(measurementError)}.` : ''
    throw new Error(`Could not select the ${viewport.name} preview device frame at ${viewport.width}px. Observed generated-app viewport: ${innerViewport ? `${innerViewport.width}x${innerViewport.height}` : 'unavailable'}; outer iframe bounds: ${iframeBoundingBox ? `${iframeBoundingBox.width}x${iframeBoundingBox.height}` : 'unavailable'}.${measurementFailure} ${boundedError(error)}`)
  }

  return observedMeasurements
}

async function attemptFinalizationStep(stage, operation, fallback, failures, timeout = FINALIZATION_READ_TIMEOUT) {
  let timer
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${stage} timed out after ${timeout} ms`)), timeout)
      }),
    ])
  } catch (error) {
    if (failures.length < 16) failures.push({ stage, error: boundedError(error) })
    return fallback
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function registerEvidenceTests() {
  for (const viewport of EVIDENCE_VIEWPORTS) {
    test(`captures opt-in preview evidence at ${viewport.name}`, async ({ page }, testInfo) => {
      test.setTimeout(EVIDENCE_TEST_TIMEOUT)
      const diagnosticRecorder = createPreviewDiagnostics()
      const { diagnostics } = diagnosticRecorder
      const iframe = page.locator('iframe[title="Isolated generated application preview"]')
      const browserViewport = getEvidenceBrowserViewport(viewport)
      let project = null
      let evidence = null
      let evidenceError = null
      let captureError = null
      let navigationComplete = false
      let screenshot = { status: 'not-attempted', attachment: `preview-${viewport.name}-screenshot` }
      let iframeBoundingBox = null

      page.on('console', (message) => {
        if (message.type() === 'error') diagnosticRecorder.recordConsoleError(message.text())
      })
      page.on('pageerror', (error) => diagnosticRecorder.recordPageError(error))
      page.on('requestfailed', (request) => diagnosticRecorder.recordFailedRequest(request))
      page.on('response', (response) => {
        if (response.status() >= 400) diagnosticRecorder.recordResponseFailure(response)
      })

      await installIframeLifecycleObserver(page)
      await page.setViewportSize(browserViewport)
      diagnosticRecorder.recordLifecycle('viewport-set', { ...viewport, browserViewport })
      const projectResponsePromise = page.waitForResponse((response) => previewApiResponse(response, projectId), { timeout: 20_000 })
        .catch((error) => ({ captureError: boundedError(error) }))

      try {
        diagnosticRecorder.recordLifecycle('navigation-start')
        await page.goto(`/preview?project=${encodeURIComponent(projectId)}`, { waitUntil: 'domcontentloaded', timeout: 20_000 })
        navigationComplete = true
        diagnosticRecorder.recordLifecycle('navigation-complete')

        const projectResponse = await projectResponsePromise
        if (projectResponse.captureError) throw new Error(`Existing project preview response was unavailable: ${projectResponse.captureError}`)
        diagnosticRecorder.recordLifecycle('project-response-received', { status: projectResponse.status() })
        if (!projectResponse.ok()) throw new Error(`Existing project preview request failed with HTTP ${projectResponse.status()}.`)
        const payload = await projectResponse.json()
        project = payload?.project || payload?.data?.project || payload?.data
        if (!project || !Array.isArray(project.generatedFiles)) throw new Error('Preview response did not contain generated files for the existing project.')
        diagnosticRecorder.recordLifecycle('project-payload-validated', { generatedFileCount: project.generatedFiles.length })

        await expect(iframe).toBeVisible({ timeout: 20_000 })
        diagnosticRecorder.recordLifecycle('iframe-visible', { contentWindowAvailable: await iframe.evaluate((node) => Boolean(node.contentWindow)).catch(() => false) })
        if (viewport.name === 'Tablet') {
          const selectedMeasurements = await selectTabletPreviewFrame(page, iframe, viewport)
          iframeBoundingBox = selectedMeasurements.iframeBoundingBox
          diagnosticRecorder.recordLifecycle('preview-device-selected', { device: viewport.name, requestedFrameViewport: viewport, iframeBoundingBox, actualFrameViewport: selectedMeasurements.innerViewport })
        }
        const runtimeOverlay = page.locator('[role="status"][aria-live="polite"]')
        diagnosticRecorder.recordLifecycle('runtime-overlay-wait-start')
        await expect(runtimeOverlay).toBeHidden({ timeout: 20_000 })
        diagnosticRecorder.recordLifecycle('runtime-overlay-hidden')
        const runtimeError = page.locator('[role="alert"]')
        if (await runtimeError.isVisible()) throw new Error(`Preview runtime failed: ${(await runtimeError.innerText()).slice(0, 500)}`)
        await expect(iframe.contentFrame().locator('#root')).toBeVisible({ timeout: 5_000 })
        diagnosticRecorder.recordLifecycle('generated-root-visible')
      } catch (error) {
        captureError = boundedError(error)
        diagnosticRecorder.recordLifecycle('capture-failed', { error: captureError })
        if (!navigationComplete) {
          test.skip(true, `Preview server unavailable: ${captureError}`)
          return
        }
        throw error
      } finally {
        const finalizationFailures = []
        let metadata
        try {
          diagnosticRecorder.recordLifecycle('capture-finalizing')
          diagnostics.iframe.events = await attemptFinalizationStep('iframe-event-read', () => readInjectedIframeEvents(page), [], finalizationFailures)
          diagnostics.previewState = await attemptFinalizationStep('preview-state-read', () => readPreviewState(page, iframe), {
            overlayVisible: false,
            runtimeErrorVisible: false,
            rootCount: 0,
            rootChildCount: 0,
            iframeContentWindowAvailable: false,
          }, finalizationFailures)

          evidence = await attemptFinalizationStep('frame-evidence-read', async () => {
            const frameHandle = await iframe.elementHandle()
            const frame = await frameHandle?.contentFrame()
            return frame ? collectFrameEvidence(frame) : null
          }, null, finalizationFailures)

          const screenshotResult = await attemptFinalizationStep('screenshot-capture', async () => {
            const screenshotPath = testInfo.outputPath(`preview-evidence-${viewport.name.toLowerCase()}.png`)
            await iframe.screenshot({ path: screenshotPath, animations: 'disabled', timeout: 5_000 })
            await testInfo.attach(screenshot.attachment, { path: screenshotPath, contentType: 'image/png' })
            return { status: 'captured' }
          }, { status: 'failed', error: 'Screenshot finalization failed.' }, finalizationFailures, FINALIZATION_SCREENSHOT_TIMEOUT)
          screenshot = { ...screenshot, ...screenshotResult }
          diagnosticRecorder.recordLifecycle(screenshot.status === 'captured' ? 'screenshot-captured' : 'screenshot-failed', screenshot.status === 'captured' ? {} : { error: screenshot.error })

          metadata = {
            captureVersion: 2,
            projectId,
            projectUpdatedAt: project?.updatedAt || null,
            capturedAt: new Date().toISOString(),
            requestedViewport: viewport,
            browserViewport: page.viewportSize() || browserViewport,
            iframeBoundingBox,
            generatedFilesSha256: hashGeneratedFiles(project?.generatedFiles),
            screenshot,
            captureError,
            evidence,
            evidenceError,
            diagnostics: { ...diagnostics, finalizationFailures },
          }
        } catch (error) {
          if (finalizationFailures.length < 16) finalizationFailures.push({ stage: 'finalization', error: boundedError(error) })
          metadata = {
            captureVersion: 2,
            projectId,
            projectUpdatedAt: project?.updatedAt || null,
            capturedAt: new Date().toISOString(),
            requestedViewport: viewport,
            browserViewport: page.viewportSize() || browserViewport,
            iframeBoundingBox,
            generatedFilesSha256: hashGeneratedFiles(project?.generatedFiles),
            screenshot,
            captureError,
            evidence,
            evidenceError,
            diagnostics: { ...diagnostics, finalizationFailures },
          }
        } finally {
          await attemptFinalizationStep('metadata-attachment', () => testInfo.attach(`preview-${viewport.name}-evidence`, {
            body: JSON.stringify(metadata, null, 2),
            contentType: 'application/json',
          }), null, finalizationFailures)
        }
      }

      if (screenshot.status !== 'captured') throw new Error(`Preview screenshot capture failed: ${screenshot.error}`)
    })
  }
}

const missingPrecondition = preconditionFailure()
if (missingPrecondition) {
  test.describe.skip(`opt-in preview evidence (${missingPrecondition})`, registerEvidenceTests)
} else {
  test.describe('opt-in preview evidence', registerEvidenceTests)
}
