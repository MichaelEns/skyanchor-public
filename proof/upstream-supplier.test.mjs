import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createRequire} from 'node:module'
import {spawn} from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import {Duplex} from 'node:stream'
import {test} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {runInNewContext} from 'node:vm'
import {glob, globStream, globStreamSync, globSync} from 'glob'
import ts from 'typescript'
import {dependencyEvidence} from '../scripts/skyanchor/dependency-evidence.mjs'
import {workerRuntime} from './runtime.mjs'

const require = createRequire(import.meta.url)

test('Every installed semver major parses ranges without the vulnerable comparator regex and retains ordinary range semantics', () => {
  const copies = dependencyEvidence(['semver']).semver.copies.filter(
    copy => copy.name === 'semver',
  )
  assert.ok(copies.length)
  for (const copy of copies) {
    const root = path.resolve(copy.directory)
    const semver = require(root)
    const expressions =
      Number(copy.version.split('.')[0]) >= 7
        ? require(path.join(root, 'internal', 're.js'))
        : semver
    const token = (expressions.t ?? expressions.tokens).COMPARATORTRIM
    const regexes = new Set([expressions.re[token], expressions.safeRe[token]])
    for (const regex of regexes) {
      assert.equal('> 1.2.3'.replace(regex, '$1$2$3'), '>1.2.3')
      regex.exec = () => {
        throw new Error('Vulnerable comparator regex was executed')
      }
    }
    try {
      for (const loose of [false, true]) {
        for (const includePrerelease of [false, true]) {
          const options = {loose, includePrerelease}
          assert.equal(
            new semver.Range('>= 1.2.3 < 2.0.0', options).range,
            '>=1.2.3 <2.0.0',
            copy.directory,
          )
          assert.equal(
            semver.satisfies('1.5.0', '>= 1.2.3 < 2.0.0', options),
            true,
          )
          assert.equal(
            semver.satisfies('2.0.0', '>= 1.2.3 < 2.0.0', options),
            false,
          )
        }
      }
      assert.equal(
        semver.validRange('>= ' + 'v'.repeat(32768) + '1'),
        '>=1.0.0',
      )
      assert.equal(semver.validRange('v'.repeat(32768)), null)
    } finally {
      for (const regex of regexes) delete regex.exec
    }
  }
})

