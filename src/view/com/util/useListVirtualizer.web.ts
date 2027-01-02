import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react'

/** Height assumed for a row until this list has measured any of its rows. */
const DEFAULT_ESTIMATED_ROW_HEIGHT = 200
/** How far past each edge of the viewport the window extends, in viewports. */
const TOP_OVERSCAN = 2.0
const BOTTOM_OVERSCAN = 1.5
/**
 * The window is only moved once the viewport gets this close to one of its
 * edges, in viewports, so scrolling re-renders in chunks rather than per row.
 */
const MIN_OVERSCAN = 0.5
const HEIGHT_CACHE_LIMIT = 5000
/**
 * Maximum synchronous range transitions allowed inside a single layout commit
 * flush before pausing until scroll/resize settles, preventing React error #185.
 */
const MAX_SYNC_RECOMPUTES = 3

/**
 * Measured row heights by item key, shared by every list and kept across
 * unmounts. A screen evicted from the web stack cache remounts and has its
 * window `scrollY` restored a frame later, which only lands in the right place
 * if the rows it hasn't mounted yet are already the right size.
 */
const heightCache = new Map<string, {width: number; height: number}>()

function cacheHeight(key: string, width: number, height: number) {
  heightCache.delete(key)
  heightCache.set(key, {width, height})
  if (heightCache.size > HEIGHT_CACHE_LIMIT) {
    const oldest = heightCache.keys().next().value
    if (oldest !== undefined) heightCache.delete(oldest)
  }
}

/**
 * Plain text is shared only within the same viewer and moderation context.
 * A row key alone cannot establish that its old text is still permitted.
 */
const textCaches = new WeakMap<object, Map<string, string>>()

function cacheText(scope: object, key: string, text: string) {
  let textCache = textCaches.get(scope)
  if (!textCache) {
    textCache = new Map()
    textCaches.set(scope, textCache)
  }
  textCache.delete(key)
  textCache.set(key, text)
  if (textCache.size > HEIGHT_CACHE_LIMIT) {
    const oldest = textCache.keys().next().value
    if (oldest !== undefined) textCache.delete(oldest)
  }
}

/**
 * The row's text. Adjacent text nodes are kept together, as find-in-page sees
 * them, so words split across inline elements (links, emoji) still match.
 */
function snapshotText(node: HTMLElement) {
  return node.textContent ?? ''
}

let supportsFindInPage: boolean | undefined

/**
 * Whether find-in-page searches `hidden="until-found"` content (Chrome 102,
 * Firefox 139, Safari 26.2). Older browsers treat it as plain `hidden`, i.e.
 * `display: none`, which would collapse the placeholders' height.
 */
function canFindHiddenText() {
  if (supportsFindInPage === undefined) {
    supportsFindInPage =
      typeof document !== 'undefined' && 'onbeforematch' in document.body
  }
  return supportsFindInPage
}

export type ListPlaceholder = {key: string; height: number; text: string}

let supportsScrollAnchoring: boolean | undefined

/**
 * Whether the browser keeps content in place for us when rows above the
 * viewport change size. Safari only has scroll anchoring from 27, and some
 * screens (e.g. Profile) opt out with `overflow-anchor: none`.
 */
function hasNativeScrollAnchoring(node: HTMLElement) {
  supportsScrollAnchoring ??=
    typeof CSS !== 'undefined' && CSS.supports('overflow-anchor', 'auto')
  if (!supportsScrollAnchoring) return false
  for (let el: HTMLElement | null = node; el; el = el.parentElement) {
    if (getComputedStyle(el).overflowAnchor === 'none') return false
  }
  return true
}

/** A row is in a `display: none` tree, e.g. a hidden tab or stack screen. */
function isHidden(node: Element) {
  return (
    typeof node.getClientRects !== 'function' ||
    node.getClientRects().length === 0
  )
}

type Range = {start: number; end: number; startKey: string | undefined}

/**
 * Windowing for the web `List`. Renders the rows near the viewport between
 * two spacers that stand in for the rest, so the page keeps its full height.
 * Works against either the window or a scrolling container.
 */
