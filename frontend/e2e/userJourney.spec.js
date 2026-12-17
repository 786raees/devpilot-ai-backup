import { test, expect } from '@playwright/test'

const PROJECT_ID = 'journey-project'
const smokeUser = {
  id: 'journey-user',
  email: 'journey@example.test',
  userType: 'technical',
  subscription: { plan: 'free' },
}

const generatedFiles = [
  {
    path: 'frontend/index.html',
    language: 'html',
    content: '<!doctype html><html><head><title>Journey fixture</title></head><body><div id="root"></div></body></html>',
  },
  {
    path: 'frontend/package.json',
    language: 'json',
    content: JSON.stringify({ name: 'journey-fixture', version: '1.0.0', dependencies: { react: '19.2.8' } }),
  },
  {
    path: 'frontend/src/main.jsx',
    language: 'jsx',
    content: `
import React from 'react';

const root = document.getElementById('root');

function render() {
  const route = window.__DEVPILOT_INITIAL_ROUTE__ || '/';
  root.replaceChildren();

  const main = document.createElement('main');
  const heading = document.createElement('h1');
  heading.textContent = route === '/events' ? 'Journey Events' : 'Journey Home';
  main.appendChild(heading);

  const navigation = document.createElement('nav');
  const events = document.createElement('a');
  events.href = '/events';
  events.textContent = 'Events';
  navigation.appendChild(events);
  main.appendChild(navigation);

  const action = document.createElement('button');
  action.type = 'button';
  action.textContent = 'Start reservation';
  const state = document.createElement('p');
  state.dataset.testid = 'interaction-state';
  state.textContent = 'Reservation not started';
  action.addEventListener('click', () => { state.textContent = 'Reservation started'; });
  main.append(action, state);
  root.appendChild(main);
}

render();

window.addEventListener('devpilot:route-navigate', (event) => {
  window.__DEVPILOT_INITIAL_ROUTE__ = event.detail?.pathname || '/';
  render();
});
`,
  },
]

function projectSnapshot(overrides = {}) {
  return {
    _id: PROJECT_ID,
    projectName: 'Journey fixture',
    prompt: 'Build a campus events website with a reservation action.',
    requirements: {},
    inspirations: [],
    assetSelections: [],
    generationStatus: 'ready',
    generatedFiles: [],
    ...overrides,
  }
}

function jsonResponse(value, status = 200) {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(value),
  }
}

