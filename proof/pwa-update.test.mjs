import assert from 'node:assert/strict'
import fs from 'node:fs'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'

test('First worker activation cannot offer itself as an upgrade, while a later worker in the same session is offered', async () => {
  const states = []
  const effects = []
  const registrationListeners = new Map()
  const worker = () => ({
    state: 'installed',
    listeners: new Map(),
    addEventListener(name, callback) {
      this.listeners.set(name, callback)
    },
  })
  const first = worker()
  const registration = {
    active: undefined,
    waiting: undefined,
    installing: first,
    addEventListener: (name, callback) =>
      registrationListeners.set(name, callback),
  }
  const serviceWorker = {
    controller: undefined,
    register: () => Promise.resolve(registration),
  }
  const exports = {}
  runInNewContext(
    ts.transpileModule(
      fs.readFileSync('src/features/skyanchor/PwaUpdates.web.tsx', 'utf8'),
      {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          jsx: ts.JsxEmit.ReactJSX,
        },
      },
    ).outputText,
    {
      exports,
      navigator: {serviceWorker},
      require(name) {
        if (name === 'react')
          return {
            useState(initial) {
              const index = states.length
              states.push(initial)
              return [
                initial,
                value => {
                  states[index] = value
                },
              ]
            },
            useRef: current => ({current}),
            useEffect: effect => effects.push(effect),
          }
        if (name === '@lingui/react/macro')
          return {useLingui: () => ({t: strings => strings[0]})}
        return {}
      },
    },
  )
  exports.PwaUpdates()
  effects[0]()
  await Promise.resolve()
  registrationListeners.get('updatefound')()
  registration.active = first
  registration.waiting = first
  serviceWorker.controller = first
  first.listeners.get('statechange')()
  assert.equal(
    states[0],
    undefined,
    'A delayed installed event must not offer the now-active first worker',
  )

  const next = worker()
  registration.installing = next
  registration.waiting = next
  registrationListeners.get('updatefound')()
  next.listeners.get('statechange')()
  assert.equal(
    states[0],
    next,
    'A different waiting worker must be offered without remounting the app',
  )
})

test('Foreground visibility, pageshow, and online events trigger throttled service worker update checks and clean up on unmount', async () => {
  const effects = []
  const docListeners = new Map()
  const winListeners = new Map()
  let now = 100_000
  let updates = 0
  const registration = {
    active: {state: 'activated'},
    waiting: undefined,
    installing: undefined,
    addEventListener() {},
    update() {
      updates++
      return Promise.resolve()
    },
  }
  const document = {
    visibilityState: 'visible',
    addEventListener: (name, cb) => docListeners.set(name, cb),
    removeEventListener: (name, cb) => {
      if (docListeners.get(name) === cb) docListeners.delete(name)
    },
  }
  const window = {
    addEventListener: (name, cb) => winListeners.set(name, cb),
    removeEventListener: (name, cb) => {
      if (winListeners.get(name) === cb) winListeners.delete(name)
    },
  }
  const exports = {}
  runInNewContext(
    ts.transpileModule(
      fs.readFileSync('src/features/skyanchor/PwaUpdates.web.tsx', 'utf8'),
      {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          jsx: ts.JsxEmit.ReactJSX,
        },
      },
    ).outputText,
    {
      exports,
      Date: {now: () => now},
      document,
      window,
      navigator: {
        serviceWorker: {
          controller: registration.active,
          register: () => Promise.resolve(registration),
        },
      },
      require(name) {
        if (name === 'react')
          return {
            useState: initial => [initial, () => {}],
            useRef: current => ({current}),
            useEffect: effect => effects.push(effect),
          }
        if (name === '@lingui/react/macro')
          return {useLingui: () => ({t: strings => strings[0]})}
        return {}
      },
    },
  )
  exports.PwaUpdates()
  const cleanup = effects[0]()
  await Promise.resolve()

  // Within the 15s throttle right after initial registration, no duplicate update runs.
  docListeners.get('visibilitychange')()
  assert.equal(updates, 0)

  // After throttle window, returning to foreground checks for updates.
  now += 20_000
  docListeners.get('visibilitychange')()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(updates, 1)

  // Simultaneous pageshow/online within the same burst are throttled.
  winListeners.get('pageshow')()
  winListeners.get('online')()
  assert.equal(updates, 1)

  // Hidden visibility does not trigger update even after throttle.
  now += 20_000
  document.visibilityState = 'hidden'
  docListeners.get('visibilitychange')()
  assert.equal(updates, 1)

  // Online while visible after throttle triggers update.
  document.visibilityState = 'visible'
  winListeners.get('online')()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(updates, 2)

  // Unmount removes all listeners.
  cleanup()
  assert.equal(docListeners.size, 0)
  assert.equal(winListeners.size, 0)
})
