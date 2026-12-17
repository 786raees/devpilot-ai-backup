import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createHash } from 'node:crypto'
import { test, expect } from '@playwright/test'

const CAMPUS_GENERATION_ID = 'campus-events-hub-generation'
const CAMPUS_PROJECT_ID = 'campus-events-hub-preview'
const CAMPUS_FIXTURE_PATH = path.resolve(process.cwd(), '..', 'backend', 'test', 'generationPipelineE2E.test.js')

function readExactCampusSources() {
  const source = fs.readFileSync(CAMPUS_FIXTURE_PATH, 'utf8')
  const appSourceStart = source.indexOf('function exactCampusAppSource()')
  const sourcesStart = source.indexOf('const exactCampusSources =', appSourceStart)
  const sourcesEnd = source.indexOf('\n\nfunction exactCampusMernManifest', sourcesStart)
  if (appSourceStart < 0 || sourcesStart < 0 || sourcesEnd < 0) throw new Error('The exact Campus fixture could not be located.')
  const fixture = vm.runInNewContext(
    `${source.slice(appSourceStart, sourcesStart)}\n${source.slice(sourcesStart, sourcesEnd)}\n({ exactCampusSources })`,
    {},
  )
  return fixture.exactCampusSources
}

function campusProject() {
  if (process.env.DEVPILOT_E2E_CANDIDATE_PATH) {
    const captured = JSON.parse(fs.readFileSync(process.env.DEVPILOT_E2E_CANDIDATE_PATH, 'utf8'))
    if (captured.projectId !== '507f1f77bcf86cd799439011' || !Array.isArray(captured.project?.generatedFiles)) {
      throw new Error('The captured candidate has an unexpected project identity or file shape.')
    }
    const canonicalFiles = captured.project.generatedFiles.map(({ path, language, content }) => ({ path, language, content }))
    const actualHash = createHash('sha256').update(JSON.stringify(canonicalFiles), 'utf8').digest('hex')
    if (actualHash !== captured.generatedFilesHash) throw new Error('The captured candidate hash does not match its persisted files.')
    return { ...captured.project, _id: CAMPUS_PROJECT_ID, generationRunId: captured.generationId }
  }
  const exactSources = readExactCampusSources()
  return {
    _id: CAMPUS_PROJECT_ID,
    projectName: 'Campus Events Hub',
    generationStatus: 'completed',
    generationRunId: CAMPUS_GENERATION_ID,
    generatedFiles: Object.entries(exactSources).map(([filePath, content]) => ({
      path: filePath,
      language: filePath.endsWith('.jsx') ? 'jsx' : filePath.endsWith('.css') ? 'css' : filePath.endsWith('.json') ? 'json' : 'text',
      content,
    })),
  }
}

async function installCampusStubs(page, project) {
  const user = { id: 'campus-preview-user', email: 'campus-preview@example.test', userType: 'technical', subscription: { plan: 'free' } }
  await page.addInitScript(({ currentUser }) => {
    localStorage.setItem('token', 'campus-preview-token')
    localStorage.setItem('user', JSON.stringify(currentUser))
  }, { currentUser: user })
  await page.route('**/api/auth/me', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user }) }))
  await page.route('**/api/subscriptions/demo-checkout', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, accountEmail: user.email, subscription: user.subscription }) }))
  await page.route(`**/api/projects/${CAMPUS_PROJECT_ID}*`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ project }) }))
  await page.route(`**/api/projects/${CAMPUS_PROJECT_ID}/generation-runs*`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ runs: [] }) }))
}

