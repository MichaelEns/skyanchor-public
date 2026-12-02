import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createRequire} from 'node:module'
import os from 'node:os'
import path from 'node:path'
import {Duplex} from 'node:stream'
import {test} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {runInNewContext} from 'node:vm'
import {glob, globStream, globStreamSync, globSync} from 'glob'
import ts from 'typescript'

const require = createRequire(import.meta.url)

test('Windows batch spawning rejects unrepresentable newlines and preserves literal forwarded arguments', t => {
  if (process.platform !== 'win32') return
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skyanchor-spawn-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const batch = path.join(root, 'literal.cmd')
  const reader = path.join(root, 'reader.cjs')
  fs.writeFileSync(
    reader,
    'process.stdout.write(JSON.stringify(process.argv.slice(2)))',
  )
  fs.writeFileSync(
    batch,
    `@echo off\r\n"${process.execPath}" "${reader}" %*\r\n`,
  )
  const spawn = require('cross-spawn')
  assert.throws(() => spawn._parse(batch, ['line\nbreak']), TypeError)
  const values = [
    '" & echo SKYANCHOR_LITERAL_ONLY & "',
    '%SKYANCHOR_SYNTHETIC%',
    '!SKYANCHOR_SYNTHETIC!',
  ]
  const result = spawn.sync(batch, values, {
    encoding: 'utf8',
    timeout: 5000,
    env: {...process.env, SKYANCHOR_SYNTHETIC: 'must-not-expand'},
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0)
  assert.deepEqual(JSON.parse(result.stdout), values)
})

for (const [name, load] of [
  ['ws8', require],
  ['ws7', createRequire(path.resolve('node_modules', 'metro', 'package.json'))],
]) {
  test(`${name} closes a peer at the pending automatic-pong bound`, t => {
    const WebSocket = load('ws')
    const socket = new Duplex({read() {}, write() {}})
    socket.setTimeout = () => socket
    socket.setNoDelay = () => socket
    const peer = new WebSocket(null, undefined, {
      autoPong: true,
      maxPendingAutoPongs: 2,
    })
    peer.on('error', error => assert.fail(error.message))
    t.after(() => socket.destroy())
    peer.setSocket(socket, Buffer.alloc(0), {maxPayload: 1024})
    for (let i = 0; i < 3; i++)
      peer._receiver.emit('ping', Buffer.from('synthetic'))
    assert.notEqual(peer.readyState, WebSocket.OPEN)
  })
}

test('Forge rejects unsupported private-key versions while retaining two-prime signing', () => {
  const forge = require('node-forge')
  const pair = forge.pki.rsa.generateKeyPair({bits: 512, workers: 0})
  const valid = forge.pki.privateKeyToAsn1(pair.privateKey)
  const parsed = forge.pki.privateKeyFromAsn1(valid)
  const message = forge.md.sha256.create()
  message.update('synthetic supplier compatibility fixture')
  const signature = parsed.sign(message)
  assert.equal(pair.publicKey.verify(message.digest().bytes(), signature), true)
  const invalid = forge.pki.privateKeyToAsn1(pair.privateKey)
  invalid.value[0].value = '\x01'
  assert.throws(() => forge.pki.privateKeyFromAsn1(invalid), /two-prime/)
})

function globTree(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skyanchor-glob-abort-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  function populate(directory, depth) {
    fs.writeFileSync(path.join(directory, 'fixture.txt'), 'synthetic')
    if (!depth) return
    for (const name of ['left', 'right']) {
      const child = path.join(directory, name)
      fs.mkdirSync(child)
      populate(child, depth - 1)
    }
  }
  populate(root, 4)
  return root
}

function abortingFilesystem(controller, reason) {
  let reads = 0
  const beforeRead = () => {
    if (++reads === 1) controller.abort(reason)
  }
  return {
    reads: () => reads,
    fs: {
      ...fs,
      readdir(...args) {
        beforeRead()
        return fs.readdir(...args)
      },
      readdirSync(...args) {
        beforeRead()
        return fs.readdirSync(...args)
      },
    },
  }
}

test('Glob async traversal performs no filesystem reads after abort rejection', async t => {
  const root = globTree(t)
  const controller = new AbortController()
  const reason = new Error('synthetic traversal cancellation')
  const fixture = abortingFilesystem(controller, reason)
  await assert.rejects(
    glob('**', {cwd: root, signal: controller.signal, fs: fixture.fs}),
    error => error === reason,
  )
  const atRejection = fixture.reads()
  await delay(100)
  assert.equal(atRejection, 1)
  assert.equal(fixture.reads(), atRejection)
})

test('Glob synchronous stream stops at the first aborted filesystem read', async t => {
  const root = globTree(t)
  const controller = new AbortController()
  const reason = new Error('synthetic synchronous traversal cancellation')
  const fixture = abortingFilesystem(controller, reason)
  const stream = globStreamSync('**', {
    cwd: root,
    signal: controller.signal,
    fs: fixture.fs,
  })
  const error = await new Promise((resolve, reject) => {
    stream.once('error', resolve)
    stream.once('end', () => reject(new Error('Aborted stream must reject')))
    stream.resume()
  })
  assert.equal(error, reason)
  assert.equal(fixture.reads(), 1)
})

test('Glob paused asynchronous stream retains every normal traversal result', async t => {
  const root = globTree(t)
  const expected = new Set(globSync('**', {cwd: root}))
  const stream = globStream('**', {cwd: root})
  await delay(50)
  const found = []
  for await (const entry of stream) found.push(entry)
  assert.deepEqual(new Set(found), expected)
  assert.equal(found.length, expected.size)
})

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