export function useListVirtualizer({
  enabled,
  keys,
  initialNumToRender = 10,
  scrollRootRef,
  isActive,
  textCacheScope,
  anchorKey,
}: {
  enabled: boolean
  keys: string[]
  initialNumToRender?: number
  /** The scrolling container, or null when the list scrolls the window. */
  scrollRootRef: React.RefObject<HTMLElement | null> | null
  /** Whether the list is visible and should follow scroll events. */
  isActive: boolean
  /** Stable viewer/moderation identity, or an instance-local scope if omitted. */
  textCacheScope?: object
  /**
   * Optional row key that must remain inside the rendered window across a
   * synchronous list update (for example prepending posts above a pinned post)
   * until the viewport scrolls to it.
   */
  anchorKey?: string
}) {
  const instanceTextScope = useRef({})
  const scope = textCacheScope ?? instanceTextScope.current
  const itemCount = keys.length
  const markerRef = useRef<HTMLElement | null>(null)
  const pinnedKeyRef = useRef<string | undefined>(anchorKey)
  const anchorKeyRef = useRef<string | undefined>(anchorKey)
  anchorKeyRef.current = anchorKey
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() =>
    seedHeights(new Map(), keys, undefined),
  )
  const [textState, setTextState] = useState(() => ({
    scope,
    texts: seedTexts(new Map(), keys, scope),
  }))
  let texts = textState.texts
  if (textState.scope !== scope) {
    texts = seedTexts(new Map(), keys, scope)
    setTextState({scope, texts})
  }
  /** Null until the window has been computed against the real viewport. */
  const [range, setRange] = useState<Range | null>(null)

  /*
   * The window is stored by the key of its first row, so items added above it
   * (refresh, onStartReached) shift the indices without swapping the rows.
   */
  let start = 0
  let end = Math.min(itemCount, initialNumToRender)
  if (range) {
    start = range.start
    end = range.end
    const shiftedStart =
      range.startKey === undefined ? -1 : keys.indexOf(range.startKey)
    if (shiftedStart !== -1 && shiftedStart !== start) {
      end += shiftedStart - start
      start = shiftedStart
    }
  }
  const activePinnedKey = anchorKey ?? pinnedKeyRef.current
  if (enabled && activePinnedKey !== undefined) {
    const pinnedIndex = keys.indexOf(activePinnedKey)
    if (pinnedIndex !== -1 && (pinnedIndex < start || pinnedIndex >= end)) {
      const half = Math.max(4, Math.floor(initialNumToRender / 2))
      const windowLen = Math.max(initialNumToRender, 16)
      start = Math.max(0, pinnedIndex - half)
      end = Math.min(
        itemCount,
        Math.max(start + windowLen, pinnedIndex + half + 1),
      )
    }
  }
  start = Math.max(0, Math.min(start, itemCount))
  end = Math.max(start, Math.min(end, itemCount))
  if (!enabled) {
    start = 0
    end = itemCount
  }

  const estimate = getEstimate(heights)
  const findable = enabled && canFindHiddenText()
  let topSpacerHeight = 0
  let bottomSpacerHeight = 0
  const placeholdersBefore: ListPlaceholder[] = []
  const placeholdersAfter: ListPlaceholder[] = []
  if (enabled) {
    for (let i = 0; i < start; i++) {
      const height = heights.get(keys[i]) ?? DEFAULT_ESTIMATED_ROW_HEIGHT
      topSpacerHeight += height
      if (findable) {
        placeholdersBefore.push({
          key: keys[i],
          height,
          text: texts.get(keys[i]) ?? '',
        })
      }
    }
    for (let i = end; i < itemCount; i++) {
      const height = heights.get(keys[i]) ?? estimate
      bottomSpacerHeight += height
      if (findable) {
        placeholdersAfter.push({
          key: keys[i],
          height,
          text: texts.get(keys[i]) ?? '',
        })
      }
    }
  }

  // Latest values for the imperative code below (scroll, resize, observers).
  const keysRef = useRef(keys)
  const heightsRef = useRef(heights)
  const textsRef = useRef(texts)
  const textScopeRef = useRef(scope)
  const pendingTextsRef = useRef<{
    scope: object
    texts: Map<string, string>
  } | null>(null)
  const rangeRef = useRef({start, end})
  const enabledRef = useRef(enabled)
  const widthRef = useRef<number | undefined>(undefined)
  const keyToNodeRef = useRef(new Map<string, HTMLElement>())
  const nodeToKeyRef = useRef(new Map<Element, string>())
  const resizeObserverRef = useRef<ResizeObserver | null>(null)
  const manualAnchoringRef = useRef<boolean | undefined>(undefined)
  const anchorRef = useRef<{
    key: string
    top: number
    scrollPos: number
  } | null>(null)
  const rangeStateRef = useRef<Range | null>(range)
  const syncRecomputeCountRef = useRef(0)
  const syncVisitedRangesRef = useRef(new Set<string>())
  const recomputeFrameRef = useRef<number | null>(null)
  const touchingRef = useRef(false)
  const lastTouchYRef = useRef<number | null>(null)
  const touchStartScrollPosRef = useRef(0)
  const touchMovedDuringGestureRef = useRef(false)
  const touchScrolledDownRef = useRef(false)
  const touchMomentumActiveRef = useRef(false)
  const lastTouchMomentumScrollAtRef = useRef(0)
  const userScrollDirectionRef = useRef<'up' | 'down' | null>(null)
  const lastScrollPosRef = useRef(0)
  const programmaticUpwardScrollAtRef = useRef(0)
  useLayoutEffect(() => {
    keysRef.current = keys
    heightsRef.current = heights
    textScopeRef.current = scope
    if (pendingTextsRef.current?.scope !== scope) {
      pendingTextsRef.current = null
    }
    if (!pendingTextsRef.current) textsRef.current = texts
    rangeRef.current = {start, end}
    rangeStateRef.current = range
    enabledRef.current = enabled
  })

  const getViewport = useCallback(() => {
    const root = scrollRootRef?.current
    if (root) {
      const rect = root.getBoundingClientRect()
      return {top: rect.top, bottom: rect.bottom, scrollPos: root.scrollTop}
    }
    return {top: 0, bottom: window.innerHeight, scrollPos: window.scrollY}
  }, [scrollRootRef])

  const getOffsets = useCallback(() => {
    const currentKeys = keysRef.current
    const currentHeights = heightsRef.current
    const fallback = getEstimate(currentHeights)
    const currentStart = rangeRef.current.start
    const offsets = new Array<number>(currentKeys.length + 1)
    offsets[0] = 0
    for (let i = 0; i < currentKeys.length; i++) {
      offsets[i + 1] =
        offsets[i] +
        (currentHeights.get(currentKeys[i]) ??
          (i < currentStart ? DEFAULT_ESTIMATED_ROW_HEIGHT : fallback))
    }
    return offsets
  }, [])

  const isElasticWindow = useCallback(() => {
    if (scrollRootRef?.current) return false
    const maxScroll = Math.max(
      0,
      document.documentElement.scrollHeight -
        document.documentElement.clientHeight,
    )
    return window.scrollY < -1 || window.scrollY > maxScroll + 1
  }, [scrollRootRef])

  const captureAnchor = useCallback(() => {
    anchorRef.current = null
    const viewport = getViewport()
    const {start: rangeStart, end: rangeEnd} = rangeRef.current
    const currentKeys = keysRef.current
    let fallback: {key: string; top: number; scrollPos: number} | null = null
    for (let i = rangeStart; i < rangeEnd; i++) {
      const node = keyToNodeRef.current.get(currentKeys[i])
      if (!node || isHidden(node)) continue
      const rect = node.getBoundingClientRect()
      if (rect.top >= viewport.top && rect.top < viewport.bottom) {
        anchorRef.current = {
          key: currentKeys[i],
          top: rect.top,
          scrollPos: viewport.scrollPos,
        }
        return
      }
      if (!fallback && rect.bottom > viewport.top) {
        fallback = {
          key: currentKeys[i],
          top: rect.top,
          scrollPos: viewport.scrollPos,
        }
      }
    }
    anchorRef.current = fallback
  }, [getViewport])

  /*
   * Without native scroll anchoring, rows above the viewport changing size
   * (estimates being replaced by real heights, images loading) would move
   * everything on screen. Remember where the first visible row was and scroll
   * by however far it moved for reasons other than scrolling.
   */
  const maintainAnchor = useCallback(() => {
    if (!manualAnchoringRef.current) return
    if (
      isElasticWindow() ||
      pinnedKeyRef.current !== undefined ||
      anchorKeyRef.current !== undefined
    ) {
      anchorRef.current = null
      return
    }
    const viewport = getViewport()
    const anchor = anchorRef.current
    const anchorNode = anchor && keyToNodeRef.current.get(anchor.key)
    const inProgrammaticUpwardScroll =
      !touchingRef.current &&
      Date.now() - programmaticUpwardScrollAtRef.current < 1500
    if (
      anchor &&
      anchorNode &&
      !isHidden(anchorNode) &&
      viewport.scrollPos > 0 &&
      !inProgrammaticUpwardScroll
    ) {
      const expectedTop = anchor.top - (viewport.scrollPos - anchor.scrollPos)
      const delta = anchorNode.getBoundingClientRect().top - expectedTop
      if (Math.abs(delta) >= 1) {
        const root = scrollRootRef?.current
        if (root) {
          root.scrollBy({top: delta, behavior: 'instant'})
          lastScrollPosRef.current = root.scrollTop
        } else {
          // scrollBy rather than scrollTo, which MainScrollProvider treats as a
          // scroll restoration.
          window.scrollBy({top: delta, behavior: 'instant'})
          lastScrollPosRef.current = window.scrollY
        }
      }
    }

    captureAnchor()
  }, [captureAnchor, getViewport, isElasticWindow, scrollRootRef])

  const recompute = useCallback(
    (fromLayoutEffect = false) => {
      const marker = markerRef.current
      if (
        !enabledRef.current ||
        !marker ||
        isHidden(marker) ||
        touchingRef.current ||
        isElasticWindow()
      ) {
        if (fromLayoutEffect) {
          syncRecomputeCountRef.current = 0
          syncVisitedRangesRef.current.clear()
        }
        return
      }
      if (!fromLayoutEffect) {
        syncRecomputeCountRef.current = 0
        syncVisitedRangesRef.current.clear()
      }
      if (manualAnchoringRef.current === undefined) {
        manualAnchoringRef.current = !hasNativeScrollAnchoring(marker)
      }

      const currentKeys = keysRef.current
      const count = currentKeys.length
      const offsets = getOffsets()
      const viewport = getViewport()
      const listTop = marker.getBoundingClientRect().top
      const viewportHeight = viewport.bottom - viewport.top
      const viewTop = viewport.top - listTop
      const viewBottom = viewport.bottom - listTop

      const prev = rangeStateRef.current
      const current = rangeRef.current
      let next: Range | null = prev

      const coveredTop =
        current.start === 0 ? -Infinity : offsets[current.start]
      const coveredBottom =
        current.end === count ? Infinity : offsets[current.end]
      if (
        prev &&
        coveredTop <= viewTop - viewportHeight * MIN_OVERSCAN &&
        coveredBottom >= viewBottom + viewportHeight * MIN_OVERSCAN
      ) {
        const activePinned = pinnedKeyRef.current
        if (activePinned !== undefined) {
          const pinnedIndex = currentKeys.indexOf(activePinned)
          if (
            pinnedIndex === -1 ||
            (pinnedIndex >= current.start && pinnedIndex < current.end)
          ) {
            pinnedKeyRef.current = undefined
          }
        }
      } else {
        const targetTop = viewTop - viewportHeight * TOP_OVERSCAN
        const targetBottom = viewBottom + viewportHeight * BOTTOM_OVERSCAN
        let nextStart = 0
        while (nextStart < count && offsets[nextStart + 1] <= targetTop) {
          nextStart++
        }
        if (
          prev &&
          (current.start === 0 ? -Infinity : offsets[current.start]) <=
            viewTop - viewportHeight * MIN_OVERSCAN &&
          nextStart < current.start
        ) {
          nextStart = current.start
        }
        let nextEnd = nextStart
        while (nextEnd < count && offsets[nextEnd] < targetBottom) {
          nextEnd++
        }
        let keepCurrentForPin = false
        const activePinned = anchorKeyRef.current ?? pinnedKeyRef.current
        if (activePinned !== undefined) {
          const pinnedIndex = currentKeys.indexOf(activePinned)
          if (pinnedIndex !== -1) {
            if (pinnedIndex < nextStart || pinnedIndex >= nextEnd) {
              if (pinnedIndex >= current.start && pinnedIndex < current.end) {
                keepCurrentForPin = true
                next =
                  prev &&
                  prev.start === current.start &&
                  prev.end === current.end &&
                  prev.startKey === currentKeys[current.start]
                    ? prev
                    : {
                        start: current.start,
                        end: current.end,
                        startKey: currentKeys[current.start],
                      }
              }
            } else if (activePinned === pinnedKeyRef.current) {
              pinnedKeyRef.current = undefined
            }
          } else if (activePinned === pinnedKeyRef.current) {
            pinnedKeyRef.current = undefined
          }
        }
        if (
          !keepCurrentForPin &&
          manualAnchoringRef.current &&
          anchorRef.current
        ) {
          const anchorIndex = currentKeys.indexOf(anchorRef.current.key)
          if (
            anchorIndex !== -1 &&
            anchorIndex >= current.start &&
            anchorIndex < current.end
          ) {
            if (anchorIndex >= nextEnd && anchorIndex - nextEnd < 30) {
              nextEnd = anchorIndex + 1
            } else if (
              anchorIndex < nextStart &&
              nextStart - anchorIndex <= 30
            ) {
              nextStart = anchorIndex
            }
          }
        }
        if (!keepCurrentForPin) {
          if (
            prev &&
            current.start === nextStart &&
            current.end === nextEnd &&
            prev.startKey === currentKeys[nextStart]
          ) {
            next = prev
          } else {
            next = {
              start: nextStart,
              end: nextEnd,
              startKey: currentKeys[nextStart],
            }
          }
        }
      }

      if (next === prev || !next) {
        if (fromLayoutEffect) {
          syncRecomputeCountRef.current = 0
          syncVisitedRangesRef.current.clear()
        }
        return
      }

      if (fromLayoutEffect) {
        const currentSig = `${current.start}:${current.end}:${prev?.startKey ?? ''}`
        const nextSig = `${next.start}:${next.end}:${next.startKey ?? ''}`
        syncVisitedRangesRef.current.add(currentSig)
        if (
          syncVisitedRangesRef.current.has(nextSig) ||
          syncRecomputeCountRef.current >= MAX_SYNC_RECOMPUTES
        ) {
          syncRecomputeCountRef.current = 0
          syncVisitedRangesRef.current.clear()
          return
        }
        syncVisitedRangesRef.current.add(nextSig)
        syncRecomputeCountRef.current += 1
      }

      setRange(next)
    },
    [getOffsets, getViewport, isElasticWindow],
  )

  const scheduleRecompute = useCallback(() => {
    if (recomputeFrameRef.current != null) return
    recomputeFrameRef.current = requestAnimationFrame(() => {
      recomputeFrameRef.current = null
      maintainAnchor()
      recompute()
    })
  }, [maintainAnchor, recompute])

  const handleResize = useCallback(
    (entries: ResizeObserverEntry[]) => {
      let next: Map<string, number> | undefined
      for (const entry of entries) {
        const key = nodeToKeyRef.current.get(entry.target)
        // Rows in a hidden tab or screen report 0px; keep what we had.
        if (key === undefined || isHidden(entry.target)) continue
        const box = entry.borderBoxSize?.[0]
        const height = box
          ? box.blockSize
          : (entry.target as HTMLElement).offsetHeight
        const width = box
          ? box.inlineSize
          : (entry.target as HTMLElement).offsetWidth
        if (widthRef.current !== undefined && widthRef.current !== width) {
          /*
           * Rows wrap differently at a new width, so heights measured at the
           * old one are wrong. Keep only those cached at this width.
           */
          next = new Map()
          for (const currentKey of keysRef.current) {
            const cached = heightCache.get(currentKey)
            if (cached?.width === width) next.set(currentKey, cached.height)
          }
        }
        widthRef.current = width
        cacheHeight(key, width, height)
        const current = next ?? heightsRef.current
        if (current.get(key) !== height) {
          if (!next) next = new Map(heightsRef.current)
          next.set(key, height)
        }
      }
      if (next) {
        heightsRef.current = next
        setHeights(next)
      }
      maintainAnchor()
      scheduleRecompute()
    },
    [maintainAnchor, scheduleRecompute],
  )

  /*
   * Keep the text of a row that's leaving the window for its find-in-page
   * placeholder. Rows usually leave in batches, so the state update is
   * deferred until the batch is done.
   */
  const rememberText = useCallback(
    (key: string, node: HTMLElement) => {
      if (!canFindHiddenText() || textScopeRef.current !== scope) return
      const text = snapshotText(node)
      cacheText(scope, key, text)
      const pending = pendingTextsRef.current
      if (
        (pending?.scope === scope ? pending.texts : textsRef.current).get(
          key,
        ) === text
      ) {
        return
      }
      if (!pending || pending.scope !== scope) {
        const batch = {scope, texts: new Map(textsRef.current)}
        pendingTextsRef.current = batch
        queueMicrotask(() => {
          if (
            pendingTextsRef.current !== batch ||
            textScopeRef.current !== scope
          ) {
            return
          }
          pendingTextsRef.current = null
          textsRef.current = batch.texts
          setTextState(current =>
            current.scope === scope ? {scope, texts: batch.texts} : current,
          )
        })
      }
      pendingTextsRef.current?.texts.set(key, text)
    },
    [scope],
  )

  /** Called by each mounted row so its height can be tracked. */
  const observeRow = useCallback(
    (key: string, node: HTMLElement | null) => {
      if (!resizeObserverRef.current) {
        resizeObserverRef.current = new ResizeObserver(handleResize)
      }
      const resizeObserver = resizeObserverRef.current
      const previous = keyToNodeRef.current.get(key)
      if (previous && previous !== node) {
        rememberText(key, previous)
        resizeObserver.unobserve(previous)
        nodeToKeyRef.current.delete(previous)
        keyToNodeRef.current.delete(key)
      }
      if (node) {
        keyToNodeRef.current.set(key, node)
        nodeToKeyRef.current.set(node, key)
        resizeObserver.observe(node)
      }
    },
    [handleResize, rememberText],
  )

  useEffect(() => {
    return () => {
      resizeObserverRef.current?.disconnect()
      if (recomputeFrameRef.current != null) {
        cancelAnimationFrame(recomputeFrameRef.current)
      }
    }
  }, [])

  // Pick up heights measured by an earlier mount of the same rows.
  useLayoutEffect(() => {
    if (!enabled) return
    const seeded = seedHeights(heightsRef.current, keys, widthRef.current)
    if (seeded !== heightsRef.current) {
      heightsRef.current = seeded
      setHeights(seeded)
    }
    if (canFindHiddenText() && !pendingTextsRef.current) {
      const seededTexts = seedTexts(textsRef.current, keys, scope)
      if (seededTexts !== textsRef.current) {
        textsRef.current = seededTexts
        setTextState({scope, texts: seededTexts})
      }
    }
  }, [enabled, keys, scope])

  // Runs after every commit, before paint, so new rows never flash in place.
  useLayoutEffect(() => {
    if (!enabled) return
    maintainAnchor()
    recompute(true)
  })

  useEffect(() => {
    if (!enabled || !isActive) return
    const target = scrollRootRef?.current ?? window
    let momentumIdleTimer: ReturnType<typeof setTimeout> | null = null
    const clearMomentumIdleTimer = () => {
      if (momentumIdleTimer != null) {
        clearTimeout(momentumIdleTimer)
        momentumIdleTimer = null
      }
    }
    const isViewportCoveredByMountedRange = () => {
      const marker = markerRef.current
      if (!marker || isHidden(marker)) return false
      const count = keysRef.current.length
      if (count === 0) return true
      const offsets = getOffsets()
      const viewport = getViewport()
      const listTop = marker.getBoundingClientRect().top
      const viewTop = viewport.top - listTop
      const viewBottom = viewport.bottom - listTop
      const current = rangeRef.current
      const coveredTop =
        current.start === 0 ? -Infinity : offsets[current.start]
      const coveredBottom =
        current.end === count ? Infinity : offsets[current.end]
      return coveredTop <= viewTop && coveredBottom >= viewBottom
    }
    const scheduleMomentumIdleRecompute = () => {
      clearMomentumIdleTimer()
      momentumIdleTimer = setTimeout(() => {
        momentumIdleTimer = null
        touchMomentumActiveRef.current = false
        userScrollDirectionRef.current = null
        if (!touchingRef.current) {
          if (manualAnchoringRef.current && !isElasticWindow()) {
            maintainAnchor()
          }
          recompute()
        }
      }, 180)
    }
    const onTouchStart = (event: TouchEvent) => {
      const hadDeferredMomentum = momentumIdleTimer != null
      clearMomentumIdleTimer()
      touchingRef.current = true
      touchMomentumActiveRef.current = false
      lastTouchYRef.current = event.touches?.[0]?.clientY ?? null
      touchStartScrollPosRef.current = getViewport().scrollPos
      touchMovedDuringGestureRef.current = false
      touchScrolledDownRef.current = false
      userScrollDirectionRef.current = null
      programmaticUpwardScrollAtRef.current = 0
      if (manualAnchoringRef.current && !isElasticWindow()) {
        if (hadDeferredMomentum) {
          captureAnchor()
        } else {
          maintainAnchor()
        }
      } else {
        anchorRef.current = null
      }
    }
    const onTouchMove = (event: TouchEvent) => {
      const clientY = event.touches?.[0]?.clientY
      if (clientY == null) return
      if (lastTouchYRef.current == null) {
        lastTouchYRef.current = clientY
        return
      }
      const deltaY = clientY - lastTouchYRef.current
      if (Math.abs(deltaY) < 1) return
      lastTouchYRef.current = clientY
      touchMovedDuringGestureRef.current = true
      if (deltaY > 0) {
        userScrollDirectionRef.current = 'up'
        programmaticUpwardScrollAtRef.current = 0
      } else if (deltaY < 0) {
        userScrollDirectionRef.current = 'down'
      }
    }
    const onTouchEnd = () => {
      touchingRef.current = false
      lastTouchYRef.current = null
      const scrollDelta =
        getViewport().scrollPos - touchStartScrollPosRef.current
      const moved =
        touchMovedDuringGestureRef.current || Math.abs(scrollDelta) >= 1
      touchMovedDuringGestureRef.current = false
      touchScrolledDownRef.current = scrollDelta >= 10
      if (moved) {
        const now = Date.now()
        touchMomentumActiveRef.current = true
        lastTouchMomentumScrollAtRef.current = now
      }
      if (manualAnchoringRef.current && !isElasticWindow()) {
        captureAnchor()
      } else {
        anchorRef.current = null
      }
      if (touchMomentumActiveRef.current && isViewportCoveredByMountedRange()) {
        scheduleMomentumIdleRecompute()
        return
      }
      recompute()
    }
    const onWheel = (event: WheelEvent) => {
      clearMomentumIdleTimer()
      touchMomentumActiveRef.current = false
      if (event.deltaY < 0) {
        userScrollDirectionRef.current = 'up'
        programmaticUpwardScrollAtRef.current = 0
      } else if (event.deltaY > 0) {
        userScrollDirectionRef.current = 'down'
      }
    }
    const onScrollEnd = () => {
      const hadDeferredMomentum = momentumIdleTimer != null
      clearMomentumIdleTimer()
      touchMomentumActiveRef.current = false
      userScrollDirectionRef.current = null
      programmaticUpwardScrollAtRef.current = 0
      if (hadDeferredMomentum && !touchingRef.current) {
        if (manualAnchoringRef.current && !isElasticWindow()) {
          maintainAnchor()
        }
        recompute()
      }
    }
    lastScrollPosRef.current = scrollRootRef?.current
      ? scrollRootRef.current.scrollTop
      : window.scrollY
    const onScroll = () => {
      const nextPos = scrollRootRef?.current
        ? scrollRootRef.current.scrollTop
        : window.scrollY
      const delta = nextPos - lastScrollPosRef.current
      lastScrollPosRef.current = nextPos
      const now = Date.now()
      if (!touchingRef.current && touchMomentumActiveRef.current) {
        if (delta < -10 && touchScrolledDownRef.current) {
          clearMomentumIdleTimer()
          touchMomentumActiveRef.current = false
          touchScrolledDownRef.current = false
        } else if (now - lastTouchMomentumScrollAtRef.current <= 500) {
          lastTouchMomentumScrollAtRef.current = now
        } else {
          touchMomentumActiveRef.current = false
          touchScrolledDownRef.current = false
        }
      }
      if (nextPos <= 0) {
        clearMomentumIdleTimer()
        touchMomentumActiveRef.current = false
        userScrollDirectionRef.current = null
      } else if (
        !touchingRef.current &&
        !touchMomentumActiveRef.current &&
        delta < -1 &&
        userScrollDirectionRef.current !== 'up'
      ) {
        programmaticUpwardScrollAtRef.current = now
      } else if (
        touchingRef.current ||
        touchMomentumActiveRef.current ||
        delta > 10 ||
        userScrollDirectionRef.current === 'up'
      ) {
        programmaticUpwardScrollAtRef.current = 0
      }
      if (
        momentumIdleTimer != null &&
        touchMomentumActiveRef.current &&
        isViewportCoveredByMountedRange()
      ) {
        scheduleMomentumIdleRecompute()
        return
      }
      clearMomentumIdleTimer()
      scheduleRecompute()
    }
    const onResize = () => {
      if (!touchingRef.current) scheduleRecompute()
    }
    target.addEventListener('scroll', onScroll, {passive: true})
    document.addEventListener('scrollend', onScrollEnd, {passive: true})
    window.addEventListener('resize', onResize)
    window.addEventListener('wheel', onWheel, {passive: true})
    window.addEventListener('touchstart', onTouchStart, {passive: true})
    window.addEventListener('touchmove', onTouchMove, {passive: true})
    window.addEventListener('touchend', onTouchEnd, {passive: true})
    window.addEventListener('touchcancel', onTouchEnd, {passive: true})
    scheduleRecompute()
    return () => {
      clearMomentumIdleTimer()
      target.removeEventListener('scroll', onScroll)
      document.removeEventListener('scrollend', onScrollEnd)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('wheel', onWheel)
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', onTouchEnd)
    }
  }, [
    captureAnchor,
    enabled,
    getOffsets,
    getViewport,
    isActive,
    isElasticWindow,
    maintainAnchor,
    recompute,
    scheduleRecompute,
    scrollRootRef,
  ])

  /**
   * Scroll offset that would center the row at `index` in the viewport, from
   * measured or estimated heights. For rows that aren't mounted yet.
   */
  const getScrollOffsetForIndex = useCallback(
    (index: number) => {
      const marker = markerRef.current
      if (!marker || index < 0 || index >= keysRef.current.length) return null
      const offsets = getOffsets()
      const viewport = getViewport()
      const listTopInScroll =
        viewport.scrollPos + marker.getBoundingClientRect().top - viewport.top
      const rowCenter = (offsets[index] + offsets[index + 1]) / 2
      return Math.max(
        0,
        listTopInScroll + rowCenter - (viewport.bottom - viewport.top) / 2,
      )
    },
    [getOffsets, getViewport],
  )

  const ensureKeyMounted = useCallback(
    (key: string) => {
      if (!enabledRef.current) return false
      const currentKeys = keysRef.current
      const index = currentKeys.indexOf(key)
      if (index === -1) return false
      pinnedKeyRef.current = key
      const current = rangeRef.current
      if (index >= current.start && index < current.end) {
        return true
      }
      const half = Math.max(4, Math.floor(initialNumToRender / 2))
      const windowLen = Math.max(initialNumToRender, 16)
      const nextStart = Math.max(0, index - half)
      const nextEnd = Math.min(
        currentKeys.length,
        Math.max(nextStart + windowLen, index + half + 1),
      )
      rangeRef.current = {start: nextStart, end: nextEnd}
      setRange({
        start: nextStart,
        end: nextEnd,
        startKey: currentKeys[nextStart],
      })
      return true
    },
    [initialNumToRender],
  )

  const clearPinnedKey = useCallback(() => {
    pinnedKeyRef.current = undefined
  }, [])

  return {
    start,
    end,
    topSpacerHeight,
    bottomSpacerHeight,
    /**
     * When set, render these in place of the spacers so find-in-page can
     * match rows outside the window.
     */
    placeholders: findable
      ? {before: placeholdersBefore, after: placeholdersAfter}
      : undefined,
    markerRef,
    observeRow: enabled ? observeRow : undefined,
    getScrollOffsetForIndex,
    ensureKeyMounted,
    clearPinnedKey,
  }
}