function localPreviewDependencySource(fileName, { reactVersion = '19.0.0', reactDomVersion = '19.0.0' } = {}) {
  const filePath = path.resolve(process.cwd(), 'node_modules', '.vite', 'deps', fileName)
  const source = fs.readFileSync(filePath, 'utf8')
  const relativeDependencyUrls = {
    'react.js': `https://esm.sh/react@${reactVersion}?external=react,react-dom`,
    'react-dom.js': `https://esm.sh/react-dom@${reactDomVersion}?external=react,react-dom`,
    'react-dom_client.js': `https://esm.sh/react-dom@${reactDomVersion}/client?external=react,react-dom`,
    'react_jsx-runtime.js': `https://esm.sh/react@${reactVersion}/jsx-runtime?external=react,react-dom`,
  }
  const rewritten = source.replace(/(["'])\.\/([^"']+)\1/g, (_match, quote, dependency) => `${quote}${relativeDependencyUrls[dependency] || `https://esm.sh/${dependency}`}${quote}`)
  if (fileName === 'react.js') {
    return rewritten.replace(
      'export default require_react();',
      'const __reactModule = require_react(); export default __reactModule; export const { Children, Component, Fragment, createContext, createElement, forwardRef, memo, useCallback, useEffect, useId, useMemo, useReducer, useRef, useState, version } = __reactModule;',
    )
  }
  if (fileName === 'react-dom_client.js') {
    return rewritten.replace(
      'export default require_client();',
      'const __reactDomClientModule = require_client(); export default __reactDomClientModule; export const { createRoot, hydrateRoot } = __reactDomClientModule;',
    )
  }
  if (fileName === 'react_jsx-runtime.js') {
    return rewritten.replace(
      'export default require_jsx_runtime();',
      'const __reactJsxRuntimeModule = require_jsx_runtime(); export default __reactJsxRuntimeModule; export const { Fragment, jsx, jsxs, jsxDEV } = __reactJsxRuntimeModule;',
    )
  }
  return rewritten
}

async function installPreviewDependencyStubs(page) {
  const moduleFiles = new Map([
    ['react', 'react.js'],
    ['react-dom', 'react-dom.js'],
    ['react-dom/client', 'react-dom_client.js'],
    ['react/jsx-runtime', 'react_jsx-runtime.js'],
    ['react-router-dom', 'react-router-dom.js'],
    ['rolldown-runtime', 'rolldown-runtime-DC62tzP2.js'],
  ])
  const requestedModules = []
  await page.route('https://esm.sh/**', async (route) => {
    const requestUrl = new URL(route.request().url())
    const reactVersion = requestUrl.pathname.match(/^react@([^/]+)/)?.[1] || '19.0.0'
    const reactDomVersion = requestUrl.pathname.match(/^react-dom@([^/]+)/)?.[1] || '19.0.0'
    const packageModule = requestUrl.pathname
      .replace(/^\//, '')
      .replace(/^react-dom@[^/]+\/client(?:$|\/)/, 'react-dom/client')
      .replace(/^react-dom@[^/]+(?:$|\/)/, 'react-dom')
      .replace(/^react@[^/]+\/jsx-runtime(?:$|\/)/, 'react/jsx-runtime')
      .replace(/^react@[^/]+(?:$|\/)/, 'react')
      .replace(/^react-router-dom@[^/]+(?:$|\/)/, 'react-router-dom')
    const fileName = moduleFiles.get(packageModule) || path.basename(requestUrl.pathname)
    const knownFile = [...moduleFiles.values()].includes(fileName)
      || /^rolldown-runtime-[A-Za-z0-9_-]+\.js$/.test(fileName)
    if (!knownFile) {
      await route.abort('failed')
      return
    }
    requestedModules.push(requestUrl.pathname)
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: localPreviewDependencySource(fileName, { reactVersion, reactDomVersion }),
    })
  })
  return requestedModules
}

async function openCampusPreview(page, viewport, project) {
  await page.setViewportSize(viewport)
  const errors = []
  const failedRequests = []
  const responseFailures = []
  const expectedSandboxWarnings = []
  page.on('requestfailed', (request) => failedRequests.push({ url: request.url(), error: request.failure()?.errorText || 'request failed' }))
  page.on('response', (response) => {
    if (response.status() >= 400) responseFailures.push({ url: response.url(), status: response.status() })
  })
  page.on('pageerror', (error) => {
    const message = String(error?.message || error)
    if (/sandboxed and lacks the 'allow-same-origin' flag/i.test(message)) expectedSandboxWarnings.push(message)
    else errors.push(message)
  })
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    if (/sandboxed and lacks the 'allow-same-origin' flag/i.test(message.text())) expectedSandboxWarnings.push(message.text())
    else errors.push(message.text())
  })
  await installCampusStubs(page, project)
  const requestedDependencies = await installPreviewDependencyStubs(page)
  const previewStartedAt = Date.now()
  await page.goto(`/preview?project=${CAMPUS_PROJECT_ID}`, { waitUntil: 'domcontentloaded' })
  const iframe = page.locator('iframe[title="Isolated generated application preview"]')
  await expect(iframe).toBeVisible()
  const shellVisibleMs = Date.now() - previewStartedAt
  await expect(page.locator('[role="status"][aria-live="polite"]')).toBeHidden({ timeout: 30_000 })
  const previewReadyMs = Date.now() - previewStartedAt
  const runtimeError = page.locator('[role="alert"]')
  if (await runtimeError.isVisible()) {
    const detailsButton = runtimeError.getByRole('button', { name: 'Show details' })
    if (await detailsButton.isVisible()) await detailsButton.click()
    throw new Error(`Campus preview runtime error: ${await runtimeError.innerText()}`)
  }
  await expect(iframe.contentFrame().locator('#root > *').first()).toBeAttached({ timeout: 5_000 })
  const mountedMs = Date.now() - previewStartedAt
  await page.waitForTimeout(350)
  return { frame: iframe.contentFrame(), errors, failedRequests, responseFailures, expectedSandboxWarnings, requestedDependencies, timings: { shellVisibleMs, previewReadyMs, mountedMs } }
}

