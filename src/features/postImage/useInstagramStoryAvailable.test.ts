import {act, renderHook, waitFor} from '@testing-library/react-native'

import {logger} from '#/logger'
import {useInstagramStoryAvailable} from './useInstagramStoryAvailable'

let mockAppId = ''
const mockIsAvailable = jest.fn<Promise<boolean>, []>()

jest.mock('@bsky.app/expo-bluesky-swiss-army', () => ({
  InstagramStory: {isAvailable: () => mockIsAvailable()},
}))
jest.mock('./const', () => ({
  get FACEBOOK_APP_ID() {
    return mockAppId
  },
}))
jest.mock('#/logger', () => ({logger: {warn: jest.fn()}}))

beforeEach(() => {
  mockAppId = ''
  jest.clearAllMocks()
})

it('does not probe installed apps without a fork-owned registration', () => {
  const {result, rerender} = renderHook(
    ({enabled}: {enabled: boolean}) => useInstagramStoryAvailable({enabled}),
    {initialProps: {enabled: true}},
  )

  expect(result.current).toBe(false)
  expect(mockIsAvailable).not.toHaveBeenCalled()
  rerender({enabled: false})
  expect(result.current).toBe(false)
  expect(mockIsAvailable).not.toHaveBeenCalled()
})

it('checks only when enabled and ignores a response after disabling', async () => {
  mockAppId = 'fork-owned-test-registration'
  let resolve: (available: boolean) => void = () => {
    throw new Error('Availability request did not start')
  }
  mockIsAvailable.mockImplementation(
    () =>
      new Promise(done => {
        resolve = done
      }),
  )
  const {result, rerender} = renderHook(
    ({enabled}: {enabled: boolean}) => useInstagramStoryAvailable({enabled}),
    {initialProps: {enabled: false}},
  )
  expect(mockIsAvailable).not.toHaveBeenCalled()

  rerender({enabled: true})
  expect(mockIsAvailable).toHaveBeenCalledTimes(1)
  rerender({enabled: false})
  await act(async () => {
    resolve(true)
    await Promise.resolve()
  })
  expect(result.current).toBe(false)

  mockIsAvailable.mockResolvedValue(true)
  rerender({enabled: true})
  await waitFor(() => expect(result.current).toBe(true))
})

it('keeps sharing unavailable and reports a failed capability check', async () => {
  mockAppId = 'fork-owned-test-registration'
  const error = new Error('Native capability check failed')
  mockIsAvailable.mockRejectedValue(error)
  const {result} = renderHook(() => useInstagramStoryAvailable({enabled: true}))

  await waitFor(() =>
    expect(logger.warn).toHaveBeenCalledWith(
      'Post image: could not check Story availability',
      {safeMessage: error},
    ),
  )
  expect(result.current).toBe(false)
})
