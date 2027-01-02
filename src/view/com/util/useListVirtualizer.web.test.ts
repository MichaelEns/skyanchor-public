import {act, renderHook} from '@testing-library/react-native'

import {useListVirtualizer} from './useListVirtualizer.web'

const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
const originalObserver = Object.getOwnPropertyDescriptor(
  globalThis,
  'ResizeObserver',
)

beforeAll(() => {
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {body: {onbeforematch: null}},
  })
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  })
})

afterAll(() => {
  if (originalDocument)
    Object.defineProperty(globalThis, 'document', originalDocument)
  else Reflect.deleteProperty(globalThis, 'document')
  if (originalObserver)
    Object.defineProperty(globalThis, 'ResizeObserver', originalObserver)
  else Reflect.deleteProperty(globalThis, 'ResizeObserver')
})

function useWindow(textCacheScope: object) {
  return useListVirtualizer({
    enabled: true,
    keys: ['first', 'second'],
    initialNumToRender: 1,
    scrollRootRef: null,
    isActive: false,
    textCacheScope,
  })
}

function row(textContent: string) {
  return {textContent} as HTMLElement
}

it('keeps each viewer placeholder isolated across list mounts', async () => {
  const firstScope = {}
  const secondScope = {}
  const first = renderHook(() => useWindow(firstScope))
  await act(async () => {
    first.result.current.observeRow?.('second', row('Viewer A visible text'))
    first.result.current.observeRow?.('second', null)
    await Promise.resolve()
  })
  expect(first.result.current.placeholders?.after[0].text).toBe(
    'Viewer A visible text',
  )
  first.unmount()

  const second = renderHook(() => useWindow(secondScope))
  expect(second.result.current.placeholders?.after[0].text).toBe('')
})

it('discards pending and remembered text when moderation changes', async () => {
  const firstScope = {}
  const {result, rerender} = renderHook(
    ({scope}: {scope: object}) => useWindow(scope),
    {
      initialProps: {scope: firstScope},
    },
  )
  await act(async () => {
    result.current.observeRow?.('second', row('Text now hidden by moderation'))
    result.current.observeRow?.('second', null)
    rerender({scope: {}})
    await Promise.resolve()
  })
  expect(result.current.placeholders?.after[0].text).toBe('')
})

it('retains find-in-page text for a remount in the same viewer and moderation scope', async () => {
  const scope = {}
  const first = renderHook(() => useWindow(scope))
  await act(async () => {
    first.result.current.observeRow?.('second', row('Still permitted text'))
    first.result.current.observeRow?.('second', null)
    await Promise.resolve()
  })
  first.unmount()

  const second = renderHook(() => useWindow(scope))
  expect(second.result.current.placeholders?.after[0].text).toBe(
    'Still permitted text',
  )
})

it('cannot import old row cleanup into the new moderation cache', async () => {
  const {result, rerender} = renderHook(
    ({scope}: {scope: object}) => useWindow(scope),
    {
      initialProps: {scope: {}},
    },
  )
  const oldObserver = result.current.observeRow
  act(() => oldObserver?.('second', row('Old context text')))
  rerender({scope: {}})
  await act(async () => {
    oldObserver?.('second', null)
    await Promise.resolve()
  })
  await act(async () => {
    result.current.observeRow?.('first', row('New context text'))
    result.current.observeRow?.('first', null)
    await Promise.resolve()
  })
  expect(result.current.placeholders?.after[0].text).toBe('')
})

it('cannot seed a reused old context from a node already updated for another context', async () => {
  const firstScope = {}
  const node = row('First context content')
  const {result, rerender, unmount} = renderHook(
    ({scope}: {scope: object}) => useWindow(scope),
    {initialProps: {scope: firstScope}},
  )
  const oldObserver = result.current.observeRow
  act(() => oldObserver?.('second', node))
  rerender({scope: {}})
  node.textContent = 'Content permitted only in the second context'
  await act(async () => {
    oldObserver?.('second', null)
    await Promise.resolve()
  })
  unmount()

  const returning = renderHook(() => useWindow(firstScope))
  expect(returning.result.current.placeholders?.after[0].text).toBe('')
})

