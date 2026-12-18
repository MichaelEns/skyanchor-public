import {StyleSheet, View} from 'react-native'
import {Trans} from '@lingui/react/macro'

import {atoms as a, web} from '#/alf'
import {Button, ButtonIcon, ButtonText} from '#/components/Button'
import {ArrowRotateCounterClockwise_Stroke2_Corner0_Rounded as ArrowRotateIcon} from '#/components/icons/ArrowRotate'

export function LoadMoreRetryBtn({
  label,
  onPress,
  loading = false,
}: {
  label: string
  onPress: () => void
  loading?: boolean
}) {
  return (
    <View style={styles.loadMoreRetry}>
      <Button
        testID="retry-older-posts"
        label={label}
        accessibilityHint={label}
        color="secondary"
        size="large"
        disabled={loading}
        onPress={onPress}
        style={[a.flex_1, a.justify_center]}>
        <ButtonIcon icon={ArrowRotateIcon} />
        <ButtonText>
          <Trans>Retry older posts</Trans>
        </ButtonText>
      </Button>
    </View>
  )
}

const styles = StyleSheet.create({
  loadMoreRetry: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 0,
    marginTop: 1,
    paddingVertical: 12,
    paddingHorizontal: 20,
    ...web({paddingHorizontal: 84, paddingBottom: 92}),
  },
})
