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
