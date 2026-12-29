import assert from 'node:assert/strict'
import fs from 'node:fs'
import {runInNewContext} from 'node:vm'
import {test} from 'node:test'
import ts from 'typescript'
import {
  acknowledgeSentSharedPlace,
  confirmSharedPlace,
  hasPendingSharedReading,
  occurrenceKey,
  recordReadingCapture,
  recordSentSharedPlace,
  readSnapshot,
  sameReadingPlace,
  SHARING_PREFIX,
} from '../src/features/skyanchor/domain.ts'

const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const shared = {
  version: 1,
  anchor: occurrenceKey(`at://${did}/app.bsky.feed.post/shared`),
  offset: -30,
  neighbors: [],
}
const reading = {...shared, offset: -90}
function pendingStore() {
  const rows = new Map()
  const storage = {
    getItem: key => rows.get(key) ?? null,
    setItem: (key, value) => rows.set(key, value),
  }
  confirmSharedPlace(storage, did, 'following', 23, shared)
  recordReadingCapture(storage, did, 'following', reading, true)
  return storage
}

test('A durable pending capture remains bound to its exact acknowledged cloud state, account and feed', () => {
  const storage = pendingStore()
  const head = {revision: 23, state: shared}
  assert.equal(
    hasPendingSharedReading(storage, did, 'following', head, reading),
    true,
  )
  for (const current of [
    {...head, revision: 24},
    {...head, state: {...shared, offset: -31}},
    {...head, state: null},
  ])
    assert.equal(
      hasPendingSharedReading(storage, did, 'following', current, reading),
      false,
    )
  assert.equal(
    hasPendingSharedReading(storage, 'another', 'following', head, reading),
    false,
  )
  assert.equal(
    hasPendingSharedReading(
      storage,
      did,
      `author|${did}|posts_with_replies`,
      head,
      reading,
    ),
    false,
  )
  recordReadingCapture(
    storage,
    did,
    'following',
    {...reading, offset: -120},
    false,
  )
  assert.equal(
    hasPendingSharedReading(storage, did, 'following', head, reading),
    false,
  )
})

test('New deliberate reading retries a local-only pause only through its acknowledged baseline and fresh remote check', async () => {
  const source = fs.readFileSync(
    process.env.SKYANCHOR_TOOLBAR_SOURCE ??
      'src/features/skyanchor/ReadingToolbar.web.tsx',
    'utf8',
  )
  const ast = ts.createSourceFile(
    'toolbar.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  let handler
  let reconcile
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'moved')
      handler = 'const ' + node.getText(ast)
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(ast) === 'reconcileSettled'
    )
      reconcile = 'const ' + node.getText(ast)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(handler)
  assert.ok(reconcile)
  for (const scenario of [
    'reading',
    'passive',
    'newer',
    'historic',
    'checking',
    'receiver',
    'active-source-passive',
    'active-receiver-passive',
  ]) {
    const ref = current => ({current})
    const storage = pendingStore()
    const checks = []
    const operations = []
    const offers = []
    const context = {
      account: {did},
      feed: 'following',
      localStorage: storage,
      sameReadingPlace,
      hasPendingSharedReading,
      lastCaptured: ref(''),
      lastSaved: ref(JSON.stringify(shared)),
      userMoved: ref(false),
      pendingPlace: ref(),
      initialShare: ref(false),
      resumeController: ref(),
      automatic: ref(scenario.startsWith('active-')),
      activeCheck: ref(scenario === 'checking' ? 1 : 0),
      historicLocal: ref(scenario === 'historic'),
      device: ref('synthetic-source'),
      live: ref({
        csrf: 'synthetic-only',
        sharedPlace: {
          revision: scenario === 'newer' ? 24 : 23,
          state: shared,
          device:
            scenario === 'receiver' || scenario === 'active-receiver-passive'
              ? 'synthetic-other-source'
              : 'synthetic-source',
        },
        run: operation => operations.push(operation()),
        checkRemote: async () => checks.push('fresh-cloud-check'),
      }),
      setOther: value => offers.push(value),
      setStatus() {},
      setUnsaved() {},
      schedule() {},
      l: strings => strings[0],
      event: {
        detail: {
          did,
          feed: 'following',
          place: reading,
          intentional: !scenario.endsWith('passive'),
        },
      },
    }
    runInNewContext(
      ts.transpileModule(reconcile + '\n' + handler + '\nmoved(event)', {
        compilerOptions: {target: ts.ScriptTarget.ES2022},
      }).outputText,
      context,
    )
    await Promise.all(operations)
    assert.deepEqual(
      checks,
      scenario === 'reading' ? ['fresh-cloud-check'] : [],
    )
    if (scenario.startsWith('active-')) {
      assert.equal(context.userMoved.current, false)
      assert.equal(context.pendingPlace.current, undefined)
      assert.equal(operations.length, 0)
      assert.equal(
        context.automatic.current,
        scenario === 'active-source-passive',
      )
      assert.equal(offers.length, scenario === 'active-source-passive' ? 0 : 1)
    }
  }
})

