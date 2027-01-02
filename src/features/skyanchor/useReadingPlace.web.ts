import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {useLingui} from '@lingui/react/macro'
import {useRoute} from '@react-navigation/native'
import {flushSync} from 'react-dom'

import {logger} from '#/logger'
import {
  chooseAnchor,
  isStorageQuotaError,
  READING_POSITION_TOLERANCE,
  ReadingCacheSizeError,
  ReadingCapacityError,
  readingEpoch,
  type ReadingFeed,
  type ReadingPlace,
  ReadingWindowError,
  readSnapshot,
  recordReadingCapture,
} from './domain'
import {isUpdateSaveRequest} from './update'

const departures = new Map<string, {place: ReadingPlace; epoch: number}>()

export function useReadingPlace({
  did,
  feed = 'following',
  scope,
  enabled,
  headerOffset,
  keys,
  save,
  onJump,
  onRead,
  ensureKeyMounted,
  onPreserveAnchor,
  onUserScroll,
}: {
  did: string | undefined
  feed?: ReadingFeed
  scope: string
  enabled: boolean
  headerOffset: number
  keys: string[]
  save: (place: ReadingPlace) => void
  onJump?: (place: ReadingPlace) => void
  onRead?: () => void
  ensureKeyMounted?: (key: string) => boolean
  onPreserveAnchor?: (key: string | undefined) => void
  onUserScroll?: () => void
}) {
  const {t: l} = useLingui()
  const route = useRoute()
  const entry = `${route.key}|${did}|${feed}`
  const desired = useRef<ReadingPlace | undefined>(undefined)
  const exactTarget = useRef(false)
  const initialized = useRef(false)
  const activated = useRef(false)
  const restoringEntry = useRef(false)
  const suspended = useRef(false)
  const leaving = useRef(false)
  const correcting = useRef(false)
  const correctionFrame = useRef(0)
  const switching = useRef(false)
  const panningUntil = useRef(0)
  const userScrollUntil = useRef(0)
  const scrollContact = useRef<'touch' | number | undefined>(undefined)
  const touchScrolling = useRef(false)
  const touchStartY = useRef(0)
  const cancelledPendingOnTouch = useRef(false)
  const readingInput = useRef(false)
  const intentTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  )
  const intentEpoch = useRef(0)
  const lastScrollY = useRef(0)
  const jumpStart = useRef<
    {place: ReadingPlace; y: number; at: number} | undefined
  >(undefined)
  const correctedScrollY = useRef<number | undefined>(undefined)
  const settled = useRef(false)
  const capturePaused = useRef(false)
  const staleAfterPan = useRef(false)
  const localSaveFailed = useRef(false)
  const pendingTarget = useRef<{cancel: () => void; frame: number} | undefined>(
    undefined,
  )
  const lifetime = useRef({
    did,
    feed,
    epoch: did ? readingEpoch(did) : 0,
    alive: true,
  })
  function endScrollIntent() {
    clearTimeout(intentTimer.current)
    userScrollUntil.current = 0
    scrollContact.current = undefined
    touchScrolling.current = false
    readingInput.current = false
    jumpStart.current = undefined
    if (!Number.isFinite(panningUntil.current)) panningUntil.current = 0
  }
  function clearScrollIntent() {
    endScrollIntent()
    intentEpoch.current++
  }
  function continueScrollIntent(duration = 250) {
    cancelAnimationFrame(correctionFrame.current)
    correcting.current = false
    clearTimeout(intentTimer.current)
    const now = Date.now()
    const deadline = Math.max(userScrollUntil.current, now + duration)
    userScrollUntil.current = deadline
    intentTimer.current = setTimeout(
      endScrollIntent,
      scrollContact.current === undefined
        ? Math.max(duration, deadline - now)
        : 30_000,
    )
  }
  if (lifetime.current.did !== did || lifetime.current.feed !== feed) {
    lifetime.current = {
      did,
      feed,
      epoch: did ? readingEpoch(did) : 0,
      alive: true,
    }
    desired.current = undefined
    exactTarget.current = false
    initialized.current = false
    activated.current = false
    restoringEntry.current = false
    settled.current = false
    staleAfterPan.current = false
    suspended.current = false
    leaving.current = false
    localSaveFailed.current = false
    lastScrollY.current = 0
    clearScrollIntent()
  }
  useLayoutEffect(() => {
    const active = lifetime.current
    active.alive = true
    return () => {
      clearScrollIntent()
      if (pendingPreserveTimer.current !== undefined) {
        clearTimeout(pendingPreserveTimer.current)
        pendingPreserveTimer.current = undefined
      }
      if (pendingPreserve.current !== undefined) {
        pendingPreserve.current = undefined
        latest.current.onPreserveAnchor?.(undefined)
      }
      active.alive = false
      pendingTarget.current?.cancel()
      cancelAnimationFrame(correctionFrame.current)
      correcting.current = false
    }
  }, [did, feed, enabled])
  const [notice, setNotice] = useState('')
  const [saveError, setSaveError] = useState('')
  useEffect(() => {
    setNotice('')
  }, [did, feed])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 30_000)
    return () => clearTimeout(timer)
  }, [notice])
  const pendingPreserve = useRef<string | undefined>(undefined)
  const pendingPreserveTimer = useRef<
    ReturnType<typeof setTimeout> | undefined
  >(undefined)
  const keySignature = keys.join('\n')
  const latest = useRef({
    keys,
    keySignature,
    save,
    headerOffset,
    enabled,
    onJump,
    onRead,
    ensureKeyMounted,
    onPreserveAnchor,
    onUserScroll,
  })
  latest.current = {
    keys,
    keySignature,
    save,
    headerOffset,
    enabled,
    onJump,
    onRead,
    ensureKeyMounted,
    onPreserveAnchor,
    onUserScroll,
  }
  const clearPendingPreserve = () => {
    if (pendingPreserveTimer.current !== undefined) {
      clearTimeout(pendingPreserveTimer.current)
      pendingPreserveTimer.current = undefined
    }
    if (pendingPreserve.current !== undefined) {
      pendingPreserve.current = undefined
      latest.current.onPreserveAnchor?.(undefined)
    }
  }
  const getRoot = () =>
    document.querySelector<HTMLElement>(
      `[data-skyanchor-scope="${CSS.escape(scope)}"]`,
    )
  const isPinchZoomed = () => (window.visualViewport?.scale ?? 1) > 1.01
  const visibleHeaderBottom = () => {
    const header =
      feed === 'following'
        ? document.querySelector<HTMLElement>(
            '[data-testid="mobileHomeHeader"]',
          )
        : getRoot()
            ?.closest('[data-testid="profileScreen"]')
            ?.querySelector<HTMLElement>('[data-testid="profileFeedTabs"]')
    return header?.getClientRects().length
      ? Math.max(
          isPinchZoomed() ? 0 : (window.visualViewport?.offsetTop ?? 0),
          header.getBoundingClientRect().bottom,
        )
      : latest.current.headerOffset
  }
  const getNodes = () =>
    [
      ...(getRoot()?.querySelectorAll<HTMLElement>('[data-skyanchor-key]') ??
        []),
    ]
      .filter(
        node =>
          node.getClientRects().length &&
          node
            .closest('[data-skyanchor-account]')
            ?.getAttribute('data-skyanchor-account') === did,
      )
      .filter(
        node =>
          node
            .closest('[data-skyanchor-feed]')
            ?.getAttribute('data-skyanchor-feed') === feed,
      )

  const getNodeByKey = (key: string) => {
    const root = getRoot()
    if (!root) return undefined
    const selector =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? `[data-skyanchor-key="${CSS.escape(key)}"]`
        : '[data-skyanchor-key]'
    const nodes = root.querySelectorAll<HTMLElement>(selector)
    for (const node of nodes) {
      if (
        node.getAttribute('data-skyanchor-key') === key &&
        node.getClientRects().length &&
        node
          .closest('[data-skyanchor-account]')
          ?.getAttribute('data-skyanchor-account') === did &&
        node
          .closest('[data-skyanchor-feed]')
          ?.getAttribute('data-skyanchor-feed') === feed
      ) {
        return node
      }
    }
    return undefined
  }

  const isElastic = () =>
    window.scrollY < -1 ||
    window.scrollY >
      document.documentElement.scrollHeight -
        document.documentElement.clientHeight +
        1

  const hasExposedTopSpacer = () => {
    const spacer = getRoot()?.querySelector?.<HTMLElement>(
      '[data-skyanchor-virtual-spacer="top"]',
    )
    if (!spacer) return false
    const rect = spacer.getBoundingClientRect()
    return rect.height > 0 && rect.bottom > visibleHeaderBottom() + 1
  }

  function snapshot(options?: {forUserAction?: boolean}) {
    const forUserAction = options?.forUserAction === true
    if (
      !lifetime.current.alive ||
      lifetime.current.did !== did ||
      lifetime.current.feed !== feed ||
      (did && lifetime.current.epoch !== readingEpoch(did))
    )
      return undefined
    if (
      forUserAction &&
      suspended.current &&
      document.visibilityState !== 'hidden'
    ) {
      suspended.current = false
    }
    if (
      !latest.current.enabled ||
      suspended.current ||
      !did ||
      (!forUserAction && isElastic())
    )
      return undefined
    const fallbackDesired = () =>
      forUserAction &&
      desired.current &&
      latest.current.keys.includes(desired.current.anchor)
        ? desired.current
        : undefined
    if (hasExposedTopSpacer()) return fallbackDesired()
    const headerBottom = visibleHeaderBottom()
    const nodes = getNodes()
    const node = nodes.find(
      node => node.getBoundingClientRect().bottom > headerBottom + 1,
    )
    if (
      !node ||
      node.getBoundingClientRect().top >
        (window.visualViewport
          ? window.visualViewport.offsetTop + window.visualViewport.height
          : window.innerHeight)
    )
      return fallbackDesired()
    const key = node.getAttribute('data-skyanchor-key')!
    const index = latest.current.keys.indexOf(key)
    const neighbors = latest.current.keys
      .slice(Math.max(0, index - 3), index + 5)
      .filter(value => value !== key)
      .slice(0, 8)
    const place: ReadingPlace = {
      version: 1,
      anchor: key,
      offset: node.getBoundingClientRect().top - headerBottom,
      neighbors,
    }
    return place
  }

  function preserveSubpixelPlace(
    place: ReadingPlace,
    intentional = false,
    reading = false,
  ) {
    if (
      !intentional &&
      !reading &&
      desired.current &&
      Math.abs(desired.current.offset % 1) > 0.001 &&
      place.anchor === desired.current.anchor &&
      Math.abs(place.offset - desired.current.offset) <=
        READING_POSITION_TOLERANCE
    ) {
      return desired.current
    }
    return place
  }

  function capture(intentional = false, reading = false) {
    if (leaving.current || switching.current || capturePaused.current)
      return undefined
    if (restoringEntry.current && !intentional) {
      const delta = correct(true)
      if (delta === undefined || Math.abs(delta) > READING_POSITION_TOLERANCE)
        return localSaveFailed.current ? undefined : desired.current
      return desired.current ? savePlace(desired.current) : undefined
    }
    if (correcting.current || !initialized.current)
      return localSaveFailed.current ? undefined : desired.current
    const rawPlace = snapshot()
    if (rawPlace) staleAfterPan.current = false
    const place = rawPlace
      ? preserveSubpixelPlace(rawPlace, intentional, reading)
      : undefined
    if (place && place === desired.current && !intentional && !reading) {
      return localSaveFailed.current ? undefined : desired.current
    }
    return place
      ? savePlace(place, intentional, reading)
      : localSaveFailed.current
        ? undefined
        : desired.current
  }

  function saveBeforeUpdate(signal: AbortSignal): Promise<void> {
    const active = lifetime.current
    return new Promise((resolve, reject) => {
      let frame = 0
      const finish = (error?: Error) => {
        clearTimeout(timeout)
        cancelAnimationFrame(frame)
        signal.removeEventListener('abort', cancel)
        if (error) reject(error)
        else resolve()
      }
      const cancel = () =>
        finish(new Error(l`Update cancelled. Your saved places were kept.`))
      const timeout = setTimeout(
        () =>
          finish(
            new Error(
              l`Your reading place is still being restored. Wait for the feed to settle, then retry the update.`,
            ),
          ),
        5000,
      )
      const settle = () => {
        if (
          signal.aborted ||
          lifetime.current !== active ||
          !active.alive ||
          !latest.current.enabled ||
          (did && active.epoch !== readingEpoch(did)) ||
          leaving.current
        ) {
          cancel()
          return
        }
        if (
          pendingTarget.current ||
          switching.current ||
          correcting.current ||
          isElastic()
        ) {
          frame = requestAnimationFrame(settle)
          return
        }
        try {
          const rawPlace = snapshot()
          const place = rawPlace ? preserveSubpixelPlace(rawPlace) : undefined
          if (place) {
            const saved = savePlace(place, false, false)
            if (!saved)
              throw new Error(l`Local reading-place storage is unavailable.`)
          } else {
            const viewportBottom = window.visualViewport
              ? window.visualViewport.offsetTop + window.visualViewport.height
              : window.innerHeight
            const visible = getNodes().some(node => {
              const rect = node.getBoundingClientRect()
              return (
                rect.bottom > visibleHeaderBottom() + 1 &&
                rect.top < viewportBottom
              )
            })
            if (visible || localSaveFailed.current)
              throw new Error(
                l`No visible reading place is ready to save. Close Reading place and wait for the feed, then retry the update.`,
              )
            if (did) readSnapshot(localStorage, did, feed)
          }
          finish()
        } catch (error) {
          finish(
            error instanceof Error
              ? error
              : new Error(l`Local reading-place storage is unavailable.`),
          )
        }
      }
      signal.addEventListener('abort', cancel, {once: true})
      settle()
    })
  }

  function savePlace(
    place: ReadingPlace,
    intentional = false,
    reading = false,
  ) {
    const changed =
      localSaveFailed.current ||
      JSON.stringify(desired.current) !== JSON.stringify(place)
    try {
      latest.current.save(place)
      if (did) recordReadingCapture(localStorage, did, feed, place, intentional)
      desired.current = place
      localSaveFailed.current = false
      setSaveError('')
      if (changed && intentional && reading) {
        setNotice('')
        latest.current.onRead?.()
      }
      if (changed)
        window.dispatchEvent(
          new CustomEvent('skyanchor-place', {
            detail: {did, feed, place, intentional},
          }),
        )
    } catch (error) {
      // Keep correction anchored to the visible position, never the older durable save.
      desired.current = place
      localSaveFailed.current = true
      logger.error('SkyAnchor could not save reading place', {message: error})
      setSaveError(
        error instanceof ReadingCapacityError
          ? l`Local profile reading-place capacity reached (64 filters). Existing places were not evicted.`
          : isStorageQuotaError(error)
            ? l`On-device storage could not save even this post's reading context. Keep this tab open; do not clear website data. Other saved places were kept.`
            : error instanceof ReadingCacheSizeError
              ? l`This post's reading context exceeds the local save limit. Other saved places were kept.`
              : error instanceof ReadingWindowError
                ? l`The visible post no longer matches the loaded reading window. No position was replaced. Retry saving when loading finishes.`
                : l`Reading place could not be saved locally. Keep this tab open; other saved places were kept.`,
      )
      return undefined
    }
    return place
  }

  function correct(
    ignoreElastic = false,
    allowFollowUp = true,
    allowTopSpacer = false,
  ) {
    if (ignoreElastic === true) staleAfterPan.current = false
    const backgroundCorrection =
      ignoreElastic !== true &&
      !switching.current &&
      !exactTarget.current &&
      !restoringEntry.current
    if (
      suspended.current ||
      document.visibilityState === 'hidden' ||
      leaving.current ||
      (ignoreElastic !== true && (isElastic() || isPinchZoomed())) ||
      (backgroundCorrection &&
        (scrollContact.current !== undefined ||
          Date.now() < userScrollUntil.current ||
          (!allowTopSpacer && settled.current && hasExposedTopSpacer())))
    )
      return
    if (Date.now() < panningUntil.current) return
    if (backgroundCorrection && staleAfterPan.current) {
      if (snapshot()) capture()
      return
    }
    if (jumpStart.current && Date.now() - jumpStart.current.at <= 1500) return
    if (
      !lifetime.current.alive ||
      lifetime.current.did !== did ||
      lifetime.current.feed !== feed ||
      (did && lifetime.current.epoch !== readingEpoch(did))
    )
      return
    if (
      !latest.current.enabled ||
      !desired.current ||
      !latest.current.keys.length
    )
      return
    const chosen = chooseAnchor(desired.current, latest.current.keys)
    if ((exactTarget.current || restoringEntry.current) && chosen.fallback) {
      settled.current = false
      return
    }
    if (chosen.fallback)
      setNotice(
        chosen.key
          ? l`Saved post is missing or moderated. Resumed at a nearby post; intervening history may be missing.`
          : l`Saved place is unavailable in this window. Load new posts to try connecting current history.`,
      )
    const node = chosen.key ? getNodeByKey(chosen.key) : undefined
    if (!node) {
      settled.current = false
      if (chosen.key && latest.current.ensureKeyMounted?.(chosen.key)) {
        if (allowFollowUp) {
          cancelAnimationFrame(correctionFrame.current)
          correctionFrame.current = requestAnimationFrame(() => {
            if (
              !switching.current &&
              !leaving.current &&
              !suspended.current &&
              scrollContact.current === undefined &&
              Date.now() >= userScrollUntil.current
            ) {
              correct(ignoreElastic, false)
            }
          })
        }
      }
      return
    }
    const offset = chosen.fallback ? 0 : desired.current.offset
    const delta =
      node.getBoundingClientRect().top - visibleHeaderBottom() - offset
    if (Math.abs(delta) > READING_POSITION_TOLERANCE) {
      clearScrollIntent()
      correcting.current = true
      const beforeY = window.scrollY
      if (typeof window.scrollTo === 'function') {
        window.scrollTo({
          top: Math.max(0, beforeY + delta),
          behavior: 'instant',
        })
      } else {
        window.scrollBy({top: delta, behavior: 'instant'})
      }
      correctedScrollY.current = window.scrollY
      const moved = Math.abs(window.scrollY - beforeY) > 0.5
      cancelAnimationFrame(correctionFrame.current)
      correctionFrame.current = requestAnimationFrame(() => {
        correcting.current = false
        if (
          allowFollowUp &&
          moved &&
          exactTarget.current &&
          !switching.current &&
          !leaving.current &&
          !suspended.current &&
          scrollContact.current === undefined &&
          Date.now() >= userScrollUntil.current
        ) {
          const remaining = correct(ignoreElastic, false)
          if (
            remaining !== undefined &&
            Math.abs(remaining) <= READING_POSITION_TOLERANCE
          )
            exactTarget.current = false
        }
        if (ignoreElastic && !correcting.current) capturePaused.current = false
        if (!correcting.current && desired.current && !settled.current) {
          settled.current = true
          window.dispatchEvent(
            new CustomEvent('skyanchor-settled', {
              detail: {did, feed, place: desired.current},
            }),
          )
        }
      })
    } else if (!settled.current) {
      settled.current = true
      window.dispatchEvent(
        new CustomEvent('skyanchor-settled', {
          detail: {did, feed, place: desired.current},
        }),
      )
    }
    return delta
  }

  /** Native scrolling can change geometry before its scroll event is delivered. */
  function finishEntryRestoreBeforeTouch() {
    if (!restoringEntry.current) return
    correct(true)
    restoringEntry.current = false
  }

  useLayoutEffect(() => {
    if (!enabled) {
      activated.current = false
      settled.current = false
      clearScrollIntent()
      return
    }
    if (!did || !keys.length) return
    lifetime.current.alive = true
    const wasActivated = activated.current
    const departure = !wasActivated ? departures.get(entry) : undefined
    activated.current = true
    if (document.visibilityState !== 'hidden') {
      suspended.current = false
    }
    leaving.current = false
    let restoringFocus = false
    if (departure) {
      departures.delete(entry)
      if (departure.epoch === readingEpoch(did)) {
        desired.current = departure.place
        exactTarget.current = true
        initialized.current = true
        capturePaused.current = true
        panningUntil.current = 0
        restoringFocus = true
        restoringEntry.current = true
        settled.current = false
      }
    } else if (!wasActivated && initialized.current && desired.current) {
      exactTarget.current = true
      capturePaused.current = true
      panningUntil.current = 0
      restoringFocus = true
      restoringEntry.current = true
      settled.current = false
    }
    if (!initialized.current) {
      settled.current = false
      try {
        desired.current = readSnapshot(localStorage, did, feed)?.place
      } catch (error) {
        logger.error('SkyAnchor could not load reading place', {message: error})
        setNotice(l`Saved place is invalid. It was not restored.`)
      }
      initialized.current = true
      if (
        desired.current &&
        scrollContact.current === undefined &&
        Date.now() >= userScrollUntil.current
      ) {
        panningUntil.current = 0
      }
    }
    const preserving = pendingPreserve.current !== undefined
    if (preserving) {
      clearPendingPreserve()
    }
    const delta = correct(restoringFocus || preserving)
    if (restoringFocus) {
      if (delta !== undefined) {
        capturePaused.current = false
      } else {
        cancelAnimationFrame(correctionFrame.current)
        correctionFrame.current = requestAnimationFrame(() => {
          if (
            !leaving.current &&
            !suspended.current &&
            scrollContact.current === undefined &&
            Date.now() >= userScrollUntil.current
          ) {
            correct(true)
          }
          capturePaused.current = false
        })
      }
    }
  }, [enabled, did, feed, entry, headerOffset, keySignature])

  useEffect(() => {
    if (!enabled || !did) return
    let frame = 0
    let viewportWidth = window.innerWidth
    let viewportHeight = window.innerHeight
    let visualViewportHeight =
      window.visualViewport?.height ?? window.innerHeight
    lastScrollY.current = window.scrollY
    const rememberJumpStart = () => {
      const place = snapshot()
      jumpStart.current = place
        ? {place, y: window.scrollY, at: Date.now()}
        : undefined
    }
    const onScroll = () => {
      const previousY = lastScrollY.current
      lastScrollY.current = window.scrollY
      if (
        suspended.current ||
        document.visibilityState === 'hidden' ||
        leaving.current
      )
        return
      if (
        correctedScrollY.current !== undefined &&
        Math.abs(window.scrollY - correctedScrollY.current) <=
          READING_POSITION_TOLERANCE
      )
        return
      // Explicit placement owns layout scrolls; its input handlers cancel it.
      if (switching.current) return
      if (cancelledPendingOnTouch.current && !readingInput.current) return
      const intentional =
        scrollContact.current !== undefined ||
        Date.now() < userScrollUntil.current
      if (restoringEntry.current && !intentional) {
        cancelAnimationFrame(frame)
        frame = 0
        correct(true)
        return
      }
      if (capturePaused.current && !intentional) return
      if (correcting.current) {
        cancelAnimationFrame(correctionFrame.current)
        correcting.current = false
      }
      const reading = intentional && readingInput.current
      const start =
        jumpStart.current ??
        (window.scrollY < previousY && desired.current
          ? {place: desired.current, y: previousY, at: Date.now()}
          : undefined)
      if (
        !reading &&
        start &&
        Date.now() - start.at <= 1500 &&
        window.scrollY <= READING_POSITION_TOLERANCE &&
        start.y - Math.max(0, window.scrollY) >=
          (window.visualViewport?.height ?? window.innerHeight)
      ) {
        jumpStart.current = undefined
        latest.current.onUserScroll?.()
        latest.current.onJump?.(start.place)
      }
      if (isElastic()) {
        if (intentional) continueScrollIntent()
        return
      }
      if (
        (window.scrollY > previousY &&
          (reading ||
            !jumpStart.current ||
            window.scrollY >= jumpStart.current.y)) ||
        (jumpStart.current && Date.now() - jumpStart.current.at > 1500)
      )
        jumpStart.current = undefined
      if (window.scrollY < previousY && !jumpStart.current && desired.current)
        jumpStart.current = {
          place: desired.current,
          y: previousY,
          at: Date.now(),
        }
      const jump = jumpStart.current
      if (jump) {
        if (window.scrollY < previousY) jump.at = Date.now()
        if (window.scrollY <= READING_POSITION_TOLERANCE)
          jumpStart.current = undefined
      }
      correctedScrollY.current = undefined
      capturePaused.current = false
      panningUntil.current = Math.max(panningUntil.current, Date.now() + 300)
      cancelAnimationFrame(frame)
      if (intentional) continueScrollIntent()
      const epoch = intentEpoch.current
      const runCapture = (retriesLeft: number) => {
        frame = 0
        const allowIntent = intentional && epoch === intentEpoch.current
        const allowReading = reading && epoch === intentEpoch.current
        if (
          latest.current.enabled &&
          !suspended.current &&
          !isElastic() &&
          !snapshot()
        ) {
          if (retriesLeft > 0) {
            panningUntil.current = Math.max(
              panningUntil.current,
              Date.now() + 300,
            )
            frame = requestAnimationFrame(() => runCapture(retriesLeft - 1))
            return
          }
          staleAfterPan.current = true
          return
        }
        capture(allowIntent, allowReading)
      }
      frame = requestAnimationFrame(() => runCapture(20))
    }
    const flushCapture = () => {
      if (!frame) return
      cancelAnimationFrame(frame)
      frame = 0
      // Flush real pending reading locally, without granting sharing intent.
      capture()
    }
    const observer = new ResizeObserver(() => {
      if (!frame) correct()
    })
    const mutations = new MutationObserver(() => {
      if (!frame) correct()
    })
    const root = getRoot()
    if (root) {
      observer.observe(root)
      // Async content can move the anchor before ResizeObserver is delivered.
      mutations.observe(root, {childList: true, subtree: true})
      if (root.parentElement) observer.observe(root.parentElement)
      const profile = root.closest?.('[data-testid="profileScreen"]')
      if (profile) observer.observe(profile)
    }
    const resumeIfVisible = () => {
      if (suspended.current && document.visibilityState !== 'hidden') {
        suspended.current = false
        lastScrollY.current = window.scrollY
      }
    }
    window.addEventListener('scroll', onScroll, {passive: true})
    const onPanStart = (event?: TouchEvent) => {
      resumeIfVisible()
      if (
        event?.target instanceof HTMLElement &&
        !getRoot()?.contains(event.target)
      ) {
        if (event.target.closest('[data-testid="skyanchor-pwa"]')) return
        if (
          event.target.closest(
            'input, textarea, select, button, a, [role="button"], [role="textbox"], [role="combobox"], [role="slider"], [role="tab"], [role="menuitem"]',
          )
        ) {
          clearScrollIntent()
          rememberJumpStart()
          return
        }
      }
      finishEntryRestoreBeforeTouch()
      rememberJumpStart()
      departures.delete(entry)
      scrollContact.current = 'touch'
      touchScrolling.current = true
      readingInput.current = false
      touchStartY.current = window.scrollY
      cancelledPendingOnTouch.current = Boolean(pendingTarget.current)
      continueScrollIntent()
      leaving.current = false
      capturePaused.current = false
      cancelAnimationFrame(correctionFrame.current)
      correcting.current = false
      pendingTarget.current?.cancel()
      latest.current.onUserScroll?.()
      panningUntil.current = Infinity
    }
    const onPanMove = () => {
      if (scrollContact.current === 'touch') readingInput.current = true
    }
    const onPanEnd = () => {
      if (scrollContact.current !== 'touch') return
      const cancelledPending = cancelledPendingOnTouch.current
      cancelledPendingOnTouch.current = false
      const topJump =
        !readingInput.current &&
        window.scrollY <= READING_POSITION_TOLERANCE &&
        touchStartY.current - Math.max(0, window.scrollY) >=
          (window.visualViewport?.height ?? window.innerHeight)
      // The final native scroll event can arrive after touchend and layout.
      if (
        window.scrollY !== touchStartY.current &&
        !topJump &&
        (!cancelledPending || readingInput.current)
      ) {
        if (!snapshot()) {
          const reading = readingInput.current
          const epoch = intentEpoch.current
          cancelAnimationFrame(frame)
          const retry = (retriesLeft: number) => {
            frame = 0
            if (epoch !== intentEpoch.current) return
            if (
              latest.current.enabled &&
              !suspended.current &&
              !isElastic() &&
              !snapshot()
            ) {
              if (retriesLeft > 0) {
                panningUntil.current = Math.max(
                  panningUntil.current,
                  Date.now() + 300,
                )
                frame = requestAnimationFrame(() => retry(retriesLeft - 1))
                return
              }
              staleAfterPan.current = true
              return
            }
            capture(true, reading)
          }
          frame = requestAnimationFrame(() => retry(20))
        } else {
          capture(true, readingInput.current)
        }
        if (readingInput.current) lastScrollY.current = window.scrollY
      }
      scrollContact.current = undefined
      if (cancelledPending && !readingInput.current) {
        clearScrollIntent()
        capturePaused.current = true
      } else {
        continueScrollIntent()
      }
      pendingTarget.current?.cancel()
      panningUntil.current = Date.now() + 300
    }
    const onWheel = () => {
      resumeIfVisible()
      // Trusted wheel delivery can follow its native scroll; do not replay it.
      restoringEntry.current = false
      touchScrolling.current = false
      if (Date.now() >= userScrollUntil.current) rememberJumpStart()
      departures.delete(entry)
      continueScrollIntent()
      readingInput.current = true
      leaving.current = false
      capturePaused.current = false
      cancelAnimationFrame(correctionFrame.current)
      correcting.current = false
      pendingTarget.current?.cancel()
      latest.current.onUserScroll?.()
      panningUntil.current = Date.now() + 150
    }
    window.addEventListener('touchstart', onPanStart, {passive: true})
    window.addEventListener('touchmove', onPanMove, {passive: true})
    window.addEventListener('touchend', onPanEnd, {passive: true})
    window.addEventListener('wheel', onWheel, {passive: true})
    const onKey = (event: KeyboardEvent) => {
      resumeIfVisible()
      if (
        !event.defaultPrevented &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        (!event.shiftKey || event.key === ' ') &&
        [
          'ArrowUp',
          'ArrowDown',
          'PageUp',
          'PageDown',
          'Home',
          'End',
          ' ',
        ].includes(event.key) &&
        !(
          event.target instanceof HTMLElement &&
          (event.target.isContentEditable ||
            event.target.closest(
              'input, textarea, select, button, a, [role="button"], [role="textbox"], [role="combobox"], [role="slider"], [role="tab"], [role="menuitem"]',
            ))
        )
      ) {
        if (event.key === 'Home') rememberJumpStart()
        onWheel()
        if (event.key === 'Home' || event.key === 'End')
          continueScrollIntent(1500)
        if (event.key === 'Home') readingInput.current = false
      }
    }
    window.addEventListener('keydown', onKey)
    const onPointerDown = (event: PointerEvent) => {
      resumeIfVisible()
      const root = document.documentElement
      if (
        event.pointerType !== 'mouse' ||
        event.button !== 0 ||
        !event.isPrimary ||
        event.target !== root
      )
        return
      const style = getComputedStyle(root)
      const width = window.innerWidth - root.clientWidth
      const height = window.innerHeight - root.clientHeight
      const left = root.clientLeft > (parseFloat(style.borderLeftWidth) || 0)
      // Only a measurable native gutter, never an overlay/browser-reserved edge.
      const vertical =
        root.scrollHeight > root.clientHeight &&
        width > 0 &&
        event.clientY >= 0 &&
        event.clientY < root.clientHeight &&
        (left
          ? event.clientX >= 0 && event.clientX < width
          : event.clientX >= window.innerWidth - width &&
            event.clientX < window.innerWidth)
      const horizontal =
        root.scrollWidth > root.clientWidth &&
        height > 0 &&
        event.clientX >= (left ? width : 0) &&
        event.clientX < (left ? window.innerWidth : root.clientWidth) &&
        event.clientY >= window.innerHeight - height &&
        event.clientY < window.innerHeight
      if (!vertical && !horizontal) return
      scrollContact.current = event.pointerId
      onWheel()
    }
    const onPointerEnd = (event: PointerEvent) => {
      if (scrollContact.current !== event.pointerId) return
      scrollContact.current = undefined
      continueScrollIntent()
    }
    const onScrollEnd = (event: Event) => {
      if (event.target === document && scrollContact.current === undefined)
        endScrollIntent()
    }
    const cancelIntent = () => {
      clearScrollIntent()
      panningUntil.current = 0
    }
    const onTouchCancel = () => {
      // Cancel gesture ownership for sync sharing, but preserve a short pan
      // grace window so native scroll handoff does not snap back immediately.
      clearScrollIntent()
      panningUntil.current = Math.max(
        Number.isFinite(panningUntil.current) ? panningUntil.current : 0,
        Date.now() + 300,
      )
    }
    const onPointerCancel = (event: PointerEvent) => {
      // Native touch scrolling cancels its pointer, not its touch gesture.
      if (scrollContact.current === event.pointerId) cancelIntent()
    }
    const onResize = () => {
      if (suspended.current || document.visibilityState === 'hidden') return
      const nextVisualViewportHeight =
        window.visualViewport?.height ?? window.innerHeight
      const heightChanged =
        window.innerWidth === viewportWidth &&
        (window.innerHeight !== viewportHeight ||
          nextVisualViewportHeight !== visualViewportHeight)
      const heightChangedDuringTouch = touchScrolling.current && heightChanged
      const heightChangedDuringPan =
        !heightChangedDuringTouch &&
        Date.now() < panningUntil.current &&
        heightChanged
      viewportWidth = window.innerWidth
      viewportHeight = window.innerHeight
      visualViewportHeight = nextVisualViewportHeight
      // Mobile browser bars can resize the viewport during the same swipe.
      if (heightChangedDuringTouch) return
      const jump = jumpStart.current
      const hadPendingScroll = Boolean(frame)
      const preservedPanUntil = heightChangedDuringPan
        ? panningUntil.current
        : 0
      cancelIntent()
      if (preservedPanUntil) panningUntil.current = preservedPanUntil
      flushCapture()
      if (!heightChangedDuringPan && (!hadPendingScroll || snapshot()))
        correct(false, true, true)
      if (!correcting.current && jump && window.scrollY < jump.y)
        jumpStart.current = jump
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('pointerup', onPointerEnd, true)
    window.addEventListener('pointercancel', onPointerCancel, true)
    window.addEventListener('touchcancel', onTouchCancel, {passive: true})
    document.addEventListener('scrollend', onScrollEnd)
    window.addEventListener('resize', onResize)
    const onPageHide = () => {
      if (suspended.current) return
      cancelIntent()
      pendingTarget.current?.cancel()
      flushCapture()
      capture()
      suspended.current = true
    }
    const onForeground = () => {
      if (document.visibilityState === 'hidden' || !suspended.current) return
      suspended.current = false
      cancelIntent()
      viewportWidth = window.innerWidth
      viewportHeight = window.innerHeight
      correct(false, true, true)
      lastScrollY.current = window.scrollY
    }
    window.addEventListener('blur', onPageHide)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('focus', onForeground, true)
    window.addEventListener('pageshow', onForeground, true)
    const saveNow = (event: Event) => {
      const detail: unknown =
        event instanceof CustomEvent ? event.detail : undefined
      if (isUpdateSaveRequest(detail)) {
        detail.saves.push(saveBeforeUpdate(detail.signal))
        return
      }
      const place = capture()
      if (
        initialized.current &&
        !place &&
        detail &&
        typeof detail === 'object' &&
        'failed' in detail
      )
        detail.failed = true
    }
    window.addEventListener('skyanchor-save-now', saveNow)
    const onDeparture = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      const detail: unknown = event.detail
      if (!detail || typeof detail !== 'object' || !('target' in detail)) return
      const target = detail.target
      if (!(target instanceof Node) || !getRoot()?.contains(target)) return
      const rawPlace = snapshot()
      if (!rawPlace) return
      const place = preserveSubpixelPlace(rawPlace)
      cancelIntent()
      flushCapture()
      savePlace(place)
      departures.delete(entry)
      departures.set(entry, {place, epoch: readingEpoch(did)})
      if (departures.size > 64)
        departures.delete(departures.keys().next().value!)
      capturePaused.current = true
      leaving.current = true
      cancelAnimationFrame(frame)
    }
    window.addEventListener('skyanchor-before-navigation', onDeparture)
    const onRestoreEntry = (event: Event) => {
      if (!(event instanceof CustomEvent) || !latest.current.enabled) return
      const detail: unknown = event.detail
      if (
        !detail ||
        typeof detail !== 'object' ||
        !('routeKey' in detail) ||
        detail.routeKey !== route.key ||
        !('handled' in detail)
      )
        return
      if (!desired.current || !lifetime.current.alive) return
      restoringEntry.current = true
      if (
        scrollContact.current === undefined &&
        Date.now() >= userScrollUntil.current
      ) {
        cancelAnimationFrame(frame)
        frame = 0
      }
      cancelIntent()
      if (correct(true) !== undefined) {
        capturePaused.current = false
        detail.handled = true
      }
    }
    window.addEventListener('skyanchor-restore-navigation', onRestoreEntry)
    const onHidden = () => {
      if (document.visibilityState === 'hidden') onPageHide()
      else onForeground()
    }
    document.addEventListener('visibilitychange', onHidden, true)
    void document.fonts.ready.then(() => correct())
    return () => {
      observer.disconnect()
      mutations.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('touchstart', onPanStart)
      window.removeEventListener('touchmove', onPanMove)
      window.removeEventListener('touchend', onPanEnd)
      window.removeEventListener('wheel', onWheel)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointerup', onPointerEnd, true)
      window.removeEventListener('pointercancel', onPointerCancel, true)
      window.removeEventListener('touchcancel', onTouchCancel)
      window.removeEventListener('blur', onPageHide)
      document.removeEventListener('scrollend', onScrollEnd)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('focus', onForeground, true)
      window.removeEventListener('pageshow', onForeground, true)
      window.removeEventListener('skyanchor-save-now', saveNow)
      window.removeEventListener('skyanchor-before-navigation', onDeparture)
      window.removeEventListener('skyanchor-restore-navigation', onRestoreEntry)
      document.removeEventListener('visibilitychange', onHidden, true)
    }
  }, [enabled, did, feed, entry, keySignature])

  return {
    notice: saveError || notice,
    saveError,
    capture,
    snapshot,
    preserve(place: ReadingPlace, update: () => void) {
      if (suspended.current && document.visibilityState !== 'hidden') {
        suspended.current = false
      }
      clearScrollIntent()
      jumpStart.current = undefined
      desired.current = place
      exactTarget.current = true
      initialized.current = true
      settled.current = false
      panningUntil.current = 0
      if (pendingPreserveTimer.current !== undefined) {
        clearTimeout(pendingPreserveTimer.current)
        pendingPreserveTimer.current = undefined
      }
      pendingPreserve.current = place.anchor
      latest.current.onPreserveAnchor?.(place.anchor)
      const previousKeys = latest.current.keySignature
      try {
        flushSync(update)
      } catch (error) {
        clearPendingPreserve()
        throw error
      }
      if (latest.current.keySignature !== previousKeys) {
        clearPendingPreserve()
      } else {
        /*
         * TanStack Query notifies observers asynchronously via setTimeout(0),
         * so flushSync(update) may not commit the updated keys until the next
         * macrotask. Keep onPreserveAnchor active until the layout effect sees
         * the new keys, with a fallback timer in case keys did not change.
         */
        pendingPreserveTimer.current = setTimeout(() => {
          pendingPreserveTimer.current = undefined
          clearPendingPreserve()
        }, 100)
      }
      correct(true)
    },
    abandonTarget(update: () => void) {
      clearScrollIntent()
      clearPendingPreserve()
      restoringEntry.current = false
      staleAfterPan.current = false
      pendingTarget.current?.cancel()
      desired.current = undefined
      capturePaused.current = true
      latest.current.onUserScroll?.()
      flushSync(update)
      correctedScrollY.current = window.scrollY
    },
    setTarget(
      place: ReadingPlace | undefined,
      exact = false,
      signal?: AbortSignal,
    ): Promise<void> {
      pendingTarget.current?.cancel()
      clearPendingPreserve()
      jumpStart.current = undefined
      restoringEntry.current = false
      staleAfterPan.current = false
      panningUntil.current = 0
      clearScrollIntent()
      capturePaused.current = false
      desired.current = place
      exactTarget.current = exact
      initialized.current = true
      setNotice('')
      if (!place) return Promise.resolve()
      switching.current = true
      correctedScrollY.current = window.scrollY
      const active = lifetime.current
      return new Promise((resolve, reject) => {
        let attempts = 0
        // Sticky headers can change their viewport position after the first scroll.
        let stableFrames = 0
        const pending = {
          frame: 0,
          cancel: () =>
            fail(
              new Error(
                l`Reading restore cancelled. Your saved place was not consumed.`,
              ),
            ),
        }
        const fail = (error: Error) => {
          if (pendingTarget.current !== pending) return
          cancelAnimationFrame(pending.frame)
          cancelAnimationFrame(correctionFrame.current)
          correcting.current = false
          pendingTarget.current = undefined
          exactTarget.current = false
          switching.current = false
          capturePaused.current = true
          desired.current = undefined
          setNotice(error.message)
          reject(error)
        }
        const settle = () => {
          if (pendingTarget.current !== pending) return
          if (
            lifetime.current !== active ||
            signal?.aborted ||
            !active.alive ||
            !latest.current.enabled ||
            (did && active.epoch !== readingEpoch(did))
          ) {
            pending.cancel()
            return
          }
          const delta = correct()
          if (pendingTarget.current !== pending) return
          stableFrames =
            delta !== undefined &&
            Number.isFinite(delta) &&
            Math.abs(delta) <= READING_POSITION_TOLERANCE
              ? stableFrames + 1
              : 0
          if (stableFrames >= 3) {
            const chosen = chooseAnchor(place, latest.current.keys)
            if (!chosen.key) {
              fail(
                new Error(
                  l`Saved place is outside this bounded history window. Your checkpoint was preserved.`,
                ),
              )
              return
            }
            const restored = chosen.fallback
              ? {
                  ...place,
                  anchor: chosen.key,
                  offset: 0,
                  neighbors: place.neighbors.filter(key => key !== chosen.key),
                }
              : place
            correctedScrollY.current = window.scrollY
            switching.current = false
            if (!savePlace(restored)) {
              fail(
                new Error(
                  l`Reading restore could not be saved. Your checkpoint was preserved.`,
                ),
              )
              return
            }
            pendingTarget.current = undefined
            departures.delete(entry)
            exactTarget.current = false
            resolve()
            return
          }
          if (++attempts >= 60) {
            fail(
              new Error(
                l`Reading restore did not settle. Your checkpoint was preserved; try Return again.`,
              ),
            )
            return
          }
          pending.frame = requestAnimationFrame(settle)
        }
        pendingTarget.current = pending
        pending.frame = requestAnimationFrame(settle)
      })
    },
  }
}
