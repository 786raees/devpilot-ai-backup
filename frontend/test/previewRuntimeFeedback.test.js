import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('preview runtime messages use a versioned per-frame protocol and reject stale or malformed messages', async () => {
  const document = await readFile(new URL('../src/services/generatedPreviewRuntime.js', import.meta.url), 'utf8')
  assert.match(document, /createPreviewDocument\(imports, rootId = 'root', instanceId = 'preview'\)/)
  assert.match(document, /wireVersion=2/)
  assert.match(document, /instanceId=\$\{serializedInstanceId\}/)
  assert.match(document, /event\.source===parent/)
  assert.match(document, /event\.data\.wireVersion===wireVersion/)
  assert.match(document, /event\.data\.instanceId===instanceId/)
  assert.match(document, /event\.stopImmediatePropagation\(\)/)
  assert.match(document, /errorType:'unhandled-rejection'/)
  assert.doesNotMatch(document, /runtimeReady\|\|\(reason/)
})

test('preview runtime feedback preserves the sandbox and CSP security boundary', async () => {
  const source = await readFile(new URL('../src/pages/Preview/GeneratedAppPreview.jsx', import.meta.url), 'utf8')
  const runtime = await readFile(new URL('../src/services/generatedPreviewRuntime.js', import.meta.url), 'utf8')
  assert.match(source, /sandbox="allow-scripts"/)
  assert.doesNotMatch(source, /sandbox="[^"]*allow-same-origin/)
  assert.match(runtime, /default-src 'none'/)
  assert.match(runtime, /connect-src https:\/\/esm\.sh/)
  assert.match(runtime, /form-action 'none'/)
})

test('preview dependency work is cancelled when a preview attempt is replaced', async () => {
  const source = await readFile(new URL('../src/pages/Preview/GeneratedAppPreview.jsx', import.meta.url), 'utf8')
  const runtime = await readFile(new URL('../src/services/generatedPreviewRuntime.js', import.meta.url), 'utf8')

  assert.match(source, /const bundleAbortController = new AbortController\(\)/)
  assert.match(source, /bundleGeneratedFrontend\(files, \{ signal: bundleAbortController\.signal \}\)/)
  assert.match(source, /bundleAbortController\.abort\(\)/)
  assert.match(source, /Retry preview/)
  assert.match(source, /setAttempt\(\(value\) => value \+ 1\)/)
  assert.match(runtime, /verifyPreviewDependencies\(requests, \{ signal \}\)/)
})
