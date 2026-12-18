import {useEffect, useRef, useState} from 'react'
import {Trans, useLingui} from '@lingui/react/macro'

import {logger} from '#/logger'
import {Text} from '#/components/Typography'
import {type UpdateSaveRequest} from './update'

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
      },
      error => {
        logger.error('SkyAnchor PWA registration failed', {message: error})
        if (active) setFailed(true)
      },
    )
    return () => {
      active = false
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
