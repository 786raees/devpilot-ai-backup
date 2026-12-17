export const FRAME_EVIDENCE_TIMEOUT_MS = 2_000

export async function collectFrameEvidence(frame, timeout = FRAME_EVIDENCE_TIMEOUT_MS) {
  let timer
  try {
    return await Promise.race([
      frame.evaluate(() => {
    const MAX_MATCHES = 8
    const MAX_ANCESTORS = 6
    const viewport = { width: window.innerWidth, height: window.innerHeight }

    function bounded(value, limit = 240) {
      return String(value || '').slice(0, limit)
    }

    function finite(value) {
      return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0
    }

    function rectData(rect) {
      return {
        x: finite(rect.x),
        y: finite(rect.y),
        width: finite(rect.width),
        height: finite(rect.height),
        right: finite(rect.right),
        bottom: finite(rect.bottom),
      }
    }

    function intersection(rect, boundary) {
      const left = Math.max(rect.left, boundary.left)
      const top = Math.max(rect.top, boundary.top)
      const right = Math.min(rect.right, boundary.right)
      const bottom = Math.min(rect.bottom, boundary.bottom)
      return { x: finite(left), y: finite(top), width: finite(Math.max(0, right - left)), height: finite(Math.max(0, bottom - top)) }
    }

    function measure(node, role, selector, matchCount, visibleMatchCount) {
      const rect = node.getBoundingClientRect()
      const style = getComputedStyle(node)
      const viewportRect = { left: 0, top: 0, right: viewport.width, bottom: viewport.height }
      const viewportIntersection = intersection(rect, viewportRect)
      const visible = style.display !== 'none'
        && style.visibility !== 'hidden'
        && Number(style.opacity || 1) > 0
        && rect.width > 0
        && rect.height > 0
      const ancestors = []
      let current = node.parentElement
      let clippedByAncestor = false
      while (current && current !== document.documentElement && ancestors.length < MAX_ANCESTORS) {
        const ancestorStyle = getComputedStyle(current)
        const overflow = `${ancestorStyle.overflowX} ${ancestorStyle.overflowY}`
        if (/(?:hidden|clip|auto|scroll)/i.test(overflow)) {
          const ancestorRect = current.getBoundingClientRect()
          const visibleIntersection = intersection(rect, ancestorRect)
          const clipped = visibleIntersection.width < rect.width || visibleIntersection.height < rect.height
          clippedByAncestor ||= clipped
          ancestors.push({
            tagName: current.tagName.toLowerCase(),
            id: bounded(current.id, 120),
            className: bounded(typeof current.className === 'string' ? current.className : '', 160),
            rect: rectData(ancestorRect),
            overflowX: ancestorStyle.overflowX,
            overflowY: ancestorStyle.overflowY,
            clipsElement: clipped,
          })
        }
        current = current.parentElement
      }

      const evidence = {
        role,
        selector,
        matchCount,
        visibleMatchCount,
        status: visible ? 'visible' : 'not-visible',
        tagName: node.tagName.toLowerCase(),
        id: bounded(node.id, 120),
        className: bounded(typeof node.className === 'string' ? node.className : '', 160),
        text: bounded(node.textContent?.trim(), 300),
        rect: rectData(rect),
        viewportIntersection,
        intersectsViewport: viewportIntersection.width > 0 && viewportIntersection.height > 0,
        clippedByAncestor,
        computed: {
          display: style.display,
          visibility: style.visibility,
          opacity: style.opacity,
          position: style.position,
          width: style.width,
          height: style.height,
          overflowX: style.overflowX,
          overflowY: style.overflowY,
          objectFit: style.objectFit,
          objectPosition: style.objectPosition,
          color: style.color,
          backgroundColor: style.backgroundColor,
          backgroundImage: bounded(style.backgroundImage, 500),
        },
        ancestors,
      }

      if (node.tagName.toLowerCase() === 'img') {
        evidence.image = {
          currentSrc: bounded(node.currentSrc || node.src, 2000),
          naturalWidth: Number(node.naturalWidth) || 0,
          naturalHeight: Number(node.naturalHeight) || 0,
          renderedWidth: finite(rect.width),
          renderedHeight: finite(rect.height),
          complete: node.complete === true,
        }
      }
      return evidence
    }

    function collectRole(root, role, selectors) {
      for (const selector of selectors) {
        let nodes = []
        try {
          nodes = [...root.querySelectorAll(selector)].slice(0, MAX_MATCHES)
        } catch {
          continue
        }
        if (!nodes.length) continue
        const visibleNodes = nodes.filter((node) => {
          const style = getComputedStyle(node)
          const rect = node.getBoundingClientRect()
          return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
        })
        const node = visibleNodes[0] || nodes[0]
        return measure(node, role, selector, nodes.length, visibleNodes.length)
      }
      return { role, status: 'not-found', matchCount: 0, visibleMatchCount: 0 }
    }

    const rootNode = document.getElementById('root')
    const hero = collectRole(document, 'hero', [
      '[data-hero]',
      '[data-section="hero"]',
      '#hero',
      '.hero',
      'section[aria-label*="hero" i]',
    ])
    const heroRoot = hero.status === 'not-found' ? document : document.querySelector(hero.selector)
    const root = heroRoot || document
    const navigation = collectRole(document, 'navigation', [
      'nav',
      '[role="navigation"]',
      '[aria-label*="navigation" i]',
    ])
    const roles = [
      hero,
      collectRole(root, 'heading', ['h1', '[role="heading"]']),
      collectRole(root, 'image', ['img', 'picture img']),
      collectRole(root, 'cta', ['button', 'a[href]', '[role="button"]']),
    ]

    const documentWidth = Math.max(document.documentElement?.scrollWidth || 0, document.body?.scrollWidth || 0)
    const documentHeight = Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0)
    return {
      mount: {
        rootExists: Boolean(rootNode),
        rootChildCount: rootNode?.childNodes?.length || 0,
      },
      frameViewport: { width: viewport.width, height: viewport.height, devicePixelRatio: window.devicePixelRatio || 1 },
      documentOverflow: {
        scrollWidth: documentWidth,
        clientWidth: document.documentElement?.clientWidth || viewport.width,
        scrollHeight: documentHeight,
        clientHeight: document.documentElement?.clientHeight || viewport.height,
        horizontal: documentWidth > (document.documentElement?.clientWidth || viewport.width) + 1,
        vertical: documentHeight > (document.documentElement?.clientHeight || viewport.height) + 1,
      },
      navigation,
      roles,
      imageCount: document.images.length,
      failedImageCount: [...document.images].filter((image) => image.complete && image.naturalWidth === 0).length,
      }
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Frame evidence collection timed out after ${timeout} ms`)), timeout)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
