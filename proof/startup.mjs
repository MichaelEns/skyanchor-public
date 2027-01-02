import assert from 'node:assert/strict'
import {expect, devices} from '@playwright/test'
import {installViewportFixture} from './viewport.mjs'

export async function scrollPostIntoView(
  page,
  text,
  selector = '[data-skyanchor-key]',
) {
  const target = page.locator(selector).filter({hasText: text}).first()
  if ((await target.count()) > 0) {
    await target.scrollIntoViewIfNeeded()
    return target
  }
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(120)
  for (let step = 0; step < 30; step++) {
    if ((await target.count()) > 0) {
      await target.scrollIntoViewIfNeeded()
      return target
    }
    const atBottom = await page.evaluate(() => {
      const before = window.scrollY
      window.scrollBy(0, Math.max(300, Math.floor(window.innerHeight * 0.75)))
      return window.scrollY === before
    })
    await page.waitForTimeout(120)
    if (atBottom) break
  }
  await target.scrollIntoViewIfNeeded()
  return target
}

export async function verifyStartup({
  browser,
  phone,
  seedPage,
  origin,
  mockUpstream,
  did,
  report,
  worker,
}) {
  await scrollPostIntoView(seedPage, 'Fixture post 20.')
  await seedPage.evaluate(() => window.scrollBy(0, 80))
  await seedPage.waitForTimeout(500)
  const seed = await seedPage.context().storageState()
  const readingKey = 'skyanchor:following:v1:' + did
  const saved = seed.origins
    .find(entry => entry.origin === origin)
    .localStorage.find(entry => entry.name === readingKey).value
  const anchor = JSON.parse(saved).place.anchor
  const before = await seedPage.evaluate(
    key =>
      [...document.querySelectorAll('[data-skyanchor-key]')]
        .find(node => node.dataset.skyanchorKey === key)
        .getBoundingClientRect().top,
    anchor,
  )

  const scenarios = [
    'geo',
    'geo-cached-adult',
    'refresh',
    'foreground',
    'invalid-refresh',
    'expired-refresh',
    'unavailable-refresh',
    'aborted-refresh',
    'age',
    'chunk',
    'locale',
    'fade-cancel',
    'fade-pause',
    'cached-geo',
    'boot-signal-delay',
  ]
  const attribution = process.argv.includes('--startup-attribution-only')
  const selected = attribution
    ? scenarios.filter(scenario =>
        ['foreground', 'aborted-refresh', 'fade-pause'].includes(scenario),
      )
    : scenarios
  const queue = Array.from({length: attribution ? 8 : 1}, () => selected)
    .flat()
    .filter(scenario => {
      if (
        process.argv.includes('--startup-watchdog-only') &&
        scenario !== 'boot-signal-delay'
      )
        return false
      if (
        process.argv.includes('--startup-foreground-only') &&
        scenario !== 'foreground'
      )
        return false
      if (
        process.argv.includes('--startup-cached-adult-only') &&
        scenario !== 'geo-cached-adult'
      )
        return false
      if (
        process.argv.includes('--startup-cached-geo-only') &&
        scenario !== 'cached-geo'
      )
        return false
      return true
    })
  const seedWithIndexedDB = queue.includes('geo-cached-adult')
    ? await seedPage.context().storageState({indexedDB: true})
    : null
  const runScenario = async scenario => {
    console.log(
      `Startup fixture: ${phone ? 'WebKit phone' : 'Chromium'} ${scenario}`,
    )
    const storageState = structuredClone(
      scenario === 'geo-cached-adult' ? seedWithIndexedDB : seed,
    )
    const entries = storageState.origins.find(
      entry => entry.origin === origin,
    ).localStorage
    if (scenario === 'geo' || scenario === 'geo-cached-adult') {
      for (let index = entries.length - 1; index >= 0; index--) {
        if (
          /bsky_device\\(?:geolocationServiceResponse|mergedGeolocation)$/.test(
            entries[index].name,
          )
        )
          entries.splice(index, 1)
      }
    }
    if (scenario === 'geo-cached-adult') {
      const database = storageState.origins
        .find(entry => entry.origin === origin)
        .indexedDB.find(
          entry => entry.name === 'react-query-cache-age-assurance',
        )
      assert.ok(database, 'The fixture reuses the actual persisted AA database')
      const record = database.stores
        .find(entry => entry.name === database.name)
        .records.find(entry => entry.key === 'age-assurance-query-client')
      const cache = JSON.parse(record.value)
      const config = cache.clientState.queries.find(
        query => JSON.stringify(query.queryKey) === '["config"]',
      )
      const account = cache.clientState.queries.find(
        query =>
          JSON.stringify(query.queryKey) ===
          JSON.stringify(['otherRequiredData', did]),
      )
      assert.ok(
        config && account,
        'Real config and adult account queries must already be cached',
      )
      config.state.data = {
        regions: [
          {
            countryCode: 'GB',
            minAccessAge: 13,
            rules: [
              {
                $type:
                  'app.bsky.ageassurance.defs#configRegionRuleIfAssuredOverAge',
                age: 18,
                access: 'full',
              },
              {
                $type: 'app.bsky.ageassurance.defs#configRegionRuleDefault',
                access: 'safe',
              },
            ],
          },
        ],
      }
      assert.equal(account.state.data.birthdate.slice(0, 10), '1990-01-01')
      const serverStateKey = ['serverState', did]
      let serverState = cache.clientState.queries.find(
        query =>
          JSON.stringify(query.queryKey) === JSON.stringify(serverStateKey),
      )
      if (!serverState) {
        serverState = structuredClone(config)
        serverState.queryKey = serverStateKey
        serverState.queryHash = JSON.stringify(serverStateKey)
        cache.clientState.queries.push(serverState)
      }
      serverState.state.data = {
        state: {status: 'assured', access: 'full'},
        metadata: {accountCreatedAt: '2024-01-01T00:00:00.000Z'},
      }
      record.value = JSON.stringify(cache)
    }
    const refreshScenario =
      scenario === 'refresh' ||
      scenario === 'foreground' ||
      scenario.endsWith('-refresh')
    const needsSignIn =
      scenario === 'invalid-refresh' || scenario === 'expired-refresh'
    if (refreshScenario) {
      const entry = entries.find(entry => entry.name === 'BSKY_STORAGE')
      const data = JSON.parse(entry.value)
      for (const account of [
        ...data.session.accounts,
        data.session.currentAccount,
      ]) {
        if (!account) continue
        const parts = account.accessJwt.split('.')
        const payload = JSON.parse(Buffer.from(parts[1], 'base64url'))
        payload.exp = Math.floor(Date.now() / 1000) - 3600
        parts[1] = Buffer.from(JSON.stringify(payload)).toString('base64url')
        account.accessJwt = parts.join('.')
      }
      entry.value = JSON.stringify(data)
    }
    if (scenario === 'age') {
      for (let index = entries.length - 1; index >= 0; index--)
        if (entries[index].name.includes('age-assurance'))
          entries.splice(index, 1)
    }
    const context = await browser.newContext({
      viewport: phone ? {width: 390, height: 844} : {width: 1280, height: 900},
      ...(phone
        ? {
            userAgent: devices['iPhone 13'].userAgent,
            isMobile: true,
            hasTouch: true,
            ignoreHTTPSErrors: true,
          }
        : {}),
      serviceWorkers: 'block',
      storageState,
    })
    let release
    const held = new Promise(resolve => {
      release = resolve
    })
    let hanging = true
    let reached = 0
    const heldRequests = new Set()
    const failures = []
    const pageErrors = []
    const unexpectedFailures = []
    const timelineRequests = new Map()
    const savedWindowRequests = new Map()
    const bootRequests = new Map()
    const documentRequests = []
    const xrpcRequests = []
    const consoleMarkers = new Set()
    const transitions = []
    let phase = 'boot'
    let current
    const cloudBefore = await worker.db
      .prepare('SELECT state, revision FROM places WHERE did = ?')
      .bind(did)
      .first()
    try {
      await mockUpstream(context)
      await context.addInitScript(
        expected => {
          const get = Storage.prototype.getItem
          const set = Storage.prototype.setItem
          const samples = []
          const record = (operation, value) => {
            if (samples.length < 80)
              samples.push({
                operation,
                at: performance.now(),
                ...(value === undefined
                  ? {}
                  : {
                      present: value !== null,
                      characters: value?.length ?? 0,
                      matchesSeed: value === expected,
                      currentReference: /"currentAccount"\s*:\s*\{/.test(
                        value ?? '',
                      ),
                    }),
                visibility: document.visibilityState,
                focused: document.hasFocus(),
                online: navigator.onLine,
              })
          }
          window.fixtureStartupRootStorage = samples
          Storage.prototype.getItem = function (key) {
            const value = get.call(this, key)
            if (key === 'BSKY_STORAGE' && this === window.localStorage)
              record('read', value)
            return value
          }
          Storage.prototype.setItem = function (key, value) {
            const result = set.call(this, key, value)
            if (key === 'BSKY_STORAGE' && this === window.localStorage)
              record('write', value)
            return result
          }
          window.addEventListener('skyanchor-startup', event => {
            if (
              ['storage', 'session', 'ready', 'blocked', 'retry'].includes(
                event.detail,
              )
            )
              record('phase:' + event.detail)
          })
        },
        entries.find(entry => entry.name === 'BSKY_STORAGE').value,
      )
      if (scenario === 'boot-signal-delay') {
        await context.addInitScript(() => {
          const dispatch = window.dispatchEvent
          const pending = []
          let released = false
          window.dispatchEvent = function (event) {
            if (!released && event.type === 'skyanchor-startup') {
              pending.push(event)
              return true
            }
            return dispatch.call(this, event)
          }
          document.addEventListener(
            'DOMContentLoaded',
            () => {
              setTimeout(() => {
                released = true
                for (const event of pending) dispatch.call(window, event)
                window.dispatchEvent = dispatch
                window.fixtureStartupSignalReleased = true
              }, 2500)
            },
            {once: true},
          )
        })
      }
      if (scenario.startsWith('fade-')) {
        await context.addInitScript(scenario => {
          const animate = Element.prototype.animate
          Element.prototype.animate = function (frames, options) {
            const animation = animate.call(this, frames, options)
            if (
              this.tagName === 'DIV' &&
              options?.duration === 300 &&
              options?.fill === 'forwards'
            ) {
              window.fixtureSplashAnimation = animation
              animation.pause()
              if (scenario === 'fade-cancel')
                setTimeout(() => animation.cancel(), 50)
            }
            return animation
          }
        }, scenario)
      }
      if (phone) {
        await context.addInitScript(installViewportFixture)
        await context.addInitScript(() => {
          Object.defineProperty(navigator, 'platform', {get: () => 'iPhone'})
        })
      }
      const matches = url =>
        scenario === 'geo' ||
        scenario === 'geo-cached-adult' ||
        scenario === 'cached-geo'
          ? url.origin === origin &&
            url.pathname === '/api/skyanchor/geolocation/geolocation'
          : refreshScenario
            ? url.pathname === '/xrpc/com.atproto.server.refreshSession'
            : scenario === 'age'
              ? url.pathname === '/xrpc/app.bsky.ageassurance.getConfig'
              : url.origin === origin &&
                (scenario === 'locale'
                  ? /\/_expo\/static\/js\/web\/messages-.*\.js$/.test(
                      url.pathname,
                    )
                  : scenario === 'chunk' &&
                    /\/_expo\/static\/js\/web\/index-.*\.js$/.test(
                      url.pathname,
                    ))
      await context.route('**/*', async route => {
        if (hanging && matches(new URL(route.request().url()))) {
          reached++
          if (needsSignIn || scenario === 'unavailable-refresh') {
            return route.fulfill({
              status: needsSignIn ? 401 : 503,
              contentType: 'application/json',
              body: JSON.stringify({
                error:
                  scenario === 'invalid-refresh'
                    ? 'InvalidToken'
                    : scenario === 'expired-refresh'
                      ? 'ExpiredToken'
                      : 'UpstreamFailure',
                message: 'Fixture refresh unavailable',
              }),
            })
          }
          heldRequests.add(route.request())
          if (scenario === 'aborted-refresh') return route.abort('failed')
          await held
        }
        await route.fallback()
      })
      current = await context.newPage()
      current.on('console', message => {
        for (const [needle, category] of [
          ['data failed validation on read', 'persisted-validation-failed'],
          ['failed to parse root state', 'persisted-json-parse-failed'],
          ['local initialization failed', 'local-initialization-rejected'],
          ['resumeSession failed', 'session-resume-rejected'],
        ])
          if (message.text().includes(needle)) consoleMarkers.add(category)
      })
      current.on('request', request => {
        const url = new URL(request.url())
        if (url.pathname.startsWith('/xrpc/') && xrpcRequests.length < 100)
          xrpcRequests.push({path: url.pathname, phase, started: Date.now()})
        if (
          request.isNavigationRequest() &&
          request.frame() === current.mainFrame()
        )
          documentRequests.push({
            phase,
            path: url.pathname,
            started: Date.now(),
          })
        if (url.pathname === '/xrpc/app.bsky.feed.getPosts')
          savedWindowRequests.set(request, {phase, started: Date.now()})
        if (
          url.pathname === '/api/skyanchor/geolocation/geolocation' ||
          /\/_expo\/static\/js\/web\/index-.*\.js$/.test(url.pathname)
        )
          bootRequests.set(request, {path: url.pathname, started: Date.now()})
        if (url.pathname !== '/xrpc/app.bsky.feed.getTimeline') return
        timelineRequests.set(request, {
          phase,
          started: Date.now(),
          path: url.pathname,
          limit: url.searchParams.get('limit'),
          cursor: url.searchParams.get('cursor'),
        })
      })
      current.on('requestfinished', request => {
        const boot = bootRequests.get(request)
        if (boot) boot.finished = Date.now()
        const record = timelineRequests.get(request)
        if (record) record.finished = Date.now()
        const savedRequest = savedWindowRequests.get(request)
        if (savedRequest) savedRequest.finished = Date.now()
      })
      current.on('framenavigated', frame => {
        if (frame === current.mainFrame())
          transitions.push({
            phase,
            event: 'navigation-commit',
            time: Date.now(),
          })
      })
      current.on('pageerror', error => pageErrors.push(error.message))
      current.on('requestfailed', request => {
        const boot = bootRequests.get(request)
        if (boot) {
          boot.failed = Date.now()
          boot.failure = request.failure()?.errorText
        }
        const record = timelineRequests.get(request)
        if (record) {
          record.failed = Date.now()
          record.failure = request.failure()?.errorText
        }
        const savedRequest = savedWindowRequests.get(request)
        if (savedRequest) {
          savedRequest.failed = Date.now()
          savedRequest.failure = request.failure()?.errorText
        }
        const errorText = request.failure()?.errorText
        const pathname = new URL(request.url()).pathname
        if (heldRequests.has(request)) {
          failures.push(errorText)
        } else if (!(
          (phone
            ? errorText === 'Load request cancelled'
            : errorText === 'net::ERR_ABORTED') &&
          (pathname === '/xrpc/app.bsky.feed.getTimeline' ||
            pathname === '/xrpc/app.bsky.feed.getPosts')
        )) {
          unexpectedFailures.push({
            scenario,
            path: pathname,
            failure: errorText,
          })
        }
      })
      current.on('response', response => {
        const url = new URL(response.url())
        const boot = bootRequests.get(response.request())
        if (boot)
          boot.encoding = response.headers()['content-encoding'] ?? 'identity'
        if (!(
          response.status() < 400 ||
          (response.status() === 400 &&
            url.pathname === '/xrpc/com.atproto.repo.getRecord' &&
            url.searchParams.get('collection') ===
              'chat.bsky.actor.declaration' &&
            url.searchParams.get('rkey') === 'self') ||
          (hanging &&
            refreshScenario &&
            matches(url) &&
            response.status() === (needsSignIn ? 401 : 503) &&
            (needsSignIn || scenario === 'unavailable-refresh'))
        ))
          pageErrors.push(
            `Unexpected startup HTTP ${response.status()} ${url.pathname}`,
          )
      })
      const started = Date.now()
      const thresholdMs = 20_000
      await current.goto(
        origin + (scenario === 'geo-cached-adult' ? '/moderation' : '/'),
        {waitUntil: 'commit'},
      )
      if (!scenario.startsWith('fade-') && scenario !== 'boot-signal-delay')
        await expect.poll(() => reached, {timeout: 15_000}).toBeGreaterThan(0)
      if (scenario === 'boot-signal-delay') {
        await current.waitForFunction(
          () => window.fixtureStartupSignalReleased,
          undefined,
          {timeout: 10_000},
        )
        assert.equal(
          await current.evaluate(() => typeof window.__BUNDLE_START_TIME__),
          'number',
        )
        assert.equal(
          documentRequests.length,
          1,
          'A running bundle must not be automatically reloaded while its phase signal is pending',
        )
        assert.equal(
          await current.evaluate(() =>
            sessionStorage.getItem('skyanchor:stale-reload'),
          ),
          null,
        )
      }
      if (scenario === 'foreground') {
        await current.clock.setSystemTime(new Date(Date.now() + 3_600_000))
        await current.evaluate(() => {
          document.dispatchEvent(new Event('visibilitychange'))
          window.dispatchEvent(new Event('pageshow'))
        })
      }
      const recovery = current.getByRole('button', {name: 'Retry', exact: true})
      const signInAgain = current.getByRole('button', {
        name: 'Sign in again',
        exact: true,
      })
      const regionalRetry = current.getByRole('button', {
        name: 'Retry regional configuration',
        exact: true,
      })
      await expect(
        current
          .getByTestId('HomeScreen')
          .or(recovery)
          .or(regionalRetry)
          .or(signInAgain)
          .filter({visible: true})
          .first(),
      ).toBeVisible({
        timeout: Math.max(1, thresholdMs - (Date.now() - started)),
      })
      const elapsed = Date.now() - started
      assert.ok(
        elapsed <= thresholdMs,
        'Recovery is bounded from document navigation, including script startup',
      )
      const bootPhase = await current.evaluate(
        () =>
          document.documentElement.dataset.skyanchorStartupPhase ?? 'scripts',
      )
      if (refreshScenario) {
        await expect(needsSignIn ? signInAgain : recovery).toBeVisible()
        await expect(needsSignIn ? recovery : signInAgain).toHaveCount(0)
        assert.equal(
          await current.evaluate(key => localStorage.getItem(key), readingKey),
          saved,
        )
        const sessionBytes = entries.find(
          entry => entry.name === 'BSKY_STORAGE',
        ).value
        assert.equal(
          await current.evaluate(() => localStorage.getItem('BSKY_STORAGE')),
          sessionBytes,
        )
        await current.waitForTimeout(300)
        assert.equal(
          reached,
          1,
          'Startup failure cannot automatically retry refresh',
        )
        if (needsSignIn) {
          await signInAgain.click()
          await expect(current.getByTestId('loginUsernameInput')).toHaveValue(
            'reader.test',
          )
          await expect(current.getByTestId('loginPasswordInput')).toBeVisible()
          if (scenario === 'invalid-refresh') {
            await current
              .getByRole('button', {name: 'Cancel sign-in', exact: true})
              .click()
            await expect(signInAgain).toBeVisible()
            await expect(current.getByTestId('signIn')).toHaveCount(0)
            assert.equal(
              await current.evaluate(
                key => localStorage.getItem(key),
                readingKey,
              ),
              saved,
            )
            assert.equal(
              await current.evaluate(() =>
                localStorage.getItem('BSKY_STORAGE'),
              ),
              sessionBytes,
            )
            assert.equal(
              reached,
              1,
              'Canceling password entry must not renew automatically',
            )
            await signInAgain.click()
            await expect(
              current.getByTestId('loginPasswordInput'),
            ).toBeVisible()
            assert.equal(
              reached,
              1,
              'Reopening password entry must not renew an invalid token',
            )
          }
          assert.deepEqual(
            await worker.db
              .prepare('SELECT state, revision FROM places WHERE did = ?')
              .bind(did)
              .first(),
            cloudBefore,
          )
          await current
            .getByTestId('loginPasswordInput')
            .fill('synthetic-startup-password')
          await current.getByTestId('loginNextButton').click()
        }
      }
      if (scenario === 'geo-cached-adult') {
        await expect(current.getByTestId('moderationScreen')).toBeVisible()
        const adultToggle = current.getByRole('checkbox', {
          name: 'Toggle to enable or disable adult content',
          exact: true,
        })
        await expect(
          current.getByText('Content filters', {exact: true}),
        ).toBeVisible()
        await expect(adultToggle).toHaveCount(0)
        await expect(regionalRetry).toBeVisible()
        await expect.poll(() => failures.length, {timeout: 5000}).toBe(1)
        assert.equal(
          await current.evaluate(key => localStorage.getItem(key), readingKey),
          saved,
          'Restricted startup must preserve the saved reading window',
        )
        report.checks.push(
          `${phone ? 'WebKit phone' : 'Chromium'}: cached adult and assured/full AA data cannot enable adult content after uncached geo times out; visible Retry remains available.`,
        )
      }
      if (scenario === 'age') {
        await expect
          .poll(() => failures.length, {timeout: 10_000})
          .toBeGreaterThan(0)
        await expect(current.getByTestId('HomeScreen')).toBeVisible()
      }
      if (['refresh', 'foreground', 'chunk', 'locale'].includes(scenario)) {
        await expect(recovery).toBeVisible()
        assert.equal(
          await current.evaluate(key => localStorage.getItem(key), readingKey),
          saved,
          'Blocked startup cannot overwrite the saved reading window',
        )
        assert.equal(
          await current.evaluate(() => localStorage.getItem('BSKY_STORAGE')),
          entries.find(entry => entry.name === 'BSKY_STORAGE').value,
          'Blocked startup cannot rewrite session credentials',
        )
      }
      if (scenario.startsWith('fade-')) {
        await expect
          .poll(() => current.evaluate(() => !!window.fixtureSplashAnimation))
          .toBe(true)
        await expect
          .poll(() =>
            current.evaluate(
              () => document.documentElement.dataset.skyanchorStartupPhase,
            ),
          )
          .toBe('ready')
        await expect(current.locator('#startup-failure')).toHaveCount(0)
      }
      hanging = false
      if (scenario === 'foreground')
        await current.clock.setSystemTime(new Date())
      const reload =
        scenario === 'chunk' || scenario === 'locale'
          ? current.waitForEvent('framenavigated', {
              predicate: frame => frame === current.mainFrame(),
            })
          : undefined
      if (await recovery.isVisible()) {
        if (scenario === 'foreground') {
          phase = 'foreground-retry'
          transitions.push({
            phase,
            event: 'retry-click-start',
            time: Date.now(),
            pendingSavedWindowReads: [...savedWindowRequests.values()].filter(
              item => !item.finished && !item.failed,
            ),
          })
        }
        if (scenario === 'chunk') {
          // WebKit can withhold animation frames while a deferred script hangs.
          const box = await recovery.boundingBox()
          assert.ok(
            box,
            'The accessible HTML Retry is painted before scripts load',
          )
          let timer
          try {
            await Promise.race([
              phone
                ? current.touchscreen.tap(
                    box.x + box.width / 2,
                    box.y + box.height / 2,
                  )
                : current.mouse.click(
                    box.x + box.width / 2,
                    box.y + box.height / 2,
                  ),
              new Promise((_, reject) => {
                timer = setTimeout(
                  () =>
                    reject(
                      new Error(
                        'HTML Retry input did not complete within 5 seconds',
                      ),
                    ),
                  5000,
                )
              }),
            ])
          } finally {
            clearTimeout(timer)
          }
        } else {
          await recovery.click({noWaitAfter: true})
        }
      }
      if (reload) await reload
      release()
      if (scenario === 'geo' || scenario === 'geo-cached-adult') {
        await current.evaluate(() => window.dispatchEvent(new Event('online')))
      }
      if (scenario === 'geo-cached-adult') {
        await expect(regionalRetry).toHaveCount(0)
        await expect(
          current.getByRole('checkbox', {
            name: 'Toggle to enable or disable adult content',
            exact: true,
          }),
        ).toBeEnabled()
        const confirmed = await current.evaluate(
          () =>
            JSON.parse(
              localStorage.getItem('bsky_device\\geolocationServiceResponse'),
            ).data,
        )
        assert.equal(confirmed.countryCode, 'CA')
        assert.equal(confirmed.regionCode, 'ON')
        await current.evaluate(
          () =>
            new Promise(resolve =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        )
        await expect
          .poll(
            () =>
              [...timelineRequests.values()].filter(
                item => !item.finished && !item.failed,
              ).length,
          )
          .toBe(0)
        phase = 'moderation-to-home'
        transitions.push({
          phase,
          event: 'navigation-start',
          time: Date.now(),
          pending: [...timelineRequests.values()].filter(
            item => !item.finished && !item.failed,
          ),
        })
        const documentTimeOrigin = await current.evaluate(
          () => performance.timeOrigin,
        )
        const back = current.getByRole('button', {
          name: 'Go back',
          exact: true,
        })
        if (phone) await back.tap()
        else await back.click()
        assert.equal(
          await current.evaluate(() => performance.timeOrigin),
          documentTimeOrigin,
          'Recovered-region cleanup uses native Back/Home without another cold boot',
        )
        transitions.push({
          phase,
          event: 'same-document-home',
          time: Date.now(),
          documentTimeOrigin,
        })
      }
      await current.getByTestId('HomeScreen').waitFor({timeout: 20_000})
      await current.getByTestId('skyanchor-reading-button').waitFor()
      if (needsSignIn) {
        const authenticated = await current.evaluate(
          () =>
            JSON.parse(localStorage.getItem('BSKY_STORAGE')).session
              .currentAccount,
        )
        const previous = JSON.parse(
          entries.find(entry => entry.name === 'BSKY_STORAGE').value,
        ).session.currentAccount
        assert.equal(authenticated.did, did)
        assert.notEqual(authenticated.refreshJwt, previous.refreshJwt)
        await expect(
          current.getByRole('button', {name: 'Cancel sign-in', exact: true}),
        ).toHaveCount(0)
        report.checks.push(
          `${phone ? 'WebKit phone' : 'Chromium'}: ${scenario} offers real account-prefilled sign-in, preserves reading and cloud progress, and updates credentials only after successful login.`,
        )
      }
      await expect
        .poll(
          () =>
            current.evaluate(
              ({key, before}) => {
                const node = [
                  ...document.querySelectorAll('[data-skyanchor-key]'),
                ].find(node => node.dataset.skyanchorKey === key)
                return node
                  ? Math.abs(node.getBoundingClientRect().top - before)
                  : Infinity
              },
              {key: anchor, before},
            ),
          {timeout: 10_000},
        )
        .toBeLessThanOrEqual(2)
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(
        await worker.db
          .prepare('SELECT state, revision FROM places WHERE did = ?')
          .bind(did)
          .first(),
        cloudBefore,
        'Startup recovery and legitimate sign-in cannot write cloud progress',
      )
      assert.deepEqual(
        unexpectedFailures,
        [],
        'No unexpected startup request failures',
      )
      if (scenario === 'fade-pause') {
        const bytes = await current.evaluate(
          key => localStorage.getItem(key),
          readingKey,
        )
        await current.clock.setSystemTime(new Date(Date.now() + 86_400_000))
        await current.evaluate(() => {
          document.dispatchEvent(new Event('visibilitychange'))
          window.dispatchEvent(new Event('pageshow'))
        })
        await expect(current.getByTestId('HomeScreen')).toBeVisible()
        await expect(
          current.getByRole('button', {name: 'Retry', exact: true}),
        ).toHaveCount(0)
        assert.equal(
          await current.evaluate(key => localStorage.getItem(key), readingKey),
          bytes,
        )
      }
      report.startup ??= []
      report.startup.push({
        engine: phone ? 'webkit-phone' : 'chromium',
        scenario,
        boundedUIWithinMs: elapsed,
        thresholdMs,
        bootPhase,
        exactPlaceWithinCSSPx: 2,
        expectedHeldRequestFailures: failures.length,
        timelineRequests: [...timelineRequests.values()],
        savedWindowRequests: [...savedWindowRequests.values()],
        bootRequests: [...bootRequests.values()],
        documentRequests,
        rootStorage: await current.evaluate(
          () => window.fixtureStartupRootStorage,
        ),
        xrpcRequests,
        consoleMarkers: [...consoleMarkers],
        reached,
        transitions,
      })
    } catch (error) {
      report.startupFailure = {
        engine: phone ? 'webkit-phone' : 'chromium',
        scenario,
        phase,
        timelineRequests: [...timelineRequests.values()],
        savedWindowRequests: [...savedWindowRequests.values()],
        transitions,
        unexpectedFailures,
        pageErrors,
        bootRequests: [...bootRequests.values()],
        documentRequests,
        xrpcRequests,
        consoleMarkers: [...consoleMarkers],
        reached,
        bootState: await current.evaluate(() => ({
          phase:
            document.documentElement.dataset.skyanchorStartupPhase ?? 'scripts',
          ready: document.readyState,
          visibleRows: document.querySelectorAll('[data-skyanchor-key]').length,
          path: location.pathname,
          bundleStarted: typeof window.__BUNDLE_START_TIME__ === 'number',
          staleReloadAt: sessionStorage.getItem('skyanchor:stale-reload'),
          rootStorage: window.fixtureStartupRootStorage,
          visibility: document.visibilityState,
          focused: document.hasFocus(),
          online: navigator.onLine,
          progressBars: document.querySelectorAll('[role="progressbar"]')
            .length,
          hasCachedGeo: Object.keys(localStorage).some(key =>
            /bsky_device\\geolocationServiceResponse$/.test(key),
          ),
          resources: performance
            .getEntriesByType('resource')
            .filter(entry =>
              new URL(entry.name).pathname.includes('/_expo/static/js/web/'),
            )
            .slice(-12)
            .map(entry => ({
              path: new URL(entry.name).pathname,
              startTime: entry.startTime,
              duration: entry.duration,
            })),
        })),
      }
      throw error
    } finally {
      hanging = false
      release()
      current?.removeAllListeners('requestfailed')
      current?.removeAllListeners('response')
      await context.close()
    }
  }
  const workers = Array.from({length: Math.min(2, queue.length)}, async () => {
    while (queue.length) {
      const scenario = queue.shift()
      await runScenario(scenario)
    }
  })
  await Promise.all(workers)
}