async function inspectCampusLayout(frame) {
  return frame.locator('body').evaluate((body) => {
    const document = body.ownerDocument
    return {
      horizontalOverflow: Math.max(document.documentElement?.scrollWidth || 0, document.body?.scrollWidth || 0) > (document.documentElement?.clientWidth || document.defaultView.innerWidth) + 1,
      failedImageCount: [...document.images].filter((image) => image.complete && image.naturalWidth === 0).length,
      rootMounted: Boolean(document.getElementById('root')?.childNodes.length),
    }
  })
}

test.describe.configure({ mode: 'serial' })

let campusFixture

test.beforeAll(async () => {
  campusFixture = campusProject()
})

for (const viewport of [{ name: 'Desktop', width: 1440, height: 900 }, { name: 'Mobile', width: 390, height: 844 }]) {
  test(`exact Campus fixture renders and works at ${viewport.name}`, async ({ page }, testInfo) => {
    const { frame, errors, failedRequests, responseFailures, expectedSandboxWarnings, requestedDependencies, timings } = await openCampusPreview(page, viewport, campusFixture)
    if (viewport.name === 'Mobile') {
      const mobileControl = page.getByRole('button', { name: 'Mobile', exact: true })
      await mobileControl.click()
      await expect(mobileControl).toHaveAttribute('aria-pressed', 'true')
      const previewBounds = await page.locator('iframe[title="Isolated generated application preview"]').boundingBox()
      expect(previewBounds).not.toBeNull()
      expect(previewBounds.x + previewBounds.width).toBeLessThanOrEqual(viewport.width + 1)
    }
    await expect(frame.getByRole('heading', { name: 'Campus Events Hub' })).toBeVisible()
    await frame.getByRole('link', { name: 'Events', exact: true }).click()
    await expect(frame.getByRole('heading', { name: 'Events' })).toBeVisible()

    const search = frame.getByRole('searchbox', { name: 'Filter events' })
    await search.fill('Research')
    await expect(frame.locator('li')).toHaveCount(1)
    await search.fill('Academic')
    await expect(frame.locator('li')).toHaveCount(1)
    await search.fill('no matching event')
    await expect(frame.getByText('No events match this filter.', { exact: true })).toBeVisible()

    await frame.getByRole('link', { name: 'About', exact: true }).click()
    await expect(frame.getByRole('heading', { name: 'About Campus Events Hub' })).toBeVisible()
    await frame.getByRole('link', { name: 'Home', exact: true }).click()
    await expect(frame.getByRole('heading', { name: 'Campus Events Hub' })).toBeVisible()

    const layout = await inspectCampusLayout(frame)
    expect(layout).toEqual({ horizontalOverflow: false, failedImageCount: 0, rootMounted: true })
    expect(requestedDependencies.length).toBeGreaterThan(0)
    expect(errors).toEqual([])
    expect(failedRequests).toEqual([])
    expect(responseFailures).toEqual([])
    expect(expectedSandboxWarnings.every((message) => /sandboxed and lacks the 'allow-same-origin' flag/i.test(message))).toBe(true)
    fs.writeFileSync(testInfo.outputPath(`campus-${viewport.name.toLowerCase()}-diagnostics.json`), JSON.stringify({
      generationRunId: campusFixture.generationRunId,
      generatedFilesHash: createHash('sha256').update(JSON.stringify(campusFixture.generatedFiles.map(({ path, language, content }) => ({ path, language, content }))), 'utf8').digest('hex'),
      layout,
      errors,
      failedRequests,
      responseFailures,
      requestedDependencies,
      timings,
    }, null, 2))
    await page.screenshot({ path: testInfo.outputPath(`campus-${viewport.name.toLowerCase()}.png`), fullPage: true })
  })
}

