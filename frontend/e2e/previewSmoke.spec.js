import { test, expect } from '@playwright/test'
import { buildSmokeProject, classifyPreviewRequest, SMOKE_VIEWPORTS, sanitizeSmokeResult } from './previewSmokeSupport.js'

const smokeUser = { id: 'preview-smoke-user', email: 'preview-smoke@example.test', userType: 'technical', subscription: { plan: 'free' } }
const MAX_CAPTURED_DIAGNOSTICS = 8

// esbuild-wasm initialization is intentionally serialized for this smoke suite.
// Running seven independent Preview bundles concurrently makes the bounded
// browser smoke result depend on host CPU contention rather than Preview output.
test.describe.configure({ mode: 'serial' })

function appendBounded(list, value) {
  if (list.length < MAX_CAPTURED_DIAGNOSTICS) list.push(value)
}

async function installPreviewStubs(page, scenario) {
  const project = buildSmokeProject(scenario)
  let dependencyRequestCount = 0
  await page.addInitScript(({ user }) => {
    try {
      if (window.top !== window) return
      localStorage.setItem('token', 'preview-smoke-token')
      localStorage.setItem('user', JSON.stringify(user))
    } catch {
      // Sandboxed Preview frames have an opaque origin and must not access storage.
    }
  }, { user: smokeUser })

  await page.route('**/api/auth/me', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ user: smokeUser }),
  }))
  await page.route('**/api/subscriptions/demo-checkout', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true, accountEmail: smokeUser.email, subscription: smokeUser.subscription }),
  }))
  await page.route('**/api/projects/preview-smoke-project*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ project }),
  }))
  await page.route('**/api/projects/preview-smoke-project/generation-runs*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ runs: [] }),
  }))

  // Keep the supported React dependency entirely local to the test; no esm.sh
  // availability or external package content is required.
  await page.route('https://esm.sh/**', (route) => {
    dependencyRequestCount += 1
    return route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: 'export default {}; export const jsx = undefined; export const jsxs = undefined; export const Fragment = Symbol.for("react.fragment");',
    })
  })
  return () => dependencyRequestCount
}

async function openSmokePreview(page, scenario, viewport, testInfo, { allowRuntimeError = false } = {}) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height })
  const errors = []
  const failedRequests = []
  const cspMessages = []
  page.on('pageerror', (error) => appendBounded(errors, String(error?.message || error).slice(0, 240)))
  page.on('console', (message) => {
    const text = message.text()
    if (message.type() === 'error') appendBounded(errors, text.slice(0, 240))
    if (/content security policy|connect-src/i.test(text)) appendBounded(cspMessages, text.slice(0, 240))
  })
  page.on('requestfailed', (request) => {
    if (classifyPreviewRequest(request.url()) === 'blocked-api') appendBounded(failedRequests, request.url())
  })

  const getDependencyRequestCount = await installPreviewStubs(page, scenario)
  await page.goto('/preview?project=preview-smoke-project', { waitUntil: 'domcontentloaded' })
  const iframe = page.locator('iframe[title="Isolated generated application preview"]')
  await expect(iframe).toBeVisible()
  const frameLocator = iframe.contentFrame()
  const runtimeOverlay = page.locator('[role="status"][aria-live="polite"]')
  await expect(runtimeOverlay).toBeHidden({ timeout: 30_000 })
  const runtimeError = page.locator('[role="alert"]')
  if (await runtimeError.isVisible() && !allowRuntimeError) {
    throw new Error(`Preview failed before the generated root mounted: ${await runtimeError.innerText()}`)
  }
  await expect(frameLocator.locator('#root > *')).toBeAttached({ timeout: 2_000 })
  const frameHandle = await iframe.elementHandle()
  const frame = await frameHandle?.contentFrame()
  if (!frame) throw new Error('The Preview iframe content frame was not available.')
  await page.waitForTimeout(350)

  const result = await frame.evaluate(() => {
    const root = document.getElementById('root')
    const documentWidth = Math.max(document.documentElement?.scrollWidth || 0, document.body?.scrollWidth || 0)
    const viewportWidth = document.documentElement?.clientWidth || window.innerWidth
    const measurements = [...document.querySelectorAll('[data-smoke-measure]')].slice(0, 8).map((node) => {
      const rect = node.getBoundingClientRect()
      return { label: node.getAttribute('data-smoke-measure') || node.tagName.toLowerCase(), width: rect.width, height: rect.height }
    })
    const api = window.__DEVPILOT_SMOKE_API__ || {}
    const csp = Array.isArray(window.__DEVPILOT_SMOKE_CSP__) ? window.__DEVPILOT_SMOKE_CSP__ : []
    return {
      mounted: Boolean(root?.childNodes.length),
      horizontalOverflow: documentWidth > viewportWidth + 1,
      failedImageCount: [...document.images].filter((image) => image.complete && image.naturalWidth === 0).length,
      layoutMeasurements: measurements,
      api: { attempted: api.attempted === true, blocked: api.blocked === true, cspBlocked: csp.includes('connect-src') },
    }
  })
  const smokeResult = sanitizeSmokeResult({
    viewport: viewport.name,
    dependencyRequestCount: getDependencyRequestCount(),
    ...result,
    errors,
    api: {
      ...result.api,
      blocked: result.api.blocked || failedRequests.length > 0,
      cspBlocked: result.api.cspBlocked || cspMessages.length > 0,
    },
  })
  await testInfo?.attach('preview-smoke-result', {
    body: JSON.stringify({ scenario, ...smokeResult }),
    contentType: 'application/json',
  })
  return smokeResult
}