test(
  'Miniflare D1 proxy preserves a request queued across the owned runtime keep-alive deadline',
  {timeout: 60000},
  async t => {
    if (process.platform !== 'win32') return
    const worker = await workerRuntime()
    t.after(() => worker.dispose())
    const script = `
$ErrorActionPreference = 'Stop'
$stage = 'owned-child-lookup'
[Console]::WriteLine($stage)
$children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = ${process.pid} AND Name = 'workerd.exe'")
if ($children.Count -ne 1) { throw 'Exactly one owned workerd child required' }
$target = $children[0]
if ([IO.Path]::GetFileName($target.ExecutablePath) -ne 'workerd.exe') { throw 'Owned workerd path mismatch' }
[Console]::WriteLine('native-helper-compile')
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class SkyAnchorOwnedWorkerd {
  [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr process);
  [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr process);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
}
'@
$handle = [SkyAnchorOwnedWorkerd]::OpenProcess(0x0800, $false, $target.ProcessId)
if ($handle -eq [IntPtr]::Zero) { throw 'Cannot open owned fixture process for suspend/resume' }
try {
  [Console]::WriteLine('READY')
  [Console]::Out.Flush()
  while ($null -ne ($line = [Console]::ReadLine())) {
    if ($line -notin @('2000', '6500')) { throw 'Unexpected owned fixture stall' }
    $suspended = $false
    try {
      if ([SkyAnchorOwnedWorkerd]::NtSuspendProcess($handle) -ne 0) { throw 'Owned fixture suspension failed' }
      $suspended = $true
      [Console]::WriteLine('SUSPENDED:' + $line)
      [Console]::Out.Flush()
      Start-Sleep -Milliseconds ([int]$line)
    } finally {
      if ($suspended -and [SkyAnchorOwnedWorkerd]::NtResumeProcess($handle) -ne 0) { throw 'Owned fixture resume failed' }
    }
    [Console]::WriteLine('RESUMED:' + $line)
    [Console]::Out.Flush()
  }
} finally {
  [void][SkyAnchorOwnedWorkerd]::CloseHandle($handle)
}
`
    const helper = spawn(
      'pwsh.exe',
      ['-NoProfile', '-NoLogo', '-NonInteractive', '-Command', script],
      {stdio: ['pipe', 'pipe', 'pipe']},
    )
    let stderr = ''
    const milestones = []
    const waiting = new Map()
    helper.stderr.on('data', data => {
      stderr += data
    })
    const lines = readline.createInterface({input: helper.stdout})
    lines.on('line', line => {
      milestones.push(line)
      waiting.get(line)?.()
    })
    const done = new Promise((resolve, reject) => {
      helper.on('error', reject)
      helper.on('exit', code =>
        code === 0 ? resolve() : reject(new Error(stderr)),
      )
    })
    const waitFor = milestone =>
      new Promise((resolve, reject) => {
        if (milestones.includes(milestone)) return resolve()
        const timer = setTimeout(
          () =>
            reject(
              new Error(
                `Owned fixture did not reach ${milestone}: ${JSON.stringify(milestones)}`,
              ),
            ),
          15000,
        )
        waiting.set(milestone, () => {
          clearTimeout(timer)
          waiting.delete(milestone)
          resolve()
        })
        void done.catch(error => {
          clearTimeout(timer)
          waiting.delete(milestone)
          reject(error)
        })
      })
    try {
      await waitFor('READY')
      for (const milliseconds of [2000, 6500]) {
        assert.deepEqual(await worker.db.prepare('SELECT 1 AS x').first(), {
          x: 1,
        })
        const suspended = waitFor(`SUSPENDED:${milliseconds}`)
        helper.stdin.write(String(milliseconds) + '\n')
        await suspended
        const started = Date.now()
        assert.deepEqual(await worker.db.prepare('SELECT 2 AS x').first(), {
          x: 2,
        })
        assert.ok(
          Date.now() - started >= milliseconds - 250,
          'D1 request must actually wait across the owned runtime stall',
        )
        await waitFor(`RESUMED:${milliseconds}`)
      }
    } finally {
      helper.stdin.end()
      await done
      lines.close()
    }
  },
)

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

