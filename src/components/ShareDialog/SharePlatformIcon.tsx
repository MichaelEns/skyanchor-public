import {View} from 'react-native'
import {useLingui} from '@lingui/react/macro'

import {atoms as a, useTheme} from '#/alf'
import {IS_IOS} from '#/env'
import {getSharePlatform, type SharePlatformId} from './catalog'
import {MailEnvelope, MessagesBubble} from './icons'

export function useSharePlatformLabel(id: SharePlatformId): string {
  const {t: l} = useLingui()
  switch (id) {
    case 'messages':
      return IS_IOS
        ? l({
            message: 'Messages',
            comment: 'Share target that opens the iPhone’s Messages app',
          })
        : l({
            message: 'SMS',
            comment:
              'Share target on Android that opens the phone’s text messaging app',
          })
    case 'email':
      return l({
        message: 'Email',
        comment: 'Share target that opens the email app',
      })
    default:
      return getSharePlatform(id).label
  }
}

/**
 * Permitted Lucide symbols accompany the destination's adjacent text label,
 * rather than redistributing service trademarks.
 */
export function SharePlatformIcon({
  id,
  size,
  pressed = false,
}: {
  id: SharePlatformId
  size: number
  pressed?: boolean
}) {
  const t = useTheme()
  const Icon = id === 'email' || id === 'gmail' ? MailEnvelope : MessagesBubble

  return (
    <View
      style={[
        a.align_center,
        a.justify_center,
        a.rounded_full,
        {
          width: size,
          height: size,
          backgroundColor: t.palette.primary_500,
          opacity: pressed ? 0.8 : 1,
        },
      ]}>
      <Icon width={size * 0.6} fill="#FFFFFF" />
    </View>
  )
}
