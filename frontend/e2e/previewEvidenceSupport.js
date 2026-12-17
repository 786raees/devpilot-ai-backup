import { createHash } from 'node:crypto'

export const EVIDENCE_VIEWPORTS = Object.freeze([
  Object.freeze({ name: 'Desktop', width: 1440, height: 900 }),
  Object.freeze({ name: 'Tablet', width: 768, height: 1024 }),
  Object.freeze({ name: 'Mobile', width: 390, height: 844 }),
])

const TABLET_HOST_VIEWPORT = Object.freeze({ width: 1440, height: 1024 })

export function getEvidenceBrowserViewport(viewport) {
  if (viewport?.name === 'Tablet') return { ...TABLET_HOST_VIEWPORT }
  return { width: viewport?.width, height: viewport?.height }
}

export function hashGeneratedFiles(files) {
  const canonicalFiles = (Array.isArray(files) ? files : []).map((file) => ({
    path: typeof file?.path === 'string' ? file.path : '',
    language: typeof file?.language === 'string' ? file.language : '',
    content: typeof file?.content === 'string' ? file.content : '',
  }))
  return createHash('sha256').update(JSON.stringify(canonicalFiles), 'utf8').digest('hex')
}

function stripControlCharacters(value) {
  return [...String(value)].map((character) => {
    const code = character.charCodeAt(0)
    return code <= 0x1f || code === 0x7f ? ' ' : character
  }).join('')
}

export function boundedError(error, limit = 240) {
  return stripControlCharacters(error?.message || error || 'Unknown capture failure')
    .slice(0, limit)
}

const MAX_DIAGNOSTIC_ITEMS = 16

export function sanitizeDiagnosticText(value, limit = 500) {
  return stripControlCharacters(String(value || 'Unknown browser diagnostic'))
    .replace(/\b(authorization)\s*:\s*Bearer\s+[^\s,;]+/gi, '$1: [redacted]')
    .replace(/\b(authorization)\s*:\s*[^\s,;]+/gi, '$1: [redacted]')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/\b(cookie|set-cookie)\s*:\s*.*?(?=\s+\b(?:authorization|cookie|set-cookie)\s*:|$)/gi, '$1: [redacted]')
    .replace(/([a-z_]*(?:token|secret|password|api[_-]?key))\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/([a-z_][\w.-]*(?:credential|session(?:[_-]?id)?|cookie|jwt|refresh[_-]?token|client[_-]?secret))\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/([?&](?:token|access_token|refresh_token|api[_-]?key|client_secret|session(?:_id)?|jwt)=)[^&\s]+/gi, '$1[redacted]')
    .slice(0, limit)
}

export function sanitizeDiagnosticUrl(value, limit = 600) {
  try {
    const url = new URL(String(value))
    return `${url.origin}${url.pathname}`.slice(0, limit)
  } catch {
    return String(value || '').split(/[?#]/, 1)[0].slice(0, limit)
  }
}

export function createPreviewDiagnostics() {
  const diagnostics = {
    lifecycle: [],
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    responseFailures: [],
    iframe: { events: [] },
    observability: {
      bundle: {
        captured: false,
        note: 'bundleGeneratedFrontend runs inside React and exposes no test-observable start or completion event.',
      },
      runtimeStages: {
        captured: false,
        note: 'Preview runtime stages use an internal MessageChannel and are not exposed to Playwright.',
      },
    },
  }

  function append(list, value) {
    if (list.length < MAX_DIAGNOSTIC_ITEMS) list.push(value)
  }

  return {
    diagnostics,
    recordLifecycle(event, details = {}) {
      append(diagnostics.lifecycle, { event, timestamp: new Date().toISOString(), ...details })
    },
    recordConsoleError(message) {
      append(diagnostics.consoleErrors, { timestamp: new Date().toISOString(), message: sanitizeDiagnosticText(message) })
    },
    recordPageError(error) {
      append(diagnostics.pageErrors, { timestamp: new Date().toISOString(), message: sanitizeDiagnosticText(error?.message || error) })
    },
    recordFailedRequest(request) {
      append(diagnostics.failedRequests, {
        timestamp: new Date().toISOString(),
        method: request.method(),
        resourceType: request.resourceType(),
        url: sanitizeDiagnosticUrl(request.url()),
        error: sanitizeDiagnosticText(request.failure()?.errorText || 'request failed'),
      })
    },
    recordResponseFailure(response) {
      append(diagnostics.responseFailures, {
        timestamp: new Date().toISOString(),
        status: response.status(),
        method: response.request().method(),
        resourceType: response.request().resourceType(),
        url: sanitizeDiagnosticUrl(response.url()),
      })
    },
  }
}
