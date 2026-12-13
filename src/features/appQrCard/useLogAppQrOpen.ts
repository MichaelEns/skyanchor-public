import {useEffect, useEffectEvent} from 'react'

import {useAnalytics} from '#/analytics'
import {IS_NATIVE, METRICS_API_HOST} from '#/env'
import {getAppQrOpenType} from './urls'

/**
 * Logs `appQrCard:open` when the app is opened, via a universal/app link, from
 * a URL encoded in the QR card. Web page loads are not counted as app opens.
 */
export function useLogAppQrOpen(linkingUrl: string | null) {
  const ax = useAnalytics()

  const log = useEffectEvent((url: string) => {
    const context = getAppQrOpenType(url)
    if (context) ax.metric('appQrCard:open', {context})
  })

  useEffect(() => {
    if (METRICS_API_HOST && IS_NATIVE && linkingUrl) log(linkingUrl)
  }, [linkingUrl])
}