it('compensates layout growth above the viewport during an active touch pan when native scroll anchoring is unavailable', () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalCSS = Object.getOwnPropertyDescriptor(globalThis, 'CSS')
  const originalRaf = Object.getOwnPropertyDescriptor(
    globalThis,
    'requestAnimationFrame',
  )
  const originalCancelRaf = Object.getOwnPropertyDescriptor(
    globalThis,
    'cancelAnimationFrame',
  )
  const originalDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalRO = Object.getOwnPropertyDescriptor(
    globalThis,
    'ResizeObserver',
  )

  const listeners = new Map<string, Set<EventListener>>()
  const docListeners = new Map<string, Set<EventListener>>()
  let resizeCallback: ((entries: ResizeObserverEntry[]) => void) | undefined
  let scrollY = 1200
  let anchorDocTop = 1250
  const scrollByCalls: Array<{top: number; behavior: string}> = []

  const fakeWindow = {
    innerHeight: 800,
    get scrollY() {
      return scrollY
    },
    set scrollY(value: number) {
      scrollY = value
    },
    scrollBy: jest.fn(({top, behavior}: {top: number; behavior: string}) => {
      scrollByCalls.push({top, behavior})
      scrollY += top
    }),
    addEventListener(type: string, fn: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(fn)
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn)
    },
  }
  const fakeDocument = {
    body: {onbeforematch: null},
    documentElement: {
      scrollHeight: 6000,
      clientHeight: 800,
    },
    addEventListener(type: string, fn: EventListener) {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type)!.add(fn)
    },
    removeEventListener(type: string, fn: EventListener) {
      docListeners.get(type)?.delete(fn)
    },
  }

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: fakeWindow,
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: fakeDocument,
  })
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: {supports: () => false},
  })
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    },
  })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: () => {},
  })
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class {
      constructor(cb: (entries: ResizeObserverEntry[]) => void) {
        resizeCallback = cb
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  })

  try {
    const keys = Array.from({length: 10}, (_, i) => `post-${i}`)
    const makeNode = (getDocTop: () => number, height: number) =>
      ({
        textContent: '',
        offsetHeight: height,
        offsetWidth: 390,
        getClientRects: () => [{top: 0}],
        getBoundingClientRect: () => ({
          top: getDocTop() - scrollY,
          bottom: getDocTop() - scrollY + height,
        }),
      }) as unknown as HTMLElement

    const marker = makeNode(() => 0, 1)
    const aboveRow = makeNode(() => 800, 200)
    const visibleRow = makeNode(() => anchorDocTop, 300)

    const {result, rerender, unmount} = renderHook(
      (_props: {tick: number}) =>
        useListVirtualizer({
          enabled: true,
          keys,
          initialNumToRender: 10,
          scrollRootRef: null,
          isActive: true,
        }),
      {initialProps: {tick: 0}},
    )

    act(() => {
      result.current.markerRef.current = marker
      result.current.observeRow?.('post-0', aboveRow)
      result.current.observeRow?.('post-1', visibleRow)
      rerender({tick: 1})
    })

    // Start touch pan upward (user scrolls 100px up without layout shift).
    act(() => {
      for (const fn of listeners.get('touchstart') ?? []) {
        fn({touches: [{clientY: 400}]} as unknown as Event)
      }
      scrollY -= 100
      for (const fn of listeners.get('touchmove') ?? []) {
        fn({touches: [{clientY: 500}]} as unknown as Event)
      }
      for (const fn of listeners.get('scroll') ?? []) {
        fn({} as Event)
      }
    })
    expect(scrollByCalls).toHaveLength(0)

    // While finger is still down, a row above the viewport expands by 350px.
    anchorDocTop += 350
    act(() => {
      resizeCallback?.([
        {
          target: aboveRow,
          borderBoxSize: [{blockSize: 550, inlineSize: 390}],
        } as unknown as ResizeObserverEntry,
      ])
    })

    expect(scrollByCalls).toEqual([{top: 350, behavior: 'instant'}])
    expect(visibleRow.getBoundingClientRect().top).toBe(150)

    // Reverse direction mid-gesture (drag down 40px, then flick up 20px so
    // clientY is still below touchstart) and release into upward momentum.
    scrollByCalls.length = 0
    act(() => {
      for (const fn of listeners.get('touchend') ?? []) {
        fn({} as Event)
      }
      for (const fn of listeners.get('touchstart') ?? []) {
        fn({touches: [{clientY: 400}]} as unknown as Event)
      }
      scrollY += 40
      for (const fn of listeners.get('touchmove') ?? []) {
        fn({touches: [{clientY: 360}]} as unknown as Event)
      }
      for (const fn of listeners.get('scroll') ?? []) {
        fn({} as Event)
      }
      scrollY -= 20
      for (const fn of listeners.get('touchmove') ?? []) {
        fn({touches: [{clientY: 380}]} as unknown as Event)
      }
      for (const fn of listeners.get('scroll') ?? []) {
        fn({} as Event)
      }
      for (const fn of listeners.get('touchend') ?? []) {
        fn({} as Event)
      }
      // Upward momentum scroll after touchend.
      scrollY -= 60
      for (const fn of listeners.get('scroll') ?? []) {
        fn({} as Event)
      }
    })
    expect(scrollByCalls).toHaveLength(0)

    // A row above expands during upward momentum; anchoring must still run.
    const topBeforeMomentumResize = visibleRow.getBoundingClientRect().top
    anchorDocTop += 240
    act(() => {
      resizeCallback?.([
        {
          target: aboveRow,
          borderBoxSize: [{blockSize: 790, inlineSize: 390}],
        } as unknown as ResizeObserverEntry,
      ])
    })

    expect(scrollByCalls).toEqual([{top: 240, behavior: 'instant'}])
    expect(visibleRow.getBoundingClientRect().top).toBe(topBeforeMomentumResize)

    unmount()
  } finally {
    if (originalWindow)
      Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (originalCSS) Object.defineProperty(globalThis, 'CSS', originalCSS)
    else Reflect.deleteProperty(globalThis, 'CSS')
    if (originalRaf)
      Object.defineProperty(globalThis, 'requestAnimationFrame', originalRaf)
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
    if (originalCancelRaf)
      Object.defineProperty(
        globalThis,
        'cancelAnimationFrame',
        originalCancelRaf,
      )
    else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame')
    if (originalDoc) Object.defineProperty(globalThis, 'document', originalDoc)
    else Reflect.deleteProperty(globalThis, 'document')
    if (originalRO)
      Object.defineProperty(globalThis, 'ResizeObserver', originalRO)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
  }
})

