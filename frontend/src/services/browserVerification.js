const PENDING_WINDOW_MS = 60_000

function canonicalGeneratedFiles(files) {
  return (Array.isArray(files) ? files : []).map((file) => ({
    path: typeof file?.path === 'string' ? file.path : '',
    language: typeof file?.language === 'string' ? file.language : '',
    content: typeof file?.content === 'string' ? file.content : '',
  }))
}

export async function hashGeneratedFiles(files) {
  if (!globalThis.crypto?.subtle || typeof globalThis.TextEncoder !== 'function') return ''
  const encoded = new TextEncoder().encode(JSON.stringify(canonicalGeneratedFiles(files)))
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function runTime(run) {
  const timestamp = Date.parse(run?.startedAt || run?.endedAt || '')
  return Number.isFinite(timestamp) ? timestamp : 0
}

function verificationEvents(run) {
  return (Array.isArray(run?.diagnostics?.events) ? run.diagnostics.events : [])
    .filter((event) => event?.phase === 'browser-verification' && event?.scope === 'browser-verification' && event?.event === 'completed')
}

function stateFromEvent(event, run) {
  const verificationOutcome = event?.verificationOutcome
  const status = verificationOutcome === 'passed' || event?.outcome === 'success'
    ? 'passed'
    : verificationOutcome === 'advisory' || event?.outcome === 'partial'
      ? 'issues'
      : 'inconclusive'
  return {
    status,
    generationId: event?.verificationGenerationId || run?.generationId || '',
    generatedFilesHash: event?.generatedFilesHash || '',
    verifiedAt: event?.verifiedAt || run?.endedAt || null,
    viewports: Array.isArray(event?.verificationViewports) ? event.verificationViewports : [],
  }
}

export function selectBrowserVerificationState({ project, runs, currentHash, now = Date.now() } = {}) {
  const orderedRuns = (Array.isArray(runs) ? runs : [])
    .filter((run) => run && typeof run === 'object')
    .sort((left, right) => runTime(right) - runTime(left))
  const latestRun = orderedRuns[0]

  const latestEvent = latestRun
    ? [...verificationEvents(latestRun)].reverse().find((candidate) => (
      typeof currentHash === 'string'
      && currentHash.length > 0
      && candidate.generatedFilesHash === currentHash
      && (!candidate.verificationGenerationId || candidate.verificationGenerationId === latestRun.generationId)
    ))
    : null
  if (latestEvent) return stateFromEvent(latestEvent, latestRun)

  if (project?.generationStatus === 'generating') {
    return { status: 'pending', generationId: project?.generationClientRequestId || latestRun?.generationId || '', generatedFilesHash: currentHash || '', verifiedAt: null, viewports: [] }
  }

  const latestRunEndedAt = Date.parse(latestRun?.endedAt || '')
  if (latestRun?.status === 'completed' && Number.isFinite(latestRunEndedAt) && now - latestRunEndedAt <= PENDING_WINDOW_MS) {
    return { status: 'pending', generationId: latestRun.generationId || '', generatedFilesHash: currentHash || '', verifiedAt: null, viewports: [] }
  }

  return { status: 'unavailable', generationId: '', generatedFilesHash: '', verifiedAt: null, viewports: [] }
}

export function verificationStatusLabel(status) {
  return {
    pending: 'Pending',
    passed: 'Passed',
    issues: 'Issues detected',
    inconclusive: 'Inconclusive',
    unavailable: 'Unavailable',
  }[status] || 'Unavailable'
}
