import assert from 'node:assert/strict'
import fs from 'node:fs'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'

const storageKey = 'bsky.analytics.refParams'
const now = 1795629600000
const ttl = 7 * 24 * 60 * 60 * 1000

function fixture({enabled = false, web = true, search = '', stored} = {}) {
  const accesses = []
  const values = new Map(stored === undefined ? [] : [[storageKey, stored]])
  const exports = {}
  const output = ts.transpileModule(
    fs.readFileSync(
      process.env.SKYANCHOR_REFERRAL_SOURCE ??
        'src/analytics/misc/refParams.ts',
      'utf8',
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText
  runInNewContext(output, {
    exports,
    require(name) {
      assert.equal(name, '#/env')
      return {
        IS_WEB: web,
        METRICS_API_HOST: enabled ? 'https://metrics.example.invalid' : '',
      }
    },
    get window() {
      accesses.push('window')
      return {
        location: {search},
        localStorage: {
          getItem(key) {
            accesses.push('read')
            return values.get(key) ?? null
          },
          setItem(key, value) {
            accesses.push('write')
            values.set(key, value)
          },
          removeItem(key) {
            accesses.push('delete')
            values.delete(key)
          },
        },
      }
    },
    URLSearchParams,
    Date: {now: () => now},
  })
  return {exports, accesses, values}
}

test('disabled referral telemetry does not read URL or stored attribution', () => {
  const stored = JSON.stringify({src: 'old', url: 'private', timestamp: now})
  const result = fixture({search: '?ref_src=embed&ref_url=private', stored})
  assert.deepEqual(result.accesses, [])
  assert.equal(result.exports.src, '')
  assert.equal(result.exports.url, '')
  assert.equal(result.values.get(storageKey), stored)
})

test('enabled referral telemetry keeps seven-day attribution semantics', () => {
  const result = fixture({
    enabled: true,
    search: '?ref_src=embed&ref_url=https%3A%2F%2Fexample.invalid%2Fpost',
  })
  assert.equal(result.exports.src, 'embed')
  assert.equal(result.exports.url, 'https://example.invalid/post')
  assert.deepEqual(JSON.parse(result.values.get(storageKey)), {
    src: 'embed',
    url: 'https://example.invalid/post',
    timestamp: now,
  })
})

test('enabled referral telemetry retains a valid source without renewing its age', () => {
  const stored = JSON.stringify({
    src: 'embed',
    url: 'https://example.invalid/post',
    timestamp: now - ttl + 1,
  })
  const result = fixture({enabled: true, stored})
  assert.equal(result.exports.src, 'embed')
  assert.equal(result.values.get(storageKey), stored)
  assert.equal(result.accesses.includes('write'), false)
})

test('enabled referral telemetry expires attribution at exactly seven days', () => {
  const result = fixture({
    enabled: true,
    stored: JSON.stringify({src: 'embed', url: '', timestamp: now - ttl}),
  })
  assert.equal(result.exports.src, '')
  assert.equal(result.values.has(storageKey), false)
})

test('native referral telemetry does not access a browser even when enabled', () => {
  const result = fixture({enabled: true, web: false})
  assert.deepEqual(result.accesses, [])
  assert.equal(result.exports.src, '')
  assert.equal(result.exports.url, '')
})
