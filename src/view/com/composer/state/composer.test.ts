import {type ResolvedLink} from '#/lib/api/resolve'
import {
  canPublishInitialQuote,
  composerReducer,
  createComposerState,
} from './composer'

jest.mock('#/state/gallery', () => ({
  createInitialImages: jest.fn(),
}))
jest.mock('#/logger', () => ({
  logger: {
    warn: jest.fn(),
  },
}))
jest.mock('#/state/queries/postgate/util', () => ({
  createPostgateRecord: jest.fn(() => ({})),
}))
jest.mock('#/state/queries/threadgate', () => ({
  threadgateRecordToAllowUISetting: jest.fn(() => []),
}))

function createState() {
  return createComposerState({
    initText: undefined,
    initMention: undefined,
    initImageUris: undefined,
    initQuoteUri: undefined,
    initInteractionSettings: undefined,
  })
}

describe('composerReducer', () => {
  describe('add_post', () => {
    it('selects the appended post and requests focus', () => {
      const state = createState()

      const nextState = composerReducer(state, {type: 'add_post'})

      expect(nextState.thread.posts).toHaveLength(2)
      expect(nextState.activePostIndex).toBe(1)
      expect(nextState.mutableNeedsFocusActive).toBe(true)
    })

    it('selects a post inserted in the middle of a thread', () => {
      let state = createState()
      state = composerReducer(state, {type: 'add_post'})
      state = composerReducer(state, {type: 'add_post'})

      const lastPostId = state.thread.posts[2].id
      state = composerReducer(state, {
        type: 'focus_post',
        postId: state.thread.posts[0].id,
      })

      const nextState = composerReducer(state, {type: 'add_post'})

      expect(nextState.thread.posts).toHaveLength(4)
      expect(nextState.activePostIndex).toBe(1)
      expect(nextState.thread.posts[2].id).not.toBe(lastPostId)
      expect(nextState.thread.posts[3].id).toBe(lastPostId)
      expect(nextState.mutableNeedsFocusActive).toBe(true)
    })
  })
})

describe('createComposerState', () => {
  const quoteUri = 'at://did:plc:alice/app.bsky.feed.post/3kquote'

  it('quotes the post at initQuoteUri', () => {
    const state = createComposerState({
      initText: undefined,
      initMention: undefined,
      initImageUris: undefined,
      initQuoteUri: quoteUri,
      initInteractionSettings: undefined,
    })

    expect(state.thread.posts[0].embed.quote).toEqual({
      type: 'link',
      uri: 'https://bsky.app/profile/did:plc:alice/post/3kquote',
    })
  })

  describe('initial URI quote publishing', () => {
    const uri =
      'at://did:plc:abcdefghijklmnopqrstuvwx/app.bsky.feed.post/3kquote' as const
    const resolved = {
      type: 'record',
      kind: 'post',
      record: {uri, cid: 'bafycid'},
      view: {
        uri,
        cid: 'bafycid',
        author: {
          did: 'did:plc:abcdefghijklmnopqrstuvwx',
          handle: 'alice.test',
        },
        indexedAt: '2026-01-01T00:00:00.000Z',
        record: {},
      },
    } satisfies ResolvedLink
    const state = () =>
      createComposerState({
        initText: 'Keep my draft',
        initMention: undefined,
        initImageUris: undefined,
        initQuoteUri: uri,
        initInteractionSettings: undefined,
      })

    it('waits for a successful post lookup without changing the draft', () => {
      const draft = state()
      const quote = draft.thread.posts[0].embed.quote?.uri
      const before = JSON.stringify(draft)
      expect(canPublishInitialQuote(draft.thread, quote, undefined, null)).toBe(
        false,
      )
      expect(
        canPublishInitialQuote(
          draft.thread,
          quote,
          undefined,
          new Error('Offline'),
        ),
      ).toBe(false)
      expect(
        canPublishInitialQuote(
          draft.thread,
          quote,
          {
            type: 'external',
            uri: 'https://example.com/not-a-post',
            title: '',
            description: '',
            thumb: undefined,
          },
          null,
        ),
      ).toBe(false)
      expect(canPublishInitialQuote(draft.thread, quote, resolved, null)).toBe(
        true,
      )
      expect(JSON.stringify(draft)).toBe(before)
    })

    it.each([
      {blocking: 'at://did:plc:viewer/app.bsky.graph.block/1'},
      {blockedBy: true},
      {
        blockingByList: {
          uri: 'at://did:plc:viewer/app.bsky.graph.list/1',
          cid: 'bafycid',
          name: 'Blocked accounts',
          purpose: 'app.bsky.graph.defs#modlist',
        },
      },
    ] as const)('rejects a resolved blocked author: %p', viewer => {
      const draft = state()
      expect(
        canPublishInitialQuote(
          draft.thread,
          draft.thread.posts[0].embed.quote?.uri,
          {
            ...resolved,
            view: {...resolved.view, author: {...resolved.view.author, viewer}},
          },
          null,
        ),
      ).toBe(false)
    })

    it('allows the preserved text after the unresolved quote is removed', () => {
      const draft = state()
      const first = draft.thread.posts[0]
      const next = composerReducer(draft, {
        type: 'update_post',
        postId: first.id,
        postAction: {type: 'embed_remove_quote'},
      })
      expect(
        canPublishInitialQuote(
          next.thread,
          first.embed.quote?.uri,
          undefined,
          new Error('Unavailable'),
        ),
      ).toBe(true)
      expect(next.thread.posts[0].richtext.text).toBe('Keep my draft')
      expect(next.thread.posts[0].embed.quote).toBeUndefined()
    })
  })

  it('prefers initQuoteUri over a post link in initText', () => {
    const state = createComposerState({
      initText: 'look https://bsky.app/profile/bob.test/post/3kother',
      initMention: undefined,
      initImageUris: undefined,
      initQuoteUri: quoteUri,
      initInteractionSettings: undefined,
    })

    expect(state.thread.posts[0].embed.quote?.uri).toBe(
      'https://bsky.app/profile/did:plc:alice/post/3kquote',
    )
  })
})
