import {type PropsWithChildren} from 'react'
import {Platform} from 'react-native'
import {type ModerationOpts} from '@bsky/sdk/moderation'
import {
  type InfiniteData,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import {act, renderHook, waitFor} from '@testing-library/react-native'

import {logger} from '#/logger'
import {useAppviewClient} from '#/state/session'
import {
  article,
  gallery,
  manton,
  moderationOpts,
  NSID,
  recordUri,
} from '#/screens/Atmosphere/activity/__tests__/fixtures'
import {type ProfileMapper} from '#/screens/Atmosphere/data/mapProfiles'
import {app} from '#/lexicons'
import {device} from '#/storage'
import {
  findAllProfilesInQueryData,
  useActivityFeedQuery,
} from '../useActivityFeedQuery'

jest.mock('#/state/session', () => ({
  useAppviewClient: jest.fn(),
  useSession: () => ({
    currentAccount: mockViewer ? {did: mockViewer} : undefined,
  }),
}))
jest.mock('#/state/preferences/languages', () => ({
  useLanguagePrefs: () => ({contentLanguages: mockLanguages}),
}))
jest.mock('#/state/preferences/moderation-opts', () => ({
  useModerationOpts: () => mockModerationOpts,
}))
jest.mock('#/state/queries/preferences', () => ({
  usePreferencesQuery: () => ({data: undefined}),
}))
jest.mock('#/state/cache/profile-shadow', () => ({
  useApplyProfileShadow: () => mockApplyProfileShadow,
}))
jest.mock('#/screens/Atmosphere/activity/components/LivestreamCard', () => ({
  isLive: () => false,
}))
jest.mock('#/env', () => ({
  IS_WEB: false,
  get BSKY_RANKING_CONTEXT_ENABLED() {
    return mockRankingContextEnabled
  },
}))
jest.mock('#/storage', () => ({device: {get: jest.fn()}}))
jest.mock('#/logger', () => ({logger: {warn: jest.fn()}}))

let mockViewer: string | undefined = 'did:plc:viewer'
let mockRankingContextEnabled = true
let mockLanguages = ['en']
let mockModerationOpts: ModerationOpts | undefined
let mockApplyProfileShadow: ProfileMapper

function response(
  views: app.bsky.unspecced.getAtmosphereRecommendedActivity.Item['view'][] = [
    article(),
    gallery(),
  ],
): app.bsky.unspecced.getAtmosphereRecommendedActivity.$OutputBody {
  return {
    items: views.map(view => ({view})),
    recIdStr: '18446744073709551615',
    feedUri:
      'at://did:web:recommendations.test/app.bsky.feed.generator/activity',
    feedDid: 'did:web:activity-feedback.test',
  }
}

function setup() {
  const client = {did: 'did:plc:viewer', call: jest.fn()}
  jest.mocked(useAppviewClient).mockReturnValue({
    ...client,
    call(method: unknown, ...args: unknown[]) {
      if (method === app.bsky.unspecced.getAtmosphereTimelineV2)
        return Promise.resolve({feed: [], relatedViews: []})
      return client.call(method, ...args)
    },
  } as never)
  const queryClient = new QueryClient({
    defaultOptions: {queries: {gcTime: Infinity, retry: false}},
  })
  const wrapper = ({children}: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  return {client, queryClient, wrapper}
}

beforeEach(() => {
  mockRankingContextEnabled = true
  mockViewer = 'did:plc:viewer'
  jest.mocked(device.get).mockReset()
  jest.mocked(logger.warn).mockClear()
  mockLanguages = ['en']
  mockModerationOpts = moderationOpts
  mockApplyProfileShadow = profile => profile
})

it('reports optional recommendation failure while preserving the activity response', async () => {
  const {client, queryClient, wrapper} = setup()
  const error = new Error('Recommendations temporarily unavailable')
  client.call.mockRejectedValue(error)
  const {result} = renderHook(() => useActivityFeedQuery(), {wrapper})

  await waitFor(() => expect(result.current.isSuccess).toBe(true))
  expect(result.current.data?.recommendations).toBeUndefined()
  expect(
    queryClient.getQueryData<InfiniteData<{timeline: unknown}>>(
      queryClient.getQueryCache().getAll()[0].queryKey,
    )?.pages[0].timeline,
  ).toEqual({feed: [], relatedViews: []})
  expect(logger.warn).toHaveBeenCalledWith(
    'Atmosphere recommendations unavailable',
    {safeMessage: error},
  )
})

it('does not add ranking metadata or read geolocation when the fork policy is disabled', async () => {
  mockRankingContextEnabled = false
  jest.mocked(device.get).mockReturnValue({
    countryCode: 'JP',
    regionCode: '13',
    city: 'Tokyo',
    ip: '2001:db8::1',
  })
  const {client, wrapper} = setup()
  client.call.mockResolvedValue(response())
  const {result} = renderHook(() => useActivityFeedQuery(), {
    wrapper,
  })

  await waitFor(() => expect(result.current.isSuccess).toBe(true))
  expect(client.call).toHaveBeenCalledWith(
    app.bsky.unspecced.getAtmosphereRecommendedActivity,
    {limit: 50, langs: ['en']},
    {
      signal: expect.any(AbortSignal),
      headers: {'Accept-Language': 'en', 'x-atproto-bsky-topics': ''},
    },
  )
  expect(device.get).not.toHaveBeenCalled()
})

it('fetches one batch in recommendation order and keeps the raw response and recommendation ID', async () => {
  const {client, queryClient, wrapper} = setup()
  const data = response([gallery(), article()])
  client.call.mockResolvedValue(data)
  const {result} = renderHook(() => useActivityFeedQuery(), {
    wrapper,
  })

  await waitFor(() => expect(result.current.isSuccess).toBe(true))
  expect(client.call).toHaveBeenCalledWith(
    app.bsky.unspecced.getAtmosphereRecommendedActivity,
    {limit: 50, langs: ['en']},
    {
      signal: expect.any(AbortSignal),
      headers: {
        'Accept-Language': 'en',
        'x-atproto-bsky-platform': Platform.OS,
        'x-atproto-bsky-topics': '',
      },
    },
  )
  expect(
    result.current.data?.recommendations?.items.map(item => item.content.type),
  ).toEqual(['gallery', 'article'])
  expect(result.current.data?.recommendations).toMatchObject({
    recIdStr: data.recIdStr,
    feedUri: data.feedUri,
    feedDid: data.feedDid,
  })
  expect(
    queryClient.getQueryData<InfiniteData<{recommendations: typeof data}>>(
      queryClient.getQueryCache().getAll()[0].queryKey,
    )?.pages[0].recommendations,
  ).toBe(data)
})

it('deduplicates content URLs while preserving the first recommendation and raw cache', async () => {
  const {client, queryClient, wrapper} = setup()
  const firstArticle = article(undefined, {
    uri: 'https://bskycheck.com/stats.php',
    title: 'First article',
  })
  const firstGallery = gallery()
  const data = response([
    firstArticle,
    firstGallery,
    {...firstArticle, title: 'Duplicate article'},
    {...firstGallery, title: 'Duplicate gallery'},
    article('another.example.com'),
  ])
  client.call.mockResolvedValue(data)
  const {result} = renderHook(() => useActivityFeedQuery(), {
    wrapper,
  })

  await waitFor(() => expect(result.current.isSuccess).toBe(true))
  expect(
    result.current.data?.recommendations?.items.map(item => item.content.view),
  ).toEqual([firstArticle, firstGallery, article('another.example.com')])
  expect(
    queryClient.getQueryData<InfiniteData<{recommendations: typeof data}>>(
      queryClient.getQueryCache().getAll()[0].queryKey,
    )?.pages[0].recommendations,
  ).toBe(data)
})

it('waits for moderation preferences before fetching', async () => {
  const {client, wrapper} = setup()
  mockModerationOpts = undefined
  client.call.mockResolvedValue(response())
  const {result, rerender} = renderHook(() => useActivityFeedQuery(), {wrapper})
  expect(client.call).not.toHaveBeenCalled()

  mockModerationOpts = moderationOpts
  rerender({})
  await waitFor(() => expect(result.current.isSuccess).toBe(true))
  expect(client.call).toHaveBeenCalledTimes(1)
})

it('replaces the batch on refresh instead of appending', async () => {
  const {client, wrapper} = setup()
  client.call
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(response([article('new.example.com')]))
  const {result} = renderHook(() => useActivityFeedQuery(), {
    wrapper,
  })
  await waitFor(() =>
    expect(result.current.data?.recommendations?.items).toHaveLength(2),
  )

  await act(async () => {
    await result.current.refetch()
  })
  await waitFor(() =>
    expect(result.current.data?.recommendations?.items).toHaveLength(1),
  )
  expect(result.current.data?.recommendations?.items[0].content.view.uri).toBe(
    'https://new.example.com/post',
  )
  expect(client.call).toHaveBeenCalledTimes(2)
})

it('uses separate caches when languages or the viewer change, including logged out', async () => {
  const {client, queryClient, wrapper} = setup()
  client.call.mockResolvedValue(response())
  const {result, rerender} = renderHook(() => useActivityFeedQuery(), {wrapper})
  await waitFor(() => expect(result.current.isSuccess).toBe(true))

  mockLanguages = []
  rerender({})
  await waitFor(() => expect(client.call).toHaveBeenCalledTimes(2))
  expect(client.call).toHaveBeenLastCalledWith(
    app.bsky.unspecced.getAtmosphereRecommendedActivity,
    {limit: 50},
    expect.anything(),
  )

  mockViewer = undefined
  rerender({})
  await waitFor(() => expect(result.current.fetchStatus).toBe('idle'))
  expect(client.call).toHaveBeenCalledTimes(2)
  expect(result.current.data).toBeUndefined()
  expect(queryClient.getQueryCache().getAll()).toHaveLength(3)
})

it('finds cached owners and publisher profiles, and re-filters shadows without a request', async () => {
  const {client, queryClient, wrapper} = setup()
  const owned = {
    associatedRefs: [{uri: recordUri(manton, NSID.document), cid: 'bafycid'}],
    associatedProfiles: [manton],
  }
  client.call.mockResolvedValue(
    response([
      article(undefined, {
        ...owned,
        publisher: {...article().publisher!, ...owned},
      }),
      {...gallery(), associatedRefs: owned.associatedRefs},
    ]),
  )
  const {result, rerender} = renderHook(() => useActivityFeedQuery(), {wrapper})
  await waitFor(() =>
    expect(result.current.data?.recommendations?.items).toHaveLength(2),
  )
  expect([...findAllProfilesInQueryData(queryClient, manton.did)]).toHaveLength(
    3,
  )

  mockApplyProfileShadow = profile => ({
    ...profile,
    viewer: {...profile.viewer, muted: true},
  })
  rerender({})
  expect(result.current.data?.recommendations?.items).toEqual([])
  expect(client.call).toHaveBeenCalledTimes(1)

  mockApplyProfileShadow = profile => profile
  rerender({})
  expect(result.current.data?.recommendations?.items).toHaveLength(2)
})

it.each(['muted', 'blocked'])(
  'filters a %s header author even when associatedRefs are absent',
  async state => {
    const {client, wrapper} = setup()
    client.call.mockResolvedValue(
      response([
        article(undefined, {
          associatedProfiles: [manton],
          createdAt: '2026-11-13T12:00:00Z',
        }),
        {...gallery(), createdAt: '2026-11-13T12:00:00Z'},
      ]),
    )
    const {result, rerender} = renderHook(() => useActivityFeedQuery(), {
      wrapper,
    })
    await waitFor(() =>
      expect(result.current.data?.recommendations?.items).toHaveLength(2),
    )

    mockApplyProfileShadow = profile => ({
      ...profile,
      viewer: {
        ...profile.viewer,
        ...(state === 'muted'
          ? {muted: true}
          : {blocking: 'at://did:plc:viewer/app.bsky.graph.block/1' as const}),
      },
    })
    rerender({})
    expect(result.current.data?.recommendations?.items).toEqual([])
    expect(client.call).toHaveBeenCalledTimes(1)
  },
)

it('skips unknown views and galleries without an image or author', async () => {
  const {client, wrapper} = setup()
  client.call.mockResolvedValue(
    response([
      {$type: 'future.example#view'} as never,
      {...gallery(), items: []},
      {...gallery(), associatedProfiles: []},
      article(),
    ]),
  )
  const {result} = renderHook(() => useActivityFeedQuery(), {
    wrapper,
  })
  await waitFor(() => expect(result.current.isSuccess).toBe(true))
  expect(
    result.current.data?.recommendations?.items.map(item => item.content.type),
  ).toEqual(['article'])
})