it('does not hit maximum update depth when layout recompute oscillates across unmeasured rows', () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalCSS = Object.getOwnPropertyDescriptor(globalThis, 'CSS')
  const originalDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalRO = Object.getOwnPropertyDescriptor(
    globalThis,
    'ResizeObserver',
  )

  let resizeCallback: ((entries: ResizeObserverEntry[]) => void) | undefined
  let scrollY = 6000
  let layoutChecks = 0

  const fakeWindow = {
    innerHeight: 800,
    get scrollY() {
      return scrollY
    },
    set scrollY(value: number) {
      scrollY = value
    },
    scrollBy: jest.fn(({top}: {top: number}) => {
      scrollY += top
    }),
    addEventListener() {},
    removeEventListener() {},
  }
  const fakeDocument = {
    body: {onbeforematch: null},
    documentElement: {
      scrollHeight: 40000,
      clientHeight: 800,
    },
    addEventListener() {},
    removeEventListener() {},
  }

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: fakeWindow,
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: fakeDocument,
  })
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: {supports: () => false},
  })
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class {
      constructor(cb: (entries: ResizeObserverEntry[]) => void) {
        resizeCallback = cb
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  })

  try {
    const keys = Array.from({length: 80}, (_, i) => `osc-${i}`)
    // Simulate a marker whose top oscillates slightly across commits (e.g. from
    // spacer/anchor shifts across unmeasured rows where fallback != 200px).
    const marker = {
      textContent: '',
      offsetHeight: 1,
      offsetWidth: 390,
      getClientRects: () => [{top: 0}],
      getBoundingClientRect: () => {
        layoutChecks += 1
        const jitter = layoutChecks % 2 === 0 ? -4000 : -6000
        return {top: jitter, bottom: jitter + 1}
      },
    } as unknown as HTMLElement
    const tallRow = {
      textContent: '',
      offsetHeight: 800,
      offsetWidth: 390,
      getClientRects: () => [{top: 0}],
      getBoundingClientRect: () => ({top: 0, bottom: 800}),
    } as unknown as HTMLElement

    const {result, rerender, unmount} = renderHook(
      (_props: {tick: number}) =>
        useListVirtualizer({
          enabled: true,
          keys,
          initialNumToRender: 10,
          scrollRootRef: null,
          isActive: true,
        }),
      {initialProps: {tick: 0}},
    )

    expect(() => {
      act(() => {
        result.current.markerRef.current = marker
        result.current.observeRow?.('osc-0', tallRow)
        resizeCallback?.([
          {
            target: tallRow,
            borderBoxSize: [{blockSize: 800, inlineSize: 390}],
          } as unknown as ResizeObserverEntry,
        ])
        rerender({tick: 1})
      })
    }).not.toThrow()

    expect(result.current.end).toBeGreaterThan(result.current.start)
    unmount()
  } finally {
    if (originalWindow)
      Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (originalCSS) Object.defineProperty(globalThis, 'CSS', originalCSS)
    else Reflect.deleteProperty(globalThis, 'CSS')
    if (originalDoc) Object.defineProperty(globalThis, 'document', originalDoc)
    else Reflect.deleteProperty(globalThis, 'document')
    if (originalRO)
      Object.defineProperty(globalThis, 'ResizeObserver', originalRO)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
  }
})

