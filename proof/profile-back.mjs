import assert from 'node:assert/strict'
import {devices, expect} from '@playwright/test'
import {closeReadingPanel, scrollReading} from './reading-panel.mjs'

export async function verifyProfileBack({
  desktopBrowser,
  phoneBrowser,
  mockUpstream,
  signIn,
  author,
  origin,
  worker,
  report,
}) {
  await Promise.all(
    [desktopBrowser, phoneBrowser].map(async (browser, index) => {
      const did = 'did:plc:' + (index ? 'backwb' : 'backch').repeat(4)
      const feed = `author|${author}|posts_and_author_threads`
      const key = `skyanchor:following:v1:${did}:${feed}`
      const context = await browser.newContext({
        ...(index
          ? devices['iPhone 13']
          : {viewport: {width: 1280, height: 900}}),
        ignoreHTTPSErrors: true,
        serviceWorkers: 'block',
      })
      try {
        await mockUpstream(context, did)
        const page = await context.newPage()
        const errors = []
        const writes = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('request', request => {
          if (
            request.method() === 'PUT' &&
            new URL(request.url()).pathname === '/api/skyanchor/place'
          )
            writes.push(request.method())
        })
        await signIn(page, 'reader.test')
        await page.goto(origin + '/profile/sharon-fixture.test')
        const root = page
          .locator(`[data-skyanchor-feed="${feed}"]`)
          .filter({visible: true})
        await root.locator('[data-skyanchor-key]').first().waitFor()
        await closeReadingPanel(page)
        for (let step = 0; step < 7; step++) {
          await scrollReading(page, 1800)
          await page.waitForTimeout(100)
        }
        const measure = () =>
          page.evaluate(
            ({feed, key}) => {
              const root = [
                ...document.querySelectorAll('[data-skyanchor-feed]'),
              ].find(
                node =>
                  node.dataset.skyanchorFeed === feed &&
                  node.getClientRects().length,
              )
              const header = document.querySelector(
                '[data-testid="profileFeedTabs"]',
              )
              const bottom = header.getBoundingClientRect().bottom
              const row = [
                ...root.querySelectorAll('[data-skyanchor-key]'),
              ].find(node => node.getBoundingClientRect().bottom > bottom + 1)
              return {
                key: row?.dataset.skyanchorKey,
                offset: row?.getBoundingClientRect().top - bottom,
                y: scrollY,
                local: JSON.parse(localStorage.getItem(key))?.place,
              }
            },
            {feed, key},
          )
        const protectedBytes = () =>
          page.evaluate(
            ({did, key}) =>
              Object.fromEntries(
                Object.entries(localStorage).filter(
                  ([name]) =>
                    name.includes(did) &&
                    name !== key &&
                    /^skyanchor:(following|return|history|historic-local|revision|sharing)/.test(
                      name,
                    ),
                ),
              ),
            {did, key},
          )
        const cloud = async () => ({
          rows: (
            await worker.db
              .prepare('SELECT * FROM places WHERE did = ?')
              .bind(did)
              .all()
          ).results,
          history: (
            await worker.db
              .prepare('SELECT * FROM reading_history WHERE did = ?')
              .bind(did)
              .all()
          ).results,
          clock: await worker.db.prepare('SELECT * FROM clock').first(),
        })
        const beforeCloud = await cloud()
        const beforeProtected = await protectedBytes()
        const rounds = []
        report.profileThreadBack ??= []
        report.profileThreadBack.push({
          engine: index ? 'phone-sized WebKit' : 'Chromium',
          rounds,
          errors,
          writes,
        })
        for (let visit = 0; visit < 6; visit++) {
          await scrollReading(page, 41 + visit * 9)
          await page.waitForTimeout(350)
          const departure = await measure()
          assert.ok(
            departure.y > 3000,
            'Reproduction requires a deep profile, not loaded top',
          )
          assert.equal(departure.local.anchor, departure.key)
          const row = root
            .locator('[data-skyanchor-key]')
            .filter({has: page.locator('a[href*="/post/"]')})
          const candidate = await row.evaluateAll(nodes => {
            const bottom = document
              .querySelector('[data-testid="profileFeedTabs"]')
              .getBoundingClientRect().bottom
            const node = nodes.find(item => {
              const rect = item.getBoundingClientRect()
              return rect.top >= bottom && rect.bottom < innerHeight - 80
            })
            return node?.dataset.skyanchorKey
          })
          assert.ok(
            candidate,
            'A genuine visible thread link must be available',
          )
          const source = page.url()
          await root
            .locator('[data-skyanchor-key]')
            .filter({visible: true})
            .evaluateAll(() => {
              window.fixtureBackRestores = 0
              window.fixtureBackRestoreListener = () =>
                window.fixtureBackRestores++
              addEventListener(
                'skyanchor-restore-navigation',
                window.fixtureBackRestoreListener,
              )
            })
          const link = root
            .locator('[data-skyanchor-key]')
            .filter({visible: true})
            .locator(`a[href*="/post/"]`)
            .filter({visible: true})
          const selected = await link.evaluateAll(
            (nodes, candidate) =>
              nodes.findIndex(
                node =>
                  node.closest('[data-skyanchor-key]')?.dataset.skyanchorKey ===
                  candidate,
              ),
            candidate,
          )
          assert.ok(selected >= 0)
          await link.nth(selected).click()
          await page.waitForURL(/\/post\//)
          await page
            .getByTestId(/^postThreadItem-by-/)
            .filter({visible: true})
            .first()
            .waitFor()
          await page.goBack()
          await page.waitForURL(source)
          await expect
            .poll(() => page.evaluate(() => window.fixtureBackRestores))
            .toBeGreaterThan(0)
          await expect
            .poll(async () => {
              const value = await measure()
              return (
                value.key === departure.key &&
                Math.abs(value.offset - departure.offset) <= 2
              )
            })
            .toBe(true)
          const restored = await measure()
          const round = {visit, departure, restored}
          rounds.push(round)
          await page.evaluate(() => {
            window.fixtureBackInputTrace = []
            const sample = (phase, extra = {}) => {
              if (window.fixtureBackInputTrace.length < 40)
                window.fixtureBackInputTrace.push({
                  phase,
                  y: scrollY,
                  focused: document.hasFocus(),
                  ...extra,
                })
            }
            const wheel = event => {
              sample('wheel', {trusted: event.isTrusted, deltaY: event.deltaY})
              queueMicrotask(() =>
                sample('wheel-default', {prevented: event.defaultPrevented}),
              )
            }
            const scroll = () => sample('scroll')
            const original = window.scrollTo
            window.scrollTo = function (...args) {
              sample('scrollTo', {
                args,
                stack: new Error().stack?.slice(0, 900),
              })
              return original.apply(this, args)
            }
            addEventListener('wheel', wheel, true)
            addEventListener('scroll', scroll)
            window.fixtureBackInputStop = () => {
              window.scrollTo = original
              removeEventListener('wheel', wheel, true)
              removeEventListener('scroll', scroll)
            }
          })
          await page.waitForTimeout(800)
          let settled
          if (visit % 2) {
            settled = await measure()
            round.queuedInput = await page.evaluate(
              delta => {
                scrollBy(0, -delta)
                const nativeY = scrollY
                dispatchEvent(new Event('touchstart'))
                dispatchEvent(new Event('touchmove'))
                const beforePanY = scrollY
                scrollBy(0, 61)
                dispatchEvent(new Event('touchend'))
                return {
                  kind: 'controlled-touch',
                  nativeY,
                  beforePanY,
                  afterPanY: scrollY,
                }
              },
              509 + visit * 17,
            )
            assert.ok(Math.abs(round.queuedInput.beforePanY - settled.y) <= 2)
          } else {
            await page.evaluate(
              delta => scrollBy(0, delta),
              -(509 + visit * 17),
            )
            try {
              await expect
                .poll(
                  async () => {
                    const value = await measure()
                    return (
                      value.key === departure.key &&
                      Math.abs(value.offset - departure.offset) <= 2
                    )
                  },
                  {timeout: 2000},
                )
                .toBe(true)
            } finally {
              round.afterDelayedScroll = await measure()
            }
            settled = await measure()
            await scrollReading(page, 61)
          }
          round.settled = settled
          assert.deepEqual(
            settled.local,
            departure.local,
            'Late native scroll cannot replace durable occurrence/offset',
          )
          const afterPan = await measure()
          round.afterPan = afterPan
          round.inputTrace = await page.evaluate(
            () => window.fixtureBackInputTrace,
          )
          await expect
            .poll(async () => {
              const value = await measure()
              return (
                value.local?.anchor === value.key &&
                Math.abs(value.local.offset - value.offset) <= 2
              )
            })
            .toBe(true)
          assert.ok(
            Math.abs(afterPan.y - settled.y - 61) <= 2,
            'The later pan must not inherit the earlier jump',
          )
          await page.evaluate(() => dispatchEvent(new Event('resize')))
          await page.waitForTimeout(250)
          const afterLayout = await measure()
          assert.equal(afterLayout.key, afterPan.key)
          assert.ok(Math.abs(afterLayout.offset - afterPan.offset) <= 2)
          assert.deepEqual(await protectedBytes(), beforeProtected)
          assert.deepEqual(await cloud(), beforeCloud)
          assert.deepEqual(writes, [])
          Object.assign(round, {settled, afterPan, afterLayout})
          await page.evaluate(() =>
            removeEventListener(
              'skyanchor-restore-navigation',
              window.fixtureBackRestoreListener,
            ),
          )
          await page.evaluate(() => window.fixtureBackInputStop())
        }
        assert.deepEqual(errors, [])
      } finally {
        await context.close()
      }
    }),
  )
  report.checks.push(
    'Deep profile thread/Back preserves occurrence and offset across repeated delayed non-input scrolls; one later pan owns only its own motion, without changing cloud, Return or other feeds.',
  )
}