test('Windows batch detection handles quoted commands and child PATHEXT without executing appended program tokens', t => {
  if (process.platform !== 'win32') return
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skyanchor-command-'))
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
  const values = ['" & echo SKYANCHOR_UNEXPECTED & "', '%SKYANCHOR_SYNTHETIC%']
  const env = {...process.env}
  const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH')
  env[pathKey] = root + path.delimiter + env[pathKey]
  for (const key of Object.keys(env))
    if (key.toUpperCase() === 'PATHEXT') delete env[key]
  env.PATHEXT = '.COM;.EXE;.CMD'
  env.SKYANCHOR_SYNTHETIC = 'must-not-expand'
  for (const command of [
    `"${batch}"`,
    `${root}${path.sep}lit"er"al.cmd`,
    'literal',
  ]) {
    const result = spawn.sync(command, values, {
      cwd: root,
      encoding: 'utf8',
      timeout: 5000,
      env,
    })
    assert.ifError(result.error)
    assert.equal(
      result.status,
      0,
      JSON.stringify({command, stderr: result.stderr, stdout: result.stdout}),
    )
    assert.deepEqual(JSON.parse(result.stdout), values)
  }
  const refused = spawn.sync(batch + ' appended', ['synthetic'], {
    encoding: 'utf8',
    timeout: 5000,
  })
  assert.notEqual(
    refused.status,
    0,
    'A command is one program, not program plus arguments',
  )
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

test('Shell quoting recognizes updated control tokens without promoting literal arguments', () => {
  const {parse, quote} = require('shell-quote')
  for (const op of [';;&', ';&', '>(', '<<-', '<<', '>|', '&>>', '&>', '<>']) {
    assert.deepEqual(parse(`left ${op} right`), ['left', {op}, 'right'])
    assert.deepEqual(parse(quote(['left', {op}, 'right'])), [
      'left',
      op,
      'right',
    ])
  }
  const values = ['', '&>>', '$HOME', 'a;b', 'two words', "single'quote"]
  assert.deepEqual(parse(quote(values), {HOME: 'must-not-expand'}), values)
  assert.throws(() => quote([{comment: 'comment'}, 'line\nbreak']), TypeError)
})

test('Media output retains exact valid bytes without optional ArrayBuffer transfer', async t => {
  const {
    ALL_FORMATS,
    AudioSample,
    AudioSampleSource,
    BlobSource,
    BufferTarget,
    Input,
    Output,
    WavOutputFormat,
  } = await import('mediabunny')
  const descriptor = Object.getOwnPropertyDescriptor(
    ArrayBuffer.prototype,
    'transferToFixedLength',
  )
  const outputs = []
  for (const withoutTransfer of [false, true]) {
    try {
      if (withoutTransfer) {
        assert.equal(
          Reflect.deleteProperty(
            ArrayBuffer.prototype,
            'transferToFixedLength',
          ),
          true,
        )
      }
      const target = new BufferTarget()
      const output = new Output({format: new WavOutputFormat(), target})
      const source = new AudioSampleSource({codec: 'pcm-s16'})
      output.addAudioTrack(source)
      await output.start()
      const sample = new AudioSample({
        format: 'f32',
        data: new Float32Array([0, 0.25, -0.25, 0.5, -0.5, 0]),
        numberOfChannels: 1,
        sampleRate: 8000,
        timestamp: 0,
      })
      try {
        await source.add(sample)
        source.close()
        await output.finalize()
      } finally {
        sample.close()
      }
      const bytes = Buffer.from(target.buffer)
      assert.equal(bytes.subarray(0, 4).toString(), 'RIFF')
      assert.equal(bytes.subarray(8, 12).toString(), 'WAVE')
      assert.equal(bytes.readUInt32LE(4) + 8, bytes.length)
      const data = bytes.indexOf(Buffer.from('data'))
      assert.ok(data >= 12)
      assert.equal(bytes.readUInt32LE(data + 4), 12)
      outputs.push(bytes)
    } finally {
      if (descriptor) {
        Object.defineProperty(
          ArrayBuffer.prototype,
          'transferToFixedLength',
          descriptor,
        )
      } else {
        Reflect.deleteProperty(ArrayBuffer.prototype, 'transferToFixedLength')
      }
    }
  }
  assert.deepEqual(outputs[1], outputs[0])

  const fetch = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('Local media probing must not make network requests')
  })
  const input = new Input({
    source: new BlobSource(new Blob([outputs[1]], {type: 'audio/wav'})),
    formats: ALL_FORMATS,
  })
  try {
    assert.equal(await input.getPrimaryVideoTrack(), null)
    const audio = await input.getPrimaryAudioTrack()
    assert.ok(audio)
    assert.equal(await audio.getCodec(), 'pcm-s16')
    assert.equal(await audio.getSampleRate(), 8000)
    assert.equal(await audio.getNumberOfChannels(), 1)
    assert.equal(await input.computeDuration(), 6 / 8000)
  } finally {
    input.dispose()
  }

  const playlist = new Input({
    source: new BlobSource(
      new Blob([
        '#EXTM3U\n#EXTINF:1,\nhttps://example.invalid/segment.ts\n#EXT-X-ENDLIST\n',
      ]),
    ),
    formats: ALL_FORMATS,
  })
  try {
    await assert.rejects(playlist.getPrimaryVideoTrack(), /PathedSource/)
  } finally {
    playlist.dispose()
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('the actual app video subset rejects a local HLS playlist without fetching its remote segments', async t => {
  const mediabunny = await import('mediabunny')
  const app = loadSupplier(
    [],
    {mediabunny},
    {},
    path.resolve('src', 'lib', 'media', 'video', 'mediabunnySubset.ts'),
  )
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('Local app probing must not fetch remote media')
  })
  const input = new app.Input({
    source: new app.BlobSource(
      new Blob([
        '#EXTM3U\n#EXTINF:1,\nhttps://example.invalid/segment.ts\n#EXT-X-ENDLIST\n',
      ]),
    ),
    formats: app.INPUT_FORMATS,
  })
  try {
    await assert.rejects(
      input.getPrimaryVideoTrack(),
      /unsupported|unrecognizable|input format/i,
    )
  } finally {
    input.dispose()
  }
  assert.equal(fetch.mock.callCount(), 0)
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

function loadSupplier(file, dependencies, globals = {}, sourceOverride) {
  const exports = {}
  const source = fs.readFileSync(
    sourceOverride ?? path.join('node_modules', ...file),
    'utf8',
  )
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

function siftKeyboardFixture() {
  const effects = []
  const listeners = new Map()
  const calls = []
  let active = true
  const supplier = loadSupplier(
    ['@bsky.app', 'sift', 'build', 'useKeyboardHandling.web.js'],
    {
      react: {
        useRef: current => ({current}),
        useEffect: callback => effects.push(callback),
      },
    },
    {},
    process.env.SKYANCHOR_SIFT_SOURCE,
  )
  supplier.useKeyboardHandling({
    sift: {
      elements: {
        input: {
          addEventListener: (name, callback) => listeners.set(name, callback),
          removeEventListener: name => listeners.delete(name),
        },
      },
      isActive: () => active,
    },
    onArrowDown: () => calls.push('down'),
    onArrowUp: () => calls.push('up'),
    onHome: () => calls.push('first'),
    onEnd: () => calls.push('last'),
    onSelect: () => calls.push('select'),
    onDismiss: () => calls.push('dismiss'),
  })
  const cleanup = effects[0]()
  function key(key, overrides = {}) {
    let prevented = false
    let stopped = false
    listeners.get('keydown')({
      key,
      isComposing: false,
      keyCode: 0,
      preventDefault: () => (prevented = true),
      stopPropagation: () => (stopped = true),
      ...overrides,
    })
    return {prevented, stopped}
  }
  return {
    calls,
    key,
    listeners,
    cleanup,
    deactivate: () => (active = false),
  }
}

test('Sift leaves Home and End with modifiers to native cursor movement and selection', () => {
  const fixture = siftKeyboardFixture()
  try {
    for (const key of ['Home', 'End']) {
      for (const modifiers of [
        {},
        {shiftKey: true},
        {ctrlKey: true},
        {metaKey: true, shiftKey: true},
      ]) {
        assert.deepEqual(fixture.key(key, modifiers), {
          prevented: false,
          stopped: false,
        })
      }
    }
    assert.deepEqual(fixture.calls, [])
  } finally {
    fixture.cleanup()
  }
  assert.equal(fixture.listeners.size, 0)
})

test('Sift retains autocomplete controls without stealing inactive or IME-confirming keys', () => {
  const fixture = siftKeyboardFixture()
  try {
    for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape']) {
      assert.deepEqual(fixture.key(key), {prevented: true, stopped: true})
    }
    assert.deepEqual(fixture.calls, [
      'down',
      'up',
      'select',
      'select',
      'dismiss',
    ])
    fixture.calls.length = 0
    assert.deepEqual(fixture.key('Enter', {isComposing: true}), {
      prevented: false,
      stopped: false,
    })
    assert.deepEqual(fixture.key('Enter', {keyCode: 229}), {
      prevented: false,
      stopped: false,
    })
    fixture.deactivate()
    assert.deepEqual(fixture.key('ArrowDown'), {
      prevented: false,
      stopped: false,
    })
    assert.deepEqual(fixture.calls, [])
  } finally {
    fixture.cleanup()
  }
})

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
