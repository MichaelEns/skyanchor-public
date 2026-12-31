import {type Client, jsonToLex, type JsonValue, lexToJson} from '@atproto/lex'
import {type AtIdentifierString} from '@atproto/syntax'

import {AuthorFeedAPI} from '#/lib/api/feed/author'
import {FollowingFeedAPI} from '#/lib/api/feed/following'
import {type FeedAPI, type FeedAPIResponse} from '#/lib/api/feed/types'
import {withRequestDeadline} from '#/lib/async/requestDeadline'
import {type FeedPageUnselected} from '#/state/queries/post-feed'
import {app} from '#/lexicons'
import * as bsky from '#/types/bsky'
import {
  isStorageQuotaError,
  MAX_OCCURRENCES,
  occurrenceKey,
  ReadingCacheSizeError,
  type ReadingFeed,
  type ReadingPlace,
  type ReadingSnapshot,
  readingStorageKey,
  ReadingWindowError,
  readSnapshot,
  saveSnapshot,
  STORAGE_PREFIX,
} from './domain'

export function readingFeedAPI(
  client: Client,
  feed: ReadingFeed = 'following',
) {
  if (feed === 'following') return new FollowingFeedAPI({client})
  const [, actor, filter] = feed.split('|')
  return new AuthorFeedAPI({
    client,
    feedParams: {actor: actor as AtIdentifierString, filter},
  })
}

export function rawKey(
  item: app.bsky.feed.defs.FeedViewPost,
  uri = item.post.uri,
) {
  const repost = bsky.isType(app.bsky.feed.defs.reasonRepost, item.reason)
    ? item.reason
    : undefined
  let reply =
    item.reply && 'uri' in item.reply.root && 'uri' in item.reply.parent
      ? {root: {uri: item.reply.root.uri}, parent: {uri: item.reply.parent.uri}}
      : undefined
  if (uri !== item.post.uri && item.reply) {
    const context = [item.reply.root, item.reply.parent].find(
      post => 'uri' in post && post.uri === uri,
    )
    if (
      context &&
      'record' in context &&
      bsky.isType(app.bsky.feed.post, context.record)
    )
      reply = context.record.reply
  }
  return occurrenceKey(uri, repost, reply, item.post.uri)
}

export function isNewReadingOccurrence(
  pages: FeedPageUnselected[],
  item: app.bsky.feed.defs.FeedViewPost,
) {
  const key = rawKey(item)
  return !pages.some(page => page.feed.some(known => rawKey(known) === key))
}

function includesReadingOccurrence(
  item: app.bsky.feed.defs.FeedViewPost,
  anchor: string,
) {
  return [
    rawKey(item),
    ...(item.reply && 'uri' in item.reply.root
      ? [rawKey(item, item.reply.root.uri)]
      : []),
    ...(item.reply && 'uri' in item.reply.parent
      ? [rawKey(item, item.reply.parent.uri)]
      : []),
  ].includes(anchor)
}

export class NewerHistoryError extends Error {
  constructor(
    readonly reason:
      | 'window-changed'
      | 'time-limit'
      | 'request-limit'
      | 'response-limit'
      | 'request'
      | 'no-history'
      | 'no-overlap'
      | 'cursor-loop'
      | 'moving-head',
    readonly requests: number,
    readonly status?: number,
  ) {
    super(`Newer history: ${reason} after ${requests} requests`)
    this.name = 'NewerHistoryError'
  }
}

function isPinned(item: app.bsky.feed.defs.FeedViewPost) {
  return bsky.isType(app.bsky.feed.defs.reasonPin, item.reason)
}

