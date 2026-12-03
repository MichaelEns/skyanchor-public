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
