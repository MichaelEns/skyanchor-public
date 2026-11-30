import {Platform} from 'react-native'
import {getCalendars} from 'expo-localization'
import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals'

import {BSKY_FEED_OWNER_DIDS, DISCOVER_FEED_URI} from '#/lib/constants'
import {type UsePreferencesQueryResponse} from '#/state/queries/preferences'
import {device} from '#/storage'

let mockRankingContextEnabled = true
jest.mock('#/env', () => ({
  IS_WEB: false,
  get BSKY_RANKING_CONTEXT_ENABLED() {
    return mockRankingContextEnabled
  },
}))
jest.mock('#/storage', () => ({device: {get: jest.fn()}}))

import {
  aggregateUserInterests,
  createBskyAppviewHeaders,
  createBskyFeedHeaders,
  createBskyTopicsHeader,
} from '../utils'

beforeEach(() => {
  mockRankingContextEnabled = true
  jest.mocked(device.get).mockReset()
  jest
    .mocked(getCalendars)
    .mockReset()
    .mockReturnValue([calendar(null)])
  jest.replaceProperty(Platform, 'OS', 'ios')
})
afterEach(() => {
  jest.restoreAllMocks()
})

describe('createBskyFeedHeaders', () => {
  it.each(['web', 'ios', 'android'] as const)(
    'does not read or disclose ranking context on %s when the fork gate is disabled',
    platform => {
      mockRankingContextEnabled = false
      jest.replaceProperty(Platform, 'OS', platform)
      jest.mocked(device.get).mockReturnValue({
        countryCode: 'JP',
        regionCode: '13',
        city: 'Tokyo',
        ip: '2001:db8::1',
      })
      jest.mocked(getCalendars).mockReturnValue([calendar('Asia/Tokyo')])

      expect(createBskyAppviewHeaders()).toEqual({})
      for (const did of BSKY_FEED_OWNER_DIDS) {
        expect(
          createBskyFeedHeaders(`at://${did}/app.bsky.feed.generator/test`),
        ).toEqual({})
      }
      expect(device.get).not.toHaveBeenCalled()
      expect(getCalendars).not.toHaveBeenCalled()
    },
  )

  it.each(['web', 'ios', 'android'] as const)(
    'sends the %s platform even without geolocation data',
    platform => {
      jest.replaceProperty(Platform, 'OS', platform)
      expect(createBskyFeedHeaders(DISCOVER_FEED_URI)).toEqual({
        'x-atproto-bsky-platform': platform,
      })
    },
  )

  it.each(BSKY_FEED_OWNER_DIDS)(
    'sends service data to feeds owned by %s and encodes the city',
    did => {
      jest.mocked(device.get).mockReturnValue({
        countryCode: 'JP',
        regionCode: '13',
        city: '東京',
        ip: '2001:db8::1',
      })

      expect(
        createBskyFeedHeaders(`at://${did}/app.bsky.feed.generator/test`),
      ).toEqual({
        'x-atproto-bsky-platform': 'ios',
        'x-atproto-bsky-geo-country': 'JP',
        'x-atproto-bsky-geo-region': '13',
        'x-atproto-bsky-geo-city': '%E6%9D%B1%E4%BA%AC',
        'x-atproto-bsky-geo-ip': '2001:db8::1',
      })
      expect(device.get).toHaveBeenCalledTimes(1)
      expect(device.get).toHaveBeenCalledWith(['geolocationServiceResponse'])
    },
  )

  it('does not send platform, location or timezone to third-party feeds', () => {
    expect(
      createBskyFeedHeaders(
        'at://did:example:feed/app.bsky.feed.generator/test',
      ),
    ).toEqual({})
    expect(device.get).not.toHaveBeenCalled()
    expect(getCalendars).not.toHaveBeenCalled()
  })

  it('sends the device timezone and reads it on each request', () => {
    const calendars = jest.mocked(getCalendars)
    calendars.mockReturnValueOnce([calendar('Asia/Tokyo')])
    expect(createBskyFeedHeaders(DISCOVER_FEED_URI)).toEqual({
      'x-atproto-bsky-platform': 'ios',
      'x-atproto-bsky-timezone': 'Asia/Tokyo',
    })

    calendars.mockReturnValueOnce([calendar('America/Sao_Paulo')])
    expect(createBskyFeedHeaders(DISCOVER_FEED_URI)).toEqual({
      'x-atproto-bsky-platform': 'ios',
      'x-atproto-bsky-timezone': 'America/Sao_Paulo',
    })
  })

  it('omits the timezone when the device does not report one', () => {
    jest.mocked(getCalendars).mockReturnValueOnce([calendar(null)])
    expect(createBskyFeedHeaders(DISCOVER_FEED_URI)).toEqual({
      'x-atproto-bsky-platform': 'ios',
    })
  })

  it('omits missing values and reads updated service data on each request', () => {
    const get = jest.mocked(device.get)
    get.mockReturnValueOnce(undefined)
    expect(createBskyFeedHeaders(DISCOVER_FEED_URI)).toEqual({
      'x-atproto-bsky-platform': 'ios',
    })

    get.mockReturnValueOnce({countryCode: 'US', regionCode: undefined})
    expect(createBskyFeedHeaders(DISCOVER_FEED_URI)).toEqual({
      'x-atproto-bsky-platform': 'ios',
      'x-atproto-bsky-geo-country': 'US',
    })

    get.mockReturnValueOnce({countryCode: '', regionCode: '', city: '', ip: ''})
    expect(createBskyFeedHeaders(DISCOVER_FEED_URI)).toEqual({
      'x-atproto-bsky-platform': 'ios',
    })
  })
})

function calendar(timeZone: string | null) {
  return {calendar: null, uses24hourClock: null, firstWeekday: null, timeZone}
}

function preferences(
  interests: Pick<
    UsePreferencesQueryResponse['interests'],
    'tags' | 'updatedAt'
  >,
) {
  return {interests} as UsePreferencesQueryResponse
}

describe('aggregateUserInterests', () => {
  it('appends the update timestamp after a semicolon', () => {
    expect(
      createBskyTopicsHeader(
        aggregateUserInterests(
          preferences({
            tags: ['animals', 'music'],
            updatedAt: '2026-09-03T17:00:00.000Z',
          }),
        ),
      ),
    ).toEqual({
      'x-atproto-bsky-topics': 'animals,music;2026-09-03T17:00:00.000Z',
    })
  })

  it('supports interests created before update timestamps were recorded', () => {
    expect(aggregateUserInterests(preferences({tags: ['animals']}))).toBe(
      'animals',
    )
  })

  it('passes the timestamp when the user has no selected interests', () => {
    expect(
      aggregateUserInterests(
        preferences({
          tags: [],
          updatedAt: '2026-09-03T17:00:00.000Z',
        }),
      ),
    ).toBe(';2026-09-03T17:00:00.000Z')
  })
})