/** Stage a complete bridge; never publish partial history or trust a discovery buffer. */
export async function bridgeNewer(
  original: {pages: FeedPageUnselected[]; pageParams: unknown[]},
  createAPI: () => FeedAPI,
  signal: AbortSignal,
  active: () => boolean,
  progress: (pages: number) => void,
) {
  let staged = original
  let requests = 0
  let bytes = 0
  const deadline = Date.now() + 90_000
  const check = () => {
    signal.throwIfAborted()
    if (!active()) throw new NewerHistoryError('window-changed', requests)
    if (Date.now() > deadline)
      throw new NewerHistoryError('time-limit', requests)
    if (requests >= 300) throw new NewerHistoryError('request-limit', requests)
    if (bytes > 16 * 1024 * 1024)
      throw new NewerHistoryError('response-limit', requests)
  }
  const fetchPage = async (api: FeedAPI, cursor?: string) => {
    check()
    let response: FeedAPIResponse
    try {
      response = await api.fetch({cursor, limit: 30, signal})
    } catch (error) {
      signal.throwIfAborted()
      const status =
        error &&
        typeof error === 'object' &&
        'status' in error &&
        typeof error.status === 'number' &&
        Number.isInteger(error.status) &&
        error.status >= 400 &&
        error.status <= 599
          ? error.status
          : undefined
      throw new NewerHistoryError('request', requests + 1, status)
    }
    check()
    requests++
    bytes += JSON.stringify(lexToJson(response.feed)).length * 2
    progress(requests)
    if (requests % 5 === 0)
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    check()
    return {...response, cursor: response.cursor, api, fetchedAt: Date.now()}
  }
  let api = createAPI()
  let head = await fetchPage(api)
  for (let verification = 0; verification < 3; verification++) {
    const oldItems = staged.pages.flatMap(page => page.feed)
    const known = new Set(oldItems.map(item => rawKey(item)))
    // Pins are not chronological, and repeated page-boundary rows are not new evidence.
    const oldKeys = [
      ...new Set(
        oldItems.filter(item => !isPinned(item)).map(item => rawKey(item)),
      ),
    ]
    if (!oldKeys.length) throw new NewerHistoryError('no-history', requests)
    const oldIndex = new Map(oldKeys.map((key, index) => [key, index]))
    const needed = Math.min(3, oldKeys.length)
    const pages = [head]
    const incoming: string[] = []
    const incomingPositions: number[] = []
    const seen = new Set<string>()
    let rawCount = 0
    let overlap = -1
    const cursors = new Set<string>()
    while (overlap === -1) {
      const page = pages[pages.length - 1]
      const previousLength = incoming.length
      for (const [offset, item] of page.feed.entries()) {
        const key = rawKey(item)
        if (isPinned(item) || seen.has(key)) continue
        seen.add(key)
        incoming.push(key)
        incomingPositions.push(rawCount + offset)
      }
      rawCount += page.feed.length
      for (
        let index = Math.max(0, previousLength - needed + 1);
        index <= incoming.length - needed;
        index++
      ) {
        const old = oldIndex.get(incoming[index])
        if (
          old !== undefined &&
          old + needed <= oldKeys.length &&
          incoming
            .slice(index, index + needed)
            .every((key, offset) => key === oldKeys[old + offset])
        ) {
          overlap = incomingPositions[index]
          break
        }
      }
      if (overlap !== -1) break
      if (!page.cursor) throw new NewerHistoryError('no-overlap', requests)
      if (cursors.has(page.cursor))
        throw new NewerHistoryError('cursor-loop', requests)
      cursors.add(page.cursor)
      pages.push(await fetchPage(api, page.cursor))
    }
    let remaining = overlap
    const added = new Set<string>()
    const prefix = pages.flatMap(page => {
      const count = Math.min(remaining, page.feed.length)
      remaining -= count
      const feed = page.feed.slice(0, count).filter(item => {
        const key = rawKey(item)
        if (known.has(key) || added.has(key)) return false
        added.add(key)
        return true
      })
      return feed.length ? [{...page, feed}] : []
    })
    if (prefix.length) {
      const first = staged.pages[0]
      const firstRegular = first.feed.findIndex(item => !isPinned(item))
      const pinCount = firstRegular === -1 ? first.feed.length : firstRegular
      const prefixParams = prefix.map((_, index) =>
        index ? {api, cursor: prefix[index - 1].cursor} : undefined,
      )
      staged = {
        pages: pinCount
          ? [
              {...first, feed: first.feed.slice(0, pinCount)},
              ...prefix,
              {...first, feed: first.feed.slice(pinCount)},
              ...staged.pages.slice(1),
            ]
          : [...prefix, ...staged.pages],
        pageParams: pinCount
          ? [staged.pageParams[0], ...prefixParams, ...staged.pageParams]
          : [...prefixParams, ...staged.pageParams],
      }
    }
    // A final real head read establishes freshness, including arrivals during paging.
    api = createAPI()
    const verified = await fetchPage(api)
    if (
      verified.feed.length === head.feed.length &&
      verified.feed.every(
        (item, index) => rawKey(item) === rawKey(head.feed[index]),
      )
    )
      return staged
    head = verified
  }
  throw new NewerHistoryError('moving-head', requests)
}