it('anchors to the first fully-in-viewport row and keeps anchoring during long >1.5s touch momentum flings', () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalCSS = Object.getOwnPropertyDescriptor(globalThis, 'CSS')
  const originalRaf = Object.getOwnPropertyDescriptor(
    globalThis,
    'requestAnimationFrame',
  )
  const originalCancelRaf = Object.getOwnPropertyDescriptor(
    globalThis,
    'cancelAnimationFrame',
  )
  const originalDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalRO = Object.getOwnPropertyDescriptor(
    globalThis,
    'ResizeObserver',
  )

  const listeners = new Map<string, Set<EventListener>>()
  const docListeners = new Map<string, Set<EventListener>>()
  let resizeCallback: ((entries: ResizeObserverEntry[]) => void) | undefined
  let scrollY = 1200
  let partialTopRowHeight = 400
  let fullyVisibleRowDocTop = 1350
  let now = 10_000
  const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now)
  const scrollByCalls: Array<{top: number; behavior: string}> = []

  const fakeWindow = {
    innerHeight: 800,
    get scrollY() {
      return scrollY
    },
    set scrollY(value: number) {
      scrollY = value
    },
    scrollBy: jest.fn(({top, behavior}: {top: number; behavior: string}) => {
      scrollByCalls.push({top, behavior})
      scrollY += top
    }),
    addEventListener(type: string, fn: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(fn)
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn)
    },
  }
  const fakeDocument = {
    body: {onbeforematch: null},
    documentElement: {
      scrollHeight: 8000,
      clientHeight: 800,
    },
    addEventListener(type: string, fn: EventListener) {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type)!.add(fn)
    },
    removeEventListener(type: string, fn: EventListener) {
      docListeners.get(type)?.delete(fn)
    },
  }

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: fakeWindow,
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: fakeDocument,
  })
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: {supports: () => false},
  })
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    },
  })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: () => {},
  })
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class {
      constructor(cb: (entries: ResizeObserverEntry[]) => void) {
        resizeCallback = cb
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  })

  try {
    const keys = Array.from({length: 10}, (_, i) => `pan-${i}`)
    const marker = {
      textContent: '',
      offsetHeight: 1,
      offsetWidth: 390,
      getClientRects: () => [{top: 0}],
      getBoundingClientRect: () => ({top: -scrollY, bottom: 1 - scrollY}),
    } as unknown as HTMLElement
    // Partially scrolled off the top edge: top = 950 - 1200 = -250, bottom = 150
    const partialTopRow = {
      textContent: '',
      get offsetHeight() {
        return partialTopRowHeight
      },
      offsetWidth: 390,
      getClientRects: () => [{top: 0}],
      getBoundingClientRect: () => ({
        top: 950 - scrollY,
        bottom: 950 - scrollY + partialTopRowHeight,
      }),
    } as unknown as HTMLElement
    // Starts cleanly inside the viewport: top = 1350 - 1200 = 150
    const fullyVisibleRow = {
      textContent: '',
      offsetHeight: 300,
      offsetWidth: 390,
      getClientRects: () => [{top: 0}],
      getBoundingClientRect: () => ({
        top: fullyVisibleRowDocTop - scrollY,
        bottom: fullyVisibleRowDocTop - scrollY + 300,
      }),
    } as unknown as HTMLElement

    const {result, rerender, unmount} = renderHook(
      (_props: {tick: number}) =>
        useListVirtualizer({
          enabled: true,
          keys,
          initialNumToRender: 10,
          scrollRootRef: null,
          isActive: true,
        }),
      {initialProps: {tick: 0}},
    )

    act(() => {
      result.current.markerRef.current = marker
      result.current.observeRow?.('pan-0', partialTopRow)
      result.current.observeRow?.('pan-1', fullyVisibleRow)
      rerender({tick: 1})
    })

    // The partially-above row expands by +220px (e.g. image loads inside it),
    // pushing fullyVisibleRow down by +220px while partialTopRow.top stays fixed.
    const visibleTopBefore = fullyVisibleRow.getBoundingClientRect().top
    partialTopRowHeight += 220
    fullyVisibleRowDocTop += 220
    act(() => {
      resizeCallback?.([
        {
          target: partialTopRow,
          borderBoxSize: [{blockSize: partialTopRowHeight, inlineSize: 390}],
        } as unknown as ResizeObserverEntry,
      ])
    })

    expect(scrollByCalls).toEqual([{top: 220, behavior: 'instant'}])
    expect(fullyVisibleRow.getBoundingClientRect().top).toBe(visibleTopBefore)

    // Now simulate a >2s upward touch momentum fling (past the old 1.5s cutoff)
    // where userScrollDirectionRef is not 'up' (e.g. slight downward end).
    scrollByCalls.length = 0
    act(() => {
      for (const fn of listeners.get('touchstart') ?? []) {
        fn({touches: [{clientY: 400}]} as unknown as Event)
      }
      for (const fn of listeners.get('touchmove') ?? []) {
        fn({touches: [{clientY: 380}]} as unknown as Event)
      }
      for (const fn of listeners.get('touchend') ?? []) {
        fn({} as Event)
      }
      // Decelerate upward for 2.2 seconds in 200ms steps.
      for (let step = 0; step < 11; step++) {
        now += 200
        scrollY -= 25
        for (const fn of listeners.get('scroll') ?? []) {
          fn({} as Event)
        }
      }
    })
    expect(scrollByCalls).toHaveLength(0)

    // At 2.2s into momentum, a row above expands by +180px; anchoring must still run.
    const topBeforeLongMomentumResize =
      fullyVisibleRow.getBoundingClientRect().top
    partialTopRowHeight += 180
    fullyVisibleRowDocTop += 180
    act(() => {
      resizeCallback?.([
        {
          target: partialTopRow,
          borderBoxSize: [{blockSize: partialTopRowHeight, inlineSize: 390}],
        } as unknown as ResizeObserverEntry,
      ])
    })

    expect(scrollByCalls).toEqual([{top: 180, behavior: 'instant'}])
    expect(fullyVisibleRow.getBoundingClientRect().top).toBe(
      topBeforeLongMomentumResize,
    )

    // Releasing a touch pan while the mounted range still covers the viewport
    // defers recompute until scrollend/idle so momentum is not interrupted.
    const rangeBeforeRelease = {
      start: result.current.start,
      end: result.current.end,
    }
    act(() => {
      for (const fn of listeners.get('touchstart') ?? []) {
        fn({touches: [{clientY: 400}]} as unknown as Event)
      }
      for (const fn of listeners.get('touchmove') ?? []) {
        fn({touches: [{clientY: 380}]} as unknown as Event)
      }
      for (const fn of listeners.get('touchend') ?? []) {
        fn({} as Event)
      }
    })
    expect({
      start: result.current.start,
      end: result.current.end,
    }).toEqual(rangeBeforeRelease)

    // Once touch momentum ends (e.g. via scrollend), a programmatic upward
    // smooth scroll within 1.5s of touchend must NOT be aborted by
    // maintainAnchor() calling window.scrollBy().
    scrollByCalls.length = 0
    act(() => {
      now += 400
      for (const fn of listeners.get('scrollend') ?? []) {
        fn({} as Event)
      }
      // Programmatic upward scroll starts 600ms after touchend.
      now += 200
      scrollY -= 200
      for (const fn of listeners.get('scroll') ?? []) {
        fn({} as Event)
      }
    })
    partialTopRowHeight += 120
    fullyVisibleRowDocTop += 120
    act(() => {
      resizeCallback?.([
        {
          target: partialTopRow,
          borderBoxSize: [{blockSize: partialTopRowHeight, inlineSize: 390}],
        } as unknown as ResizeObserverEntry,
      ])
    })
    expect(scrollByCalls).toHaveLength(0)

    // Even after a 900ms stall (e.g. heavy layout/render frame), programmatic
    // upward smooth scroll must not be aborted by window.scrollBy.
    now += 900
    partialTopRowHeight += 120
    fullyVisibleRowDocTop += 120
    act(() => {
      resizeCallback?.([
        {
          target: partialTopRow,
          borderBoxSize: [{blockSize: partialTopRowHeight, inlineSize: 390}],
        } as unknown as ResizeObserverEntry,
      ])
    })
    expect(scrollByCalls).toHaveLength(0)

    // Downward touch gesture followed immediately by a programmatic upward
    // scroll (e.g. status-bar scroll-to-top before momentum idle expires) must
    // cancel downward touch momentum and suppress window.scrollBy.
    act(() => {
      for (const fn of listeners.get('touchstart') ?? []) {
        fn({touches: [{clientY: 600}]} as unknown as Event)
      }
      for (const fn of listeners.get('touchmove') ?? []) {
        fn({touches: [{clientY: 400}]} as unknown as Event)
      }
      scrollY += 400
      for (const fn of listeners.get('scroll') ?? []) {
        fn({} as Event)
      }
      for (const fn of listeners.get('touchend') ?? []) {
        fn({} as Event)
      }
      now += 100
      scrollY -= 300
      for (const fn of listeners.get('scroll') ?? []) {
        fn({} as Event)
      }
    })
    partialTopRowHeight += 120
    fullyVisibleRowDocTop += 120
    act(() => {
      resizeCallback?.([
        {
          target: partialTopRow,
          borderBoxSize: [{blockSize: partialTopRowHeight, inlineSize: 390}],
        } as unknown as ResizeObserverEntry,
      ])
    })
    expect(scrollByCalls).toHaveLength(0)

    unmount()
  } finally {
    nowSpy.mockRestore()
    if (originalWindow)
      Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (originalCSS) Object.defineProperty(globalThis, 'CSS', originalCSS)
    else Reflect.deleteProperty(globalThis, 'CSS')
    if (originalRaf)
      Object.defineProperty(globalThis, 'requestAnimationFrame', originalRaf)
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
    if (originalCancelRaf)
      Object.defineProperty(
        globalThis,
        'cancelAnimationFrame',
        originalCancelRaf,
      )
    else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame')
    if (originalDoc) Object.defineProperty(globalThis, 'document', originalDoc)
    else Reflect.deleteProperty(globalThis, 'document')
    if (originalRO)
      Object.defineProperty(globalThis, 'ResizeObserver', originalRO)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
  }
})

