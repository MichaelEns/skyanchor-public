import {View} from 'react-native'
import {useLingui} from '@lingui/react/macro'

import {atoms as a, useTheme} from '#/alf'
import {type Props as SVGIconProps} from '#/components/icons/common'
import {Image_Stroke2_Corner2_Rounded as ImageIcon} from '#/components/icons/Image'
import {IS_IOS} from '#/env'
import {getSharePlatform, type SharePlatformId} from './catalog'
import {MailEnvelope, MessagesBubble} from './icons'

export type BrandAppearance = {
  icon: React.ComponentType<SVGIconProps>
}

export const INSTAGRAM_APPEARANCE: BrandAppearance = {icon: ImageIcon}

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

/** Permitted symbols accompany destination labels instead of service marks. */
export function SharePlatformIcon({
  id,
  size,
  pressed = false,
}: {
  id: SharePlatformId
  size: number
  pressed?: boolean
}) {
  return (
    <BrandIcon
      appearance={{
        icon: id === 'email' || id === 'gmail' ? MailEnvelope : MessagesBubble,
      }}
      gradientId={`share-platform-${id}`}
      size={size}
      pressed={pressed}
    />
  )
}

export function BrandIcon({
  appearance: {icon: Icon},
  size,
  pressed = false,
}: {
  appearance: BrandAppearance
  gradientId: string
  size: number
  pressed?: boolean
}) {
  const t = useTheme()
  return (
    <View
      style={[
        a.align_center,
        a.justify_center,
        a.rounded_full,
        t.atoms.bg_contrast_100,
        {width: size, height: size, opacity: pressed ? 0.8 : 1},
      ]}>
      <Icon width={size * 0.54} fill={t.palette.contrast_700} />
    </View>
  )
}
