const URL_SCHEME = /^([a-z][a-z\d+.-]*):/i
const PREVIEW_DEPENDENCY_TIMEOUT_MS = 12000

function previewDependencyError(request, reason, cause) {
  const error = new Error(`Preview dependency request failed for ${request.packageName}@${request.version} (${request.specifier}) at ${request.url}: ${reason}.`)
  if (cause) error.cause = cause
  return error
}

export async function verifyPreviewDependencyRequest(request, {
  fetchImpl = globalThis.fetch,
  signal,
  setTimeoutImpl = globalThis.setTimeout,
  clearTimeoutImpl = globalThis.clearTimeout,
} = {}) {
  const controller = new AbortController()
  let timedOut = false
  const abortFromCaller = () => controller.abort()
  if (signal?.aborted) controller.abort()
  else signal?.addEventListener('abort', abortFromCaller, { once: true })

  const timeout = setTimeoutImpl(() => {
    timedOut = true
    controller.abort()
  }, PREVIEW_DEPENDENCY_TIMEOUT_MS)

  try {
    if (typeof fetchImpl !== 'function') throw new Error('Preview dependency fetch is unavailable')
    const response = await fetchImpl(request.url, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'force-cache',
      redirect: 'follow',
      signal: controller.signal,
    })
    const body = await response.text()
    const contentType = response.headers.get('content-type') || ''
    const trimmedBody = body.trim()
    const invalidBody = !trimmedBody || /^<!doctype\s+html|^<html\b/i.test(trimmedBody)
      || !/(?:java|ecma)script/i.test(contentType)
    if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText || ''}`.trim())
    if (invalidBody) throw new Error(`CDN returned an empty or non-JavaScript response (${contentType || 'unknown content type'}).`)
  } catch (error) {
    const cancelled = signal?.aborted && !timedOut
    const reason = timedOut
      ? `request timed out after ${PREVIEW_DEPENDENCY_TIMEOUT_MS / 1000} seconds`
      : cancelled
        ? 'request cancelled'
        : error?.message || 'network or CORS request failed'
    throw previewDependencyError(request, reason, error)
  } finally {
    clearTimeoutImpl(timeout)
    signal?.removeEventListener('abort', abortFromCaller)
  }
}

export async function verifyPreviewDependencies(requests, { signal, ...options } = {}) {
  const controller = new AbortController()
  const abortFromCaller = () => controller.abort()
  if (signal?.aborted) controller.abort()
  else signal?.addEventListener('abort', abortFromCaller, { once: true })

  try {
    await Promise.all(requests.map((request) => verifyPreviewDependencyRequest(request, { ...options, signal: controller.signal })))
  } catch (error) {
    // Stop sibling CDN requests after the first dependency failure. This also
    // makes a failed preview retryable without leaving the previous request
    // tree active until every individual 12-second timeout expires.
    controller.abort()
    throw error
  } finally {
    signal?.removeEventListener('abort', abortFromCaller)
  }
}

export function isSupportedExternalCssResource({ path, kind } = {}) {
  if (kind !== 'import-rule' && kind !== 'url-token') return false
  let url
  try { url = new URL(path) } catch { return false }
  if (url.protocol !== 'https:' || url.username || url.password) return false

  // The preview CSP permits Google Fonts stylesheets. Keep this exception
  // limited to CSS imports; JavaScript module URLs remain unsupported.
  if (kind === 'import-rule') {
    return url.hostname === 'fonts.googleapis.com' && /^\/css2?(?:\/|$)/.test(url.pathname)
  }

  // HTTPS CSS resources (for example background images) remain in the CSS
  // output and are subject to the iframe's resource policy.
  return true
}

export function externalCssImportError({ path, kind } = {}) {
  if (kind !== 'import-rule' || isSupportedExternalCssResource({ path, kind })) return null
  const scheme = String(path || '').match(URL_SCHEME)?.[1]?.toLowerCase()
  if (!scheme) return null
  return `The isolated preview cannot load this external CSS stylesheet (${scheme}:). Use a local stylesheet or a Google Fonts CSS import.`
}

export function collectExternalModuleSpecifiers(metafile) {
  const specifiers = new Set()
  for (const [outputPath, output] of Object.entries(metafile?.outputs || {})) {
    // CSS imports and url() references are browser resources, not JavaScript
    // modules that belong in the import map.
    if (!/\.m?js$/i.test(outputPath)) continue
    for (const item of output.imports || []) {
      if (item.external) specifiers.add(item.path)
    }
  }
  return specifiers
}

export function externalModuleImportError(specifier) {
  const scheme = String(specifier || '').match(URL_SCHEME)?.[1]?.toLowerCase()
  if (!scheme) return null
  return `The isolated preview cannot load external JavaScript module URLs (${scheme}:). Add the library as a supported dependency in package.json.`
}
