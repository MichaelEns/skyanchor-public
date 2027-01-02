import assert from 'node:assert/strict'
import fs from 'node:fs'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'

function readingFixture({
  naturalHeader = false,
  missing = false,
  saveFailure = false,
  scrollbarLeft = false,
  horizontalScrollbar = false,
  overlayScrollbar = false,
  initialPlace,
  quantizedScroll = false,
  clampedScroll = false,
  scrollY = 1000,
  rowHeight = 131,
} = {}) {
  const frames = []
  let nextFrame = 0
  const cancelledFrames = new Set()
  const events = new Map()
  const saved = []
  const dispatched = []
  const jumps = []
  let readingCaptures = 0
  const effects = []
  const layoutEffects = []
  const mutations = []
  let effectIndex = 0
  let layoutIndex = 0
  let pendingEffects = []
  let pendingLayouts = []
  const refs = []
  let refIndex = 0
  let rowTop = 5
  let epoch = 0
  let routeKey = 'home-entry'
  let headerBottom = naturalHeader ? 347 : 143
  const owner = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
  let renderedOwner = owner
  let now = 10000
  let nextTimer = 0
  const timers = new Map()
  const documentRoot = {
    scrollHeight: 10000,
    clientHeight: horizontalScrollbar ? 829 : 844,
    scrollWidth: 2000,
    clientWidth: overlayScrollbar ? 1280 : 1265,
    clientLeft: scrollbarLeft ? 15 : 0,
  }
  const document = {
    documentElement: documentRoot,
    visibilityState: 'visible',
    querySelector(selector) {
      return selector.includes('mobileHomeHeader')
        ? {
            getClientRects: () => [{}],
            getBoundingClientRect: () => ({bottom: headerBottom}),
          }
        : {
            querySelectorAll: () => (missing ? [] : [node]),
            contains: target => target === node || target.insideFeed,
          }
    },
    fonts: {ready: {then() {}}},
    addEventListener(name, callback) {
      events.set(name, callback)
    },
    removeEventListener(name, callback) {
      if (events.get(name) === callback) events.delete(name)
    },
  }
  const window = {
    scrollY,
    innerHeight: 844,
    innerWidth: 1280,
    visualViewport: {offsetTop: 0, height: 844},
    scrollBy({top}) {
      if (quantizedScroll) top = Math.round(this.scrollY + top) - this.scrollY
      if (clampedScroll) top = Math.max(0, top)
      this.scrollY += top
      rowTop -= top
      if (naturalHeader) headerBottom = 47
    },
    addEventListener(name, callback) {
      events.set(name, callback)
    },
    removeEventListener(name, callback) {
      if (events.get(name) === callback) events.delete(name)
    },
    dispatchEvent(event) {
      dispatched.push(event.detail)
    },
  }
  const node = {
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({top: rowTop, bottom: rowTop + rowHeight}),
    getAttribute: () => 'target',
    closest(selector) {
      if (selector === '[data-skyanchor-account]')
        return {getAttribute: () => renderedOwner}
      if (selector === '[data-skyanchor-feed]')
        return {getAttribute: () => 'following', closest: () => null}
      return null
    },
  }
  const exports = {}
  const noop = () => {}
  class FixtureElement {
    constructor(interactive = false, editable = false, insideFeed = false) {
      this.interactive = interactive
      this.isContentEditable = editable
      this.insideFeed = insideFeed
    }
    closest() {
      return this.interactive ? this : null
    }
  }
  class FixtureEvent {
    constructor(name, options) {
      this.detail = options ? options.detail : name
    }
  }
  runInNewContext(
    ts.transpileModule(
      fs.readFileSync(
        process.env.SKYANCHOR_READING_SOURCE ??
          'src/features/skyanchor/useReadingPlace.web.ts',
        'utf8',
      ),
      {compilerOptions: {module: ts.ModuleKind.CommonJS}},
    ).outputText,
    {
      exports,
      window,
      localStorage: {},
      CSS: {escape: value => value},
      document,
      Date: class extends Date {
        static now() {
          return now
        }
      },
      setTimeout(callback, delay) {
        const id = ++nextTimer
        timers.set(id, {at: now + delay, callback})
        return id
      },
      clearTimeout: id => timers.delete(id),
      getComputedStyle: () => ({
        borderLeftWidth: '0px',
        borderRightWidth: '0px',
        borderTopWidth: '0px',
        borderBottomWidth: '0px',
      }),
      HTMLElement: FixtureElement,
      requestAnimationFrame(callback) {
        const id = ++nextFrame
        frames.push(() => {
          if (!cancelledFrames.has(id)) callback()
        })
        return id
      },
      cancelAnimationFrame(id) {
        cancelledFrames.add(id)
      },
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      MutationObserver: class {
        constructor(callback) {
          this.callback = callback
        }
        observe() {
          mutations.push(this.callback)
        }
        disconnect() {
          const index = mutations.indexOf(this.callback)
          if (index !== -1) mutations.splice(index, 1)
        }
      },
      CustomEvent: FixtureEvent,
      Node: Object,
      require(name) {
        if (name === 'react')
          return {
            useRef: current =>
              refs[refIndex++] ?? (refs[refIndex - 1] = {current}),
            useState: initial => [initial, noop],
            useEffect: (effect, deps) => {
              const index = effectIndex++
              const previous = effects[index]
              if (
                previous &&
                deps?.every((dep, i) => Object.is(dep, previous.deps?.[i]))
              )
                return
              pendingEffects.push(() => {
                previous?.cleanup?.()
                const cleanup = effect()
                effects[index] = {deps, cleanup}
              })
            },
            useLayoutEffect: (effect, deps) => {
              const index = layoutIndex++
              const previous = layoutEffects[index]
              if (
                previous &&
                deps?.every((dep, i) => Object.is(dep, previous.deps?.[i]))
              )
                return
              pendingLayouts.push(() => {
                previous?.cleanup?.()
                const cleanup = effect()
                layoutEffects[index] = {deps, cleanup}
              })
            },
          }
        if (name === '@lingui/react/macro')
          return {useLingui: () => ({t: strings => strings[0]})}
        if (name === '@react-navigation/native')
          return {useRoute: () => ({key: routeKey})}
        if (name === 'react-dom') return {flushSync: action => action()}
        if (name === '#/logger')
          return {
            logger: {
              error() {},
            },
          }
        if (name === './update')
          return {
            isUpdateSaveRequest: value =>
              !!value &&
              typeof value === 'object' &&
              'saves' in value &&
              Array.isArray(value.saves) &&
              'signal' in value &&
              value.signal instanceof AbortSignal,
          }
        assert.equal(name, './domain')
        return {
          chooseAnchor: place => ({key: place.anchor, fallback: false}),
          READING_POSITION_TOLERANCE: 1,
          ReadingCapacityError: class extends Error {},
          ReadingCacheSizeError: class extends Error {},
          ReadingWindowError: class extends Error {},
          isStorageQuotaError: () => false,
          readingEpoch: () => epoch,
          readSnapshot: () =>
            initialPlace ? {place: initialPlace} : undefined,
          recordReadingCapture() {},
        }
      },
    },
  )
  const options = {
    did: owner,
    scope: 'home',
    enabled: true,
    headerOffset: 95,
    keys: ['target'],
    save: place => {
      if (saveFailure) throw new Error('Fixture quota failure')
      saved.push(JSON.parse(JSON.stringify(place)))
    },
    onJump: place => jumps.push(JSON.parse(JSON.stringify(place))),
    onRead: () => readingCaptures++,
  }
  function renderHook(overrides = {}) {
    if (overrides.routeKey) routeKey = overrides.routeKey
    refIndex = 0
    effectIndex = 0
    layoutIndex = 0
    const result = exports.useReadingPlace({...options, ...overrides})
    for (const effect of pendingLayouts) effect()
    pendingLayouts = []
    for (const effect of pendingEffects) effect()
    pendingEffects = []
    return result
  }
  const hook = renderHook()
  return {
    hook,
    events,
    frames,
    saved,
    dispatched,
    jumps,
    visualViewport: window.visualViewport,
    get scrollY() {
      return window.scrollY
    },
    get readingCaptures() {
      return readingCaptures
    },
    keyTarget: (interactive, editable, insideFeed) =>
      new FixtureElement(interactive, editable, insideFeed),
    advance(milliseconds) {
      const end = now + milliseconds
      while (true) {
        const next = [...timers]
          .filter(([, timer]) => timer.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        const [id, timer] = next
        timers.delete(id)
        now = timer.at
        timer.callback()
      }
      now = end
    },
    pointer(x, y, overrides = {}) {
      events.get('pointerdown')({
        pointerType: 'mouse',
        button: 0,
        isPrimary: true,
        pointerId: 7,
        clientX: x,
        clientY: y,
        target: documentRoot,
        ...overrides,
      })
    },
    hidden() {
      document.visibilityState = 'hidden'
      events.get('visibilitychange')()
    },
    foreground(event = 'focus') {
      document.visibilityState = 'visible'
      events.get(event)?.()
    },
    scrollEnd(nested = false) {
      events.get('scrollend')({target: nested ? {} : document})
    },
    get rowTop() {
      return rowTop
    },
    flush() {
      let count = 0
      while (frames.length) {
        assert.ok(++count < 200)
        frames.shift()()
      }
    },
    expire() {
      epoch++
    },
    render() {
      missing = false
    },
    mutate() {
      mutations.forEach(callback => callback())
    },
    get mutationObservers() {
      return mutations.length
    },
    move(top) {
      rowTop = top
    },
    scrollBy(top) {
      window.scrollBy({top})
      events.get('scroll')()
    },
    scrollBeforeEvent(top) {
      window.scrollBy({top})
    },
    resize(width, height) {
      window.innerWidth = width
      window.innerHeight = height
      window.visualViewport.height = height
      documentRoot.clientHeight = height
      events.get('resize')()
    },
    depart(inside = true) {
      events.get('skyanchor-before-navigation')(
        new FixtureEvent({target: inside ? node : {}}),
      )
    },
    focusAgain(overrides = {}) {
      renderHook({enabled: false})
      return renderHook(overrides)
    },
    disable() {
      return renderHook({enabled: false})
    },
    remount(overrides = {}) {
      for (const effect of layoutEffects) effect.cleanup?.()
      for (const effect of effects) effect.cleanup?.()
      refs.length = 0
      layoutEffects.length = 0
      effects.length = 0
      return renderHook(overrides)
    },
    switchOwner(did) {
      renderedOwner = did
      return renderHook({did})
    },
    restoreEntry(routeKey = 'home-entry') {
      const detail = {routeKey, handled: false}
      events.get('skyanchor-restore-navigation')(new FixtureEvent(detail))
      return detail.handled
    },
    cleanup() {
      for (const effect of layoutEffects) effect.cleanup?.()
      for (const effect of effects) effect.cleanup?.()
    },
  }
}

const targetPlace = {version: 1, anchor: 'target', offset: -42, neighbors: []}

test('The full production runner includes both profile and Following Back proofs outside focused selectors', () => {
  const source = ts.createSourceFile(
    'browser.mjs',
    fs.readFileSync('proof/browser.mjs', 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  )
  const runner = source.statements.find(
    node =>
      ts.isFunctionDeclaration(node) && node.name?.text === 'runBrowserProof',
  )
  assert.ok(runner?.body)
  const calls = runner.body.statements
    .filter(ts.isExpressionStatement)
    .map(node => node.expression)
    .filter(ts.isAwaitExpression)
    .map(node => node.expression)
    .filter(ts.isCallExpression)
    .map(node => node.expression.getText(source))
  assert.ok(calls.includes('verifyProfileBack'))
  assert.ok(calls.includes('verifyThreadBack'))
})

test('App return restores the last visible reading place before a foreground snapshot, without sharing hidden movement', () => {
  for (const event of ['focus', 'pageshow', 'visibilitychange']) {
    const fixture = readingFixture({initialPlace: targetPlace})
    fixture.flush()
    const before = fixture.rowTop
    fixture.events.get('blur')()
    fixture.hidden()
    const saves = fixture.saved.length
    fixture.scrollBy(61)
    fixture.flush()
    assert.equal(fixture.saved.length, saves, 'Hidden movement is not reading')
    fixture.foreground(event)
    assert.equal(fixture.hook.snapshot().offset, targetPlace.offset)
    assert.equal(fixture.rowTop, before)
    assert.deepEqual(fixture.jumps, [])
    assert.ok(fixture.dispatched.every(item => !item.intentional))
    fixture.cleanup()
  }
})

test('Late content insertion preserves the restored occurrence before another rendering frame', () => {
  const fixture = readingFixture({initialPlace: targetPlace})
  fixture.flush()
  const before = fixture.rowTop
  fixture.move(before + 66)
  fixture.mutate()
  assert.equal(fixture.rowTop, before)
  assert.deepEqual(fixture.saved, [])
  assert.ok(fixture.dispatched.every(event => !event.intentional))
  fixture.cleanup()
  assert.equal(fixture.mutationObservers, 0)
})

test('Content mutation cannot correct over active reading input', () => {
  const fixture = readingFixture({initialPlace: targetPlace})
  fixture.flush()
  fixture.events.get('wheel')()
  fixture.move(fixture.rowTop + 66)
  const before = fixture.rowTop
  fixture.mutate()
  assert.equal(fixture.rowTop, before)
  fixture.cleanup()
})

test('A browser-owned jump to the top retains the exact pre-jump occurrence without sharing intent', () => {
  const fixture = readingFixture()
  fixture.move(50)
  const before = JSON.parse(JSON.stringify(fixture.hook.capture()))
  fixture.scrollBy(-1000)
  fixture.flush()
  assert.deepEqual(fixture.jumps, [before])
  assert.ok(fixture.dispatched.every(event => !event.intentional))
  fixture.cleanup()
})

test('An animated browser top jump retains its starting place rather than an intermediate scroll frame', () => {
  const fixture = readingFixture({scrollY: 4000})
  fixture.move(50)
  const before = JSON.parse(JSON.stringify(fixture.hook.capture()))
  for (let frame = 0; frame < 10; frame++) {
    fixture.scrollBy(-400)
    fixture.flush()
    fixture.advance(16)
  }
  assert.deepEqual(fixture.jumps, [before])
  fixture.cleanup()
})

test('A downward scroll-anchoring shift during an animated top jump retains its starting place, while deliberate downward reading clears it', () => {
  const anchored = readingFixture({scrollY: 4000})
  anchored.move(50)
  const before = JSON.parse(JSON.stringify(anchored.hook.capture()))
  for (let frame = 0; frame < 5; frame++) {
    anchored.scrollBy(-400)
    anchored.flush()
    anchored.advance(16)
  }
  anchored.scrollBy(325)
  anchored.flush()
  anchored.advance(16)
  anchored.scrollBy(-825)
  anchored.flush()
  anchored.advance(16)
  anchored.scrollBy(-750)
  anchored.flush()
  anchored.advance(16)
  anchored.scrollBy(-750)
  anchored.flush()
  assert.deepEqual(anchored.jumps, [before])
  anchored.cleanup()

  const interrupted = readingFixture({scrollY: 4000})
  interrupted.move(50)
  interrupted.hook.capture()
  interrupted.scrollBy(-500)
  interrupted.flush()
  interrupted.advance(16)
  interrupted.events.get('wheel')()
  interrupted.scrollBy(200)
  interrupted.flush()
  interrupted.advance(300)
  const afterWheel = JSON.parse(JSON.stringify(interrupted.hook.capture()))
  interrupted.scrollBy(-3700)
  interrupted.flush()
  assert.deepEqual(interrupted.jumps, [afterWheel])
  interrupted.cleanup()
})

test('Home-key jump recovery uses the current DOM before an older queued reading capture', () => {
  const fixture = readingFixture()
  fixture.move(50)
  fixture.hook.capture()
  fixture.move(37)
  const before = JSON.parse(JSON.stringify(fixture.hook.snapshot()))
  fixture.events.get('keydown')({key: 'Home'})
  fixture.scrollBy(-1000)
  fixture.flush()
  assert.deepEqual(fixture.jumps, [before])
  assert.equal(fixture.readingCaptures, 0)
  fixture.cleanup()
})

test('Deliberate touch reading to the top is not a jump and captures before delayed native scroll delivery', () => {
  const fixture = readingFixture({scrollY: 2000})
  fixture.move(50)
  fixture.hook.capture()
  fixture.events.get('touchstart')()
  fixture.events.get('touchmove')?.()
  fixture.scrollBeforeEvent(-2000)
  fixture.move(143)
  fixture.events.get('touchend')()
  assert.equal(fixture.dispatched.at(-1)?.intentional, true)
  fixture.advance(500)
  fixture.events.get('scroll')()
  fixture.flush()
  assert.deepEqual(fixture.jumps, [])
  assert.ok(fixture.readingCaptures > 0)
  fixture.cleanup()
})

test('Ordinary upward wheel reading ends obsolete Undo rather than offering its distant starting place', () => {
  const fixture = readingFixture({scrollY: 2000})
  fixture.move(50)
  fixture.hook.capture()
  fixture.events.get('wheel')()
  fixture.scrollBy(-2000)
  fixture.move(143)
  fixture.flush()
  assert.deepEqual(fixture.jumps, [])
  assert.ok(fixture.readingCaptures > 0)
  fixture.cleanup()
})

test('A top jump through negative elastic scroll retains its starting place', () => {
  const fixture = readingFixture({scrollY: 4000})
  fixture.move(50)
  const before = JSON.parse(JSON.stringify(fixture.hook.capture()))
  fixture.scrollBy(-2400)
  fixture.flush()
  fixture.advance(16)
  fixture.scrollBy(-1640)
  fixture.flush()
  fixture.scrollBy(40)
  fixture.flush()
  assert.deepEqual(fixture.jumps, [before])
  assert.ok(fixture.dispatched.every(event => !event.intentional))
  fixture.cleanup()
})

test('A viewport resize during a browser top jump cannot replace its original recovery point', () => {
  const fixture = readingFixture({scrollY: 4000})
  fixture.move(50)
  const before = JSON.parse(JSON.stringify(fixture.hook.capture()))
  fixture.scrollBy(-3200)
  fixture.move(37)
  fixture.flush()
  fixture.events.get('resize')()
  fixture.advance(16)
  fixture.scrollBy(-800)
  fixture.flush()
  assert.deepEqual(fixture.jumps, [before])
  fixture.cleanup()
})

test('A tap on a header control cannot authorize sharing an ensuing browser top jump', () => {
  const fixture = readingFixture()
  fixture.move(50)
  const before = JSON.parse(JSON.stringify(fixture.hook.capture()))
  fixture.events.get('touchstart')({target: fixture.keyTarget(true)})
  fixture.scrollBy(-1000)
  fixture.move(37)
  fixture.flush()
  fixture.events.get('touchend')()
  assert.deepEqual(fixture.jumps, [before])
  assert.ok(fixture.dispatched.every(event => !event.intentional))
  fixture.cleanup()
})
test('An explicit correction to the top must not create another jump checkpoint', async () => {
  const fixture = readingFixture()
  fixture.hook.capture()
  const placement = fixture.hook.setTarget({...targetPlace, offset: 862})
  fixture.frames.shift()()
  fixture.events.get('scroll')()
  fixture.flush()
  await placement
  assert.deepEqual(fixture.jumps, [])
  fixture.cleanup()
})

test('A reading swipe starting on a feed-card link still owns its reading capture', () => {
  const fixture = readingFixture()
  fixture.move(50)
  fixture.hook.capture()
  fixture.events.get('touchstart')({
    target: fixture.keyTarget(true, false, true),
  })
  fixture.scrollBy(40)
  fixture.move(37)
  fixture.flush()
  assert.equal(fixture.dispatched.at(-1).intentional, true)
  fixture.cleanup()
})
test('Viewport resize drains the queued local reading capture before correcting the previous place', () => {
  for (const owned of [false, true]) {
    const fixture = readingFixture({initialPlace: targetPlace})
    fixture.flush()
    if (owned) fixture.events.get('touchstart')()
    fixture.scrollBy(61)
    const before = fixture.rowTop
    fixture.events.get('resize')()
    assert.equal(
      fixture.rowTop,
      before,
      'Resize before the reading RAF must not rewind the actual viewport',
    )
    fixture.flush()
    assert.equal(fixture.saved.at(-1)?.offset, targetPlace.offset - 61)
    assert.ok(fixture.dispatched.every(event => !event.intentional))
    fixture.move(before + 97)
    fixture.events.get('resize')()
    fixture.flush()
    assert.equal(fixture.rowTop, before, 'Late layout follows the newer place')
    fixture.scrollBy(23)
    fixture.flush()
    assert.equal(fixture.saved.at(-1)?.offset, targetPlace.offset - 84)
    fixture.cleanup()
  }
})

test('Immediate navigation flushes pending reading locally so a cold entry cannot resurrect the previous window', () => {
  const fixture = readingFixture({initialPlace: targetPlace})
  fixture.flush()
  fixture.events.get('touchstart')()
  fixture.scrollBy(61)
  fixture.depart()
  fixture.flush()
  assert.equal(
    fixture.saved.at(-1)?.offset,
    targetPlace.offset - 61,
    'Departure must not discard the pending durable reading capture',
  )
  assert.ok(fixture.dispatched.every(event => !event.intentional))
  const cold = readingFixture({initialPlace: fixture.saved.at(-1)})
  cold.flush()
  assert.equal(cold.rowTop, fixture.rowTop)
  fixture.cleanup()
  cold.cleanup()
})

test('Back reactivation releases correction before continued touch momentum and saves the newer viewport', () => {
  const fixture = readingFixture()
  fixture.move(45)
  fixture.depart()
  fixture.move(500)
  fixture.focusAgain()
  fixture.flush()
  assert.equal(fixture.rowTop, 45)
  fixture.events.get('touchstart')()
  fixture.events.get('touchmove')()
  fixture.scrollBy(30)
  fixture.events.get('touchend')()
  fixture.flush()
  assert.equal(fixture.saved.at(-1)?.offset, -128)
  fixture.advance(200)
  fixture.events.get('resize')()
  assert.equal(
    fixture.rowTop,
    15,
    'Late layout cannot restore the old departure',
  )
})

test('Reading movement before the Back correction frame completes becomes the durable place', () => {
  const fixture = readingFixture({initialPlace: targetPlace})
  fixture.flush()
  fixture.move(45)
  fixture.depart()
  fixture.move(500)
  fixture.focusAgain()
  fixture.events.get('touchstart')()
  fixture.events.get('touchmove')()
  fixture.scrollBy(23)
  fixture.events.get('touchend')()
  fixture.flush()
  assert.equal(fixture.saved.at(-1)?.offset, -121)
  fixture.advance(200)
  fixture.events.get('resize')()
  fixture.flush()
  assert.equal(fixture.rowTop, 22)
  fixture.hidden()
  assert.equal(fixture.saved.at(-1)?.offset, -121)
  fixture.cleanup()
})

test('Departure persists the actual viewport even when no scroll capture is queued', () => {
  const fixture = readingFixture({initialPlace: targetPlace})
  fixture.flush()
  fixture.move(45)
  fixture.depart()
  assert.equal(fixture.saved.at(-1)?.offset, -98)
  assert.ok(fixture.dispatched.every(event => !event.intentional))
  const cold = readingFixture({initialPlace: fixture.saved.at(-1)})
  cold.flush()
  assert.equal(cold.rowTop, 45)
  cold.cleanup()
  fixture.cleanup()
})

test('A delayed native scroll after successful Back cannot replace the departure before deliberate reading', () => {
  const fixture = readingFixture({initialPlace: targetPlace, rowHeight: 300})
  fixture.flush()
  fixture.move(45)
  fixture.depart()
  const saved = structuredClone(fixture.saved)
  fixture.move(500)
  fixture.focusAgain()
  fixture.flush()
  assert.equal(fixture.restoreEntry(), true)
  fixture.flush()
  fixture.advance(800)
  fixture.scrollBy(-509)
  fixture.flush()
  assert.equal(
    fixture.rowTop,
    45,
    'Late navigation scrolling must be corrected',
  )
  assert.deepEqual(
    fixture.saved,
    saved,
    'Wrong viewport must never be persisted',
  )
  assert.equal(fixture.hook.capture().offset, -98)
  assert.equal(
    fixture.saved.length,
    saved.length + 1,
    'Same-place capture still performs a local write',
  )
  fixture.events.get('touchstart')()
  fixture.events.get('touchmove')()
  fixture.scrollBy(61)
  fixture.events.get('touchend')()
  fixture.flush()
  assert.equal(
    fixture.rowTop,
    -16,
    'The later real pan owns only its own delta',
  )
  assert.equal(fixture.saved.at(-1)?.offset, -159)
  assert.equal(fixture.dispatched.at(-1)?.intentional, true)
  fixture.advance(400)
  fixture.events.get('resize')()
  fixture.flush()
  assert.equal(fixture.rowTop, -16, 'Layout must not undo the later real pan')
  fixture.cleanup()
})

test('A pan cannot adopt late Back geometry before its queued scroll event is delivered', () => {
  const fixture = readingFixture({initialPlace: targetPlace, rowHeight: 300})
  fixture.flush()
  fixture.move(45)
  fixture.depart()
  fixture.move(500)
  fixture.focusAgain()
  fixture.flush()
  assert.equal(fixture.restoreEntry(), true)
  fixture.flush()
  fixture.advance(800)
  fixture.scrollBeforeEvent(-509)
  fixture.events.get('touchstart')()
  fixture.events.get('touchmove')()
  fixture.scrollBy(61)
  fixture.events.get('touchend')()
  fixture.flush()
  assert.equal(fixture.rowTop, -16, 'Touch must start at the departure')
  assert.equal(fixture.saved.at(-1)?.offset, -159)
  fixture.cleanup()
})

test('A native wheel scroll already applied before wheel delivery is not corrected back to the departure', () => {
  const fixture = readingFixture({initialPlace: targetPlace, rowHeight: 300})
  fixture.flush()
  fixture.move(45)
  fixture.depart()
  fixture.move(500)
  fixture.focusAgain()
  fixture.flush()
  assert.equal(fixture.restoreEntry(), true)
  fixture.flush()
  fixture.advance(800)
  fixture.scrollBeforeEvent(61)
  fixture.events.get('wheel')()
  fixture.events.get('scroll')()
  fixture.flush()
  assert.equal(fixture.rowTop, -16)
  assert.equal(fixture.saved.at(-1)?.offset, -159)
  fixture.cleanup()
})

test('A remounted entry uses its exact departure rather than the older durable checkpoint and continues saving', () => {
  const fixture = readingFixture({initialPlace: targetPlace})
  fixture.flush()
  fixture.move(45)
  fixture.depart()
  fixture.move(500)
  fixture.remount()
  fixture.flush()
  assert.equal(fixture.rowTop, 45)
  assert.equal(fixture.saved.at(-1)?.offset, -98)
  assert.ok(fixture.dispatched.every(event => !event.intentional))
  fixture.events.get('wheel')()
  fixture.scrollBy(30)
  fixture.flush()
  assert.equal(fixture.saved.at(-1)?.offset, -128)
})

test('Resumed reading invalidates a cancelled departure before a later activation', () => {
  const fixture = readingFixture()
  fixture.move(45)
  fixture.depart()
  fixture.events.get('wheel')()
  fixture.scrollBy(30)
  fixture.flush()
  fixture.advance(200)
  fixture.move(500)
  fixture.focusAgain()
  fixture.flush()
  assert.equal(
    fixture.rowTop,
    15,
    'A cancelled navigation cannot resurrect its old departure',
  )
})

test('An expired departure cannot claim semantic restoration or block the entry pixel fallback', () => {
  const fixture = readingFixture({initialPlace: targetPlace})
  fixture.flush()
  fixture.move(45)
  fixture.depart()
  fixture.expire()
  fixture.move(500)
  fixture.focusAgain()
  assert.equal(fixture.rowTop, 500)
  assert.equal(fixture.restoreEntry(), false)
})

test('Departure restoration is isolated to the original history entry and feed', () => {
  for (const overrides of [
    {routeKey: 'another-home-entry'},
    {feed: 'author:did:plc:aaaaaaaaaaaaaaaaaaaaaaaa:posts'},
  ]) {
    const fixture = readingFixture()
    fixture.move(45)
    fixture.depart()
    fixture.move(500)
    fixture.remount(overrides)
    fixture.flush()
    assert.equal(fixture.rowTop, 500)
    assert.equal(fixture.restoreEntry(overrides.routeKey), false)
  }
})

test('Disabled source cleanup cancels queued captures and removes gesture/blur listeners before refocus', () => {
  const fixture = readingFixture()
  fixture.events.get('touchstart')()
  fixture.move(45)
  fixture.events.get('scroll')()
  fixture.disable()
  fixture.flush()
  assert.deepEqual(fixture.saved, [])
  for (const event of [
    'scroll',
    'touchstart',
    'touchend',
    'blur',
    'skyanchor-before-navigation',
  ])
    assert.equal(fixture.events.has(event), false, event)
  fixture.move(500)
  fixture.focusAgain()
  fixture.scrollBy(30)
  fixture.flush()
  assert.equal(fixture.saved.at(-1)?.offset, 327)
})

test('Immediate departure snapshot observes the current DOM before queued scroll capture, without saving progress', () => {
  const fixture = readingFixture()
  fixture.move(105)
  fixture.events.get('scroll')()
  fixture.move(45)
  const immediate = fixture.hook.snapshot()
  assert.equal(immediate.offset, -98)
  assert.deepEqual(fixture.saved, [])
})

test('Passive captures stay local; a wheel-owned reading scroll carries sharing intent', () => {
  const fixture = readingFixture()
  fixture.move(45)
  fixture.hook.capture()
  assert.equal(fixture.dispatched.at(-1).intentional, false)
  fixture.move(20)
  fixture.events.get('wheel')()
  fixture.events.get('scroll')()
  fixture.flush()
  assert.equal(fixture.dispatched.at(-1).intentional, true)
})

test('Owned reading interrupts a pending correction before RAF without capturing its corrective scroll', () => {
  for (const input of ['wheel', 'Home', 'touch']) {
    const fixture = readingFixture()
    fixture.hook.preserve(targetPlace, () => {})
    if (input === 'Home')
      fixture.events.get('keydown')({
        key: 'Home',
        target: fixture.keyTarget(false),
      })
    else fixture.events.get(input === 'touch' ? 'touchstart' : 'wheel')()
    fixture.events.get('scroll')()
    assert.deepEqual(fixture.saved, [])
    fixture.scrollBy(-37)
    fixture.flush()
    assert.equal(fixture.dispatched.length, 1, input)
    assert.equal(fixture.dispatched.at(-1).intentional, true, input)
    assert.equal(fixture.saved.at(-1).offset, targetPlace.offset + 37, input)
    fixture.events.get('resize')()
    assert.equal(fixture.rowTop, targetPlace.offset + 37 + 143, input)
    fixture.cleanup()
  }
})

test('Touch momentum remains owned beyond three seconds, but quiescence and scrollend cannot authorize a later passive scroll', () => {
  for (const end of ['quiescence', 'scrollend']) {
    const fixture = readingFixture()
    fixture.events.get('touchstart')()
    fixture.events.get('touchend')()
    for (let step = 0; step < 32; step++) {
      fixture.advance(100)
      fixture.move(45 - step)
      fixture.events.get('scroll')()
      fixture.flush()
      assert.equal(fixture.dispatched.at(-1).intentional, true)
    }
    if (end === 'scrollend') fixture.scrollEnd()
    else fixture.advance(251)
    fixture.move(30)
    fixture.events.get('scroll')()
    fixture.flush()
    assert.equal(fixture.dispatched.at(-1).intentional, false)
    fixture.cleanup()
  }
})

test('Native touch panning pointer cancellation does not cancel the separate touch reading gesture', () => {
  const fixture = readingFixture()
  fixture.move(300)
  fixture.events.get('touchstart')()
  fixture.events.get('pointercancel')({pointerType: 'touch', pointerId: 19})
  fixture.scrollBy(60)
  fixture.events.get('touchend')()
  fixture.flush()
  assert.equal(fixture.dispatched.at(-1)?.intentional, true)
  fixture.cleanup()
})

test('Pointer cancellation only cancels its own native scrollbar contact', () => {
  const fixture = readingFixture()
  fixture.pointer(1272, 120)
  fixture.events.get('pointercancel')({pointerType: 'touch', pointerId: 19})
  fixture.move(45)
  fixture.events.get('scroll')()
  fixture.flush()
  assert.equal(fixture.dispatched.at(-1)?.intentional, true)
  fixture.events.get('pointercancel')({pointerType: 'mouse', pointerId: 7})
  fixture.move(30)
  fixture.events.get('scroll')()
  fixture.flush()
  assert.equal(fixture.dispatched.at(-1)?.intentional, false)
  fixture.cleanup()
})

test('A same-width height resize during a touch scroll preserves deliberate reading through release and momentum', () => {
  const fixture = readingFixture()
  fixture.move(300)
  fixture.events.get('touchstart')()
  fixture.scrollBy(40)
  fixture.resize(1280, 780)
  fixture.scrollBy(60)
  fixture.events.get('touchend')()
  fixture.flush()
  assert.equal(fixture.dispatched.at(-1)?.intentional, true)
  assert.equal(fixture.saved.at(-1)?.offset, 57)
  fixture.advance(100)
  fixture.resize(1280, 820)
  fixture.scrollBy(30)
  fixture.flush()
  assert.equal(fixture.dispatched.at(-1)?.intentional, true)
  fixture.advance(251)
  fixture.resize(1280, 844)
  fixture.scrollBy(20)
  fixture.flush()
  assert.equal(fixture.dispatched.at(-1)?.intentional, false)
  fixture.cleanup()
})

test('A viewport resize never grants touch intent or retains it across rotation and cancellation', () => {
  for (const boundary of [
    fixture => fixture.advance(251),
    fixture => fixture.events.get('blur')(),
    fixture => fixture.events.get('touchcancel')(),
    fixture => fixture.events.get('wheel')(),
    fixture => fixture.resize(844, 1280),
  ]) {
    const fixture = readingFixture()
    fixture.events.get('touchstart')()
    fixture.events.get('touchend')()
    boundary(fixture)
    fixture.resize(1280, 780)
    fixture.move(45)
    fixture.events.get('scroll')()
    fixture.flush()
    assert.ok(fixture.dispatched.every(event => !event.intentional))
    fixture.cleanup()
  }
})

test('Touchend saves actual movement before a delayed native scroll event, without granting a top-jump tap sharing intent', () => {
  const fixture = readingFixture()
  fixture.move(300)
  fixture.events.get('touchstart')()
  fixture.scrollBeforeEvent(60)
  fixture.events.get('touchend')()
  assert.equal(fixture.saved.at(-1)?.offset, 97)
  assert.equal(fixture.dispatched.at(-1)?.intentional, true)
  fixture.advance(500)
  fixture.events.get('resize')()
  fixture.events.get('scroll')()
  fixture.flush()
  assert.equal(fixture.rowTop, 240)
  assert.equal(fixture.saved.at(-1)?.offset, 97)
  fixture.cleanup()

  const jumped = readingFixture({initialPlace: targetPlace, scrollY: 2000})
  jumped.flush()
  jumped.events.get('touchstart')()
  jumped.scrollBeforeEvent(-2000)
  jumped.events.get('touchend')()
  assert.ok(jumped.dispatched.every(event => !event.intentional))
  jumped.cleanup()
})

test('Nested scrollend cannot terminate document momentum; lost contacts have a finite lifetime', () => {
  const fixture = readingFixture()
  fixture.events.get('touchstart')()
  fixture.events.get('touchend')()
  fixture.scrollEnd(true)
  fixture.move(45)
  fixture.events.get('scroll')()
  fixture.flush()
  assert.equal(fixture.dispatched.at(-1).intentional, true)
  fixture.events.get('touchstart')()
  fixture.advance(30001)
  fixture.move(30)
  fixture.events.get('scroll')()
  fixture.flush()
  assert.equal(fixture.dispatched.at(-1).intentional, false)
})

test('Only a primary mouse press in the measured document scrollbar owns a drag, including left and horizontal gutters', () => {
  for (const {left, x, y} of [
    {left: false, x: 1272, y: 120},
    {left: true, x: 7, y: 120},
    {left: false, x: 600, y: 840},
  ]) {
    const fixture = readingFixture({
      scrollbarLeft: left,
      horizontalScrollbar: y === 840,
    })
    fixture.pointer(x, y)
    fixture.advance(2500)
    fixture.move(45)
    fixture.events.get('scroll')()
    fixture.flush()
    assert.equal(fixture.dispatched.at(-1).intentional, true)
    fixture.events.get('pointerup')({pointerId: 7})
    fixture.advance(251)
    fixture.move(30)
    fixture.events.get('scroll')()
    fixture.flush()
    assert.equal(fixture.dispatched.at(-1).intentional, false)
    fixture.cleanup()
  }
  const overlay = readingFixture({overlayScrollbar: true})
  overlay.pointer(1279, 120)
  overlay.move(45)
  overlay.events.get('scroll')()
  overlay.flush()
  assert.equal(overlay.dispatched.at(-1).intentional, false)
  for (const down of [
    fixture => fixture.pointer(600, 120),
    fixture => fixture.pointer(7, 120), // Empty mirrored LTR gutter.
    fixture => fixture.pointer(1272, 120, {target: {tagName: 'BUTTON'}}),
    fixture => fixture.pointer(1272, 120, {button: 2}),
    fixture => fixture.pointer(1272, 120, {pointerType: 'touch'}),
    fixture => fixture.pointer(1280, 120),
  ]) {
    const fixture = readingFixture()
    down(fixture)
    fixture.move(45)
    fixture.events.get('scroll')()
    fixture.flush()
    assert.equal(fixture.dispatched.at(-1).intentional, false)
  }
})

test('Lifecycle and programmatic boundaries cancel gesture ownership and queued captures', () => {
  for (const cancel of [
    fixture => fixture.hidden(),
    fixture => fixture.events.get('resize')(),
    fixture => fixture.events.get('blur')(),
    fixture => fixture.events.get('touchcancel')(),
    fixture => fixture.hook.preserve(targetPlace, () => {}),
    fixture => fixture.hook.abandonTarget(() => {}),
    fixture => fixture.focusAgain(),
    fixture => fixture.switchOwner('did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'),
  ]) {
    const fixture = readingFixture()
    fixture.events.get('wheel')()
    fixture.move(45)
    fixture.events.get('scroll')()
    cancel(fixture)
    fixture.flush()
    assert.ok(fixture.dispatched.every(event => !event.intentional))
    fixture.cleanup()
  }
})

test('Modified or consumed reading keys do not authorize a scroll', () => {
  for (const overrides of [
    {ctrlKey: true},
    {metaKey: true},
    {altKey: true},
    {shiftKey: true},
    {defaultPrevented: true},
    {key: 'Enter'},
  ]) {
    const fixture = readingFixture()
    fixture.events.get('keydown')({key: 'PageDown', ...overrides})
    fixture.move(45)
    fixture.events.get('scroll')()
    fixture.flush()
    assert.equal(fixture.dispatched.at(-1).intentional, false)
  }
  for (const editable of [false, true]) {
    const fixture = readingFixture()
    fixture.events.get('keydown')({
      key: ' ',
      target: fixture.keyTarget(!editable, editable),
    })
    fixture.move(45)
    fixture.events.get('scroll')()
    fixture.flush()
    assert.equal(fixture.dispatched.at(-1).intentional, false)
  }
})

test('Successful explicit adoption invalidates an older departure for this entry', async () => {
  const fixture = readingFixture()
  fixture.depart()
  // Re-enter before adopting, then leave a stale departure in the route cache.
  fixture.focusAgain()
  fixture.depart()
  fixture.events.get('wheel')()
  const completion = fixture.hook.setTarget(targetPlace, true)
  fixture.flush()
  await completion
  fixture.move(500)
  fixture.focusAgain()
  assert.equal(fixture.rowTop, 101)
})

test('Reading input from the previous account cannot authorize the next account capture', () => {
  const fixture = readingFixture()
  fixture.events.get('wheel')()
  fixture.switchOwner('did:plc:bbbbbbbbbbbbbbbbbbbbbbbb')
  fixture.move(45)
  fixture.events.get('scroll')()
  fixture.flush()
  assert.equal(
    fixture.dispatched.at(-1).did,
    'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb',
  )
  assert.equal(fixture.dispatched.at(-1).intentional, false)
})

test('Actual source activation freezes capture until route-entry focus restores its immediate anchor; unrelated targets and owners cannot adopt it', () => {
  const fixture = readingFixture()
  fixture.move(45)
  fixture.depart()
  const departure = structuredClone(fixture.saved)
  assert.equal(departure.at(-1)?.offset, -98)
  fixture.move(500)
  fixture.events.get('scroll')()
  fixture.flush()
  assert.deepEqual(
    fixture.saved,
    departure,
    'Destination scroll must never enter source progress',
  )
  fixture.focusAgain()
  fixture.flush()
  assert.equal(fixture.rowTop, 45)
  assert.equal(
    fixture.restoreEntry(),
    true,
    'Semantic restoration must suppress the route pixel restorer',
  )
  assert.equal(fixture.restoreEntry('another-route'), false)

  const outside = readingFixture()
  outside.move(45)
  outside.depart(false)
  outside.move(500)
  outside.focusAgain()
  assert.equal(
    outside.rowTop,
    500,
    'Sidebar activation is not a source post departure',
  )
  const changedOwner = readingFixture()
  changedOwner.move(45)
  changedOwner.depart()
  changedOwner.move(500)
  changedOwner.focusAgain({did: 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'})
  assert.equal(changedOwner.rowTop, 500)
})

test('Explicit reading Resume saves its verified target without relying on a delayed programmatic scroll event', async () => {
  const {hook, events, frames, saved, flush} = readingFixture()
  const completion = hook.setTarget(targetPlace)
  events.get('scroll')()
  assert.equal(frames.length, 1, 'Explicit switching is not a user pan')
  frames.shift()()
  assert.equal(
    saved.length,
    0,
    'First correction is not placement confirmation',
  )
  flush()
  await completion
  assert.deepEqual(saved, [
    {version: 1, anchor: 'target', offset: -42, neighbors: []},
  ])
  events.get('scroll')()
  assert.equal(frames.length, 0)
  assert.equal(saved.length, 1)
})

test('Return remeasures natural-to-sticky geometry and saves only after stable placement', async () => {
  const fixture = readingFixture({naturalHeader: true})
  const completion = fixture.hook.setTarget(targetPlace)
  fixture.frames.shift()()
  assert.equal(
    fixture.rowTop,
    305,
    'One-pass restore has the exact 300px header-transition error',
  )
  assert.equal(fixture.saved.length, 0)
  fixture.flush()
  await completion
  assert.equal(fixture.rowTop, 5)
  assert.deepEqual(fixture.saved, [targetPlace])
})

test('Explicit Resume settles a layout scroll within its correction frame instead of treating it as cancellation', async () => {
  const fixture = readingFixture()
  const completion = fixture.hook.setTarget(targetPlace, true)
  fixture.frames.shift()()
  fixture.scrollBy(3)
  assert.deepEqual(fixture.saved, [])
  fixture.flush()
  await completion
  assert.equal(fixture.rowTop, 143 + targetPlace.offset)
  assert.deepEqual(fixture.saved, [targetPlace])
})

test('Explicit Undo settles a late layout scroll after the correction frame without false cancellation', async () => {
  const fixture = readingFixture()
  const completion = fixture.hook.setTarget(targetPlace, true)
  fixture.frames.shift()()
  fixture.frames.shift()()
  fixture.scrollBy(3)
  fixture.flush()
  await completion
  assert.equal(fixture.rowTop, 143 + targetPlace.offset)
  assert.deepEqual(fixture.saved, [targetPlace])
})

test('Real reading input cancels explicit Resume before and after its correction frame', async () => {
  for (const input of ['wheel', 'touchstart']) {
    for (const correctionCompleted of [false, true]) {
      const fixture = readingFixture()
      const rejected = assert.rejects(
        fixture.hook.setTarget(targetPlace, true),
        /cancelled/,
      )
      fixture.frames.shift()()
      if (correctionCompleted) fixture.frames.shift()()
      fixture.events.get(input)()
      fixture.flush()
      await rejected
      assert.deepEqual(fixture.saved, [])
    }
  }
})

test('Exact occurrence settlement handles browser scroll quantization without changing the saved offset', async () => {
  for (const offset of [-42.5, -42.875, -42.125]) {
    const fixture = readingFixture({quantizedScroll: true})
    const place = {...targetPlace, offset}
    const completion = fixture.hook.setTarget(place, true)
    fixture.flush()
    await completion
    assert.ok(Math.abs(fixture.rowTop - 143 - place.offset) <= 0.5)
    assert.deepEqual(fixture.saved, [place])
  }
})

test('Unreachable clamped placement outside browser precision still fails without saving', async () => {
  const fixture = readingFixture({clampedScroll: true})
  fixture.move(143 + targetPlace.offset - 1.5)
  const failure = assert.rejects(
    fixture.hook.setTarget(targetPlace, true),
    /did not settle/,
  )
  fixture.flush()
  await failure
  assert.deepEqual(fixture.saved, [])
})

test('A newer explicit target cancels older queued restoration without stale writes', async () => {
  const fixture = readingFixture()
  const older = assert.rejects(fixture.hook.setTarget(targetPlace), /cancelled/)
  const newerPlace = {...targetPlace, offset: -20}
  const newer = fixture.hook.setTarget(newerPlace)
  fixture.flush()
  await older
  await newer
  assert.deepEqual(fixture.saved, [newerPlace])
})

test('Finger pan, account epoch change and unmount cancel settlement before saving', async () => {
  for (const cancel of [
    fixture => fixture.events.get('touchstart')(),
    fixture => fixture.expire(),
    fixture => fixture.cleanup(),
  ]) {
    const fixture = readingFixture()
    const rejected = assert.rejects(
      fixture.hook.setTarget(targetPlace),
      /cancelled/,
    )
    cancel(fixture)
    fixture.flush()
    await rejected
    assert.deepEqual(fixture.saved, [])
  }
})

test('Missing delayed DOM has a bounded explicit failure rather than consuming a checkpoint', async () => {
  const fixture = readingFixture({missing: true})
  const rejected = assert.rejects(
    fixture.hook.setTarget(targetPlace),
    /did not settle/,
  )
  fixture.flush()
  await rejected
  assert.deepEqual(fixture.saved, [])
})

test('Delayed row rendering remains pending and is corrected before adoption', async () => {
  const fixture = readingFixture({missing: true, naturalHeader: true})
  const completion = fixture.hook.setTarget(targetPlace)
  fixture.frames.shift()()
  fixture.frames.shift()()
  assert.deepEqual(fixture.saved, [])
  fixture.render()
  fixture.flush()
  await completion
  assert.equal(fixture.rowTop, 5)
  assert.deepEqual(fixture.saved, [targetPlace])
})

test('A storage failure rejects confirmed restoration instead of reporting adopted state', async () => {
  const fixture = readingFixture({saveFailure: true})
  const rejected = assert.rejects(
    fixture.hook.setTarget(targetPlace),
    /could not be saved/,
  )
  fixture.flush()
  await rejected
  assert.deepEqual(fixture.saved, [])
})

test('Web viewport lifecycle batches events, reconciles foreground, and cleans every listener/frame/style without scrolling', () => {
  const target = () => {
    const listeners = new Map()
    return {
      addEventListener(type, listener) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type).add(listener)
      },
      removeEventListener(type, listener) {
        listeners.get(type)?.delete(listener)
      },
      fire(type) {
        for (const listener of listeners.get(type) ?? []) listener()
      },
      count() {
        return [...listeners.values()].reduce(
          (sum, entries) => sum + entries.size,
          0,
        )
      },
    }
  }
  const viewport = Object.assign(target(), {
    height: 844,
    offsetTop: 0,
    scale: 1,
  })
  const window = Object.assign(target(), {
    visualViewport: viewport,
    innerHeight: 844,
    matchMedia: () => ({matches: false}),
  })
  const navigator = {standalone: false}
  const values = new Map()
  let footerMeasurement = 92
  let shellFooterHeight = 0
  let paintedDrift = 0
  let footerTranslation = 0
  const footer = {
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({
      height: footerMeasurement,
      bottom:
        844 +
        paintedDrift -
        parseFloat(values.get('--skyanchor-viewport-bottom') ?? '0') +
        footerTranslation,
    }),
  }
  const document = Object.assign(target(), {
    visibilityState: 'visible',
    activeElement: null,
    querySelector: selector =>
      selector.includes('skyanchor-fixed-viewport')
        ? {
            getClientRects: () => [{}],
            getBoundingClientRect: () => ({bottom: 844}),
          }
        : footer,
    documentElement: {
      clientHeight: 844,
      style: {
        setProperty(name, value) {
          values.set(name, value)
        },
        removeProperty(name) {
          values.delete(name)
        },
      },
    },
  })
  const frames = new Map()
  const timers = new Map()
  let nextTimer = 0
  let observerCallback
  let observing = false
  let nextFrame = 0
  let cleanup
  const exports = {}
  runInNewContext(
    ts.transpileModule(
      fs.readFileSync(
        process.env.SKYANCHOR_VIEWPORT_SOURCE ??
          'src/lib/hooks/useWebViewport.web.ts',
        'utf8',
      ),
      {compilerOptions: {module: ts.ModuleKind.CommonJS}},
    ).outputText,
    {
      exports,
      window,
      document,
      navigator,
      HTMLElement: class {},
      getComputedStyle: () => ({
        bottom: values.get('--skyanchor-viewport-bottom') ?? '0px',
        transform: footerTranslation
          ? `matrix(1, 0, 0, 1, 0, ${footerTranslation})`
          : 'none',
      }),
      DOMMatrixReadOnly: class {
        constructor() {
          this.m42 = footerTranslation
        }
      },
      setTimeout(callback) {
        timers.set(++nextTimer, callback)
        return nextTimer
      },
      clearTimeout(id) {
        timers.delete(id)
      },
      ResizeObserver: class {
        constructor(callback) {
          observerCallback = callback
        }
        observe() {
          observing = true
        }
        disconnect() {
          observing = false
        }
      },
      requestAnimationFrame(callback) {
        frames.set(++nextFrame, callback)
        return nextFrame
      },
      cancelAnimationFrame(id) {
        frames.delete(id)
      },
      require(name) {
        if (name === 'react')
          return {
            useEffect(effect) {
              cleanup = effect()
            },
          }
        if (name === '#/state/shell/shell-layout')
          return {
            useShellLayout: () => ({
              footerHeight: {
                get: () => shellFooterHeight,
                set: value => {
                  shellFooterHeight = value
                },
              },
            }),
          }
        assert.equal(name, '#/logger')
        return {
          logger: {
            error() {
              assert.fail('Valid geometry must not log errors')
            },
          },
        }
      },
    },
  )
  exports.useWebViewport()
  assert.equal(values.get('--skyanchor-viewport-bottom'), '0px')
  navigator.standalone = true
  Object.assign(viewport, {height: 430, offsetTop: 25})
  window.fire('pageshow')
  assert.equal(
    values.get('--skyanchor-viewport-bottom'),
    '0px',
    'An installed app has no browser chrome: a stale keyboard-sized visual viewport cannot strand its footer',
  )
  navigator.standalone = false
  Object.assign(viewport, {height: 844, offsetTop: 0})
  assert.equal(shellFooterHeight, 92)
  assert.equal(timers.size, 6)
  document.documentElement.clientHeight = 780
  window.fire('scroll')
  for (const [id, callback] of frames) {
    frames.delete(id)
    callback()
  }
  assert.equal(
    values.get('--skyanchor-viewport-bottom'),
    '0px',
    'A stale root height must not lift or lower an otherwise correctly fixed footer',
  )
  document.documentElement.clientHeight = 844
  Object.assign(viewport, {height: 914, offsetTop: 20})
  viewport.fire('resize')
  viewport.fire('scroll')
  assert.equal(frames.size, 1)
  document.fire('visibilitychange')
  assert.equal(
    frames.size,
    0,
    'Foreground replaces a possibly suspended frame synchronously',
  )
  const flush = () => {
    for (const [id, callback] of frames) {
      frames.delete(id)
      callback()
    }
  }
  Object.assign(viewport, {height: 844, offsetTop: 0})
  paintedDrift = -244
  window.fire('scroll')
  flush()
  assert.equal(values.get('--skyanchor-viewport-bottom'), '-244px')
  window.fire('scroll')
  flush()
  assert.equal(
    values.get('--skyanchor-viewport-bottom'),
    '-244px',
    'Reading a compensated footer must retain, not compound, its correction',
  )
  footerTranslation = footerMeasurement
  window.fire('scroll')
  flush()
  assert.equal(
    values.get('--skyanchor-viewport-bottom'),
    '-244px',
    'Minimal-shell hiding translation must not become viewport compensation',
  )
  footerTranslation = 0
  paintedDrift = 0
  window.fire('scroll')
  flush()
  assert.equal(values.get('--skyanchor-viewport-bottom'), '0px')
  Object.assign(viewport, {height: 914, offsetTop: 20})
  window.fire('scroll')
  flush()
  assert.equal(values.get('--skyanchor-viewport-top'), '20px')
  assert.equal(values.get('--skyanchor-viewport-bottom'), '-90px')
  viewport.height = 700
  window.fire('pageshow')
  flush()
  assert.equal(values.get('--skyanchor-viewport-bottom'), '124px')
  shellFooterHeight = 0
  window.fire('focus')
  assert.equal(
    shellFooterHeight,
    92,
    'Foreground repairs a stale zero footer measurement',
  )
  shellFooterHeight = 360
  document.fire('visibilitychange')
  assert.equal(
    shellFooterHeight,
    92,
    'Foreground repairs a stale oversized footer measurement',
  )
  // The initial foreground read is stale; metrics settle without resize events.
  Object.assign(viewport, {height: 844, offsetTop: 0})
  for (const [id, callback] of timers) {
    timers.delete(id)
    callback()
  }
  flush()
  assert.equal(values.get('--skyanchor-viewport-bottom'), '0px')
  footerMeasurement = 126
  observerCallback()
  flush()
  assert.equal(
    shellFooterHeight,
    126,
    'Layout observation remeasures real footer geometry',
  )
  window.fire('resize')
  assert.equal(frames.size, 1)
  document.visibilityState = 'hidden'
  footerMeasurement = 0
  document.fire('visibilitychange')
  assert.equal(frames.size, 0)
  assert.equal(timers.size, 0)
  assert.equal(
    shellFooterHeight,
    126,
    'Hidden zero-sized geometry cannot replace the last valid measurement',
  )
  document.visibilityState = 'visible'
  footerMeasurement = 92
  window.fire('pageshow')
  window.fire('resize')
  cleanup()
  assert.equal(frames.size, 0)
  assert.equal(values.size, 0)
  assert.equal(timers.size, 0)
  assert.equal(observing, false)
  assert.equal(viewport.count() + window.count() + document.count(), 0)
})

test('Visible user interaction resumes reading snapshot after a blur without focus on iOS', () => {
  const fixture = readingFixture({initialPlace: targetPlace})
  fixture.flush()
  assert.equal(fixture.hook.snapshot()?.anchor, 'target')
  fixture.events.get('blur')()
  assert.equal(fixture.hook.snapshot(), undefined)
  fixture.events.get('touchstart')({
    target: fixture.keyTarget(true, false, false),
  })
  assert.equal(fixture.hook.snapshot()?.anchor, 'target')
  fixture.cleanup()
})

test('Subpixel negative scrollY at the top of the feed does not invalidate snapshot while real elastic overscroll does', () => {
  const fixture = readingFixture({scrollY: 0})
  fixture.move(120)
  fixture.scrollBeforeEvent(-0.5)
  assert.equal(fixture.hook.snapshot()?.anchor, 'target')
  fixture.scrollBeforeEvent(-19.5)
  assert.equal(fixture.hook.snapshot(), undefined)
  fixture.cleanup()
})

test('User-initiated snapshot and preserve recover from blur and elastic overscroll while visible', () => {
  const fixture = readingFixture({scrollY: 0, initialPlace: targetPlace})
  fixture.flush()
  fixture.events.get('blur')()
  assert.equal(fixture.hook.snapshot(), undefined)
  assert.equal(fixture.hook.snapshot({forUserAction: true})?.anchor, 'target')

  fixture.events.get('blur')()
  fixture.hook.preserve(targetPlace, () => {
    fixture.move(280)
  })
  assert.equal(fixture.hook.snapshot()?.offset, targetPlace.offset)
  fixture.cleanup()

  const elastic = readingFixture({scrollY: 0})
  elastic.move(120)
  elastic.scrollBeforeEvent(-19.5)
  assert.equal(elastic.hook.snapshot(), undefined)
  assert.equal(elastic.hook.snapshot({forUserAction: true})?.anchor, 'target')
  elastic.cleanup()
})

test('Deliberate touch scroll through elastic overscroll bounce preserves sharing intent when settling at top', () => {
  const fixture = readingFixture({scrollY: 300})
  fixture.move(50)
  fixture.hook.capture()
  fixture.events.get('touchstart')()
  fixture.events.get('touchmove')?.()
  fixture.scrollBeforeEvent(-320)
  fixture.events.get('touchend')()
  fixture.advance(150)
  fixture.scrollBy(10)
  fixture.advance(150)
  fixture.move(143)
  fixture.scrollBy(10)
  fixture.flush()
  assert.equal(fixture.dispatched.at(-1)?.intentional, true)
  fixture.cleanup()
})

test('Tapping an external button before preserve still corrects place within the jump window', () => {
  const fixture = readingFixture({scrollY: 300, initialPlace: targetPlace})
  fixture.flush()
  // Tapping LoadLatestBtn (an external button) records jumpStart via onPanStart.
  fixture.events.get('touchstart')({target: fixture.keyTarget(true)})
  fixture.events.get('touchend')()
  fixture.advance(200)
  // Simulate bridgeNewer finishing within 1500ms and prepending posts.
  fixture.hook.preserve(targetPlace, () => {
    fixture.move(640)
  })
  assert.equal(fixture.hook.snapshot()?.offset, targetPlace.offset)
  // Async DOM insertion after preserve() also stays anchored.
  fixture.move(900)
  fixture.mutate()
  assert.equal(fixture.hook.snapshot()?.offset, targetPlace.offset)
  fixture.cleanup()
})

test('Background corrections do not scroll layout viewport while pinch-zoomed', () => {
  const fixture = readingFixture({scrollY: 1440, initialPlace: targetPlace})
  fixture.flush()
  const before = fixture.scrollY
  // Pinch-zoom sets visualViewport.scale > 1 and a non-zero offsetTop.
  fixture.visualViewport.scale = 2
  fixture.visualViewport.offsetTop = 80
  fixture.advance(500)
  fixture.resize(390, 844)
  fixture.mutate()
  assert.equal(fixture.scrollY, before)
  fixture.cleanup()
})
