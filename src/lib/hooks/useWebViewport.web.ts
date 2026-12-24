import {useEffect} from 'react'

import {logger} from '#/logger'
import {useShellLayout} from '#/state/shell/shell-layout'

export function viewportEdges(
  layoutHeight: number,
  viewport: {height: number; offsetTop: number; scale: number} | undefined,
  editing: boolean,
  boundary?: {scrollY: number; maxScrollY: number},
  fixedBottom = layoutHeight,
) {
  if (!viewport) return {top: 0, bottom: 0}
  const {height, offsetTop, scale} = viewport
  if (
    ![layoutHeight, height, offsetTop, scale, fixedBottom].every(
      Number.isFinite,
    ) ||
    layoutHeight <= 0 ||
    height <= 0 ||
    scale <= 0 ||
    fixedBottom <= 0
  )
    throw new Error('Invalid visual viewport geometry')
  // Let pinch panning and the keyboard retain browser-owned layout behavior.
  if (scale !== 1) return {top: 0, bottom: 0}
  if (editing && layoutHeight - height > 150)
    return {top: 0, bottom: fixedBottom - layoutHeight}
  let top = offsetTop
  if (boundary) {
    const {scrollY, maxScrollY} = boundary
    // Elastic translation is not Safari chrome's independent height divergence.
    if (top < 0 && (scrollY <= 0 || scrollY >= maxScrollY)) top = 0
    if (top > 0 && scrollY > maxScrollY)
      top -= Math.min(top, scrollY - maxScrollY)
  }
  return {top, bottom: fixedBottom - top - height}
}

export function useWebViewport() {
  const {footerHeight} = useShellLayout()
  useEffect(() => {
    const viewport = window.visualViewport
    const root = document.documentElement
    let frame = 0
    let repaintFrame = 0
    let wasHidden = false
    let settling: ReturnType<typeof setTimeout>[] = []
    let reportedInvalid = false
    const update = () => {
      frame = 0
      if (document.visibilityState === 'hidden') return
      const active = document.activeElement
      const editing =
        active instanceof HTMLElement &&
        (active.matches('input, textarea') || active.isContentEditable)
      const footer = document.querySelector<HTMLElement>(
        '[data-testid="mobileBottomBar"]',
      )
      let edges
      try {
        const standalone =
          window.matchMedia('(display-mode: standalone)').matches ||
          ('standalone' in navigator && navigator.standalone === true)
        const layoutHeight = standalone ? window.innerHeight : root.clientHeight
        const visualViewport = window.visualViewport
        const standaloneShell =
          standalone && visualViewport?.scale === 1 && !editing
        const shellViewport = standaloneShell
          ? {height: layoutHeight, offsetTop: 0, scale: 1}
          : visualViewport
        const maxScrollY = Math.max(0, root.scrollHeight - root.clientHeight)
        const elastic = window.scrollY < 0 || window.scrollY > maxScrollY
        let fixedBottom = standaloneShell ? layoutHeight : root.clientHeight
        if (footer?.getClientRects().length && !elastic) {
          const style = getComputedStyle(footer)
          const translation =
            style.transform === 'none'
              ? 0
              : new DOMMatrixReadOnly(style.transform).m42
          // Undo our inset and the hide animation, not the browser's fixed-layer offset.
          fixedBottom =
            footer.getBoundingClientRect().bottom +
            parseFloat(style.bottom) -
            translation
        }
        edges = viewportEdges(
          layoutHeight,
          shellViewport ?? undefined,
          editing,
          {
            scrollY: window.scrollY,
            maxScrollY,
          },
          fixedBottom,
        )
        if (standaloneShell && !elastic) {
          const header = document.querySelector<HTMLElement>(
            '[data-testid="mobileHomeHeader"]',
          )
          if (header?.getClientRects().length) {
            const headerStyle = getComputedStyle(header)
            const currentTop = parseFloat(headerStyle.top) || 0
            const fixedTop = header.getBoundingClientRect().top - currentTop
            if (Number.isFinite(fixedTop) && fixedTop < -1) {
              edges = {...edges, top: -fixedTop}
            }
          }
        }
      } catch (error) {
        if (!reportedInvalid) {
          logger.error('Could not position web shell: invalid viewport', {
            safeMessage: error,
          })
          reportedInvalid = true
        }
        return
      }
      reportedInvalid = false
      root.style.setProperty('--skyanchor-viewport-top', `${edges.top}px`)
      root.style.setProperty('--skyanchor-viewport-bottom', `${edges.bottom}px`)
      if (footer?.getClientRects().length) {
        const height = footer.getBoundingClientRect().height
        if (
          Number.isFinite(height) &&
          height > 0 &&
          footerHeight.get() !== height
        )
          footerHeight.set(height)
      }
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    const stopSettling = () => {
      for (const timer of settling) clearTimeout(timer)
      settling = []
    }
    const reconcile = (event?: Event) => {
      stopSettling()
      // A suspended frame or the first restored viewport reading may be stale.
      cancelAnimationFrame(frame)
      frame = 0
      if (document.visibilityState === 'hidden') {
        wasHidden = true
        return
      }
      const returned =
        wasHidden || Boolean(event && 'persisted' in event && event.persisted)
      wasHidden = false
      const standalone =
        window.matchMedia('(display-mode: standalone)').matches ||
        ('standalone' in navigator && navigator.standalone === true)
      if (
        returned &&
        standalone &&
        typeof document.getElementById === 'function'
      ) {
        const appRoot = document.getElementById('root')
        if (appRoot) {
          cancelAnimationFrame(repaintFrame)
          // Force WebKit to re-composite #root if it dropped the backing store while in SFSafariViewController.
          appRoot.style.opacity = '0.9999'
          void appRoot.offsetHeight
          repaintFrame = requestAnimationFrame(() => {
            repaintFrame = 0
            appRoot.style.opacity = ''
          })
        }
      }
      update()
      settling = [50, 150, 300, 600, 1000, 1500].map(delay =>
        setTimeout(schedule, delay),
      )
    }
    reconcile()
    const resizeObserver = new ResizeObserver(schedule)
    resizeObserver.observe(root)
    viewport?.addEventListener('resize', schedule)
    viewport?.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, {passive: true})
    window.addEventListener('pageshow', reconcile)
    window.addEventListener('focus', reconcile)
    document.addEventListener('focusin', schedule)
    document.addEventListener('focusout', schedule)
    document.addEventListener('visibilitychange', reconcile)
    return () => {
      stopSettling()
      cancelAnimationFrame(frame)
      cancelAnimationFrame(repaintFrame)
      resizeObserver.disconnect()
      viewport?.removeEventListener('resize', schedule)
      viewport?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('pageshow', reconcile)
      window.removeEventListener('focus', reconcile)
      document.removeEventListener('focusin', schedule)
      document.removeEventListener('focusout', schedule)
      document.removeEventListener('visibilitychange', reconcile)
      root.style.removeProperty('--skyanchor-viewport-top')
      root.style.removeProperty('--skyanchor-viewport-bottom')
    }
  }, [footerHeight])
}
