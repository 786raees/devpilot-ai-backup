import { useCallback, useEffect, useState } from 'react'
import { getProjectGenerationRuns } from '../../services/projectService'
import { hashGeneratedFiles, selectBrowserVerificationState, verificationStatusLabel } from '../../services/browserVerification'

const REFRESH_INTERVAL_MS = 5000

const ISSUE_COPY = {
  BROWSER_VIEWPORT_ERROR: 'The verifier could not complete this viewport.',
  BROWSER_HORIZONTAL_OVERFLOW: 'Horizontal overflow was detected.',
  BROWSER_FAILED_IMAGES: 'One or more images failed to load.',
  BROWSER_LAYOUT_BOUNDS: 'A layout element crossed the visible viewport bounds.',
  BROWSER_NAVIGATION_UNAVAILABLE: 'The primary navigation was not visible.',
  BROWSER_PRIMARY_CTA_UNAVAILABLE: 'The primary call to action was not visible.',
  BROWSER_RUNTIME_ERRORS: 'The preview reported a runtime error.',
  BROWSER_CONSOLE_ERRORS: 'The browser reported a console error.',
  BROWSER_FAILED_REQUESTS: 'A preview request failed.',
  BROWSER_RESPONSE_FAILURES: 'A preview response returned an error.',
  BROWSER_PREVIEW_NOT_MOUNTED: 'The generated application did not mount in the preview.',
}

function formatVerifiedAt(value) {
  const timestamp = Date.parse(value || '')
  if (!Number.isFinite(timestamp)) return ''
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(timestamp)
}

function viewportName(value) {
  return typeof value?.name === 'string' && value.name.trim() ? value.name : 'Viewport'
}

function BrowserVerificationViewport({ viewport }) {
  const issueCodes = Array.isArray(viewport?.issueCodes) ? viewport.issueCodes : []
  return (
    <div className="min-w-0 rounded-lg border border-dp-border bg-white px-3 py-2">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] font-semibold text-dp-black">{viewportName(viewport)}</span>
        <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-dp-muted">
          {verificationStatusLabel(viewport?.outcome === 'passed' ? 'passed' : viewport?.outcome === 'advisory' ? 'issues' : 'inconclusive')}
        </span>
      </div>
      {issueCodes.length > 0 && (
        <ul className="m-0 mt-1.5 grid gap-1 pl-4 text-[10px] leading-4 text-dp-muted">
          {issueCodes.slice(0, 4).map((code) => <li key={code}>{ISSUE_COPY[code] || 'A browser verification issue was recorded.'}</li>)}
        </ul>
      )}
    </div>
  )
}

export default function BrowserVerificationStatus({ project }) {
  const projectId = project?._id || project?.id || ''
  const [state, setState] = useState({ status: 'unavailable', viewports: [] })

  const refresh = useCallback(async () => {
    if (!projectId) return
    try {
      const [currentHash, response] = await Promise.all([
        hashGeneratedFiles(project?.generatedFiles),
        getProjectGenerationRuns(projectId),
      ])
      setState(selectBrowserVerificationState({ project, runs: response?.runs, currentHash }))
    } catch {
      setState({ status: 'unavailable', viewports: [] })
    }
  }, [project, projectId])

  useEffect(() => {
    let disposed = false
    if (project?.generationStatus === 'generating') {
      return () => { disposed = true }
    }
    const run = async () => {
      if (disposed) return
      await refresh()
      if (disposed) return
    }
    void run()
    return () => { disposed = true }
  }, [project?.generationClientRequestId, project?.generationStatus, refresh])

  useEffect(() => {
    if (project?.generationStatus === 'generating' || state.status !== 'pending') return undefined
    const timer = window.setInterval(() => { void refresh() }, REFRESH_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [project?.generationStatus, refresh, state.status])

  const displayState = project?.generationStatus === 'generating'
    ? { status: 'pending', generationId: project?.generationClientRequestId || '', generatedFilesHash: '', verifiedAt: null, viewports: [] }
    : state
  const label = verificationStatusLabel(displayState.status)
  const verifiedAt = formatVerifiedAt(displayState.verifiedAt)
  const statusCopy = displayState.status === 'pending'
    ? 'Post-generation browser verification is still being reconciled.'
    : displayState.status === 'passed'
      ? 'Desktop and Mobile preview checks completed without reported issues.'
      : displayState.status === 'issues'
        ? 'The checks are advisory; generation remains complete while these findings are available for review.'
        : displayState.status === 'inconclusive'
          ? 'The verifier could not establish a conclusive result.'
          : 'No current persisted browser-verification result is available.'

  return (
    <section className="border-b border-dp-border bg-dp-page px-4 py-3" aria-label="Post-generation browser verification">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="m-0 text-[10px] font-semibold uppercase tracking-[0.12em] text-dp-muted">Post-generation browser verification</p>
          <p className="m-0 mt-1 text-[12px] font-semibold text-dp-black">{label}</p>
        </div>
        {verifiedAt && <span className="text-[10px] text-dp-muted">Last verified {verifiedAt}</span>}
      </div>
      <p className="m-0 mt-1 text-[11px] leading-5 text-dp-muted">{statusCopy} This is separate from live Preview iframe diagnostics.</p>
      {displayState.viewports?.length > 0 && (
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {displayState.viewports.map((viewport) => <BrowserVerificationViewport key={viewport.name} viewport={viewport} />)}
        </div>
      )}
    </section>
  )
}
