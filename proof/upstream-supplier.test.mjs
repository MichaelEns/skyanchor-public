import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'

function loadSupplier(file, dependencies, globals = {}) {
  const exports = {}
  const source = fs.readFileSync(path.join('node_modules', ...file), 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  runInNewContext(output, {
    exports,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), name)
      return dependencies[name]
    },
    ...globals,
  })
  return exports
}

function nativeFetchFixture() {
  const calls = []
  const globals = {
    Blob,
    FormData,
    Headers,
    Request,
    URLSearchParams,
    ReadableStream,
    TextEncoder,
    ArrayBuffer,
    Uint8Array,
  }
  const utils = loadSupplier(
    ['expo', 'build', 'winter', 'fetch', 'RequestUtils.js'],
    {
      '../../utils/blobUtils': {
        blobToArrayBufferAsync: body => body.arrayBuffer(),
      },
      './convertFormData': {
        convertFormDataAsync: async () => ({
          body: new Uint8Array([1]),
          boundary: 'synthetic-generated-boundary',
        }),
      },
    },
    globals,
  )
  const fetch = loadSupplier(
    ['expo', 'build', 'winter', 'fetch', 'fetch.js'],
    {
      './RequestUtils': utils,
      './ExpoFetchModule': {
        ExpoFetchModule: {
          NativeRequest: class {
            async start(url, init, body) {
              calls.push({url, init, body})
            }
            cancel() {}
          },
        },
      },
      './FetchErrors': {FetchError: Error},
      './FetchResponse': {FetchResponse: class {}},
    },
    globals,
  ).fetch
  return {fetch, calls}
}

test('upgraded native Expo fetch preserves explicit upload MIME over Blob defaults', async () => {
  for (const blobType of ['', 'application/octet-stream']) {
    const fixture = nativeFetchFixture()
    await fixture.fetch('https://upload.example.invalid/blob', {
      method: 'POST',
      headers: {'cOnTeNt-TyPe': 'image/jpeg'},
      body: new Blob(['synthetic photo'], {type: blobType}),
    })
    assert.equal(fixture.calls.length, 1)
    assert.equal(
      new Headers(fixture.calls[0].init.headers).get('content-type'),
      'image/jpeg',
    )
    assert.deepEqual(
      Array.from(fixture.calls[0].body),
      Array.from(new TextEncoder().encode('synthetic photo')),
    )
  }
})

test('upgraded native Expo fetch supplies Blob MIME only when the caller omitted it', async () => {
  const fixture = nativeFetchFixture()
  await fixture.fetch('https://upload.example.invalid/blob', {
    method: 'POST',
    body: new Blob(['synthetic photo'], {type: 'image/png'}),
  })
  assert.equal(
    new Headers(fixture.calls[0].init.headers).get('content-type'),
    'image/png',
  )
})

test('upgraded native Expo fetch retains generated multipart boundary precedence', async () => {
  const fixture = nativeFetchFixture()
  await fixture.fetch('https://upload.example.invalid/form', {
    method: 'POST',
    headers: {'content-type': 'multipart/form-data; boundary=incorrect'},
    body: new FormData(),
  })
  assert.equal(
    new Headers(fixture.calls[0].init.headers).get('content-type'),
    'multipart/form-data; boundary=synthetic-generated-boundary',
  )
})

test('upgraded web safe-area provider retains overscroll clamping without the old patch', () => {
  const rect = {
    top: -500,
    bottom: 1400,
    left: -20,
    right: 410,
    width: 430,
    height: 1900,
  }
  const changes = []
  const effects = []
  const listeners = new Map()
  const body = new Set()
  let observerDisconnected = false
  const element = () => ({
    style: {Transition: ''},
    addEventListener() {},
    removeEventListener() {},
    remove() {
      body.delete(this)
    },
  })
  const supplier = loadSupplier(
    [
      'react-native-safe-area-context',
      'lib',
      'module',
      'NativeSafeAreaProvider.web.js',
    ],
    {
      react: {
        useRef: () => ({current: {getBoundingClientRect: () => rect}}),
        useCallback: callback => callback,
        useEffect: callback => effects.push(callback),
        createElement: () => null,
      },
      'react-native': {View: 'View'},
    },
    {
      document: {
        createElement: element,
        documentElement: {offsetWidth: 390, offsetHeight: 844},
        body: {appendChild: node => body.add(node)},
      },
      window: {
        innerWidth: 390,
        innerHeight: 844,
        getComputedStyle: () => ({
          paddingTop: '44px',
          paddingBottom: '34px',
          paddingLeft: '0px',
          paddingRight: '0px',
        }),
        addEventListener: (name, callback) => listeners.set(name, callback),
        removeEventListener: name => listeners.delete(name),
      },
      ResizeObserver: class {
        observe() {}
        disconnect() {
          observerDisconnected = true
        }
      },
    },
  )
  supplier.NativeSafeAreaProvider({
    onInsetsChange: event => changes.push(event.nativeEvent),
  })
  assert.equal(effects.length, 1)
  const cleanup = effects[0]()
  assert.deepEqual(JSON.parse(JSON.stringify(changes[0].insets)), {
    top: 44,
    bottom: 34,
    left: 0,
    right: 0,
  })
  rect.top = 30
  rect.bottom = 820
  rect.left = 0
  rect.right = 390
  listeners.get('resize')()
  assert.deepEqual(JSON.parse(JSON.stringify(changes[1].insets)), {
    top: 14,
    bottom: 10,
    left: 0,
    right: 0,
  })
  cleanup()
  assert.equal(listeners.size, 0)
  assert.equal(body.size, 0)
  assert.equal(observerDisconnected, true)
})