it('defers window recompute during touch momentum even when native scroll anchoring is supported', () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalCSS = Object.getOwnPropertyDescriptor(globalThis, 'CSS')
  const originalRaf = Object.getOwnPropertyDescriptor(
    globalThis,
    'requestAnimationFrame',
  )
  const originalCancelRaf = Object.getOwnPropertyDescriptor(
    globalThis,
    'cancelAnimationFrame',
  )
  const originalDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalRO = Object.getOwnPropertyDescriptor(
    globalThis,
    'ResizeObserver',
  )

  const listeners = new Map<string, Set<EventListener>>()
  const docListeners = new Map<string, Set<EventListener>>()
  let scrollY = 6000

  const fakeWindow = {
    innerHeight: 800,
    get scrollY() {
      return scrollY
    },
    set scrollY(value: number) {
      scrollY = value
    },
    scrollBy: jest.fn(({top}: {top: number}) => {
      scrollY += top
    }),
    addEventListener(type: string, fn: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(fn)
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn)
    },
  }
  const fakeDocument = {
    body: {onbeforematch: null},
    documentElement: {
      scrollHeight: 40000,
      clientHeight: 800,
    },
    addEventListener(type: string, fn: EventListener) {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type)!.add(fn)
    },
    removeEventListener(type: string, fn: EventListener) {
      docListeners.get(type)?.delete(fn)
    },
  }

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: fakeWindow,
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: fakeDocument,
  })
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: {supports: () => true},
  })
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    },
  })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: () => {},
  })
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  })

  try {
    const keys = Array.from({length: 120}, (_, i) => `native-${i}`)
    const marker = {
      textContent: '',
      offsetHeight: 1,
      offsetWidth: 390,
      getClientRects: () => [{top: 0}],
      getBoundingClientRect: () => ({
        top: -scrollY,
        bottom: -scrollY + 1,
      }),
    } as unknown as HTMLElement

    const {result, rerender, unmount} = renderHook(
      (_props: {tick: number}) =>
        useListVirtualizer({
          enabled: true,
          keys,
          initialNumToRender: 10,
          scrollRootRef: null,
          isActive: true,
        }),
      {initialProps: {tick: 0}},
    )

    act(() => {
      result.current.markerRef.current = marker
      rerender({tick: 1})
    })

    const initialRange = {
      start: result.current.start,
      end: result.current.end,
    }
    expect(initialRange.start).toBeGreaterThan(0)

    // Pan upward far enough to enter MIN_OVERSCAN (which would normally shift
    // start upward) while still covered by the mounted range, then release into
    // momentum scrolling.
    act(() => {
      for (const fn of listeners.get('touchstart') ?? []) {
        fn({touches: [{clientY: 400}]} as unknown as Event)
      }
      scrollY -= 900
      for (const fn of listeners.get('touchmove') ?? []) {
        fn({touches: [{clientY: 600}]} as unknown as Event)
      }
      for (const fn of listeners.get('scroll') ?? []) {
        fn({} as Event)
      }
      for (const fn of listeners.get('touchend') ?? []) {
        fn({} as Event)
      }
      // Continue momentum scrolling within the mounted range (inside MIN_OVERSCAN).
      scrollY -= 500
      for (const fn of listeners.get('scroll') ?? []) {
        fn({} as Event)
      }
    })

    // Range must remain stable mid-momentum instead of mutating rows above.
    expect({
      start: result.current.start,
      end: result.current.end,
    }).toEqual(initialRange)

    // Once scrollend fires, the deferred recompute expands the range upward.
    act(() => {
      for (const fn of docListeners.get('scrollend') ?? []) {
        fn({} as Event)
      }
    })

    expect(result.current.start).toBeLessThan(initialRange.start)
    unmount()
  } finally {
    if (originalWindow)
      Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (originalCSS) Object.defineProperty(globalThis, 'CSS', originalCSS)
    else Reflect.deleteProperty(globalThis, 'CSS')
    if (originalRaf)
      Object.defineProperty(globalThis, 'requestAnimationFrame', originalRaf)
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
    if (originalCancelRaf)
      Object.defineProperty(
        globalThis,
        'cancelAnimationFrame',
        originalCancelRaf,
      )
    else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame')
    if (originalDoc) Object.defineProperty(globalThis, 'document', originalDoc)
    else Reflect.deleteProperty(globalThis, 'document')
    if (originalRO)
      Object.defineProperty(globalThis, 'ResizeObserver', originalRO)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
  }
})