test('switching the saved candidate between Desktop and Mobile keeps the preview mounted', async ({ page }) => {
  const { frame, errors } = await openCampusPreview(page, { width: 1440, height: 900 }, campusFixture)
  for (const device of ['Mobile', 'Desktop']) {
    const control = page.getByRole('button', { name: device, exact: true })
    await control.click()
    await expect(control).toHaveAttribute('aria-pressed', 'true')
    await expect(frame.getByRole('heading', { name: 'Campus Events Hub' })).toBeVisible()
    expect((await inspectCampusLayout(frame)).horizontalOverflow).toBe(false)
  }
  expect(errors).toEqual([])
})

if (process.env.DEVPILOT_E2E_PORTFOLIO_PATH) {
  for (const viewport of [{ name: 'Desktop', width: 1440, height: 900 }, { name: 'Mobile', width: 390, height: 844 }]) {
    test(`captured one-page Portfolio renders at ${viewport.name}`, async ({ page }, testInfo) => {
      const { frame, errors, failedRequests, responseFailures, timings } = await openCampusPreview(page, viewport, campusFixture)
      if (viewport.name === 'Mobile') {
        const mobileControl = page.getByRole('button', { name: 'Mobile', exact: true })
        await mobileControl.click()
        await expect(mobileControl).toHaveAttribute('aria-pressed', 'true')
        const previewBounds = await page.locator('iframe[title="Isolated generated application preview"]').boundingBox()
        expect(previewBounds.x + previewBounds.width).toBeLessThanOrEqual(viewport.width + 1)
        await frame.getByRole('button', { name: 'Toggle navigation' }).click()
      }
      await expect(frame.getByRole('heading', { name: 'Thoughtful digital experiences, shaped with clarity.' })).toBeVisible()
      for (const section of ['hero', 'about', 'skills', 'projects', 'contact', 'footer']) {
        await expect(frame.locator(`#${section}`)).toBeVisible()
      }
      await expect(frame.locator('.project-card')).toHaveCount(3)
      await page.screenshot({ path: testInfo.outputPath(`portfolio-${viewport.name.toLowerCase()}-initial.png`), fullPage: true })
      await frame.getByRole('link', { name: 'Projects', exact: true }).click()
      await expect(frame.locator('#projects')).toBeVisible()
      await expect(frame.getByRole('textbox', { name: 'Name' })).toBeVisible()
      await expect(frame.getByRole('textbox', { name: 'Email' })).toBeVisible()
      await expect(frame.getByRole('textbox', { name: 'Message' })).toBeVisible()
      const layout = await inspectCampusLayout(frame)
      expect(layout).toEqual({ horizontalOverflow: false, failedImageCount: 0, rootMounted: true })
      expect(errors).toEqual([])
      expect(failedRequests).toEqual([])
      expect(responseFailures).toEqual([])
      fs.writeFileSync(testInfo.outputPath(`portfolio-${viewport.name.toLowerCase()}-diagnostics.json`), JSON.stringify({
        generationRunId: campusFixture.generationRunId,
        generatedFilesHash: createHash('sha256').update(JSON.stringify(campusFixture.generatedFiles.map(({ path, language, content }) => ({ path, language, content }))), 'utf8').digest('hex'),
        layout, errors, failedRequests, responseFailures, timings,
      }, null, 2))
      await page.screenshot({ path: testInfo.outputPath(`portfolio-${viewport.name.toLowerCase()}.png`), fullPage: true })
      if (viewport.name === 'Desktop') {
        await page.getByRole('button', { name: 'Mobile', exact: true }).click()
        await expect(frame.locator('.project-card')).toHaveCount(3)
        await page.getByRole('button', { name: 'Desktop', exact: true }).click()
        await expect(frame.getByRole('heading', { name: 'Thoughtful digital experiences, shaped with clarity.' })).toBeVisible()
        expect((await inspectCampusLayout(frame)).rootMounted).toBe(true)
      }
    })
  }
}