test('Acknowledging an in-flight save retains newer deliberate reading, while malformed pending state fails explicitly', () => {
  const storage = pendingStore()
  confirmSharedPlace(storage, did, 'following', 24, {...shared, offset: -50})
  assert.equal(
    hasPendingSharedReading(
      storage,
      did,
      'following',
      {revision: 24, state: {...shared, offset: -50}},
      reading,
    ),
    true,
  )
  confirmSharedPlace(storage, did, 'following', 25, reading)
  assert.equal(
    hasPendingSharedReading(
      storage,
      did,
      'following',
      {revision: 25, state: reading},
      reading,
    ),
    false,
  )
  storage.setItem(
    SHARING_PREFIX + did,
    '{"version":1,"revision":25,"shared":null}',
  )
  assert.throws(
    () => recordReadingCapture(storage, did, 'following', reading, true),
    /invalid/,
  )
})

test('The actual foreground check resumes pending reading after process-memory loss, but never overrides newer or historical state', async () => {
  const source = fs.readFileSync(
    process.env.SKYANCHOR_TOOLBAR_SOURCE ??
      'src/features/skyanchor/ReadingToolbar.web.tsx',
    'utf8',
  )
  const ast = ts.createSourceFile(
    'toolbar.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  let check
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'checkRemote')
      check = node.getText(ast)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(check)
  for (const scenario of [
    'pending',
    'newer',
    'historic',
    'passive',
    'same-writer-newer',
    'passive-other-anchor',
    'active-source-passive',
    'active-source-explicit-check',
    'receiving-passive',
    'matching-subpixel',
    'hidden',
  ]) {
    const ref = current => ({current})
    const storage = pendingStore()
    const visible =
      scenario === 'passive-other-anchor'
        ? {
            ...reading,
            anchor: occurrenceKey(`at://${did}/app.bsky.feed.post/next`),
          }
        : scenario === 'matching-subpixel'
          ? {...shared, offset: shared.offset - 0.5}
          : reading
    if (scenario === 'passive')
      recordReadingCapture(
        storage,
        did,
        'following',
        {...reading, offset: -140},
        false,
      )
    if (
      (scenario.includes('passive') && scenario !== 'passive') ||
      scenario === 'active-source-explicit-check'
    ) {
      recordReadingCapture(storage, did, 'following', shared, false)
      recordReadingCapture(storage, did, 'following', visible, false)
    }
    const automatic = ref(scenario.startsWith('active-source-'))
    const remote = {
      did,
      revision:
        scenario === 'newer' || scenario === 'same-writer-newer' ? 24 : 23,
      state: shared,
      device:
        scenario === 'newer' || scenario === 'receiving-passive'
          ? 'synthetic-other-source'
          : 'synthetic-source',
    }
    const statuses = []
    const offers = []
    const context = {
      session: ref({csrf: 'synthetic-only'}),
      document: {visibilityState: scenario === 'hidden' ? 'hidden' : 'visible'},
      enabled: true,
      resumeController: ref(),
      choiceEpoch: ref(0),
      checkSequence: ref(0),
      activeCheck: ref(0),
      automatic,
      writeSettled: ref(),
      live: ref({enabled: true, snapshot: () => visible}),
      device: ref('synthetic-source'),
      request: async () => remote,
      revision: ref(23),
      observedRevision: ref(0),
      lastCaptured: ref(''),
      lastSaved: ref(
        scenario.startsWith('active-source-') ? JSON.stringify(shared) : '',
      ),
      userMoved: ref(false),
      pendingPlace: ref(),
      initialShare: ref(false),
      historicLocal: ref(scenario === 'historic'),
      setChecking() {},
      setSharedPlace() {},
      setVerifiedAt() {},
      setUnsaved() {},
      setOther: value => offers.push(value),
      setAttention() {},
      setStatus: value => statuses.push(value),
      acceptRevision() {},
      scheduleSave: ref(() => {}),
      localStorage: storage,
      account: {did},
      feed: 'following',
      sameReadingPlace: (a, b) =>
        !!a &&
        !!b &&
        a.anchor === b.anchor &&
        Math.abs(a.offset - b.offset) <= 1,
      hasPendingSharedReading,
      acknowledgeSentSharedPlace,
      confirmSharedPlace,
      readSnapshot,
      l: strings => strings[0],
    }
    const operation = ts.transpileModule(
      check + `\ncheckRemote(false, ${scenario === 'active-source-passive'})`,
      {
        compilerOptions: {target: ts.ScriptTarget.ES2022},
      },
    ).outputText
    await runInNewContext(operation, context)
    const canContinue = [
      'pending',
      'active-source-passive',
      'matching-subpixel',
    ].includes(scenario)
    assert.equal(automatic.current, canContinue, scenario)
    assert.equal(context.userMoved.current, scenario === 'pending', scenario)
    if (canContinue) {
      assert.equal(offers.at(-1), undefined, scenario)
      if (scenario === 'pending')
        assert.deepEqual(context.pendingPlace.current, visible)
      else assert.equal(context.pendingPlace.current, undefined, scenario)
    } else if (scenario !== 'hidden') {
      assert.equal(offers.at(-1), remote, scenario)
    }
    if (scenario === 'active-source-passive')
      assert.ok(
        statuses.every(status => !status.includes('Already at')),
        'Different within-post offsets must not claim confirmed agreement',
      )
  }
})