it('keeps anchorKey mounted when posts are inserted below a pinned post after initial render', () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalCSS = Object.getOwnPropertyDescriptor(globalThis, 'CSS')
  const originalRaf = Object.getOwnPropertyDescriptor(
    globalThis,
    'requestAnimationFrame',
  )
  const originalCancelRaf = Object.getOwnPropertyDescriptor(
    globalThis,
    'cancelAnimationFrame',
  )
  const originalDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalRO = Object.getOwnPropertyDescriptor(
    globalThis,
    'ResizeObserver',
  )

  const fakeWindow = {
    innerHeight: 800,
    scrollY: 0,
    scrollBy: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  }

  Object.defineProperty(globalThis, 'window', {
    value: fakeWindow,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, 'CSS', {
    value: {supports: () => false},
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    value: (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    },
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    value: () => {},
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, 'document', {
    value: {
      documentElement: {
        scrollHeight: 40000,
        clientHeight: 800,
      },
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    },
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, 'ResizeObserver', {
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    configurable: true,
    writable: true,
  })

  try {
    const initialKeys = [
      'pinned-0',
      ...Array.from({length: 30}, (_, i) => `old-${i}`),
    ]
    const marker = {
      getBoundingClientRect: () => ({top: 0}),
    } as unknown as HTMLElement

    const {result, rerender, unmount} = renderHook(
      (props: {keys: string[]; anchorKey?: string}) =>
        useListVirtualizer({
          enabled: true,
          keys: props.keys,
          initialNumToRender: 10,
          scrollRootRef: null,
          isActive: true,
          anchorKey: props.anchorKey,
        }),
      {initialProps: {keys: initialKeys, anchorKey: undefined}},
    )

    act(() => {
      result.current.markerRef.current = marker
      rerender({keys: initialKeys, anchorKey: undefined})
    })

    // Initial render is anchored at the top (pinned post at index 0).
    expect(result.current.start).toBe(0)

    // Prepend 30 new posts below the pinned post while preserving old-3.
    const bridgedKeys = [
      'pinned-0',
      ...Array.from({length: 30}, (_, i) => `new-${i}`),
      ...Array.from({length: 30}, (_, i) => `old-${i}`),
    ]
    act(() => {
      rerender({keys: bridgedKeys, anchorKey: 'old-3'})
    })

    const anchorIndex = bridgedKeys.indexOf('old-3')
    expect(anchorIndex).toBe(34)
    expect(result.current.start).toBeLessThanOrEqual(anchorIndex)
    expect(result.current.end).toBeGreaterThan(anchorIndex)

    unmount()
  } finally {
    if (originalWindow)
      Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (originalCSS) Object.defineProperty(globalThis, 'CSS', originalCSS)
    else Reflect.deleteProperty(globalThis, 'CSS')
    if (originalRaf)
      Object.defineProperty(globalThis, 'requestAnimationFrame', originalRaf)
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
    if (originalCancelRaf)
      Object.defineProperty(
        globalThis,
        'cancelAnimationFrame',
        originalCancelRaf,
      )
    else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame')
    if (originalDoc) Object.defineProperty(globalThis, 'document', originalDoc)
    else Reflect.deleteProperty(globalThis, 'document')
    if (originalRO)
      Object.defineProperty(globalThis, 'ResizeObserver', originalRO)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
  }
})
