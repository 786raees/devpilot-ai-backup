import test from 'node:test'
import assert from 'node:assert/strict'
import {
  collectExternalModuleSpecifiers,
  externalCssImportError,
  externalModuleImportError,
  isSupportedExternalCssResource,
  verifyPreviewDependencies,
  verifyPreviewDependencyRequest,
} from '../src/services/previewDependencyResolution.js'

function dependencyRequest(overrides = {}) {
  return {
    packageName: 'react',
    specifier: 'react',
    version: '19.2.8',
    url: 'https://esm.sh/react@19.2.8?external=react,react-dom',
    ...overrides,
  }
}

function moduleResponse({ ok = true, status = 200, statusText = 'OK', contentType = 'application/javascript', body = 'export default 1' } = {}) {
  return {
    ok,
    status,
    statusText,
    headers: { get: () => contentType },
    text: async () => body,
  }
}

test('CSS HTTPS imports and asset URLs are not treated as import-map packages', () => {
  const specifiers = collectExternalModuleSpecifiers({
    outputs: {
      'preview-output/main.js': {
        imports: [{ path: 'react', external: true, kind: 'import-statement' }],
      },
      'preview-output/main.css': {
        imports: [
          { path: 'https://fonts.googleapis.com/css2?family=Inter', external: true, kind: 'import-rule' },
          { path: 'https://cdn.example.test/hero.webp', external: true, kind: 'url-token' },
        ],
      },
    },
  })

  assert.deepEqual([...specifiers], ['react'])
  assert.equal(externalModuleImportError('react'), null)
})

test('an external HTTPS JavaScript module gets an actionable error, not dependency https:', () => {
  const error = externalModuleImportError('https://cdn.example.test/library.js')

  assert.match(error, /cannot load external JavaScript module URLs \(https:\)/)
  assert.match(error, /supported dependency in package\.json/)
  assert.doesNotMatch(error, /dependency: https:/)
})

test('other URL schemes are identified as unsupported external modules', () => {
  assert.match(externalModuleImportError('data:text/javascript,export%20default%201'), /\(data:\)/)
})

test('Google Fonts CSS @import is treated as a stylesheet resource', () => {
  const fontImport = {
    path: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap',
    kind: 'import-rule',
  }

  assert.equal(isSupportedExternalCssResource(fontImport), true)
  assert.equal(isSupportedExternalCssResource({ ...fontImport, kind: 'import-statement' }), false)
})

test('ordinary and local CSS imports stay on the CSS resolver path', () => {
  assert.equal(isSupportedExternalCssResource({ path: './theme.css', kind: 'import-rule' }), false)
  assert.equal(externalModuleImportError('./theme.css'), null)
  assert.equal(isSupportedExternalCssResource({ path: 'https://styles.example.test/theme.css', kind: 'import-rule' }), false)
  assert.match(externalCssImportError({ path: 'https://styles.example.test/theme.css', kind: 'import-rule' }), /Use a local stylesheet or a Google Fonts CSS import/)
  assert.equal(externalCssImportError({ path: './theme.css', kind: 'import-rule' }), null)
})

test('HTTPS CSS background images remain CSS resources', () => {
  assert.equal(isSupportedExternalCssResource({
    path: 'https://cdn.example.test/images/hero.webp',
    kind: 'url-token',
  }), true)
})

test('external HTTPS JavaScript imports remain blocked', () => {
  const specifier = 'https://cdn.example.test/library.js'

  assert.equal(isSupportedExternalCssResource({ path: specifier, kind: 'import-statement' }), false)
  assert.match(externalModuleImportError(specifier), /cannot load external JavaScript module URLs \(https:\)/)
})

test('CSS with no external URL does not trigger external resource handling', () => {
  assert.equal(isSupportedExternalCssResource({ path: './tokens.css', kind: 'import-rule' }), false)
  assert.equal(isSupportedExternalCssResource({ path: 'data:image/svg+xml,%3Csvg%3E', kind: 'url-token' }), false)
})

test('preview dependency loading accepts a JavaScript response and reports HTTP failures safely', async () => {
  await assert.doesNotReject(verifyPreviewDependencyRequest(dependencyRequest(), {
    fetchImpl: async () => moduleResponse(),
  }))

  await assert.rejects(verifyPreviewDependencyRequest(dependencyRequest({ packageName: 'motion' }), {
    fetchImpl: async () => moduleResponse({ ok: false, status: 503, statusText: 'Service Unavailable', body: 'upstream failure' }),
  }), (error) => {
    assert.match(error.message, /motion@19\.2\.8 \(react\)/)
    assert.match(error.message, /HTTP 503 Service Unavailable/)
    assert.doesNotMatch(error.message, /upstream failure/)
    return true
  })
})

test('preview dependency loading reports CDN network unavailability without exposing response content', async () => {
  await assert.rejects(verifyPreviewDependencyRequest(dependencyRequest(), {
    fetchImpl: async () => { throw new Error('Failed to fetch') },
  }), (error) => {
    assert.match(error.message, /network or CORS request failed|Failed to fetch/)
    assert.doesNotMatch(error.message, /response body|secret|credential/i)
    return true
  })
})

test('preview dependency loading rejects empty, HTML, and non-JavaScript responses', async () => {
  for (const response of [
    moduleResponse({ body: '' }),
    moduleResponse({ contentType: 'text/html', body: '<!doctype html><html>error</html>' }),
    moduleResponse({ contentType: 'text/plain', body: 'not a module' }),
  ]) {
    await assert.rejects(verifyPreviewDependencyRequest(dependencyRequest(), {
      fetchImpl: async () => response,
    }), /empty or non-JavaScript response/)
  }
})

test('preview dependency loading reports a bounded timeout and supports caller cancellation', async () => {
  const pendingFetch = (_url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => {
      const error = new Error('aborted')
      error.name = 'AbortError'
      reject(error)
    }, { once: true })
  })

  await assert.rejects(verifyPreviewDependencyRequest(dependencyRequest(), {
    fetchImpl: pendingFetch,
    setTimeoutImpl: (callback) => setTimeout(callback, 1),
    clearTimeoutImpl: clearTimeout,
  }), /request timed out after 12 seconds/)

  const controller = new AbortController()
  const cancelled = verifyPreviewDependencyRequest(dependencyRequest(), {
    fetchImpl: pendingFetch,
    signal: controller.signal,
  })
  controller.abort()
  await assert.rejects(cancelled, /request cancelled/)
})

test('the first failed dependency aborts sibling requests without waiting for their timeout', async () => {
  let siblingAborted = false
  const fetchImpl = (url, { signal }) => {
    if (url.includes('failed')) return Promise.resolve(moduleResponse({ ok: false, status: 503, statusText: 'Unavailable' }))
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => {
        siblingAborted = true
        const error = new Error('aborted')
        error.name = 'AbortError'
        reject(error)
      }, { once: true })
    })
  }

  await assert.rejects(verifyPreviewDependencies([
    dependencyRequest({ url: 'https://esm.sh/failed@1.0.0', packageName: 'failed', version: '1.0.0' }),
    dependencyRequest({ url: 'https://esm.sh/slow@1.0.0', packageName: 'slow', version: '1.0.0' }),
  ], { fetchImpl }), /HTTP 503 Unavailable/)
  assert.equal(siblingAborted, true)
})