test('Late viewport settlement reconciles a premature Not syncing pause once live snapshot matches shared or pending place', async () => {
  const source = fs.readFileSync(
    process.env.SKYANCHOR_TOOLBAR_SOURCE ??
      'src/features/skyanchor/ReadingToolbar.web.tsx',
    'utf8',
  )
  const ast = ts.createSourceFile(
    'toolbar.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  let reconcile
  let settledHandler
  function visit(node) {
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(ast) === 'reconcileSettled'
    )
      reconcile = 'const ' + node.getText(ast)
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'settled')
      settledHandler = 'const ' + node.getText(ast)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(reconcile)
  assert.ok(settledHandler)
  const remoteShared = {
    revision: 23,
    state: shared,
    device: 'synthetic-source',
  }
  const differentPlace = {...shared, offset: -200}
  for (const scenario of [
    'settled-shared',
    'settled-pending',
    'settled-different',
    'settled-attention',
    'settled-historic',
    'settled-no-other',
    'settled-other-device-pending',
  ]) {
    const ref = current => ({current})
    const storage = pendingStore()
    const checks = []
    const operations = []
    const sharedPlace =
      scenario === 'settled-other-device-pending'
        ? {...remoteShared, device: 'other-browser'}
        : remoteShared
    const livePlace =
      scenario === 'settled-shared'
        ? shared
        : scenario === 'settled-different'
          ? differentPlace
          : reading
    const context = {
      account: {did},
      feed: 'following',
      document: {visibilityState: 'visible'},
      localStorage: storage,
      sameReadingPlace,
      hasPendingSharedReading,
      automatic: ref(false),
      activeCheck: ref(0),
      historicLocal: ref(scenario === 'settled-historic'),
      resumeController: ref(),
      device: ref('synthetic-source'),
      live: ref({
        enabled: true,
        csrf: 'synthetic-only',
        sharedPlace,
        other: scenario === 'settled-no-other' ? undefined : sharedPlace,
        attention: scenario === 'settled-attention',
        snapshot: () => livePlace,
        run: operation => operations.push(operation()),
        checkRemote: async () => checks.push('fresh-cloud-check'),
      }),
      event: {
        detail: {
          did,
          feed: 'following',
          place: livePlace,
        },
      },
    }
    runInNewContext(
      ts.transpileModule(
        reconcile + '\n' + settledHandler + '\nsettled(event)',
        {
          compilerOptions: {target: ts.ScriptTarget.ES2022},
        },
      ).outputText,
      context,
    )
    await Promise.all(operations)
    const shouldReconcile =
      scenario === 'settled-shared' || scenario === 'settled-pending'
    assert.deepEqual(
      checks,
      shouldReconcile ? ['fresh-cloud-check'] : [],
      scenario,
    )
  }
})

test('Unacknowledged same-device keepalive writes promote the sharing checkpoint without dropping newer deliberate reading', () => {
  const storage = pendingStore()
  const newerReading = {...shared, offset: -150}
  // Simulate PUT keepalive sent for `reading` at rev 23 before iOS suspends JS.
  recordSentSharedPlace(storage, did, 'following', reading)
  // User later pans to `newerReading` before checkRemote() runs.
  recordReadingCapture(storage, did, 'following', newerReading, true)
  // Another state or non-advancing revision must never promote the checkpoint.
  assert.equal(
    acknowledgeSentSharedPlace(storage, did, 'following', {
      revision: 23,
      state: reading,
    }),
    false,
  )
  assert.equal(
    acknowledgeSentSharedPlace(storage, did, 'following', {
      revision: 24,
      state: {...shared, offset: -400},
    }),
    false,
  )
  // Exact server commit of our sent state promotes rev 24 and preserves newerReading.
  assert.equal(
    acknowledgeSentSharedPlace(storage, did, 'following', {
      revision: 24,
      state: reading,
    }),
    true,
  )
  assert.equal(
    hasPendingSharedReading(
      storage,
      did,
      'following',
      {revision: 24, state: reading},
      newerReading,
    ),
    true,
  )
  // Legacy pending-only checkpoint (no `sent` field) also promotes on exact match.
  const legacyStorage = pendingStore()
  assert.equal(
    acknowledgeSentSharedPlace(legacyStorage, did, 'following', {
      revision: 24,
      state: reading,
    }),
    true,
  )
  assert.equal(
    hasPendingSharedReading(
      legacyStorage,
      did,
      'following',
      {revision: 24, state: reading},
      reading,
    ),
    false,
  )
})
