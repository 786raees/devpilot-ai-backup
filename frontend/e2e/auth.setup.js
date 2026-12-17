import { chromium } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'

const loginUrl = 'http://localhost:5173/login'
if (!process.env.USERPROFILE?.trim()) throw new Error('USERPROFILE is required to create the Playwright storage-state file.')
const storageStatePath = path.join(process.env.USERPROFILE, 'DevPilot-secrets', 'devpilot-storage-state.json')
const authenticatedPrefixes = ['/dashboard', '/prompt', '/requirements', '/inspiration', '/generation', '/preview', '/edit']

const browser = await chromium.launch({ headless: false })
const context = await browser.newContext()
const page = await context.newPage()

try {
  await page.goto(loginUrl, { waitUntil: 'domcontentloaded' })
  console.log('Complete the Designer login in the opened Chromium window. Waiting for an authenticated page...')
  await page.waitForURL((url) => authenticatedPrefixes.some((prefix) => url.pathname.startsWith(prefix)), { timeout: 5 * 60 * 1000 })

  await fs.mkdir(path.dirname(storageStatePath), { recursive: true })
  await context.storageState({ path: storageStatePath })
  console.log(`Playwright storage state saved to ${storageStatePath}`)
} finally {
  await browser.close()
}
