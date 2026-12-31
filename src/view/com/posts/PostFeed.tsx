import {
  memo,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  ActivityIndicator,
  AppState,
  Dimensions,
  LayoutAnimation,
  type ListRenderItemInfo,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from 'react-native'
import {moderatePost} from '@bsky/sdk/moderation'
import {type RichText as RichTextType} from '@bsky/sdk/richtext'
import {useLingui} from '@lingui/react/macro'
import {useIsFocused} from '@react-navigation/native'
import {useQueryClient} from '@tanstack/react-query'

import {RequestTimeoutError} from '#/lib/async/requestDeadline'
import {DISCOVER_FEED_URI, KNOWN_SHUTDOWN_FEEDS} from '#/lib/constants'
import {useBottomBarOffset} from '#/lib/hooks/useBottomBarOffset'
import {useInitialNumToRender} from '#/lib/hooks/useInitialNumToRender'
import {useNonReactiveCallback} from '#/lib/hooks/useNonReactiveCallback'
import {isNetworkError} from '#/lib/strings/errors'
import {logger} from '#/logger'
import {usePostAuthorShadowFilter} from '#/state/cache/profile-shadow'
import {listenPostCreated} from '#/state/events'
import {useModerationOpts} from '#/state/preferences/moderation-opts'
import {useTrendingSettings} from '#/state/preferences/trending'
import {STALE} from '#/state/queries'
import {
  type AuthorFilter,
  type FeedDescriptor,
  type FeedParams,
  type FeedPostSlice,
  type FeedPostSliceItem,
  pollLatest,
  RQKEY,
  usePostFeedQuery,
} from '#/state/queries/post-feed'
import {type FeedPageUnselected} from '#/state/queries/post-feed'
import {truncateAndInvalidate} from '#/state/queries/util'
import {useAppviewClient, useSession} from '#/state/session'
import {useProgressGuide} from '#/state/shell/progress-guide'
import {useSelectedFeed} from '#/state/shell/selected-feed'
import {List, type ListRef} from '#/view/com/util/List'
import {LoadMoreRetryBtn} from '#/view/com/util/LoadMoreRetryBtn'
import * as Toast from '#/view/com/util/Toast'
import {type VideoFeedSourceContext} from '#/screens/VideoFeed/types'
import {atoms as a, useLayoutBreakpoints, useTheme} from '#/alf'
import {
  AgeAssuranceDismissibleFeedBanner,
  useInternalState as useAgeAssuranceBannerState,
} from '#/components/ageAssurance/AgeAssuranceDismissibleFeedBanner'
import {ProgressGuide, SuggestedFollows} from '#/components/FeedInterstitials'
import {
  PostFeedVideoGridRow,
  PostFeedVideoGridRowPlaceholder,
  useVideoGridColumns,
} from '#/components/feeds/PostFeedVideoGridRow'
import {RepliesFeedLimited} from '#/components/feeds/RepliesFeedLimited'
import {FeedTrendingTopicsInterstitial} from '#/components/interstitials/FeedTrendingTopics'
import {TrendingVideos as TrendingVideosInterstitial} from '#/components/interstitials/TrendingVideos'
import {isStandardSiteEmbed} from '#/components/Post/Embed/StandardSiteEmbed/utils'
import {PostFeedSkeleton} from '#/components/PostFeedSkeleton'
import {RichText} from '#/components/RichText'
import {useAnalytics} from '#/analytics'
import {IS_IOS, IS_NATIVE, IS_WEB} from '#/env'
import {useFeedFeedbackContext} from '#/features/feedFeedback'
import {type getItemsForFeedback as getV2ItemsForFeedback} from '#/features/followingV2/home/PostFeed'
import {DiscoverFeedLiveEventFeedsAndTrendingBanner} from '#/features/liveEvents/components/DiscoverFeedLiveEventFeedsAndTrendingBanner'
import {
  isStatusStillActive,
  isStatusValidForViewers,
  useLiveNowConfig,
} from '#/features/liveNow'
import {
  JUMP_RETURN_PREFIX,
  occurrenceKey,
  readingEpoch,
  type ReadingPlace,
  readingStorageKey,
  readReturnCheckpoint,
  readSnapshot,
  type ResumeOptions,
  RETURN_PREFIX,
  sameReadingPlace,
  saveReturnCheckpoint,
  validReadingFeed,
} from '#/features/skyanchor/domain'
import {
  bridgeNewer,
  isNewReadingOccurrence,
  NewerHistoryError,
  persistWindow,
  rawKey,
  readingFeedAPI,
  recoverRemoteWindow,
  RemoteRecoveryError,
  restoreWindow,
  snapshotWindow,
} from '#/features/skyanchor/feed'
import {ReadingToolbar} from '#/features/skyanchor/ReadingToolbar'
import {useReadingPlace} from '#/features/skyanchor/useReadingPlace'
import {app} from '#/lexicons'
import * as bsky from '#/types/bsky'
import {ComposerPrompt} from '../feeds/ComposerPrompt'
import {DiscoverFallbackHeader} from './DiscoverFallbackHeader'
import {FeedShutdownMsg} from './FeedShutdownMsg'
import {PostFeedErrorMessage} from './PostFeedErrorMessage'
import {PostFeedItem} from './PostFeedItem'
import {ShowLessFollowup} from './ShowLessFollowup'
import {ViewFullThread} from './ViewFullThread'

type FeedRow =
  | {
      type: 'loading'
      key: string
    }
  | {
      type: 'empty'
      key: string
    }
  | {
      type: 'error'
      key: string
    }
  | {
      type: 'loadMoreError'
      key: string
    }
  | {
      type: 'feedShutdownMsg'
      key: string
    }
  | {
      type: 'fallbackMarker'
      key: string
    }
  | {
      type: 'description'
      key: string
      value: RichTextType
    }
  | {
      type: 'sliceItem'
      key: string
      slice: FeedPostSlice
      indexInSlice: number
      showReplyTo: boolean
    }
  | {
      type: 'videoGridRowPlaceholder'
      key: string
    }
  | {
      type: 'videoGridRow'
      key: string
      items: FeedPostSliceItem[]
      sourceFeedUri: string
      feedContexts: (string | undefined)[]
      reqIds: (string | undefined)[]
    }
  | {
      type: 'sliceViewFullThread'
      key: string
      uri: string
    }
  | {
      type: 'interstitialFollows'
      key: string
    }
  | {
      type: 'interstitialProgressGuide'
      key: string
    }
  | {
      type: 'interstitialFeedTrendingTopics'
      key: string
      feedSliceIndex: number
    }
  | {
      type: 'interstitialTrendingVideos'
      key: string
    }
  | {
      type: 'showLessFollowup'
      key: string
    }
  | {
      type: 'ageAssuranceBanner'
      key: string
    }
  | {
      type: 'composerPrompt'
      key: string
    }
  | {
      type: 'liveEventFeedsAndTrendingBanner'
      key: string
    }

export function getItemsForFeedback(
  feedRow: FeedRow | Parameters<typeof getV2ItemsForFeedback>[0],
): {
  item: FeedPostSliceItem
  feedContext: string | undefined
  reqId: string | undefined
}[] {
  if (feedRow.type === 'sliceItem') {
    return feedRow.slice.items.map(item => ({
      item,
      feedContext: feedRow.slice.feedContext,
      reqId: feedRow.slice.reqId,
    }))
  } else if (feedRow.type === 'videoGridRow') {
    return feedRow.items.map((item, i) => ({
      item,
      feedContext: feedRow.feedContexts[i],
      reqId: feedRow.reqIds[i],
    }))
  } else {
    return []
  }
}

export type PostFeedRef = {
  refreshFeed: () => Promise<void>
  loadNewer: () => Promise<void>
}

// DISABLED need to check if this is causing random feed refreshes -prf
// const REFRESH_AFTER = STALE.HOURS.ONE
const CHECK_LATEST_AFTER = STALE.SECONDS.THIRTY

let PostFeed = ({
  feed,
  description,
  feedParams,
  ignoreFilterFor,
  style,
  enabled,
  pollInterval,
  disablePoll,
  scrollElRef,
  onScrolledDownChange,
  onHasNew,
  onNewerStatus,
  renderEmptyState,
  renderEndOfFeed,
  testID,
  headerOffset = 0,
  progressViewOffset,
  desktopFixedHeightOffset,
  ListHeaderComponent,
  extraData,
  savedFeedConfig,
  initialNumToRender: initialNumToRenderOverride,
  isVideoFeed = false,
  ref,
}: {
  feed: FeedDescriptor
  description?: RichTextType
  feedParams?: FeedParams
  ignoreFilterFor?: string
  style?: StyleProp<ViewStyle>
  enabled?: boolean
  pollInterval?: number
  disablePoll?: boolean
  scrollElRef?: ListRef
  onHasNew?: (v: boolean) => void
  onNewerStatus?: (status: string) => void
  onScrolledDownChange?: (isScrolledDown: boolean) => void
  renderEmptyState: () => React.ReactElement
  renderEndOfFeed?: () => React.ReactElement
  testID?: string
  headerOffset?: number
  progressViewOffset?: number
  desktopFixedHeightOffset?: number
  ListHeaderComponent?: () => React.ReactElement
  extraData?: Record<string, unknown>
  savedFeedConfig?: app.bsky.actor.defs.SavedFeed
  initialNumToRender?: number
  isVideoFeed?: boolean
  lastFetchDate?: () => number
  ref?: React.Ref<PostFeedRef>
}): React.ReactNode => {
  const ax = useAnalytics()
  const t = useTheme()
  const {t: l} = useLingui()
  const queryClient = useQueryClient()
  const {currentAccount, hasSession} = useSession()
  const screenFocused = useIsFocused()
  const readingScopeId = useId()
  const initialNumToRender = useInitialNumToRender()
  const feedFeedback = useFeedFeedbackContext()
  const [isPTRing, setIsPTRing] = useState(false)
  // eslint-disable-next-line react-hooks/purity
  const lastFetchRef = useRef<number>(Date.now())
  const [feedType, feedUriOrActorDid, feedTab] = feed.split('|')
  const videoGridColumns = useVideoGridColumns()
  const {rightNavVisible} = useLayoutBreakpoints()
  const areVideoFeedsEnabled = IS_NATIVE

  const trendingIndices = ax.features.getValue(
    ax.features.TrendingDiscoverValues,
    {
      topics: 5,
      accounts: 15,
      videos: 30,
    },
  )

  const [hasPressedShowLessUris, setHasPressedShowLessUris] = useState(
    () => new Set<string>(),
  )
  const onPressShowLess = useCallback(
    (interaction: app.bsky.feed.defs.Interaction) => {
      if (interaction.item) {
        const uri = interaction.item
        setHasPressedShowLessUris(prev => new Set([...prev, uri]))
        LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut)
      }
    },
    [],
  )

  const feedCacheKey = feedParams?.feedCacheKey
  const opts = useMemo(
    () => ({enabled, ignoreFilterFor}),
    [enabled, ignoreFilterFor],
  )
  const {
    data,
    isFetching,
    isFetched,
    isError,
    error,
    refetch,
    hasNextPage,
    isPageFillLimited,
    isFetchingNextPage,
    fetchNextPage,
  } = usePostFeedQuery(feed, feedParams, opts)
  const lastFetchedAt = data?.pages[0].fetchedAt
  const appviewClient = useAppviewClient()
  const readingModerationOpts = useModerationOpts()
  const readingFeed = validReadingFeed(feed) ? feed : undefined
  const skyanchorEnabled =
    IS_WEB && !!readingFeed && !isVideoFeed && !!currentAccount
  const readingScope = useRef({
    feed,
    did: currentAccount?.did,
    active: enabled !== false && screenFocused,
  })
  const active = enabled !== false && screenFocused
  if (
    readingScope.current.feed !== feed ||
    readingScope.current.did !== currentAccount?.did ||
    readingScope.current.active !== active
  ) {
    readingScope.current = {feed, did: currentAccount?.did, active}
  }
  useEffect(() => {
    return () => {
      readingScope.current = {...readingScope.current, active: false}
    }
  }, [])
  const newerRequest = useRef<AbortController | undefined>(undefined)
  const resumeRequest = useRef<AbortController | undefined>(undefined)
  const [newerStatus, setNewerStatus] = useState('')
  useEffect(() => {
    return () => {
      newerRequest.current?.abort()
      resumeRequest.current?.abort()
    }
  }, [feed, currentAccount?.did, active])
  const [newContent, setNewContent] = useState<{
    feed: FeedDescriptor
    did: string | undefined
    value: boolean
  }>()
  const hasNewContent =
    newContent?.feed === feed &&
    newContent.did === currentAccount?.did &&
    newContent.value
  function reportNewContent(value: boolean) {
    setNewContent({feed, did: currentAccount?.did, value})
    onHasNew?.(value)
  }
  const [readingError, setReadingError] = useState('')
  useEffect(() => {
    if (!readingError || newerStatus) return
    const timer = setTimeout(() => setReadingError(''), 30_000)
    return () => clearTimeout(timer)
  }, [readingError, newerStatus])
  const [canReturn, setCanReturn] = useState(false)
  const [jumpPlace, setJumpPlace] = useState<ReadingPlace>()
  useEffect(() => {
    if (!skyanchorEnabled || !currentAccount) return
    setReadingError('')
    setJumpPlace(undefined)
    setNewContent(undefined)
    onHasNew?.(false)
    try {
      setCanReturn(
        !!readReturnCheckpoint(localStorage, currentAccount.did, readingFeed),
      )
      setJumpPlace(
        readReturnCheckpoint(
          localStorage,
          currentAccount.did,
          readingFeed,
          JUMP_RETURN_PREFIX,
        )?.place,
      )
    } catch (error) {
      logger.error('SkyAnchor return checkpoint could not load', {
        message: error,
      })
      setReadingError(
        l`A saved recovery checkpoint is invalid or unsupported. It was kept but not restored.`,
      )
    }
  }, [skyanchorEnabled, currentAccount?.did, readingFeed, onHasNew])
  const isEmpty = useMemo(
    () => !isFetching && !data?.pages?.some(page => page.slices.length),
    [isFetching, data],
  )

  useEffect(() => {
    if (lastFetchedAt) {
      lastFetchRef.current = lastFetchedAt
    }
  }, [lastFetchedAt])

  const checkForNew = useNonReactiveCallback(async () => {
    if (
      !data?.pages[0] ||
      isFetching ||
      (isEmpty && hasNextPage) ||
      !onHasNew ||
      !enabled ||
      disablePoll ||
      !screenFocused
    ) {
      return
    }

    // Discover always has fresh content
    if (feedUriOrActorDid === DISCOVER_FEED_URI) {
      return onHasNew(true)
    }

    const started = readingScope.current
    const page = data.pages[0]
    const raw = queryClient.getQueryData<{pages: FeedPageUnselected[]}>(
      RQKEY(feed, feedParams),
    )
    try {
      const found = await pollLatest(
        page,
        skyanchorEnabled && raw
          ? post => isNewReadingOccurrence(raw.pages, post)
          : undefined,
      )
      if (
        readingScope.current !== started ||
        !started.active ||
        queryClient.getQueryData<{pages: FeedPageUnselected[]}>(
          RQKEY(feed, feedParams),
        )?.pages[0] !== raw?.pages[0]
      )
        return
      if (found) {
        if (isEmpty) {
          if (skyanchorEnabled) reportNewContent(true)
          else void refetch()
        } else {
          reportNewContent(true)
        }
      }
    } catch (e) {
      if (!isNetworkError(e)) {
        logger.warn('Poll latest failed', {feed, message: String(e)})
      }
    }
  })

  const isScrolledDownRef = useRef(false)
  const handleScrolledDownChange = (isScrolledDown: boolean) => {
    isScrolledDownRef.current = isScrolledDown
    onScrolledDownChange?.(isScrolledDown)
  }

  const myDid = currentAccount?.did || ''
  const onPostCreated = useCallback(() => {
    // NOTE
    // only invalidate if at the top of the feed
    // changing content when scrolled can trigger some UI freakouts on iOS and android
    // -sfn
    if (
      !skyanchorEnabled &&
      !isScrolledDownRef.current &&
      (feed === 'following' ||
        feed === `author|${myDid}|posts_and_author_threads`)
    ) {
      void queryClient.invalidateQueries({queryKey: RQKEY(feed)})
    }
  }, [queryClient, feed, myDid, skyanchorEnabled])
  useEffect(() => {
    return listenPostCreated(onPostCreated)
  }, [onPostCreated])

  useEffect(() => {
    if (enabled && !disablePoll) {
      const timeSinceFirstLoad = Date.now() - lastFetchRef.current
      if (isEmpty || timeSinceFirstLoad > CHECK_LATEST_AFTER) {
        // check for new on enable (aka on focus)
        void checkForNew()
      }
    }
  }, [enabled, screenFocused, isEmpty, disablePoll, checkForNew])

  useEffect(() => {
    let cleanup1: () => void | undefined, cleanup2: () => void | undefined
    const subscription = AppState.addEventListener('change', nextAppState => {
      // check for new on app foreground
      if (nextAppState === 'active') {
        void checkForNew()
      }
    })
    cleanup1 = () => subscription.remove()
    if (pollInterval) {
      // check for new on interval
      const i = setInterval(() => {
        void checkForNew()
      }, pollInterval)
      cleanup2 = () => clearInterval(i)
    }
    return () => {
      cleanup1?.()
      cleanup2?.()
    }
  }, [pollInterval, checkForNew])

  const followProgressGuide = useProgressGuide('follow-10')
  const followAndLikeProgressGuide = useProgressGuide('like-10-and-follow-7')

  const showProgressInterstitial =
    (followProgressGuide || followAndLikeProgressGuide) && !rightNavVisible

  const {trendingVideoDisabled} = useTrendingSettings()

  const ageAssuranceBannerState = useAgeAssuranceBannerState()
  const selectedFeed = useSelectedFeed()
  /**
   * Cached value of whether the current feed was selected at startup. We don't
   * want this to update when user swipes.
   */
  // oxlint-disable-next-line react/hook-use-state
  const [isCurrentFeedAtStartupSelected] = useState(selectedFeed === feed)

  const blockedOrMutedAuthors = usePostAuthorShadowFilter(
    // author feeds have their own handling
    feed.startsWith('author|') ? undefined : data?.pages,
  )

  const feedItems: FeedRow[] = useMemo(() => {
    // wraps a slice item, and replaces it with a showLessFollowup item
    // if the user has pressed show less on it
    const sliceItem = (row: Extract<FeedRow, {type: 'sliceItem'}>) => {
      if (hasPressedShowLessUris.has(row.slice.items[row.indexInSlice]?.uri)) {
        return {
          type: 'showLessFollowup',
          key: row.key,
        } as const
      } else {
        return row
      }
    }

    let feedKind: 'following' | 'discover' | 'profile' | 'thevids' | undefined
    if (feedType === 'following') {
      feedKind = 'following'
    } else if (feedUriOrActorDid === DISCOVER_FEED_URI) {
      feedKind = 'discover'
    } else if (
      feedType === 'author' &&
      (feedTab === 'posts_and_author_threads' ||
        feedTab === 'posts_with_replies' ||
        feedTab === 'posts_and_replies_only')
    ) {
      feedKind = 'profile'
    }

    let arr: FeedRow[] = []
    if (KNOWN_SHUTDOWN_FEEDS.includes(feedUriOrActorDid)) {
      arr.push({
        type: 'feedShutdownMsg',
        key: 'feedShutdownMsg',
      })
    }
    if (isFetched) {
      if (isError && isEmpty) {
        arr.push({
          type: 'error',
          key: 'error',
        })
      } else if (isEmpty) {
        arr.push({
          type: 'empty',
          key: 'empty',
        })
      } else if (data) {
        let sliceIndex = -1

        if (isVideoFeed) {
          const videos: {
            item: FeedPostSliceItem
            feedContext: string | undefined
            reqId: string | undefined
          }[] = []
          for (const page of data.pages) {
            for (const slice of page.slices) {
              const item = slice.items.find(
                item => item.uri === slice.feedPostUri,
              )
              if (
                item &&
                bsky.isType(app.bsky.embed.video.view, item.post.embed) &&
                !blockedOrMutedAuthors.includes(item.post.author.did)
              ) {
                videos.push({
                  item,
                  feedContext: slice.feedContext,
                  reqId: slice.reqId,
                })
              }
            }
          }

          const rows: {
            item: FeedPostSliceItem
            feedContext: string | undefined
            reqId: string | undefined
          }[][] = []
          for (let i = 0; i < videos.length; i++) {
            const video = videos[i]
            const item = video.item
            const rowItem = {
              item,
              feedContext: video.feedContext,
              reqId: video.reqId,
            }
            if (i % videoGridColumns === 0) {
              rows.push([rowItem])
            } else {
              rows[rows.length - 1].push(rowItem)
            }
          }

          for (const row of rows) {
            sliceIndex++
            arr.push({
              type: 'videoGridRow',
              key: row.map(r => r.item._reactKey).join('-'),
              items: row.map(r => r.item),
              sourceFeedUri: feedUriOrActorDid,
              feedContexts: row.map(r => r.feedContext),
              reqIds: row.map(r => r.reqId),
            })
          }
        } else {
          for (const page of data?.pages) {
            for (const slice of page.slices) {
              sliceIndex++

              if (hasSession) {
                if (feedKind === 'discover') {
                  if (sliceIndex === 0) {
                    if (showProgressInterstitial) {
                      arr.push({
                        type: 'interstitialProgressGuide',
                        key: 'interstitial-' + sliceIndex + '-' + lastFetchedAt,
                      })
                    } else {
                      /*
                       * Only insert if Discover was the last selected feed at
                       * startup, the progress guide isn't shown, and the
                       * banner is eligible to be shown.
                       */
                      if (
                        isCurrentFeedAtStartupSelected &&
                        ageAssuranceBannerState.visible
                      ) {
                        arr.push({
                          type: 'ageAssuranceBanner',
                          key: 'ageAssuranceBanner-' + sliceIndex,
                        })
                      }
                    }
                    arr.push({
                      type: 'liveEventFeedsAndTrendingBanner',
                      key: 'liveEventFeedsAndTrendingBanner-' + sliceIndex,
                    })
                    // Show composer prompt for Discover and Following feeds
                    if (
                      hasSession &&
                      (feedUriOrActorDid === DISCOVER_FEED_URI ||
                        feed === 'following')
                    ) {
                      arr.push({
                        type: 'composerPrompt',
                        key: 'composerPrompt-' + sliceIndex,
                      })
                    }
                  } else if (sliceIndex === trendingIndices.topics) {
                    arr.push({
                      type: 'interstitialFeedTrendingTopics',
                      key: 'interstitialFeedTrendingTopics-' + sliceIndex,
                      feedSliceIndex: sliceIndex,
                    })
                  } else if (sliceIndex === trendingIndices.videos) {
                    if (areVideoFeedsEnabled && !trendingVideoDisabled) {
                      arr.push({
                        type: 'interstitialTrendingVideos',
                        key: 'interstitial-' + sliceIndex + '-' + lastFetchedAt,
                      })
                    }
                  } else if (sliceIndex === trendingIndices.accounts) {
                    arr.push({
                      type: 'interstitialFollows',
                      key: 'interstitial-' + sliceIndex + '-' + lastFetchedAt,
                    })
                  }
                } else if (feedKind === 'following') {
                  if (sliceIndex === 0) {
                    // Show composer prompt for Following feed
                    if (hasSession) {
                      arr.push({
                        type: 'composerPrompt',
                        key: 'composerPrompt-' + sliceIndex,
                      })
                    }
                  }
                } else if (feedKind === 'profile') {
                  if (sliceIndex === 5) {
                    arr.push({
                      type: 'interstitialFollows',
                      key: 'interstitial-' + sliceIndex + '-' + lastFetchedAt,
                    })
                  }
                } else {
                  /*
                   * Only insert if this feed was the last selected feed at
                   * startup and the banner is eligible to be shown.
                   */
                  if (sliceIndex === 0 && isCurrentFeedAtStartupSelected) {
                    arr.push({
                      type: 'ageAssuranceBanner',
                      key: 'ageAssuranceBanner-' + sliceIndex,
                    })
                  }
                }
              }

              if (slice.isFallbackMarker) {
                arr.push({
                  type: 'fallbackMarker',
                  key:
                    'sliceFallbackMarker-' + sliceIndex + '-' + lastFetchedAt,
                })
              } else if (
                slice.items.some(item =>
                  blockedOrMutedAuthors.includes(item.post.author.did),
                )
              ) {
                // skip
              } else if (slice.isIncompleteThread && slice.items.length >= 3) {
                const beforeLast = slice.items.length - 2
                const last = slice.items.length - 1
                arr.push(
                  sliceItem({
                    type: 'sliceItem',
                    key: slice.items[0]._reactKey,
                    slice: slice,
                    indexInSlice: 0,
                    showReplyTo: false,
                  }),
                )
                arr.push({
                  type: 'sliceViewFullThread',
                  key: slice._reactKey + '-viewFullThread',
                  uri: slice.items[0].uri,
                })
                arr.push(
                  sliceItem({
                    type: 'sliceItem',
                    key: slice.items[beforeLast]._reactKey,
                    slice: slice,
                    indexInSlice: beforeLast,
                    showReplyTo:
                      slice.items[beforeLast].parentAuthor?.did !==
                      slice.items[beforeLast].post.author.did,
                  }),
                )
                arr.push(
                  sliceItem({
                    type: 'sliceItem',
                    key: slice.items[last]._reactKey,
                    slice: slice,
                    indexInSlice: last,
                    showReplyTo: false,
                  }),
                )
              } else {
                for (let i = 0; i < slice.items.length; i++) {
                  arr.push(
                    sliceItem({
                      type: 'sliceItem',
                      key: slice.items[i]._reactKey,
                      slice: slice,
                      indexInSlice: i,
                      showReplyTo: i === 0,
                    }),
                  )
                }
              }
            }
          }
        }
      }
      if (isError && !isEmpty) {
        arr.push({
          type: 'loadMoreError',
          key: 'loadMoreError',
        })
      }
    } else {
      if (isVideoFeed) {
        arr.push({
          type: 'videoGridRowPlaceholder',
          key: 'videoGridRowPlaceholder',
        })
      } else {
        arr.push({
          type: 'loading',
          key: 'loading',
        })
      }
    }

    if (description?.text) {
      arr.unshift({
        key: 'description',
        type: 'description',
        value: description,
      })
    }

    return arr
  }, [
    description,
    isFetched,
    isError,
    isEmpty,
    lastFetchedAt,
    data,
    feed,
    feedType,
    feedUriOrActorDid,
    feedTab,
    hasSession,
    showProgressInterstitial,
    trendingVideoDisabled,
    videoGridColumns,
    isVideoFeed,
    areVideoFeedsEnabled,
    hasPressedShowLessUris,
    ageAssuranceBannerState,
    isCurrentFeedAtStartupSelected,
    blockedOrMutedAuthors,
    trendingIndices,
  ])

  // events
  // =
  //

  const getRowKey = (row: FeedRow) => {
    if (row.type !== 'sliceItem') return undefined
    const item = row.slice.items[row.indexInSlice]
    const visibility = item.moderation.ui('contentList')
    if (visibility.filter || visibility.blur) return undefined
    const repost = bsky.isType(
      app.bsky.feed.defs.reasonRepost,
      row.slice.reason,
    )
      ? row.slice.reason
      : undefined
    return occurrenceKey(
      item.uri,
      repost,
      item.record.reply,
      row.slice.feedPostUri,
    )
  }
  const virtualizerControlRef = useRef<{
    ensureKeyMounted: (key: string) => boolean
    clearPinnedKey: () => void
  } | null>(null)
  const preserveAnchorRef = useRef<string | undefined>(undefined)
  const readingKeys: string[] = []
  const rowKeyBySkyanchorKey = new Map<string, string>()
  if (skyanchorEnabled) {
    for (const row of feedItems) {
      const key = getRowKey(row)
      if (key) {
        readingKeys.push(key)
        if (!rowKeyBySkyanchorKey.has(key)) {
          rowKeyBySkyanchorKey.set(key, row.key)
        }
      }
    }
  }
  const virtualizationAnchorKey = preserveAnchorRef.current
    ? rowKeyBySkyanchorKey.get(preserveAnchorRef.current)
    : undefined
  const reading = useReadingPlace({
    did: currentAccount?.did,
    feed: readingFeed,
    scope: readingScopeId,
    enabled: skyanchorEnabled && enabled !== false && screenFocused,
    headerOffset,
    keys: readingKeys,
    ensureKeyMounted(key) {
      const rowKey = rowKeyBySkyanchorKey.get(key)
      return rowKey
        ? (virtualizerControlRef.current?.ensureKeyMounted(rowKey) ?? false)
        : false
    },
    onPreserveAnchor(key) {
      preserveAnchorRef.current = key
    },
    onUserScroll() {
      virtualizerControlRef.current?.clearPinnedKey()
    },
    save(place) {
      const raw = queryClient.getQueryData<{pages: FeedPageUnselected[]}>(
        RQKEY(feed, feedParams),
      )
      if (
        !currentAccount ||
        !raw ||
        !readingScope.current.active ||
        readingScope.current.did !== currentAccount.did ||
        readingScope.current.feed !== readingFeed
      )
        throw new Error('The active reading window changed before saving')
      persistWindow(currentAccount.did, place, raw.pages, readingFeed)
    },
    onJump(place) {
      try {
        const raw = queryClient.getQueryData<{pages: FeedPageUnselected[]}>(
          RQKEY(feed, feedParams),
        )
        if (
          !currentAccount ||
          !raw ||
          !readingScope.current.active ||
          readingScope.current.did !== currentAccount.did ||
          readingScope.current.feed !== readingFeed
        )
          throw new Error('The active reading window changed before recovery')
        saveReturnCheckpoint(
          localStorage,
          currentAccount.did,
          snapshotWindow(place, raw.pages),
          readingFeed,
          JUMP_RETURN_PREFIX,
        )
        setJumpPlace(place)
      } catch (error) {
        logger.error('SkyAnchor could not retain the pre-jump place', {
          safeMessage: error,
        })
        const message = l`Could not save an Undo checkpoint for this jump. Your existing Return was kept.`
        setReadingError(message)
        Toast.show(message, 'error')
      }
    },
    onRead() {
      setReadingError('')
      if (!currentAccount || !jumpPlace) return
      localStorage.removeItem(
        readingStorageKey(JUMP_RETURN_PREFIX, currentAccount.did, readingFeed),
      )
      setJumpPlace(undefined)
    },
  })
  const loadNewer = async () => {
    if (
      !skyanchorEnabled ||
      !readingFeed ||
      !currentAccount ||
      !readingScope.current.active
    )
      return
    if (resumeRequest.current) return
    if (newerRequest.current) {
      newerRequest.current.abort()
      return
    }
    const started = readingScope.current
    const epoch = readingEpoch(currentAccount.did)
    const raw = queryClient.getQueryData<{
      pages: FeedPageUnselected[]
      pageParams: unknown[]
    }>(RQKEY(feed, feedParams))
    if (!raw) return
    const controller = new AbortController()
    newerRequest.current = controller
    const cancel = () => controller.abort()
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      cancel()
    }, 90_000)
    const y = window.scrollY
    const initialPlace = reading.snapshot({forUserAction: true})
    const stillActive = () =>
      readingScope.current === started &&
      started.active &&
      readingEpoch(currentAccount.did) === epoch &&
      Math.abs(window.scrollY - y) <= 1 &&
      queryClient.getQueryData(RQKEY(feed, feedParams)) === raw
    const updateStatus = (status: string) => {
      setNewerStatus(status)
      onNewerStatus?.(status)
    }
    const cancelOnTouch = (event: TouchEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest('[data-testid="loadLatestBtn"]')
      )
        return
      cancel()
    }
    window.addEventListener('wheel', cancel, {passive: true})
    window.addEventListener('touchstart', cancelOnTouch, {passive: true})
    window.addEventListener('scroll', cancel, {passive: true})
    updateStatus(l`Loading new posts. Activate again to cancel.`)
    try {
      const bridged = await bridgeNewer(
        raw,
        () => readingFeedAPI(appviewClient, readingFeed),
        controller.signal,
        stillActive,
        pages =>
          updateStatus(
            l`Loading new posts: ${pages} pages. Activate again to cancel.`,
          ),
      )
      controller.signal.throwIfAborted()
      if (!stillActive()) throw new NewerHistoryError('window-changed', 0)
      window.removeEventListener('scroll', cancel)
      if (bridged !== raw) {
        const firstPage = raw.pages[0]?.feed ?? []
        const fallbackTopPlace = (): ReadingPlace | undefined => {
          const item =
            firstPage.find(
              entry => !bsky.isType(app.bsky.feed.defs.reasonPin, entry.reason),
            ) ?? firstPage[0]
          if (!item) return undefined
          const anchor = rawKey(item)
          return {
            version: 1,
            anchor,
            offset: 0,
            neighbors: firstPage
              .filter(entry => rawKey(entry) !== anchor)
              .slice(0, 8)
              .map(entry => rawKey(entry)),
          }
        }
        const place =
          reading.snapshot({forUserAction: true}) ??
          initialPlace ??
          fallbackTopPlace()
        if (!place) throw new Error('Current visible occurrence is unavailable')
        let target = place
        const isPinnedAnchor = firstPage.some(
          item =>
            bsky.isType(app.bsky.feed.defs.reasonPin, item.reason) &&
            rawKey(item) === place.anchor,
        )
        if (isPinnedAnchor) {
          const regular = firstPage.find(
            item => !bsky.isType(app.bsky.feed.defs.reasonPin, item.reason),
          )
          if (regular) {
            const anchor = rawKey(regular)
            target = {
              version: 1,
              anchor,
              offset: 0,
              neighbors: firstPage
                .filter(
                  item =>
                    !bsky.isType(app.bsky.feed.defs.reasonPin, item.reason) &&
                    rawKey(item) !== anchor,
                )
                .slice(0, 8)
                .map(item => rawKey(item)),
            }
          }
        }
        reading.preserve(target, () => {
          queryClient.setQueryData(RQKEY(feed, feedParams), bridged)
        })
      }
      reportNewContent(false)
      setReadingError('')
      Toast.show(
        bridged === raw
          ? l`No new posts. Your place has not moved.`
          : l`New posts loaded above. Your place has not moved.`,
      )
    } catch (error) {
      if (readingScope.current !== started || !started.active) return
      logger.warn('SkyAnchor newer history not integrated', {
        safeMessage: error,
      })
      let message = l`Could not integrate newer posts into this reading window. Your place is unchanged; retry Load new posts.`
      if (timedOut) {
        message = l`Loading newer history took longer than 90 seconds. Your place is unchanged; retry Load new posts.`
      } else if (controller.signal.aborted) {
        message = l`Loading cancelled. Your reading window is unchanged.`
      } else if (error instanceof NewerHistoryError) {
        switch (error.reason) {
          case 'request':
            message = error.status
              ? l`The service could not return newer posts. Your place is unchanged; retry later.` +
                '\n' +
                l`HTTP status` +
                ': ' +
                error.status
              : l`The request for newer posts failed. Your place is unchanged; check your connection and retry.`
            break
          case 'no-overlap':
          case 'no-history':
            message = l`The service did not return continuous history connecting to this saved window. Your place is unchanged; retry Load new posts.`
            break
          case 'cursor-loop':
            message = l`The service repeated a history cursor instead of advancing. Your place is unchanged; retry later.`
            break
          case 'moving-head':
            message = l`New posts kept arriving during retrieval. Your place is unchanged; retry Load new posts.`
            break
          case 'time-limit':
          case 'request-limit':
          case 'response-limit':
            message =
              l`Newer history reached a safe retrieval limit. Your place is unchanged; retry Load new posts.` +
              '\n' +
              l`Requests made` +
              ': ' +
              error.requests
            break
          case 'window-changed':
            message = l`The reading window changed during retrieval. No partial history was inserted.`
            break
        }
      } else if (error instanceof Error && error.message) {
        const detail = error.message.replace(/\s+/g, ' ').trim().slice(0, 120)
        if (detail) message = `${message}\n${detail}`
      }
      setReadingError(message)
      Toast.show(message)
    } finally {
      clearTimeout(timeout)
      window.removeEventListener('wheel', cancel)
      window.removeEventListener('touchstart', cancelOnTouch)
      window.removeEventListener('scroll', cancel)
      if (newerRequest.current === controller) {
        newerRequest.current = undefined
        updateStatus('')
      }
    }
  }
  const committedReading = useRef({data, feedItems})
  committedReading.current = {data, feedItems}
  const goToLatest = async () => {
    if (
      !skyanchorEnabled ||
      !readingFeed ||
      !currentAccount ||
      !readingScope.current.active ||
      readingScope.current.did !== currentAccount.did ||
      readingScope.current.feed !== readingFeed
    )
      throw new Error(l`The reading window is not active.`)
    if (newerRequest.current || resumeRequest.current)
      throw new Error(l`Finish or cancel the current reading operation first.`)
    const started = readingScope.current
    const did = currentAccount.did
    const epoch = readingEpoch(did)
    const controller = new AbortController()
    resumeRequest.current = controller
    const cancel = () => controller.abort()
    const timeout = setTimeout(cancel, 15_000)
    const key = RQKEY(feed, feedParams)
    let retrieving = true
    const y = window.scrollY
    const active = () =>
      !controller.signal.aborted &&
      readingScope.current === started &&
      started.active &&
      started.did === did &&
      started.feed === readingFeed &&
      readingEpoch(did) === epoch &&
      (!retrieving || window.scrollY === y)
    window.addEventListener('wheel', cancel, {passive: true})
    window.addEventListener('touchstart', cancel, {passive: true})
    const storedKey = readingStorageKey(
      'skyanchor:following:v1:',
      did,
      readingFeed,
    )
    const storedBefore = localStorage.getItem(storedKey)
    const returnKey = readingStorageKey(RETURN_PREFIX, did, readingFeed)
    const returnBefore = localStorage.getItem(returnKey)
    const jumpKey = readingStorageKey(JUMP_RETURN_PREFIX, did, readingFeed)
    const jumpBefore = localStorage.getItem(jumpKey)
    let raw: {pages: FeedPageUnselected[]; pageParams: unknown[]} | undefined
    let integrated: typeof raw
    let local: ReadingPlace | undefined
    try {
      await queryClient.cancelQueries({queryKey: key, exact: true})
      raw = queryClient.getQueryData(key)
      local = reading.snapshot()
      if (!raw || !local || !active())
        throw new Error(l`The current reading window is not ready.`)
      const sourceCheckpoint = snapshotWindow(local, raw.pages)
      const checkpoint = returnBefore === null ? sourceCheckpoint : undefined
      const api = readingFeedAPI(appviewClient, readingFeed)
      const response = await api.fetch({
        cursor: undefined,
        limit: 30,
        signal: controller.signal,
      })
      if (!active() || queryClient.getQueryData(key) !== raw)
        throw new Error(
          l`The reading window changed. Latest posts were not opened.`,
        )
      retrieving = false
      const page = {...response, api, fetchedAt: Date.now()}
      reading.abandonTarget(() =>
        queryClient.setQueryData(key, {
          pages: [page],
          pageParams: [undefined],
        }),
      )
      integrated = queryClient.getQueryData(key)
      // Wait for the selected, moderated query result, not an old rendered row.
      for (let frame = 0; frame < 60; frame++) {
        if (!active()) throw new Error(l`Opening latest posts was cancelled.`)
        if (committedReading.current.data?.pages[0]?.api === api) break
        await new Promise<void>(resolve =>
          requestAnimationFrame(() => resolve()),
        )
      }
      if (committedReading.current.data?.pages[0]?.api !== api)
        throw new Error(l`The latest reading window did not finish rendering.`)
      const keys = committedReading.current.feedItems.flatMap(row => {
        const key = getRowKey(row)
        return key ? [key] : []
      })
      if (!keys.length)
        throw new Error(
          l`No displayable posts were returned. Your old place was kept.`,
        )
      const place: ReadingPlace = {
        version: 1,
        anchor: keys[0],
        offset: 0,
        neighbors: keys.slice(1, 9),
      }
      scrollElRef?.current?.scrollToOffset({offset: 0, animated: false})
      await reading.setTarget(place, true, controller.signal)
      if (!active() || queryClient.getQueryData(key) !== integrated)
        throw new Error(l`The reading window changed during placement.`)
      if (readingFeed === 'following') {
        saveReturnCheckpoint(
          localStorage,
          did,
          sourceCheckpoint,
          readingFeed,
          JUMP_RETURN_PREFIX,
        )
        setJumpPlace(sourceCheckpoint.place)
      }
      if (checkpoint) {
        saveReturnCheckpoint(localStorage, did, checkpoint, readingFeed)
        setCanReturn(true)
      }
      reportNewContent(false)
      setReadingError('')
    } catch (error) {
      if (
        integrated &&
        readingScope.current === started &&
        started.active &&
        readingEpoch(did) === epoch &&
        queryClient.getQueryData(key) === integrated
      ) {
        reading.abandonTarget(() => queryClient.setQueryData(key, raw))
        if (storedBefore === null) localStorage.removeItem(storedKey)
        else localStorage.setItem(storedKey, storedBefore)
        if (readingFeed === 'following') {
          if (jumpBefore === null) localStorage.removeItem(jumpKey)
          else localStorage.setItem(jumpKey, jumpBefore)
          setJumpPlace(
            readReturnCheckpoint(
              localStorage,
              did,
              readingFeed,
              JUMP_RETURN_PREFIX,
            )?.place,
          )
        }
        if (local) {
          try {
            await reading.setTarget(local, true)
          } catch (rollbackError) {
            logger.warn('SkyAnchor latest rollback placement failed', {
              safeMessage: rollbackError,
            })
          }
        }
      }
      logger.warn('SkyAnchor latest reading context was not opened', {
        safeMessage: error,
      })
      throw new Error(
        l`Could not open latest posts. Your saved place and Return were kept.` +
          (error instanceof Error ? ' ' + error.message : ''),
      )
    } finally {
      clearTimeout(timeout)
      window.removeEventListener('wheel', cancel)
      window.removeEventListener('touchstart', cancel)
      if (resumeRequest.current === controller)
        resumeRequest.current = undefined
    }
  }
  const returnToPlace = async (undoJump = false) => {
    if (!currentAccount || !readingScope.current.active) return
    const started = readingScope.current
    const did = currentAccount.did
    const epoch = readingEpoch(did)
    try {
      const prefix = undoJump ? JUMP_RETURN_PREFIX : RETURN_PREFIX
      const saved = readReturnCheckpoint(localStorage, did, readingFeed, prefix)
      if (!saved) throw new Error('Return checkpoint is unavailable')
      const page = await restoreWindow(did, appviewClient, saved, readingFeed)
      if (
        !page ||
        readingScope.current !== started ||
        readingEpoch(did) !== epoch ||
        !readingScope.current.active ||
        readingScope.current.did !== did ||
        readingScope.current.feed !== started.feed
      )
        throw new Error('Return cancelled because the account changed')
      if (!readingModerationOpts)
        throw new Error('Current moderation is not available for Return')
      const anchorUri = saved.place.anchor.split('|')[0]
      const anchorPost = page.feed
        .flatMap(item => [
          item.post,
          ...(item.reply && 'record' in item.reply.root
            ? [item.reply.root]
            : []),
          ...(item.reply && 'record' in item.reply.parent
            ? [item.reply.parent]
            : []),
        ])
        .find(post => post.uri === anchorUri)
      const anchorVisibility = anchorPost
        ? moderatePost(anchorPost, readingModerationOpts).ui('contentList')
        : undefined
      const unavailable =
        !anchorVisibility || anchorVisibility.filter || anchorVisibility.blur
      if (undoJump && unavailable)
        throw new Error(
          l`Your pre-jump post is unavailable or excluded by current moderation. Your Undo checkpoint was kept.`,
        )
      const placement = reading.setTarget(saved.place, undoJump)
      queryClient.setQueryData(RQKEY(feed, feedParams), {
        pages: [page],
        pageParams: [undefined],
      })
      await placement
      if (
        readingScope.current !== started ||
        readingEpoch(did) !== epoch ||
        !readingScope.current.active ||
        readingScope.current.did !== did ||
        readingScope.current.feed !== started.feed
      )
        throw new Error('Return cancelled because the account or feed changed')
      localStorage.removeItem(readingStorageKey(prefix, did, readingFeed))
      if (undoJump) setJumpPlace(undefined)
      else setCanReturn(false)
      setReadingError(
        unavailable
          ? 'Saved occurrence is not currently displayable (missing or excluded by current moderation). Showing nearby content; retrieval is bounded and intervening history may be unavailable.'
          : '',
      )
    } catch (error) {
      logger.error('SkyAnchor return revalidation failed', {message: error})
      setReadingError(
        'Could not revalidate your saved place. The return checkpoint was preserved.',
      )
      if (undoJump)
        Toast.show(
          l`Could not restore your pre-jump place. Undo is still available in Reading place.`,
          'error',
        )
    }
  }
  const resumeRemotePlace = async (
    place: ReadingPlace | undefined,
    options: ResumeOptions,
  ) => {
    if (!place)
      throw new Error(
        l`The other device has no saved place. Your local place is unchanged.`,
      )
    if (!readingFeed || !currentAccount || !readingScope.current.active)
      throw new Error(l`Remote Resume cancelled because the account changed.`)
    const started = readingScope.current
    const did = currentAccount.did
    const epoch = readingEpoch(did)
    if (resumeRequest.current)
      throw new Error(l`A reading-place restore is already running.`)
    const controller = new AbortController()
    resumeRequest.current = controller
    const abort = () => controller.abort()
    options.signal.addEventListener('abort', abort, {once: true})
    if (options.signal.aborted) abort()
    let retrieving = true
    const scrollBeforeRetrieval = window.scrollY
    const cancel = () => {
      controller.abort()
    }
    const active = () =>
      !controller.signal.aborted &&
      (!retrieving || window.scrollY === scrollBeforeRetrieval) &&
      readingEpoch(did) === epoch &&
      readingScope.current === started &&
      readingScope.current.active &&
      readingScope.current.did === did &&
      readingScope.current.feed === started.feed
    window.addEventListener('wheel', cancel, {passive: true})
    window.addEventListener('touchstart', cancel, {passive: true})
    const raw = queryClient.getQueryData<{
      pages: FeedPageUnselected[]
      pageParams: unknown[]
    }>(RQKEY(feed, feedParams))
    const storedBefore = localStorage.getItem(
      readingStorageKey('skyanchor:following:v1:', did, readingFeed),
    )
    let integrated:
      {pages: FeedPageUnselected[]; pageParams: unknown[]} | undefined
    try {
      const local = reading.snapshot()
      if (!local || !raw)
        throw new Error(
          l`The current reading window is not ready. Retry Resume when the feed is visible.`,
        )
      const checkpoint = !readReturnCheckpoint(localStorage, did, readingFeed)
        ? snapshotWindow(local, raw.pages)
        : undefined
      const same = sameReadingPlace(local, place)
      const page = await recoverRemoteWindow(
        did,
        appviewClient,
        place,
        readingFeed,
        active,
        controller.signal,
        options.progress,
      )
      if (!active()) throw new Error(l`Remote Resume cancelled.`)
      if (!readingModerationOpts)
        throw new Error(l`Current moderation is not available for Resume.`)
      const anchorUri = place.anchor.split('|')[0]
      const posts = page.feed.flatMap(item => [
        item.post,
        ...(item.reply && 'record' in item.reply.root ? [item.reply.root] : []),
        ...(item.reply && 'record' in item.reply.parent
          ? [item.reply.parent]
          : []),
      ])
      const post = posts.find(item => item.uri === anchorUri)
      const visibility = post
        ? moderatePost(post, readingModerationOpts).ui('contentList')
        : undefined
      if (!visibility || visibility.filter || visibility.blur)
        throw new Error(
          l`Saved occurrence is missing or excluded by current moderation. Your local place and Return are preserved.`,
        )
      await options.verify?.()
      if (!active()) throw new Error(l`Remote Resume cancelled.`)
      retrieving = false
      if (queryClient.getQueryData(RQKEY(feed, feedParams)) !== raw)
        throw new Error(
          l`The reading window changed during Resume. Retry without loading or moving the feed.`,
        )
      const placement = reading.setTarget(place, true, controller.signal)
      options.progress(0, 'placement')
      integrated = {
        pages: [page],
        pageParams: [undefined],
      }
      queryClient.setQueryData(RQKEY(feed, feedParams), integrated)
      integrated = queryClient.getQueryData(RQKEY(feed, feedParams))
      await placement
      await options.verify?.()
      if (!active()) throw new Error(l`Remote Resume cancelled.`)
      const stored = readSnapshot(localStorage, did, readingFeed)
      if (JSON.stringify(stored?.place) !== JSON.stringify(place))
        throw new Error(
          l`The restored place could not be confirmed in local storage.`,
        )
      if (checkpoint) {
        saveReturnCheckpoint(localStorage, did, checkpoint, readingFeed)
        setCanReturn(true)
      }
      setReadingError('')
      return same
    } catch (error) {
      if (
        integrated &&
        readingScope.current === started &&
        started.active &&
        readingEpoch(did) === epoch &&
        queryClient.getQueryData(RQKEY(feed, feedParams)) === integrated
      ) {
        reading.abandonTarget(() =>
          queryClient.setQueryData(RQKEY(feed, feedParams), raw),
        )
        const key = readingStorageKey(
          'skyanchor:following:v1:',
          did,
          readingFeed,
        )
        if (storedBefore === null) localStorage.removeItem(key)
        else localStorage.setItem(key, storedBefore)
      }
      logger.warn('SkyAnchor remote Resume did not complete', {message: error})
      if (controller.signal.aborted)
        throw new Error(
          l`Resume cancelled by movement, Cancel, or a changed account/feed. Your original saved place and Return were kept. Retry when ready.`,
        )
      const reason =
        error instanceof RemoteRecoveryError
          ? error.reason === 'unavailable'
            ? l`The exact occurrence is unavailable in this feed's current history or post/reply records.`
            : error.reason === 'cursor-loop'
              ? l`The service repeated a history cursor. Recovery stopped without skipping history.`
              : error.reason === 'response-limit'
                ? l`The service response exceeded the safe recovery size.`
                : error.reason === 'history-limit'
                  ? l`The exact occurrence was not found within the safe history retrieval limit.`
                  : error.reason === 'history-request'
                    ? l`The current feed history request failed or returned an invalid response.`
                    : l`The current post and reply revalidation request failed or returned an invalid response.`
          : error instanceof RequestTimeoutError
            ? l`Current history recovery timed out. No remote place was accepted.`
            : error instanceof Error
              ? error.message
              : l`History retrieval failed.`
      throw new Error(
        [
          l`Could not restore the exact saved occurrence.`,
          reason,
          error instanceof RemoteRecoveryError && error.status
            ? l`HTTP status` + ': ' + error.status
            : '',
          l`Your original saved place and Return were kept. Confirm Save on the source and open the same feed here, then retry or Keep mine.`,
        ]
          .filter(Boolean)
          .join(' '),
      )
    } finally {
      options.signal.removeEventListener('abort', abort)
      if (resumeRequest.current === controller)
        resumeRequest.current = undefined
      window.removeEventListener('wheel', cancel)
      window.removeEventListener('touchstart', cancel)
    }
  }

  const refreshFeed = async () => {
    if (!enabled) return
    if (skyanchorEnabled) {
      await loadNewer()
      return
    }

    ax.metric('feed:refresh', {
      feedType: feedType,
      feedUrl: feed,
      reason: 'pull-to-refresh',
    })
    try {
      await truncateAndInvalidate(queryClient, RQKEY(feed, feedParams))
      if (onHasNew) {
        onHasNew(false)
      }
    } catch (err) {
      logger.error('Failed to refresh posts feed', {message: err})
    }
  }

  const onRefresh = async () => {
    setIsPTRing(true)
    await refreshFeed()
    setIsPTRing(false)
  }

  useImperativeHandle(ref, () => ({
    refreshFeed,
    loadNewer,
  }))

  const onEndReached = useCallback(async () => {
    if (resumeRequest.current) return
    if (isFetching || !hasNextPage || isError) return

    ax.metric('feed:endReached', {
      feedType: feedType,
      feedUrl: feed,
      itemCount: feedItems.length,
    })
    try {
      await fetchNextPage()
    } catch (err) {
      logger.error('Failed to load more posts', {message: err})
    }
  }, [
    ax,
    isFetching,
    hasNextPage,
    isError,
    fetchNextPage,
    feed,
    feedType,
    feedItems.length,
  ])

  const onPressTryAgain = useCallback(() => {
    void refetch()
    onHasNew?.(false)
  }, [refetch, onHasNew])

  const onPressRetryLoadMore = useCallback(() => {
    void fetchNextPage()
  }, [fetchNextPage])

  // rendering
  // =

  const renderItem = useCallback(
    ({item: row, index: rowIndex}: ListRenderItemInfo<FeedRow>) => {
      if (row.type === 'empty') {
        return isPageFillLimited ? <RepliesFeedLimited /> : renderEmptyState()
      } else if (row.type === 'error') {
        return (
          <PostFeedErrorMessage
            feedDesc={feed}
            error={error ?? undefined}
            onPressTryAgain={onPressTryAgain}
            savedFeedConfig={savedFeedConfig}
          />
        )
      } else if (row.type === 'loadMoreError') {
        return (
          <LoadMoreRetryBtn
            label={l`There was an issue fetching posts. Tap here to try again.`}
            loading={isFetchingNextPage}
            onPress={onPressRetryLoadMore}
          />
        )
      } else if (row.type === 'loading') {
        return <PostFeedSkeleton />
      } else if (row.type === 'feedShutdownMsg') {
        return <FeedShutdownMsg feedUri={feedUriOrActorDid} />
      } else if (row.type === 'description') {
        return (
          <RichText
            value={row.value}
            style={[
              a.m_md,
              a.text_md,
              a.leading_snug,
              t.atoms.text_contrast_high,
            ]}
          />
        )
      } else if (row.type === 'interstitialFollows') {
        return <SuggestedFollows feed={feed} />
      } else if (row.type === 'interstitialProgressGuide') {
        return <ProgressGuide />
      } else if (row.type === 'ageAssuranceBanner') {
        return <AgeAssuranceDismissibleFeedBanner />
      } else if (row.type === 'interstitialFeedTrendingTopics') {
        return (
          <FeedTrendingTopicsInterstitial feedSliceIndex={row.feedSliceIndex} />
        )
      } else if (row.type === 'liveEventFeedsAndTrendingBanner') {
        return <DiscoverFeedLiveEventFeedsAndTrendingBanner />
      } else if (row.type === 'composerPrompt') {
        return <ComposerPrompt />
      } else if (row.type === 'interstitialTrendingVideos') {
        return <TrendingVideosInterstitial />
      } else if (row.type === 'fallbackMarker') {
        // HACK
        // tell the user we fell back to discover
        // see home.ts (feed api) for more info
        // -prf
        return <DiscoverFallbackHeader />
      } else if (row.type === 'sliceItem') {
        const slice = row.slice
        const indexInSlice = row.indexInSlice
        const item = slice.items[indexInSlice]
        return (
          <View
            // @ts-expect-error web dataset
            dataSet={{
              skyanchorKey: skyanchorEnabled ? getRowKey(row) : undefined,
            }}>
            <PostFeedItem
              post={item.post}
              record={item.record}
              postNumbering={item.postNumbering}
              reason={indexInSlice === 0 ? slice.reason : undefined}
              feedContext={slice.feedContext}
              reqId={slice.reqId}
              moderation={item.moderation}
              parentAuthor={item.parentAuthor}
              showReplyTo={row.showReplyTo}
              isThreadParent={isThreadParentAt(slice.items, indexInSlice)}
              isThreadChild={isThreadChildAt(slice.items, indexInSlice)}
              isThreadLastChild={
                isThreadChildAt(slice.items, indexInSlice) &&
                slice.items.length === indexInSlice + 1
              }
              isParentBlocked={item.isParentBlocked}
              isParentNotFound={item.isParentNotFound}
              hideTopBorder={rowIndex === 0 && indexInSlice === 0}
              rootPost={slice.items[0].post}
              onShowLess={onPressShowLess}
            />
          </View>
        )
      } else if (row.type === 'sliceViewFullThread') {
        return <ViewFullThread uri={row.uri} />
      } else if (row.type === 'videoGridRowPlaceholder') {
        return (
          <View>
            <PostFeedVideoGridRowPlaceholder />
            <PostFeedVideoGridRowPlaceholder />
            <PostFeedVideoGridRowPlaceholder />
          </View>
        )
      } else if (row.type === 'videoGridRow') {
        let sourceContext: VideoFeedSourceContext
        if (feedType === 'author') {
          sourceContext = {
            type: 'author',
            did: feedUriOrActorDid,
            filter: feedTab as AuthorFilter,
          }
        } else {
          sourceContext = {
            type: 'feedgen',
            uri: row.sourceFeedUri,
            sourceInterstitial: feedCacheKey ?? 'none',
          }
        }

        return (
          <PostFeedVideoGridRow
            items={row.items}
            sourceContext={sourceContext}
          />
        )
      } else if (row.type === 'showLessFollowup') {
        return <ShowLessFollowup />
      } else {
        return null
      }
    },
    [
      renderEmptyState,
      isPageFillLimited,
      feed,
      error,
      onPressTryAgain,
      savedFeedConfig,
      l,
      onPressRetryLoadMore,
      feedType,
      feedUriOrActorDid,
      feedTab,
      feedCacheKey,
      onPressShowLess,
      skyanchorEnabled,
      t,
    ],
  )

  const shouldRenderPageFillLimit =
    isPageFillLimited && !isEmpty && !isFetching && !isError
  const shouldRenderEndOfFeed =
    !hasNextPage &&
    !isPageFillLimited &&
    !isEmpty &&
    !isFetching &&
    !isError &&
    !!renderEndOfFeed
  const bottomBarOffset = useBottomBarOffset()
  const FeedFooter = useCallback(() => {
    /*
     * A bit of padding at the bottom of the feed as you scroll and when you
     * reach the end, so that content isn't cut off by the bottom of the
     * screen. On mobile web, also clear the fixed bottom bar; on native the
     * doubled headerOffset already covers the tab bar.
     */
    const offset =
      Math.max(headerOffset, 32) * (IS_WEB ? 1 : 2) +
      (IS_WEB ? bottomBarOffset : 0)

    return isFetchingNextPage && !(isError && !isEmpty) ? (
      <View style={[styles.feedFooter]}>
        <ActivityIndicator />
        <View style={{height: offset}} />
      </View>
    ) : shouldRenderPageFillLimit ? (
      <View style={{minHeight: offset}}>
        <RepliesFeedLimited hasPosts />
      </View>
    ) : shouldRenderEndOfFeed ? (
      <View style={{minHeight: offset}}>{renderEndOfFeed()}</View>
    ) : (
      <View style={{height: offset}} />
    )
  }, [
    isFetchingNextPage,
    isError,
    isEmpty,
    shouldRenderPageFillLimit,
    shouldRenderEndOfFeed,
    renderEndOfFeed,
    headerOffset,
    bottomBarOffset,
  ])

  const liveNowConfig = useLiveNowConfig()

  const seenActorWithStatusRef = useRef<Set<string>>(new Set())
  const seenPostUrisRef = useRef<Set<string>>(new Set())
  // Tracks every post we've seen so we can fire per-post events exactly once,
  // regardless of the post's position within its slice.
  const seenPerPostUrisRef = useRef<Set<string>>(new Set())

  // Helper to calculate position in feed (count only root posts, not interstitials or thread replies)
  const getPostPosition = useNonReactiveCallback(
    (type: FeedRow['type'], key: string) => {
      // Calculate position: find the row index in feedItems, then calculate position
      const rowIndex = feedItems.findIndex(
        row => row.type === 'sliceItem' && row.key === key,
      )

      if (rowIndex >= 0) {
        let position = 0
        for (let i = 0; i < rowIndex && i < feedItems.length; i++) {
          const row = feedItems[i]
          if (row.type === 'sliceItem') {
            // Only count root posts (indexInSlice === 0), not thread replies
            if (row.indexInSlice === 0) {
              position++
            }
          } else if (row.type === 'videoGridRow') {
            // Count each video in the grid row
            position += row.items.length
          }
        }
        return position
      }
    },
  )

  const onItemSeen = useCallback(
    (item: FeedRow) => {
      feedFeedback.onItemSeen(item)

      // Events that should fire exactly once for every new post, regardless of
      // its position within a slice or video grid row.
      const onPostSeen = (post: app.bsky.feed.defs.PostView) => {
        if (seenPerPostUrisRef.current.has(post.uri)) return
        seenPerPostUrisRef.current.add(post.uri)

        // Standard site embed view tracking
        if (
          bsky.isType(app.bsky.embed.external.view, post.embed) &&
          isStandardSiteEmbed(post.embed.external)
        ) {
          ax.metric('embed:standardSite:view', {url: post.embed.external.uri})
        }

        // Photo embed impression tracking
        if (
          bsky.isType(app.bsky.embed.images.view, post.embed) ||
          bsky.isType(app.bsky.embed.gallery.view, post.embed)
        ) {
          const totalImages = bsky.isType(
            app.bsky.embed.gallery.view,
            post.embed,
          )
            ? post.embed.items.filter(item =>
                bsky.isType(app.bsky.embed.gallery.viewImage, item),
              ).length
            : post.embed.images.length
          const useExpandedLayout = bsky.isType(
            app.bsky.embed.gallery.view,
            post.embed,
          )
            ? totalImages > 4
            : ax.features.enabled(ax.features.PostGalleryEmbedEnable)
          const layout =
            totalImages === 1
              ? 'single'
              : useExpandedLayout
                ? 'carousel'
                : 'grid'

          ax.metric('post:photoEmbed:impression', {
            layout,
            totalImages,
            postUri: post.uri,
            postAuthorDid: post.author.did,
            feedDescriptor: feedFeedback.feedDescriptor || feed,
          })
        }
      }

      // Track post:view events
      if (item.type === 'sliceItem') {
        const slice = item.slice
        const indexInSlice = item.indexInSlice
        const postItem = slice.items[indexInSlice]
        const post = postItem.post

        onPostSeen(post)

        // Track the post selected by the feed once it is actually visible.
        if (
          post.uri === slice.feedPostUri &&
          !seenPostUrisRef.current.has(post.uri)
        ) {
          seenPostUrisRef.current.add(post.uri)

          const position = getPostPosition(
            'sliceItem',
            slice.items[0]._reactKey,
          )

          ax.metric('post:view', {
            uri: post.uri,
            authorDid: post.author.did,
            isReply: !!postItem.record.reply,
            logContext: 'FeedItem',
            feedDescriptor: feedFeedback.feedDescriptor || feed,
            position,
          })
        }

        // Live status tracking (existing code)
        const actor = post.author
        if (
          actor.status &&
          isStatusValidForViewers(actor.status, liveNowConfig) &&
          isStatusStillActive(actor.status.expiresAt)
        ) {
          if (!seenActorWithStatusRef.current.has(actor.did)) {
            seenActorWithStatusRef.current.add(actor.did)
            ax.metric('live:view:post', {
              subject: actor.did,
              feed,
            })
          }
        }
      } else if (item.type === 'videoGridRow') {
        // Track each video in the grid row
        for (let i = 0; i < item.items.length; i++) {
          const postItem = item.items[i]
          const post = postItem.post

          if (!seenPostUrisRef.current.has(post.uri)) {
            seenPostUrisRef.current.add(post.uri)

            const position = getPostPosition('videoGridRow', item.key)

            ax.metric('post:view', {
              uri: post.uri,
              authorDid: post.author.did,
              isReply: !!postItem.record.reply,
              logContext: 'FeedItem',
              feedDescriptor: feedFeedback.feedDescriptor || feed,
              position,
            })
          }
        }
      }
    },
    [feedFeedback, feed, liveNowConfig, getPostPosition, ax],
  )

  return (
    <View
      testID={testID}
      style={style}
      // @ts-expect-error web dataset
      dataSet={{
        skyanchorAccount: skyanchorEnabled ? currentAccount?.did : undefined,
        skyanchorFeed: skyanchorEnabled ? readingFeed : undefined,
        skyanchorScope: skyanchorEnabled ? readingScopeId : undefined,
      }}>
      {skyanchorEnabled && (
        <ReadingToolbar
          key={currentAccount?.did + ':' + readingFeed}
          feed={readingFeed}
          enabled={enabled !== false && screenFocused}
          account={currentAccount}
          notice={
            reading.notice ||
            readingError ||
            (data && !hasNextPage
              ? 'This is a bounded reading window. Older contiguous history may be unavailable.'
              : '')
          }
          hasNew={!!hasNewContent}
          canReturn={canReturn}
          jumpPlace={jumpPlace}
          localSaveError={reading.saveError}
          onRefresh={loadNewer}
          onLatest={loadNewer}
          onGoToLatest={goToLatest}
          loading={newerStatus}
          onReturn={() => returnToPlace()}
          onUndoJump={() => returnToPlace(true)}
          capture={reading.capture}
          snapshot={reading.snapshot}
          resume={resumeRemotePlace}
        />
      )}
      <List
        forceVirtualization={skyanchorEnabled}
        virtualizationAnchorKey={virtualizationAnchorKey}
        virtualizerControlRef={virtualizerControlRef}
        testID={testID ? `${testID}-flatlist` : undefined}
        ref={scrollElRef}
        data={feedItems}
        keyExtractor={(item: FeedRow) => item.key}
        renderItem={renderItem}
        ListFooterComponent={FeedFooter}
        ListHeaderComponent={ListHeaderComponent}
        refreshing={isPTRing}
        onRefresh={() => void onRefresh()}
        headerOffset={headerOffset}
        progressViewOffset={progressViewOffset}
        contentContainerStyle={{
          minHeight: Dimensions.get('window').height * 1.5,
        }}
        onScrolledDownChange={handleScrolledDownChange}
        onEndReached={() => void onEndReached()}
        onEndReachedThreshold={2} // screen heights from the end, not posts
        removeClippedSubviews={true}
        extraData={extraData}
        desktopFixedHeight={
          desktopFixedHeightOffset ? desktopFixedHeightOffset : true
        }
        initialNumToRender={initialNumToRenderOverride ?? initialNumToRender}
        windowSize={9}
        maxToRenderPerBatch={IS_IOS ? 5 : 1}
        updateCellsBatchingPeriod={40}
        onItemSeen={onItemSeen}
      />
    </View>
  )
}
PostFeed = memo(PostFeed)
export {PostFeed}

const styles = StyleSheet.create({
  feedFooter: {paddingTop: 20},
})

export function isThreadParentAt<T>(arr: Array<T>, i: number) {
  if (arr.length === 1) {
    return false
  }
  return i < arr.length - 1
}

export function isThreadChildAt<T>(arr: Array<T>, i: number) {
  if (arr.length === 1) {
    return false
  }
  return i > 0
}
