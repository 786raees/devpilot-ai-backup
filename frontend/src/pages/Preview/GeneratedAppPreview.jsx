import { useCallback, useEffect, useRef, useState } from 'react'
import { bundleGeneratedFrontend, createPreviewDocument } from '../../services/generatedPreviewRuntime'
import { sanitizePreviewException, sanitizePreviewRuntimeDiagnostic } from '../../services/previewErrorDiagnostics'
import { previewPageStyles as styles } from './PreviewPage.styles'

const VIEWPORTS = {
  Desktop: 'w-full',
  Tablet: 'w-[768px] max-w-full',
  Mobile: 'w-[390px] max-w-full',
}
const SELECTION_PROTOCOL_VERSION = 1
const PREVIEW_RUNTIME_PROTOCOL_VERSION = 2
const MAX_RUNTIME_DIAGNOSTICS = 8

function runtimeDiagnosticText(diagnostic) {
  return Object.entries(diagnostic || {})
    .filter(([, value]) => value !== undefined && value !== '' && value !== 0)
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n')
}

export default function GeneratedAppPreview({ files, selectedFile, mode, editorEnabled = false, design = {}, selectedElementId = '', onElementSelect, deviceViewport, initialRoute, onNavigation }) {
  const iframeRef = useRef(null)
  const messagePortRef = useRef(null)
  const messageHandlerRef = useRef(null)
  const shellRef = useRef(null)
  const initialRouteRef = useRef(initialRoute || { pathname: '/', search: '', hash: '' })
  const [localViewport, setLocalViewport] = useState('Desktop')
  const viewport = deviceViewport || localViewport
  const [bundle, setBundle] = useState(null)
  const [runtimeState, setRuntimeState] = useState('preparing')
  const [runtimeError, setRuntimeError] = useState('')
  const [runtimeDiagnostic, setRuntimeDiagnostic] = useState(null)
  const [hasImageErrors, setHasImageErrors] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [bundleRevision, setBundleRevision] = useState(0)
  const [loadedFrameKey, setLoadedFrameKey] = useState('')
  const [hoveredElement, setHoveredElement] = useState(null)
  const [selectedElement, setSelectedElement] = useState(null)
  const [overlayBoxes, setOverlayBoxes] = useState({ hover: null, selected: null })
  const [dropIndicator, setDropIndicator] = useState(null)
  const [dropIndicatorBox, setDropIndicatorBox] = useState(null)
  const runtimeStageRef = useRef('preparing generated files')
  const runtimeDiagnosticKeyRef = useRef('')
  const runtimeDiagnosticCountRef = useRef(0)
  const currentFrameTokenRef = useRef('')
  const frameKey = bundle ? `generated-${attempt}-${bundleRevision}` : `empty-${attempt}`

  const reportRuntimeDiagnostic = useCallback((value) => {
    const diagnostic = sanitizePreviewRuntimeDiagnostic(value)
    const key = JSON.stringify(diagnostic)
    if (runtimeDiagnosticCountRef.current >= MAX_RUNTIME_DIAGNOSTICS || runtimeDiagnosticKeyRef.current === key) return
    runtimeDiagnosticKeyRef.current = key
    runtimeDiagnosticCountRef.current += 1
    setRuntimeDiagnostic(diagnostic)
    setRuntimeError(runtimeDiagnosticText(diagnostic))
    setRuntimeState('error')
  }, [])

  const postFrameMessage = useCallback((message, transfer = []) => {
    const target = iframeRef.current?.contentWindow
    if (!target || !message || typeof message.type !== 'string') return
    target.postMessage({
      channel: 'devpilot-preview',
      wireVersion: PREVIEW_RUNTIME_PROTOCOL_VERSION,
      instanceId: currentFrameTokenRef.current,
      ...message,
    }, '*', transfer)
  }, [])
  useEffect(() => {
    initialRouteRef.current = initialRoute || { pathname: '/', search: '', hash: '' }
  }, [initialRoute])

  useEffect(() => {
    currentFrameTokenRef.current = frameKey
  }, [frameKey])

  useEffect(() => () => messagePortRef.current?.close(), [])
  useEffect(() => {
    if (mode !== 'code') return
    messagePortRef.current?.close()
    messagePortRef.current = null
    // The iframe is remounted when visual mode returns; clear the old frame handshake first.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoadedFrameKey('')
  }, [mode])

  useEffect(() => {
    let current = true
    const bundleAbortController = new AbortController()
    // A new generated-file set starts a new local diagnostic lifecycle.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRuntimeState('preparing')
    setRuntimeError('')
    setRuntimeDiagnostic(null)
    runtimeDiagnosticKeyRef.current = ''
    runtimeDiagnosticCountRef.current = 0
    setBundle(null)
    bundleGeneratedFrontend(files, { signal: bundleAbortController.signal }).then((result) => {
      if (current) { setBundle(result); setBundleRevision((revision) => revision + 1) }
    }).catch((error) => {
      if (!current) return
      const details = Array.isArray(error?.errors) ? error.errors.slice(0, 4).map((issue) => {
        const location = issue.location ? `generated source:${issue.location.line || 0}:${issue.location.column || 0}: ` : ''
        const safeIssue = sanitizePreviewException({ message: issue.text || 'Bundle error' })
        return `${location}${safeIssue.message}`
      }).join('\n') : ''
      reportRuntimeDiagnostic({ category: 'compilation', stage: 'frontend bundling', message: details || error?.message || 'The generated frontend could not be prepared.' })
    })
    return () => {
      current = false
      bundleAbortController.abort()
    }
  }, [files, attempt, reportRuntimeDiagnostic])

  useEffect(() => {
    function handleRuntimeMessage(event, transport = 'window') {
      const data = event.data
      if (transport === 'window' && event.source !== iframeRef.current?.contentWindow) return
      if (!data || data.channel !== 'devpilot-preview' || data.wireVersion !== PREVIEW_RUNTIME_PROTOCOL_VERSION || data.instanceId !== currentFrameTokenRef.current || typeof data.type !== 'string') return
      if (!['stage', 'DEV_PILOT_PREVIEW_READY', 'ready', 'DEV_PILOT_PREVIEW_ERROR', 'error', 'csp-error', 'image-error', 'ELEMENT_HOVERED', 'ELEMENT_SELECTED', 'ELEMENT_SELECTION_GEOMETRY', 'ELEMENT_SELECTION_CLEARED', 'ELEMENT_TEXT_EDIT_STARTED', 'ELEMENT_TEXT_EDIT_COMMITTED', 'ELEMENT_TEXT_EDIT_CANCELLED', 'ELEMENT_DRAG_STARTED', 'ELEMENT_DRAG_OVER', 'ELEMENT_DRAG_CANCELLED', 'ELEMENT_LAYOUT_COMMITTED', 'ELEMENT_LAYOUT_MOVE_REQUESTED', 'DEV_PILOT_PREVIEW_NAVIGATION'].includes(data.type)) return
      if (data.type === 'DEV_PILOT_PREVIEW_NAVIGATION') {
        const route = data.route
        if (route && typeof route.pathname === 'string' && route.pathname.startsWith('/') && !route.pathname.startsWith('//') && route.pathname.length <= 500 && typeof route.search === 'string' && route.search.length <= 1000 && typeof route.hash === 'string' && route.hash.length <= 1000) onNavigation?.(route)
        return
      }
      if (data.type === 'stage') runtimeStageRef.current = typeof data.stage === 'string' ? data.stage.slice(0, 120) : 'iframe runtime'
      if (data.type === 'DEV_PILOT_PREVIEW_READY' || data.type === 'ready') { runtimeStageRef.current = 'runtime-ready'; setRuntimeState('ready'); setRuntimeError(''); setRuntimeDiagnostic(null) }
      if (data.type === 'DEV_PILOT_PREVIEW_ERROR' || data.type === 'error') {
        runtimeStageRef.current = data.stage || runtimeStageRef.current || 'iframe module evaluation'
        reportRuntimeDiagnostic({
          category: data.errorType === 'unhandled-rejection' ? 'unhandled-rejection' : data.errorType === 'resource-load' ? 'resource-load' : data.errorType === 'csp' ? 'csp' : 'runtime',
          stage: runtimeStageRef.current,
          name: data.errorName,
          message: data.message || 'The application encountered a runtime error.',
          filename: data.filename,
          line: data.line,
          column: data.column,
          stack: data.stack,
        })
      }
      if (data.type === 'csp-error') reportRuntimeDiagnostic({ category: 'csp', stage: runtimeStageRef.current, message: `Iframe Content Security Policy blocked a resource (${data.directive || 'unknown directive'}).` })
      if (data.type === 'image-error') setHasImageErrors(true)
      if (editorEnabled && ['ELEMENT_HOVERED', 'ELEMENT_SELECTED', 'ELEMENT_SELECTION_GEOMETRY', 'ELEMENT_SELECTION_CLEARED', 'ELEMENT_TEXT_EDIT_STARTED', 'ELEMENT_TEXT_EDIT_COMMITTED', 'ELEMENT_TEXT_EDIT_CANCELLED', 'ELEMENT_DRAG_STARTED', 'ELEMENT_DRAG_OVER', 'ELEMENT_DRAG_CANCELLED', 'ELEMENT_LAYOUT_COMMITTED', 'ELEMENT_LAYOUT_MOVE_REQUESTED'].includes(data.type)) {
        if (data.protocol !== SELECTION_PROTOCOL_VERSION) return
        const element = data.element
        if (data.type === 'ELEMENT_SELECTION_CLEARED') {
          setHoveredElement(null); setSelectedElement(null); setDropIndicator(null); setDropIndicatorBox(null); onElementSelect?.(null, data.type)
        } else if (data.type === 'ELEMENT_DRAG_OVER') {
          const indicator = data.dropIndicator
          if (indicator && [indicator.x, indicator.y, indicator.width, indicator.height].every(Number.isFinite)) setDropIndicator({ rect: indicator, viewport: data.viewport })
          else { setDropIndicator(null); setDropIndicatorBox(null) }
        } else if (data.type === 'ELEMENT_DRAG_STARTED') setDropIndicator(null)
        else if (data.type === 'ELEMENT_DRAG_CANCELLED') { setDropIndicator(null); setDropIndicatorBox(null) }
        else if (element && typeof element.path === 'string' && element.path.length < 1200 && typeof element.tagName === 'string' && element.tagName.length < 20 && element.rect && [element.rect.x, element.rect.y, element.rect.width, element.rect.height].every(Number.isFinite)) {
          const selectionElement = { ...element, ...(typeof data.content === 'string' ? { content: data.content, textPreview: data.content.slice(0, 500) } : {}), ...(Array.isArray(data.siblingLayouts) ? { siblingLayouts: data.siblingLayouts } : {}), ...(data.transaction && typeof data.transaction === 'object' ? { layoutTransaction: data.transaction } : {}) }
          if (data.type === 'ELEMENT_HOVERED') setHoveredElement(element)
          else { setSelectedElement(selectionElement); onElementSelect?.(selectionElement, data.type === 'ELEMENT_SELECTION_GEOMETRY' ? 'ELEMENT_SELECTED' : data.type); if (data.type === 'ELEMENT_LAYOUT_COMMITTED') { setDropIndicator(null); setDropIndicatorBox(null) } }
        }
      }
    }
    messageHandlerRef.current = handleRuntimeMessage
    return () => { messageHandlerRef.current = null }
  }, [editorEnabled, onElementSelect, onNavigation, reportRuntimeDiagnostic])

  useEffect(() => {
    function updateOverlay() {
      const shell = shellRef.current
      const frame = iframeRef.current
      if (!shell || !frame || !editorEnabled || mode === 'code') {
        setOverlayBoxes({ hover: null, selected: null }); setDropIndicator(null); setDropIndicatorBox(null)
        return
      }
      const shellRect = shell.getBoundingClientRect()
      const frameRect = frame.getBoundingClientRect()
      const toBox = (element) => {
        if (!element?.rect || !element.viewport?.width || !element.viewport?.height) return null
        const scaleX = frameRect.width / element.viewport.width
        const scaleY = frameRect.height / element.viewport.height
        return {
          left: frameRect.left - shellRect.left + element.rect.x * scaleX,
          top: frameRect.top - shellRect.top + element.rect.y * scaleY,
          width: Math.max(0, element.rect.width * scaleX),
          height: Math.max(0, element.rect.height * scaleY),
        }
      }
      setOverlayBoxes({ hover: toBox(hoveredElement), selected: toBox(selectedElement) })
      if (dropIndicator?.rect && dropIndicator.viewport?.width && dropIndicator.viewport?.height) {
        const scaleX = frameRect.width / dropIndicator.viewport.width
        const scaleY = frameRect.height / dropIndicator.viewport.height
        setDropIndicatorBox({
          left: frameRect.left - shellRect.left + dropIndicator.rect.x * scaleX,
          top: frameRect.top - shellRect.top + dropIndicator.rect.y * scaleY,
          width: Math.max(2, dropIndicator.rect.width * scaleX),
          height: Math.max(2, dropIndicator.rect.height * scaleY),
        })
      } else setDropIndicatorBox(null)
    }
    updateOverlay()
    window.addEventListener('resize', updateOverlay)
    window.addEventListener('scroll', updateOverlay, true)
    const resizeObserver = typeof ResizeObserver === 'function' && shellRef.current
      ? new ResizeObserver(updateOverlay)
      : null
    resizeObserver?.observe(shellRef.current)
    return () => {
      window.removeEventListener('resize', updateOverlay)
      window.removeEventListener('scroll', updateOverlay, true)
      resizeObserver?.disconnect()
    }
  }, [editorEnabled, hoveredElement, selectedElement, mode, frameKey, loadedFrameKey, viewport, dropIndicator])

  useEffect(() => {
    if (!bundle || loadedFrameKey !== frameKey || !iframeRef.current?.contentWindow) return
    runtimeStageRef.current = 'waiting for sandbox frame'
    setRuntimeState('preparing')
    postFrameMessage({ type: 'render', js: bundle.js, css: bundle.css, title: bundle.title, assets: bundle.assets, imports: bundle.imports, dependencies: bundle.dependencyRequests, design, selectionMode: editorEnabled, initialRoute: initialRouteRef.current })
    const timer = window.setTimeout(() => {
      setRuntimeState((state) => {
        if (state !== 'ready' && state !== 'error') {
          reportRuntimeDiagnostic({ category: 'loading', stage: runtimeStageRef.current, message: `The isolated iframe did not finish during ${runtimeStageRef.current}. Check iframe module loading and CSP diagnostics.` })
          return 'error'
        }
        return state
      })
    }, 28000)
    return () => window.clearTimeout(timer)
  // The separate editor-state effect applies design changes without rebuilding the frame.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bundle, frameKey, loadedFrameKey, editorEnabled, postFrameMessage, reportRuntimeDiagnostic])

  useEffect(() => {
    if (!iframeRef.current?.contentWindow || loadedFrameKey !== frameKey) return
    if (editorEnabled) postFrameMessage({ type: 'selection-mode', enabled: true })
    postFrameMessage({ type: 'APPLY_EDITOR_STATE', editorState: design })
    if (editorEnabled && selectedElementId) postFrameMessage({ type: 'RESELECT_ELEMENT', elementId: selectedElementId })
    if (editorEnabled) postFrameMessage({ type: 'selection-refresh' })
  }, [editorEnabled, design, selectedElementId, frameKey, loadedFrameKey, postFrameMessage])

  const documentSource = bundle ? createPreviewDocument(bundle.imports, bundle.rootId, frameKey) : createPreviewDocument({}, 'root', frameKey)

  return <div className={styles.previewStage}>
    <div className={styles.previewToolbar}>
      {mode === 'preview' ? <div className={styles.deviceControls} aria-label="Preview device size">{Object.keys(VIEWPORTS).map((name) => <button type="button" key={name} onClick={() => setLocalViewport(name)} aria-pressed={viewport === name} className={`${styles.deviceButton} ${viewport === name ? styles.deviceButtonActive : ''}`}>{name}</button>)}</div> : <span className={styles.fileNameMode}>{selectedFile?.path || 'No generated file selected'}</span>}
      {mode === 'preview' && runtimeState === 'error' && <button type="button" className={styles.retryButton} onClick={() => { setRuntimeState('preparing'); setRuntimeError(''); setRuntimeDiagnostic(null); runtimeDiagnosticKeyRef.current = ''; runtimeDiagnosticCountRef.current = 0; setHasImageErrors(false); setBundle(null); setLoadedFrameKey(''); setAttempt((value) => value + 1) }}>Retry preview</button>}
    </div>

    {mode === 'code' ? <div className={styles.sourceInspection}>
      {selectedFile ? <><header className={styles.selectedHeader}><div className="min-w-0"><h2 className={styles.selectedHeading}>{selectedFile.path}</h2></div><span className={styles.language}>{selectedFile.language || 'text'}</span></header><div className={styles.codeScroll}><pre className={styles.code}><code>{selectedFile.content || ''}</code></pre></div></> : <div className={styles.emptyCode}>Select a generated file from the project files list.</div>}
    </div> : <div className={styles.responsiveFrameStage}>
      <div ref={shellRef} className={`${styles.responsiveFrameShell} ${VIEWPORTS[viewport]}`}>
        <iframe
          key={frameKey}
          ref={iframeRef}
          title={editorEnabled ? 'Editable isolated generated application' : 'Isolated generated application preview'}
          className={styles.generatedFrame}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={documentSource}
          onError={() => reportRuntimeDiagnostic({ category: 'loading', stage: 'iframe loading', message: 'The isolated Preview iframe could not be loaded.' })}
          onLoad={() => {
            setHoveredElement(null)
            setSelectedElement(null)
            setOverlayBoxes({ hover: null, selected: null })
            setDropIndicator(null)
            setDropIndicatorBox(null)
            runtimeStageRef.current = bundle ? 'waiting for preview runtime startup' : 'waiting for generated bundle'
            messagePortRef.current?.close()
            const channel = new MessageChannel()
            channel.port1.onmessage = (event) => messageHandlerRef.current?.(event, 'port')
            channel.port1.start()
            messagePortRef.current = channel.port1
            postFrameMessage({ type: 'INIT_RUNTIME_CHANNEL' }, [channel.port2])
            setLoadedFrameKey(frameKey)
          }}
        />
        <div className="pointer-events-none absolute inset-0 z-20" aria-hidden="true">
          {overlayBoxes.hover && (!selectedElement || hoveredElement?.path !== selectedElement.path) && <div className="absolute border border-[#8b80ff] bg-[#8b80ff]/10" style={overlayBoxes.hover} />}
          {overlayBoxes.selected && <div className="absolute border-2 border-[#6d5dfc] shadow-[0_0_0_1px_rgba(255,255,255,0.8)]" style={overlayBoxes.selected} />}
          {dropIndicatorBox && <div className="absolute rounded-full bg-[#6d5dfc] shadow-[0_0_0_2px_rgba(255,255,255,0.9)]" style={dropIndicatorBox} />}
        </div>
        {runtimeState === 'preparing' && <div className={styles.runtimeOverlay} role="status" aria-live="polite"><span className={styles.spinner} />Preparing preview…</div>}
        {runtimeState === 'error' && <div className={styles.runtimeError} role="alert"><p className={styles.runtimeErrorTitle}>{runtimeDiagnostic?.category === 'compilation' ? 'Preview compilation failed' : runtimeDiagnostic?.category === 'loading' ? 'Preview loading failed' : 'Preview runtime error'}</p><p className={styles.runtimeErrorCopy}>The generated frontend could not run in the isolated preview. Its source files remain available in Code.</p><button type="button" onClick={() => setDetailsOpen((open) => !open)} className={styles.detailsButton} aria-expanded={detailsOpen}>{detailsOpen ? 'Hide details' : 'Show details'}</button>{detailsOpen && <pre className={styles.runtimeDetails}>{runtimeError}</pre>}</div>}
      </div>
      <p className={styles.runtimeNote}>Runs in a sandboxed frame. {runtimeState === 'ready' ? 'Preview runtime is ready; no runtime errors are currently detected.' : 'Network requests from generated code are blocked; remote images and fonts are allowed.'}{hasImageErrors ? ' One or more images could not be loaded; failed images are outlined.' : ''}</p>
    </div>}
  </div>
}
