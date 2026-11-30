import {NavigationContainer} from '@react-navigation/native'
import {createNativeStackNavigator} from '@react-navigation/native-stack'
import {render, screen} from '@testing-library/react-native'

import {type CommonNavigatorParams} from '#/lib/routes/types'
import {AtmosphereActivityListScreen} from '../index'
import {useActivityListQuery} from '../useActivityListQuery'

jest.mock('@lingui/react', () => ({
  useLingui: () => ({_: (value: {message: string}) => value.message}),
  Trans: () => null,
}))
jest.mock('#/analytics', () => ({
  useAnalytics: () => ({
    features: {AtmosphereScreenEnable: 'activity', enabled: () => true},
  }),
}))
jest.mock('#/lib/appState', () => ({useAppState: () => 'active'}))
jest.mock('#/alf', () => ({atoms: {}, useTheme: () => ({atoms: {}})}))
jest.mock('#/components/Layout', () => {
  const native =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {
    Screen: native.View,
    Header: {
      Outer: native.View,
      Content: native.View,
      TitleText: native.Text,
      BackButton: () => null,
      Slot: () => null,
    },
  }
})
jest.mock('#/view/com/util/error/ErrorMessage', () => {
  const native =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {
    ErrorMessage: ({message}: {message: string}) => (
      <native.Text>{message}</native.Text>
    ),
  }
})
jest.mock('#/view/com/util/List', () => ({List: () => null}))
jest.mock('#/view/screens/NotFound', () => ({NotFoundScreen: () => null}))
jest.mock('#/components/Lists', () => ({ListFooter: () => null}))
jest.mock('#/components/Loader', () => ({Loader: () => null}))
jest.mock(
  '#/screens/Atmosphere/ActivityTab/components/ActivityContentHider',
  () => ({
    ActivityContentHider: () => null,
  }),
)
jest.mock('#/screens/Atmosphere/ActivityTab/components/ActivityRow', () => ({
  ActivityContentCard: () => null,
  ActivityWarning: () => null,
}))
jest.mock('#/screens/Atmosphere/metrics/context', () => ({
  AtmosphereContentItem: () => null,
  AtmosphereMetricsScope: () => null,
  useLogContentImpression: () => {},
}))
jest.mock('#/screens/Atmosphere/metrics/useLoadMetrics', () => ({
  useLoadMetrics: () => ({}),
}))
jest.mock('../useActivityListQuery', () => ({useActivityListQuery: jest.fn()}))

const Stack = createNativeStackNavigator<CommonNavigatorParams>()

it('shows a visible invalid-link error on the enabled route without fetching records', () => {
  render(
    <NavigationContainer>
      <Stack.Navigator screenOptions={{headerShown: false}}>
        <Stack.Screen
          name="AtmosphereActivityList"
          component={AtmosphereActivityListScreen}
          initialParams={{uris: '%'}}
        />
      </Stack.Navigator>
    </NavigationContainer>,
  )
  expect(
    screen.getByText(
      'This activity link is invalid. Go back and open another activity.',
    ),
  ).toBeTruthy()
  expect(useActivityListQuery).not.toHaveBeenCalled()
})