function compactOtherReadingCaches(did: string, currentKey: string) {
  if (
    typeof localStorage.length !== 'number' ||
    typeof localStorage.key !== 'function'
  )
    return false
  const prefix = STORAGE_PREFIX + did
  const followingKey = readingStorageKey(STORAGE_PREFIX, did, 'following')
  const keys: string[] = []
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index)
    if (!key || key === currentKey || !key.startsWith(prefix)) continue
    keys.push(key)
  }
  // Compact profile caches before touching Following.
  keys.sort((a, b) => (a === followingKey ? 1 : b === followingKey ? -1 : 0))
  let freed = false
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key)
      if (!raw || raw.length < 16_384) continue
      const parsed = JSON.parse(raw) as {
        place?: ReadingPlace
        feed?: unknown[]
      }
      if (
        !parsed?.place?.anchor ||
        !Array.isArray(parsed.feed) ||
        parsed.feed.length <= 5
      )
        continue
      const contextUri = parsed.place.anchor.split('|context:')[1]
      const anchorIndex = parsed.feed.findIndex(
        item =>
          item &&
          typeof item === 'object' &&
          'post' in item &&
          item.post &&
          typeof item.post === 'object' &&
          'uri' in item.post &&
          item.post.uri === contextUri,
      )
      if (anchorIndex === -1) continue
      const start = Math.max(0, anchorIndex - 2)
      const end = Math.min(parsed.feed.length, start + 5)
      const compacted = JSON.stringify({
        place: parsed.place,
        feed: parsed.feed.slice(start, end),
      })
      if (compacted.length < raw.length) {
        localStorage.setItem(key, compacted)
        freed = true
      }
    } catch {
      // Leave unreadable or protected entries untouched.
    }
  }
  return freed
}

export function persistWindow(
  did: string,
  place: ReadingPlace,
  pages: FeedPageUnselected[],
  identity: ReadingFeed = 'following',
) {
  let snapshot = snapshotWindow(place, pages)
  let compactedOthers = false
  for (;;) {
    try {
      saveSnapshot(localStorage, did, snapshot, identity)
      return
    } catch (error) {
      if (
        !(error instanceof ReadingCacheSizeError) &&
        !isStorageQuotaError(error)
      )
        throw error
      if (
        isStorageQuotaError(error) &&
        !compactedOthers &&
        compactOtherReadingCaches(
          did,
          readingStorageKey(STORAGE_PREFIX, did, identity),
        )
      ) {
        compactedOthers = true
        continue
      }
      if (snapshot.feed.length > 1) {
        // Retry only this cache entry, retaining the exact occurrence and whole records.
        snapshot = snapshotWindow(
          place,
          pages,
          Math.max(1, Math.floor(snapshot.feed.length / 2)),
        )
        continue
      }
      throw error
    }
  }
}

export function snapshotWindow(
  place: ReadingPlace,
  pages: FeedPageUnselected[],
  limit = MAX_OCCURRENCES,
): ReadingSnapshot {
  const feed = pages.flatMap(page => page.feed)
  const index = feed.findIndex(item =>
    includesReadingOccurrence(item, place.anchor),
  )
  if (index === -1)
    throw new ReadingWindowError(
      'Visible occurrence is not in the active reading window',
    )
  const start = Math.max(0, index - Math.floor(limit / 2))
  return {
    place,
    feed: lexToJson(feed.slice(start, start + limit)) as unknown[],
  }
}

export class RemoteRecoveryError extends Error {
  readonly status?: number
  constructor(
    readonly reason:
      | 'history-request'
      | 'post-request'
      | 'response-limit'
      | 'unavailable'
      | 'cursor-loop'
      | 'history-limit',
    error?: unknown,
  ) {
    super(reason)
    if (
      error &&
      typeof error === 'object' &&
      'status' in error &&
      typeof error.status === 'number' &&
      error.status >= 100 &&
      error.status <= 599
    )
      this.status = error.status
  }
}

