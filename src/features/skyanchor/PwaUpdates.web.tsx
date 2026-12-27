import {useEffect, useRef, useState} from 'react'
import {Trans, useLingui} from '@lingui/react/macro'

import {logger} from '#/logger'
import {Text} from '#/components/Typography'
import {type UpdateSaveRequest} from './update'

const UPDATE_CHECK_MIN_INTERVAL_MS = 15_000

export function PwaUpdates() {
  const {t: l} = useLingui()
  const [waiting, setWaiting] = useState<ServiceWorker>()
  const [failed, setFailed] = useState(false)
  const [captureError, setCaptureError] = useState('')
  const [phase, setPhase] = useState<'saving' | 'applying'>()
  const updating = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    let active = true
    let removeListeners: (() => void) | undefined
    void navigator.serviceWorker.register('/sw.js').then(
      registration => {
        if (!registration || !active) return
        const isUpgrade = (worker: ServiceWorker) => {
          const current =
            registration.active || navigator.serviceWorker.controller
          return !!current && current !== worker
        }
        if (registration.waiting && isUpgrade(registration.waiting))
          setWaiting(registration.waiting)
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing
          installing?.addEventListener('statechange', () => {
            if (
              active &&
              installing.state === 'installed' &&
              isUpgrade(installing) &&
              registration.waiting === installing
            )
              setWaiting(installing)
          })
        })
        let lastCheck = Date.now()
        let checking = false
        const checkForUpdate = () => {
          if (
            !active ||
            checking ||
            updating.current ||
            typeof registration.update !== 'function'
          )
            return
          if (
            typeof document !== 'undefined' &&
            document.visibilityState === 'hidden'
          )
            return
          const now = Date.now()
          if (now - lastCheck < UPDATE_CHECK_MIN_INTERVAL_MS) return
          lastCheck = now
          checking = true
          void Promise.resolve(registration.update())
            .catch(() => {})
            .finally(() => {
              checking = false
            })
        }
        const onVisibilityChange = () => {
          if (
            typeof document !== 'undefined' &&
            document.visibilityState === 'visible'
          )
            checkForUpdate()
        }
        if (typeof document !== 'undefined')
          document.addEventListener('visibilitychange', onVisibilityChange)
        if (typeof window !== 'undefined') {
          window.addEventListener('pageshow', checkForUpdate)
          window.addEventListener('online', checkForUpdate)
        }
        removeListeners = () => {
          if (typeof document !== 'undefined')
            document.removeEventListener('visibilitychange', onVisibilityChange)
          if (typeof window !== 'undefined') {
            window.removeEventListener('pageshow', checkForUpdate)
            window.removeEventListener('online', checkForUpdate)
          }
        }
      },
      error => {
        logger.error('SkyAnchor PWA registration failed', {message: error})
        if (active) setFailed(true)
      },
    )
    return () => {
      active = false
      removeListeners?.()
      updating.current?.abort()
    }
  }, [])
  async function applyUpdate() {
    if (!waiting || updating.current) return
    const controller = new AbortController()
    updating.current = controller
    setPhase('saving')
    setCaptureError('')
    try {
      const request: UpdateSaveRequest = {
        failed: false,
        saves: [],
        signal: controller.signal,
      }
      window.dispatchEvent(
        new CustomEvent('skyanchor-save-now', {detail: request}),
      )
      const results = await Promise.allSettled(request.saves)
      if (controller.signal.aborted) return
      const failure = results.find(result => result.status === 'rejected')
      if (failure?.status === 'rejected') throw failure.reason
      if (request.failed)
        throw new Error(
          l`Could not save your reading place. Update was not applied.`,
        )
      setPhase('applying')
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => window.location.reload(),
        {once: true, signal: controller.signal},
      )
      waiting.postMessage('ACTIVATE_SKYANCHOR_UPDATE')
    } catch (error) {
      if (!controller.signal.aborted) {
        controller.abort()
        logger.warn('SkyAnchor safe update was not applied', {message: error})
        setCaptureError(
          error instanceof Error
            ? error.message
            : l`Local reading-place storage is unavailable.`,
        )
        updating.current = undefined
        setPhase(undefined)
      }
    }
  }
  if (!waiting && !failed && !captureError) return null
  return (
    <div
      data-testid="skyanchor-pwa"
      style={{
        position: 'fixed',
        bottom: 8,
        right: 8,
        zIndex: 100,
        background: '#fff',
        padding: 12,
      }}>
      {failed && (
        <Text>
          <Trans>SkyAnchor update registration failed.</Trans>
        </Text>
      )}
      {captureError && (
        <Text accessibilityRole="alert">
          <Trans>
            Update was not applied. Your saved places and Return were kept.
          </Trans>{' '}
          {captureError}
        </Text>
      )}
      {waiting && (
        <>
          <button
            disabled={!!phase}
            aria-busy={!!phase}
            onClick={() => void applyUpdate()}>
            <Text>
              <Trans>Update SkyAnchor safely</Trans>
            </Text>
          </button>
          <button
            disabled={phase === 'applying'}
            onClick={() => {
              updating.current?.abort()
              updating.current = undefined
              setPhase(undefined)
              setWaiting(undefined)
              setCaptureError('')
            }}>
            <Text>
              <Trans>Not now</Trans>
            </Text>
          </button>
          {phase && (
            <div role="status">
              <Text>
                {phase === 'saving' ? (
                  <Trans>Saving your reading place before updating…</Trans>
                ) : (
                  <Trans>Applying update…</Trans>
                )}
              </Text>
            </div>
          )}
        </>
      )}
    </div>
  )
}