test('new-project browser journey preserves requirements, reopens the saved workspace, and exercises Preview navigation and interaction', async ({ page }) => {
  test.setTimeout(60_000)

  const state = { project: projectSnapshot() }
  const calls = { creates: [], updates: [], gets: [], generations: [] }

  await page.addInitScript(({ user }) => {
    try {
      if (window.top !== window) return
      localStorage.setItem('token', 'journey-token')
      localStorage.setItem('user', JSON.stringify(user))
    } catch {
      // The sandboxed Preview iframe has an opaque origin and must not access storage.
    }
  }, { user: smokeUser })

  await page.route('**/inspirations/manifest.json', (route) => route.fulfill(jsonResponse([
    {
      id: 'journey-reference',
      title: 'Journey reference',
      category: 'Education',
      style: 'Editorial',
      description: 'A deterministic reference for the browser journey.',
      designDirection: 'Use a clear, practical visual direction.',
      galleryPreview: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="80" height="50"%3E%3Crect width="80" height="50" fill="%23dbeafe"/%3E%3C/svg%3E',
      thumbnail: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="80" height="50"%3E%3Crect width="80" height="50" fill="%23dbeafe"/%3E%3C/svg%3E',
      fullPage: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="80" height="50"%3E%3Crect width="80" height="50" fill="%23dbeafe"/%3E%3C/svg%3E',
      images: [],
    },
  ])))

  await page.route('https://esm.sh/**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: 'export default {}; export const Fragment = Symbol.for("react.fragment");',
  }))

  await page.route(/\/api(?:\/|$)/, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const method = request.method()
    const body = request.postDataJSON?.() || {}

    if (url.pathname === '/api/auth/me' && method === 'GET') {
      return route.fulfill(jsonResponse({ user: smokeUser }))
    }
    if (url.pathname === '/api/subscriptions/demo-checkout' && ['GET', 'POST'].includes(method)) {
      return route.fulfill(jsonResponse({ success: true, accountEmail: smokeUser.email, subscription: smokeUser.subscription }))
    }
    if (url.pathname === '/api/projects' && method === 'GET') {
      return route.fulfill(jsonResponse({ success: true, projects: [] }))
    }
    if (url.pathname === '/api/projects' && method === 'POST') {
      calls.creates.push(body)
      state.project = projectSnapshot({ prompt: body.prompt })
      return route.fulfill(jsonResponse({ success: true, project: state.project }, 201))
    }
    if (url.pathname === '/api/assets' && method === 'GET') {
      return route.fulfill(jsonResponse({ success: true, assets: [] }))
    }
    if (url.pathname === `/api/projects/${PROJECT_ID}/conversation` && method === 'GET') {
      return route.fulfill(jsonResponse({ success: true, messages: [] }))
    }
    if (url.pathname === `/api/projects/${PROJECT_ID}/generate` && method === 'POST') {
      calls.generations.push(body)
      state.project = projectSnapshot({
        ...state.project,
        generationStatus: 'completed',
        generatedFiles,
      })
      return route.fulfill(jsonResponse({ success: true, project: state.project, generation: { name: state.project.projectName } }))
    }
    if (url.pathname === `/api/projects/${PROJECT_ID}` && method === 'GET') {
      calls.gets.push({ method, path: url.pathname })
      return route.fulfill(jsonResponse({ success: true, project: state.project }))
    }
    if (url.pathname === `/api/projects/${PROJECT_ID}` && method === 'PATCH') {
      calls.updates.push(body)
      state.project = projectSnapshot({
        ...state.project,
        ...(body.requirements ? { requirements: body.requirements } : {}),
        ...(body.inspirations ? { inspirations: body.inspirations } : {}),
        ...(body.assetSelections ? { assetSelections: body.assetSelections } : {}),
        ...(body.generationStatus ? { generationStatus: body.generationStatus } : {}),
      })
      return route.fulfill(jsonResponse({ success: true, project: state.project }))
    }

    return route.fulfill(jsonResponse({ success: false, message: `Unexpected journey API request: ${method} ${url.pathname}` }, 404))
  })

  await page.goto('/prompt', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: /Describe the website you want to build/ }).click()
  await page.locator('#prompt-input').fill('Build a campus events website with a reservation action.')
  await page.getByRole('button', { name: 'Generate', exact: true }).click()
  await expect(page).toHaveURL(/\/requirements$/)
  expect(calls.creates).toHaveLength(1)
  expect(calls.creates[0]).toEqual({ prompt: 'Build a campus events website with a reservation action.' })

  await page.getByLabel('Project Name').fill('Campus Journey')
  await page.getByLabel('Industry').selectOption({ label: 'Education' })
  await page.getByLabel('Target Audience').fill('University students')
  await page.getByRole('button', { name: 'Modern', exact: true }).click()
  await page.getByText('Primary Color', { exact: true }).locator('../..').getByRole('button', { name: 'Blue', exact: true }).click()
  await page.getByText('Secondary Color', { exact: true }).locator('../..').getByRole('button', { name: 'Violet', exact: true }).click()
  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await page.getByRole('button', { name: 'Events', exact: true }).click()
  await page.getByRole('button', { name: 'Authentication', exact: true }).click()
  await page.getByRole('button', { name: 'Desktop', exact: true }).click()
  await page.getByRole('button', { name: 'Skip assets', exact: true }).click()
  await page.getByRole('button', { name: 'No additional notes', exact: true }).click()
  await page.getByRole('button', { name: 'Continue to Inspiration', exact: true }).click()
  await expect(page).toHaveURL(/\/inspiration$/)

  await page.getByRole('button', { name: 'Open Journey reference inspiration details' }).click()
  await page.getByRole('button', { name: 'Use this inspiration', exact: true }).click()
  await page.getByRole('button', { name: 'All covers', exact: true }).click()
  await page.getByRole('button', { name: 'Continue to Generation', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/workspace\\?project=${PROJECT_ID}$`))

  await expect.poll(() => calls.updates.some((body) => body.requirements?.targetAudience === 'University students')).toBe(true)
  const requirementsUpdate = calls.updates.find((body) => body.requirements?.targetAudience === 'University students')
  expect(requirementsUpdate.requirements.pages).toEqual(['Home', 'Events'])
  expect(requirementsUpdate.requirements.features).toEqual(['Authentication'])
  expect(requirementsUpdate.requirements.targetAudience).toBe('University students')
  expect(calls.updates.some((body) => Array.isArray(body.inspirations) && body.inspirations.some((item) => item.inspirationId === 'journey-reference'))).toBe(true)

  await expect.poll(() => calls.generations.length).toBe(1)
  expect(calls.generations[0].clientRequestId).toMatch(/^initial-/)
  const iframe = page.locator('iframe[title="Isolated generated application preview"]')
  await expect(iframe).toBeVisible({ timeout: 30_000 })
  const frame = iframe.contentFrame()
  await expect(frame.locator('#root > *')).toBeAttached({ timeout: 30_000 })
  await expect(frame.getByRole('heading', { name: 'Journey Home' })).toBeVisible()

  await page.reload({ waitUntil: 'domcontentloaded' })
  const reopenedFrame = page.locator('iframe[title="Isolated generated application preview"]').contentFrame()
  await expect(reopenedFrame.locator('#root > *')).toBeAttached({ timeout: 30_000 })
  await expect(reopenedFrame.getByRole('heading', { name: 'Journey Home' })).toBeVisible()
  expect(calls.gets.length).toBeGreaterThanOrEqual(2)

  await reopenedFrame.getByRole('link', { name: 'Events' }).click()
  await expect(reopenedFrame.getByRole('heading', { name: 'Journey Events' })).toBeVisible()
  await expect.poll(() => reopenedFrame.locator('body').evaluate((body) => body.ownerDocument.defaultView.__DEVPILOT_INITIAL_ROUTE__)).toBe('/events')
  await reopenedFrame.getByRole('button', { name: 'Start reservation' }).click()
  await expect(reopenedFrame.getByTestId('interaction-state')).toHaveText('Reservation started')
})