/** Recover only an occurrence observed in bounded, current feed history, never a reconstructed repost. */
export async function recoverRemoteWindow(
  did: string,
  client: Client,
  place: ReadingPlace,
  identity: ReadingFeed,
  active: () => boolean,
  signal?: AbortSignal,
  progress: (
    pages: number,
    phase?: 'history' | 'revalidate' | 'placement',
  ) => void = () => {},
): Promise<FeedPageUnselected> {
  return withRequestDeadline(
    'Reading place recovery',
    90_000,
    async signal => {
      const api = readingFeedAPI(client, identity)
      let cursor: string | undefined
      let bytes = 0
      let requests = 0
      const cursors = new Set<string>()
      const check = () => {
        signal.throwIfAborted()
        if (!active()) throw new Error('Remote Resume cancelled')
      }
      const request = () => {
        check()
        if (requests >= 300) throw new RemoteRecoveryError('history-limit')
        requests++
      }
      const consume = (size: number) => {
        bytes += size
        if (bytes > 16 * 1024 * 1024)
          throw new RemoteRecoveryError('response-limit')
      }
      const fetchPage = async (after: string | undefined) => {
        request()
        const page = await api
          .fetch({cursor: after, limit: 30, signal})
          .catch(error => {
            signal.throwIfAborted()
            throw new RemoteRecoveryError('history-request', error)
          })
        check()
        consume(
          (JSON.stringify(lexToJson(page.feed)).length +
            (page.cursor?.length ?? 0)) *
            2,
        )
        if (page.feed.length > 30 || (page.cursor?.length ?? 0) > 8192)
          throw new RemoteRecoveryError('response-limit')
        return {...page, cursor: page.cursor, api, fetchedAt: Date.now()}
      }
      const revalidate = (page: FeedPageUnselected) =>
        restoreWindow(
          did,
          client,
          {place, feed: lexToJson(page.feed) as unknown[]},
          identity,
          {signal, page, request, consume},
        ).catch(error => {
          signal.throwIfAborted()
          if (error instanceof RemoteRecoveryError) throw error
          throw new RemoteRecoveryError('post-request', error)
        })
      // History and older context share the 300-request revalidation budget.
      for (let i = 0; i < 296; i++) {
        check()
        const page = await fetchPage(cursor)
        progress(i + 1)
        const index = page.feed.findIndex(item =>
          includesReadingOccurrence(item, place.anchor),
        )
        if (index !== -1) {
          progress(i + 1, 'revalidate')
          let restored = await revalidate(page)
          check()
          if (
            !restored ||
            !restored.feed.some(item =>
              includesReadingOccurrence(item, place.anchor),
            )
          )
            throw new RemoteRecoveryError('unavailable')
          if (
            includesReadingOccurrence(
              restored.feed[restored.feed.length - 1],
              place.anchor,
            ) &&
            page.cursor
          ) {
            if (cursors.has(page.cursor))
              throw new RemoteRecoveryError('cursor-loop')
            const olderPage = await fetchPage(page.cursor)
            if (
              olderPage.cursor &&
              (olderPage.cursor === page.cursor ||
                cursors.has(olderPage.cursor))
            )
              throw new RemoteRecoveryError('cursor-loop')
            const older = await revalidate(olderPage)
            check()
            if (!older) throw new RemoteRecoveryError('unavailable')
            const known = new Set(restored.feed.map(item => rawKey(item)))
            restored = {
              ...older,
              feed: [
                ...restored.feed,
                ...older.feed.filter(item => {
                  const key = rawKey(item)
                  if (known.has(key)) return false
                  known.add(key)
                  return true
                }),
              ],
            }
          }
          return restored
        }
        if (!page.cursor) throw new RemoteRecoveryError('unavailable')
        if (cursors.has(page.cursor))
          throw new RemoteRecoveryError('cursor-loop')
        cursors.add(page.cursor)
        cursor = page.cursor
        if ((i + 1) % 5 === 0)
          await new Promise<void>(resolve => setTimeout(resolve, 0))
      }
      throw new RemoteRecoveryError('history-limit')
    },
    [signal],
  )
}

/** Establish the exact cached tail before appending older current history. */
export async function loadOlderReadingWindow(
  did: string,
  client: Client,
  tail: string,
  identity: ReadingFeed,
  signal: AbortSignal,
  tailNeighbors: string[] = [],
) {
  const candidates = [tail, ...tailNeighbors.filter(key => key && key !== tail)]
  const seenKeys = new Set(candidates)
  let page: FeedPageUnselected | undefined
  let matchedKey: string | undefined
  let lastUnavailable: RemoteRecoveryError | undefined

  for (const candidate of candidates) {
    try {
      page = await recoverRemoteWindow(
        did,
        client,
        {version: 1, anchor: candidate, offset: 0, neighbors: []},
        identity,
        () => !signal.aborted,
        signal,
      )
      matchedKey = candidate
      break
    } catch (error) {
      if (
        error instanceof RemoteRecoveryError &&
        error.reason === 'unavailable'
      ) {
        lastUnavailable = error
        continue
      }
      throw error
    }
  }

  if (!page || !matchedKey) {
    throw lastUnavailable ?? new RemoteRecoveryError('unavailable')
  }

  const index = page.feed.findIndex(item => rawKey(item) === matchedKey)
  if (index === -1) throw new RemoteRecoveryError('unavailable')

  let older = page.feed.slice(index + 1).filter(item => {
    const key = rawKey(item)
    if (seenKeys.has(key)) return false
    seenKeys.add(key)
    return true
  })
  let nextCursor = page.cursor
  const seenCursors = new Set<string>(nextCursor ? [nextCursor] : [])

  /*
   * When the matched tail was at the end of a page (or followed only by items
   * already in the restored window), advance up to 5 subsequent pages so
   * tapping "Retry older posts" loads actual older items instead of an empty
   * slice.
   */
  for (let extra = 0; extra < 5 && older.length === 0 && nextCursor; extra++) {
    signal.throwIfAborted()
    const nextPage = await page.api.fetch({
      cursor: nextCursor,
      limit: 30,
      signal,
    })
    const batch = nextPage.feed.filter(item => {
      const key = rawKey(item)
      if (seenKeys.has(key)) return false
      seenKeys.add(key)
      return true
    })
    if (batch.length > 0) {
      older = batch
    }
    if (!nextPage.cursor || seenCursors.has(nextPage.cursor)) {
      nextCursor = undefined
      break
    }
    seenCursors.add(nextPage.cursor)
    nextCursor = nextPage.cursor
  }

  return {...page, cursor: nextCursor, feed: older}
}