for (const viewport of SMOKE_VIEWPORTS) {
  test(`valid generated fixture mounts without visual smoke failures at ${viewport.name}`, async ({ page }, testInfo) => {
    const result = await openSmokePreview(page, 'valid', viewport, testInfo)
    expect(result).toMatchObject({ viewport: viewport.name, mounted: true, horizontalOverflow: false, failedImageCount: 0, errors: [] })
    expect(result.dependencyRequestCount).toBeGreaterThan(0)
    expect(result.layoutMeasurements.length).toBeGreaterThan(0)
  })
}

for (const viewport of [SMOKE_VIEWPORTS[0], SMOKE_VIEWPORTS[2]]) {
  test(`generated fixture navigation, controls, and form work at ${viewport.name}`, async ({ page }, testInfo) => {
    await openSmokePreview(page, 'valid', viewport, testInfo)
    const frame = page.locator('iframe[title="Isolated generated application preview"]').contentFrame()

    await frame.getByRole('link', { name: 'Events' }).click()
    await expect(frame.getByRole('heading', { name: 'Events' })).toBeVisible()

    await frame.getByRole('button', { name: 'Complete action' }).click()
    await expect(frame.getByText('Action complete', { exact: true })).toBeVisible()
    await frame.getByRole('textbox', { name: 'Resource search' }).fill('library')
    await frame.getByRole('button', { name: 'Search resources' }).click()
    await expect(frame.getByText('Results for library', { exact: true })).toBeVisible()

    if (viewport.name === 'Mobile') {
      const menu = frame.getByRole('button', { name: 'Menu' })
      await menu.click()
      await expect(frame.getByRole('navigation', { name: 'Fixture navigation' })).toHaveAttribute('hidden', '')
      await menu.click()
      await expect(frame.getByRole('navigation', { name: 'Fixture navigation' })).not.toHaveAttribute('hidden')
    }
  })
}

test('rendered visual smoke harness detects an uncaught runtime exception', async ({ page }, testInfo) => {
  const result = await openSmokePreview(page, 'runtime-error', SMOKE_VIEWPORTS[0], testInfo, { allowRuntimeError: true })
  expect(result.errors.some((error) => /deliberate preview smoke runtime exception/i.test(error))).toBe(true)
})

test('rendered visual smoke harness detects fixed-width horizontal overflow', async ({ page }, testInfo) => {
  const result = await openSmokePreview(page, 'overflow', SMOKE_VIEWPORTS[2], testInfo)
  expect(result.horizontalOverflow).toBe(true)
})

test('rendered visual smoke harness detects failed images', async ({ page }, testInfo) => {
  const result = await openSmokePreview(page, 'broken-image', SMOKE_VIEWPORTS[0], testInfo, { allowRuntimeError: true })
  expect(result.failedImageCount).toBeGreaterThan(0)
})

test('blocked generated API requests are classified separately from visual failures', async ({ page }, testInfo) => {
  const result = await openSmokePreview(page, 'blocked-api', SMOKE_VIEWPORTS[0], testInfo)
  expect(result.api).toMatchObject({ attempted: true })
  expect(result.api.blocked || result.api.cspBlocked).toBe(true)
  expect(result.horizontalOverflow).toBe(false)
  expect(result.failedImageCount).toBe(0)
})
