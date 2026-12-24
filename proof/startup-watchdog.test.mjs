import assert from 'node:assert/strict'
import fs from 'node:fs'
import {runInNewContext} from 'node:vm'
import {test} from 'node:test'

function fixture({bundleStarted = false, previousReload = 0} = {}) {
  const html = fs.readFileSync('public/index.html', 'utf8')
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
  const source = scripts
    .map(match => match[1])
    .find(script => script.includes('recoverStaleScript'))
  assert.ok(source)
  let now = 100_000
  let nextTimer = 0
  let reloads = 0
  const timers = new Map()
  const listeners = new Map()
  const values = new Map(
    previousReload ? [['skyanchor:stale-reload', String(previousReload)]] : [],
  )
  const fallback = {
    hidden: true,
    removed: false,
    addEventListener() {},
    remove() {
      this.removed = true
    },
  }
  const window = {
    ...(bundleStarted ? {__BUNDLE_START_TIME__: 0} : {}),
    location: {reload: () => reloads++},
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: name => listeners.delete(name),
  }
  runInNewContext(source, {
    window,
    document: {
      getElementById: () => fallback,
      addEventListener: (name, callback) => listeners.set(name, callback),
      removeEventListener: name => listeners.delete(name),
    },
    sessionStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    },
    Date: {now: () => now},
    setTimeout(callback, delay) {
      const id = ++nextTimer
      timers.set(id, {at: now + delay, callback})
      return id
    },
    clearTimeout: id => timers.delete(id),
  })
  return {
    fallback,
    values,
    get reloads() {
      return reloads
    },
    domReady: () => listeners.get('DOMContentLoaded')?.(),
    phase: value => listeners.get('skyanchor-startup')?.({detail: value}),
    advance(milliseconds) {
      const end = now + milliseconds
      for (;;) {
        const next = [...timers]
          .filter(([, timer]) => timer.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        timers.delete(next[0])
        now = next[1].at
        next[1].callback()
      }
      now = end
    },
  }
}

test('A genuinely executing bundle cannot be reloaded merely because React startup is still pending', () => {
  const value = fixture({bundleStarted: true})
  value.domReady()
  value.advance(1500)
  assert.equal(value.reloads, 0)
  assert.equal(value.values.size, 0)
  assert.equal(value.fallback.hidden, true)
  value.advance(13_500)
  assert.equal(value.reloads, 0)
  assert.equal(
    value.fallback.hidden,
    false,
    'The original 15s honest recovery deadline remains',
  )
})

test('A script that never begins retains one bounded reload, and ready/blocked apps never reload', () => {
  const stale = fixture()
  stale.domReady()
  stale.advance(1500)
  assert.equal(stale.reloads, 1)
  assert.equal(stale.values.get('skyanchor:stale-reload'), '101500')
  const repeated = fixture({previousReload: 100_000})
  repeated.domReady()
  repeated.advance(1500)
  assert.equal(repeated.reloads, 0)
  assert.equal(repeated.fallback.hidden, false)
  for (const phase of ['ready', 'blocked']) {
    const active = fixture()
    active.phase(phase)
    active.domReady()
    active.advance(30_000)
    assert.equal(active.reloads, 0)
    assert.equal(active.fallback.hidden, true)
    assert.equal(active.fallback.removed, phase === 'ready')
  }
})