function getEstimate(heights: ReadonlyMap<string, number>) {
  if (heights.size === 0) return DEFAULT_ESTIMATED_ROW_HEIGHT
  let total = 0
  for (const height of heights.values()) total += height
  return Math.round(total / heights.size)
}

/**
 * Adds cached heights for keys this list hasn't measured. Returns the same map
 * if there was nothing to add.
 */
function seedHeights(
  heights: ReadonlyMap<string, number>,
  keys: string[],
  width: number | undefined,
): ReadonlyMap<string, number> {
  let next: Map<string, number> | undefined
  for (const key of keys) {
    if (heights.has(key)) continue
    const cached = heightCache.get(key)
    if (!cached || (width !== undefined && cached.width !== width)) continue
    next ??= new Map(heights)
    next.set(key, cached.height)
  }
  return next ?? heights
}

/** Adds cached text for keys this list has no text for. */
function seedTexts(
  texts: ReadonlyMap<string, string>,
  keys: string[],
  scope: object,
): ReadonlyMap<string, string> {
  const textCache = textCaches.get(scope)
  if (!textCache || !canFindHiddenText()) return texts
  let next: Map<string, string> | undefined
  for (const key of keys) {
    if (texts.has(key)) continue
    const cached = textCache.get(key)
    if (cached === undefined) continue
    if (!next) next = new Map(texts)
    next.set(key, cached)
  }
  return next ?? texts
}
