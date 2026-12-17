import { defineConfig, devices } from '@playwright/test'
import fs from 'node:fs'

const storageStatePath = process.env.DEVPILOT_E2E_STORAGE_STATE
const baseURL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5173'
const previewURL = new URL(baseURL)
const previewHost = previewURL.hostname || '127.0.0.1'
const previewPort = previewURL.port || '5173'

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    browserName: 'chromium',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    ...(storageStatePath && fs.existsSync(storageStatePath) ? { storageState: storageStatePath } : {}),
  },
  webServer: {
    command: `node node_modules/vite/bin/vite.js --host ${previewHost} --port ${previewPort}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 30_000,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})