/** Revalidate every saved post and reply context through the active, labeler-configured appview. */
export async function restoreWindow(
  did: string,
  client: Client,
  checkpoint?: ReadingSnapshot,
  identity: ReadingFeed = 'following',
  recovery?: {
    signal: AbortSignal
    page: FeedPageUnselected
    request: () => void
    consume: (bytes: number) => void
  },
): Promise<FeedPageUnselected | undefined> {
  const snapshot = checkpoint ?? readSnapshot(localStorage, did, identity)
  if (!snapshot) return
  const saved = snapshot.feed.map(value =>
    bsky.parse(app.bsky.feed.defs.feedViewPost, jsonToLex(value as JsonValue), {
      strict: false,
    }),
  )
  const uris = [
    ...new Set(
      saved.flatMap(item => [
        item.post.uri,
        ...(item.reply && 'uri' in item.reply.root
          ? [item.reply.root.uri]
          : []),
        ...(item.reply && 'uri' in item.reply.parent
          ? [item.reply.parent.uri]
          : []),
      ]),
    ),
  ]
  const posts: app.bsky.feed.defs.PostView[] = []
  // Independent revalidation batches can overlap without showing unchecked posts.
  for (let i = 0; i < uris.length; i += 75) {
    const responses = await Promise.all(
      [0, 25, 50]
        .map(offset =>
          uris.slice(i + offset, Math.min(i + offset + 25, i + 75)),
        )
        .filter(batch => batch.length)
        .map(async batch => {
          recovery?.request()
          const response = await client.call(
            app.bsky.feed.getPosts,
            {uris: batch},
            {signal: recovery?.signal},
          )
          recovery?.consume(
            JSON.stringify(lexToJson(response.posts)).length * 2,
          )
          if (recovery && response.posts.length > 25)
            throw new RemoteRecoveryError('response-limit')
          return response
        }),
    )
    for (const response of responses) posts.push(...response.posts)
  }
  const current = new Map(posts.map(post => [post.uri, post]))
  const feed = saved.flatMap<app.bsky.feed.defs.FeedViewPost>(item => {
    const post = current.get(item.post.uri)
    if (!post) return []
    const reply = item.reply
    if (!reply) return [{...item, post}]
    const root = 'uri' in reply.root ? current.get(reply.root.uri) : undefined
    const parent =
      'uri' in reply.parent ? current.get(reply.parent.uri) : undefined
    return [
      {
        ...item,
        post,
        reply: {
          ...reply,
          root: root
            ? {...root, $type: 'app.bsky.feed.defs#postView'}
            : {
                $type: 'app.bsky.feed.defs#notFoundPost',
                uri: 'uri' in reply.root ? reply.root.uri : post.uri,
                notFound: true,
              },
          parent: parent
            ? {...parent, $type: 'app.bsky.feed.defs#postView'}
            : {
                $type: 'app.bsky.feed.defs#notFoundPost',
                uri: 'uri' in reply.parent ? reply.parent.uri : post.uri,
                notFound: true,
              },
        },
      },
    ]
  })
  const api = readingFeedAPI(client, identity)
  if (recovery) return {...recovery.page, feed}
  const readingTail = feed.length ? rawKey(feed[feed.length - 1]) : undefined
  const readingTailNeighbors =
    feed.length > 1
      ? feed
          .slice(Math.max(0, feed.length - 9), feed.length - 1)
          .reverse()
          .map(item => rawKey(item))
      : undefined
  return {
    api,
    feed,
    cursor: undefined,
    readingTail,
    readingTailNeighbors,
    fetchedAt: Date.now(),
  }
}
