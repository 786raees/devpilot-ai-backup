import fs from 'node:fs/promises'
import { test, expect } from '@playwright/test'

const projectId = process.env.DEVPILOT_E2E_PROJECT_ID?.trim()
const viewports = [
  ['Desktop', { width: 1440, height: 900 }],
  ['Tablet', { width: 768, height: 1024 }],
  ['Mobile', { width: 390, height: 844 }],
]

for (const [deviceName, viewport] of viewports) {
  test(`renders an existing generated project in the preview iframe at ${deviceName}`, async ({ page }, testInfo) => {
    test.skip(!projectId, 'Set DEVPILOT_E2E_PROJECT_ID to an existing saved project before running browser tests.')
    await page.setViewportSize(viewport)

    const diagnostics = { consoleErrors: [], failedRequests: [], httpErrors: [] }
    page.on('console', (message) => {
      if (message.type() === 'error') diagnostics.consoleErrors.push(message.text())
    })
    page.on('requestfailed', (request) => {
      diagnostics.failedRequests.push({ url: request.url(), error: request.failure()?.errorText || 'request failed' })
    })
    page.on('response', (response) => {
      if (response.status() >= 400) diagnostics.httpErrors.push({ url: response.url(), status: response.status() })
    })

    await page.goto(`/preview?project=${encodeURIComponent(projectId)}`, { waitUntil: 'domcontentloaded' })
    const iframe = page.locator('iframe[title="Isolated generated application preview"]')
    await expect(iframe).toBeVisible()
    await expect(iframe.contentFrame().locator('#root')).toBeVisible({ timeout: 20_000 })

    await fs.writeFile(testInfo.outputPath('browser-diagnostics.json'), JSON.stringify(diagnostics, null, 2))
    expect(diagnostics.consoleErrors, 'browser console errors').toEqual([])
    expect(diagnostics.failedRequests, 'failed network requests').toEqual([])
    expect(diagnostics.httpErrors, 'HTTP error responses').toEqual([])
  })
}
