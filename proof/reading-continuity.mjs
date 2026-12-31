import assert from 'node:assert/strict'
import fs from 'node:fs'
import {devices, expect} from '@playwright/test'
import {
  closeReadingPanel,
  readingAction,
  readingPanel,
  scrollReading,
} from './reading-panel.mjs'

export async function verifyForegroundReading({
  desktopBrowser,
  phoneBrowser,
  mockUpstream,
  signIn,
  worker,
  report,
  entries,
}) {
  await Promise.all(
    [desktopBrowser, phoneBrowser].map(async (browser, index) => {
      const did = 'did:plc:' + (index ? 'foregb' : 'forega').repeat(4)
      const context = await browser.newContext({
        viewport: index
          ? {width: 390, height: 844}
          : {width: 1280, height: 900},
        ...(index
          ? {
              isMobile: true,
              hasTouch: true,
              userAgent: devices['iPhone 13'].userAgent,
            }
          : {}),
        ignoreHTTPSErrors: true,
        serviceWorkers: 'block',
      })
      try {
        const controls = await mockUpstream(context, did)
        controls.setTimeline([...entries])
        const page = await context.newPage()
        const errors = []
        const puts = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('request', request => {
          if (
            new URL(request.url()).pathname === '/api/skyanchor/place' &&
            request.method() === 'PUT'
          )
            puts.push(Date.now())
        })
        await signIn(page, 'reader.test')
        const cloud = () =>
          worker.db
            .prepare(
              "SELECT * FROM places WHERE did = ? AND feed = 'following'",
            )
            .bind(did)
            .first()
        assert.equal(await cloud(), null)
        await scrollReading(page, 1800)
        await readingAction(page, 'Connect private sync')
        await readingAction(page, 'Save my place')
        await expect
          .poll(async () => (await cloud())?.revision ?? 0)
          .toBeGreaterThan(0)
        await closeReadingPanel(page)
        await page.waitForTimeout(1000)
        const geometry = () =>
          page.evaluate(did => {
            const bottom =
              document
                .querySelector('[data-testid="mobileHomeHeader"]')
                ?.getBoundingClientRect().bottom ?? 0
            const row = [
              ...document.querySelectorAll('[data-skyanchor-key]'),
            ].find(node => node.getBoundingClientRect().bottom > bottom + 1)
            return {
              key: row?.dataset.skyanchorKey,
              offset: row?.getBoundingClientRect().top - bottom,
              y: scrollY,
              local: JSON.parse(
                localStorage.getItem('skyanchor:following:v1:' + did),
              )?.place,
            }
          }, did)
        const before = await geometry()
        const shared = await cloud()
        const writes = puts.length
        await page.evaluate(() => {
          dispatchEvent(new Event('blur'))
          Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            get: () => 'hidden',
          })
          document.dispatchEvent(new Event('visibilitychange'))
          scrollBy(0, 61)
          dispatchEvent(new Event('scroll'))
        })
        await page.waitForTimeout(300)
        const hidden = await geometry()
        assert.equal(hidden.y - before.y, 61)
        await page.evaluate(() => {
          delete document.visibilityState
          document.dispatchEvent(new Event('visibilitychange'))
          dispatchEvent(new Event('pageshow'))
          dispatchEvent(new Event('focus'))
        })
        await expect
          .poll(async () => {
            const current = await geometry()
            return (
              current.key === before.key &&
              Math.abs(current.offset - before.offset) <= 2
            )
          })
          .toBe(true)
        await readingPanel(page)
        await expect(page.getByTestId('skyanchor-sharing-paused')).toHaveCount(
          0,
        )
        await expect(page.getByTestId('skyanchor-source-state')).toContainText(
          'Current local place confirmed shared',
        )
        assert.deepEqual(await cloud(), shared)
        assert.equal(
          puts.length,
          writes,
          'Hidden/foreground layout is not reading intent',
        )
        await closeReadingPanel(page)
        await scrollReading(page, 83)
        await expect
          .poll(
            async () => {
              const row = await cloud()
              return (
                row.revision > shared.revision &&
                row.state === JSON.stringify((await geometry()).local)
              )
            },
            {timeout: 10000},
          )
          .toBe(true)
        const after = await cloud()
        assert.equal(after.device, shared.device)
        const otherContext = await browser.newContext({
          viewport: {width: 1280, height: 900},
          ignoreHTTPSErrors: true,
          serviceWorkers: 'block',
        })
        let newer
        try {
          await page.evaluate(() => {
            dispatchEvent(new Event('blur'))
            Object.defineProperty(document, 'visibilityState', {
              configurable: true,
              get: () => 'hidden',
            })
            document.dispatchEvent(new Event('visibilitychange'))
          })
          const otherControls = await mockUpstream(otherContext, did)
          otherControls.setTimeline([...entries])
          const otherPage = await otherContext.newPage()
          otherPage.on('pageerror', error => errors.push(error.message))
          await signIn(otherPage, 'reader.test')
          await scrollReading(otherPage, 2600)
          await readingAction(otherPage, 'Connect private sync')
          await readingAction(otherPage, 'Keep mine')
          await expect
            .poll(async () => (await cloud()).revision)
            .toBeGreaterThan(after.revision)
          newer = await cloud()
          assert.notEqual(newer.device, after.device)
          await closeReadingPanel(otherPage)
        } finally {
          await otherContext.close()
        }
        const writesBeforeReturn = puts.length
        await page.bringToFront()
        await page.evaluate(() => {
          delete document.visibilityState
          document.dispatchEvent(new Event('visibilitychange'))
          dispatchEvent(new Event('pageshow'))
          dispatchEvent(new Event('focus'))
        })
        await readingPanel(page)
        await expect(page.getByTestId('skyanchor-sharing-paused')).toBeVisible()
        await closeReadingPanel(page)
        await scrollReading(page, 61)
        await page.waitForTimeout(1400)
        assert.deepEqual(await cloud(), newer)
        assert.equal(puts.length, writesBeforeReturn)
        assert.deepEqual(errors, [])
        report.foregroundReading ??= []
        report.foregroundReading.push({
          engine: index ? 'phone WebKit' : 'Chromium',
          before,
          hidden,
          restoredWithoutWriting: true,
          sameSourceContinuesWithoutSaveOrKeepMine: true,
          beforeRevision: shared.revision,
          afterRevision: after.revision,
          newerWriterRevision: newer.revision,
          newerWriterProtectedAfterReturnAndReading: true,
          noReceivingPut: true,
          errors,
        })
      } finally {
        await context.close()
      }
    }),
  )
}

export async function verifyReadingBoundaries({
  desktopBrowser,
  phoneBrowser,
  mockUpstream,
  signIn,
  worker,
  report,
  entries,
}) {
  await Promise.all(
    [desktopBrowser, phoneBrowser].map(async (browser, index) => {
      const did = 'did:plc:' + (index ? 'boundb' : 'bounda').repeat(4)
      const context = await browser.newContext({
        viewport: index
          ? {width: 390, height: 844}
          : {width: 1280, height: 900},
        ...(index
          ? {
              isMobile: true,
              hasTouch: true,
              userAgent: devices['iPhone 13'].userAgent,
            }
          : {}),
        ignoreHTTPSErrors: true,
        serviceWorkers: 'block',
      })
      try {
        const controls = await mockUpstream(context, did)
        controls.setTimeline([...entries])
        const page = await context.newPage()
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        await signIn(page, 'reader.test')
        const local = () =>
          page.evaluate(
            did =>
              JSON.parse(localStorage.getItem('skyanchor:following:v1:' + did))
                ?.place,
            did,
          )
        const jump = () =>
          page.evaluate(
            did => localStorage.getItem('skyanchor:jump-return:v1:' + did),
            did,
          )
        const cloud = () =>
          worker.db
            .prepare(
              "SELECT * FROM places WHERE did = ? AND feed = 'following'",
            )
            .bind(did)
            .first()
        const confirmed = async previous => {
          await expect
            .poll(
              async () => {
                const row = await cloud()
                return (
                  row?.revision > previous &&
                  row.state === JSON.stringify(await local())
                )
              },
              {timeout: 10000},
            )
            .toBe(true)
          return cloud()
        }
        assert.equal(await cloud(), null, 'Boundary proof owns a fresh account')
        await scrollReading(page, 1800)
        await readingAction(page, 'Connect private sync')
        await readingAction(page, 'Save my place')
        let shared = await confirmed(0)
        await closeReadingPanel(page)
        await page.waitForTimeout(300)
        const sample = {engine: index ? 'phone WebKit' : 'Chromium'}
        report.readingBoundaries ??= []
        report.readingBoundaries.push(sample)
        if (!process.argv.includes('--reading-top-only')) {
          const beforeJump = await local()
          await page.evaluate(() => scrollTo(0, 0))
          await expect.poll(jump).not.toBeNull()
          assert.deepEqual(JSON.parse(await jump()).snapshot.place, beforeJump)
          const retained = await cloud()
          assert.deepEqual(retained, shared, 'Browser-owned jump remains local')
          await scrollReading(page, 193)
          shared = await confirmed(shared.revision)
          const beforePost = await page.evaluate(() => {
            const bottom =
              document
                .querySelector('[data-testid="mobileHomeHeader"]')
                ?.getBoundingClientRect().bottom ?? 0
            const row = [
              ...document.querySelectorAll('[data-skyanchor-key]'),
            ].find(node => node.getBoundingClientRect().bottom > bottom + 1)
            return {
              key: row.dataset.skyanchorKey,
              offset: row.getBoundingClientRect().top - bottom,
            }
          })
          const tapKey = await page
            .locator('[data-skyanchor-key]')
            .evaluateAll(nodes => {
              const row = nodes.find(node => {
                const rect = node.getBoundingClientRect()
                return rect.top >= 160 && rect.bottom < innerHeight - 80
              })
              if (!row)
                throw new Error('Back proof requires a fully visible post')
              return row.dataset.skyanchorKey
            })
          const target = page
            .locator(`[data-skyanchor-key="${tapKey}"]`)
            .getByTestId('postText')
            .first()
          if (index) await target.tap()
          else await target.click()
          await expect(page).toHaveURL(/\/post\//)
          await page.goBack()
          await page.getByTestId('skyanchor-reading-button').waitFor()
          await expect.poll(jump).toBeNull()
          await expect(page.getByTestId('skyanchor-undo-jump')).toHaveCount(0)
          await expect
            .poll(async () => {
              const place = await local()
              sample.back = {before: beforePost, after: place}
              return (
                place.anchor === beforePost.key &&
                Math.abs(place.offset - beforePost.offset) <= 2
              )
            })
            .toBe(true)
          assert.deepEqual(
            await cloud(),
            shared,
            'Post/Back cannot share or create Undo',
          )
          sample.obsoleteJumpRemovedAfterReadingAndBack = true
        }
        await scrollReading(page, 1400)
        shared = await confirmed(shared.revision)
        await page.waitForTimeout(300)
        await page.evaluate(() => {
          window.fixtureHoldTopScroll = true
          window.fixtureTopScrollObserved = false
          window.fixtureTopScrollBlock = event => {
            if (window.fixtureHoldTopScroll) {
              window.fixtureTopScrollObserved = true
              event.stopImmediatePropagation()
            }
          }
          addEventListener('scroll', window.fixtureTopScrollBlock, true)
          const row = document.querySelector('[data-skyanchor-key]')
          row.dispatchEvent(new Event('touchstart', {bubbles: true}))
          row.dispatchEvent(new Event('touchmove', {bubbles: true}))
          scrollTo(0, 0)
          row.dispatchEvent(new Event('touchend', {bubbles: true}))
        })
        await page.waitForTimeout(500)
        assert.equal(
          await page.evaluate(() => window.fixtureTopScrollObserved),
          true,
        )
        assert.equal(await page.evaluate(() => scrollY), 0)
        await page.evaluate(() => {
          window.fixtureHoldTopScroll = false
          removeEventListener('scroll', window.fixtureTopScrollBlock, true)
          dispatchEvent(new Event('scroll'))
        })
        const top = await confirmed(shared.revision)
        assert.equal(top.device, shared.device)
        const topGeometry = await page.evaluate(() => {
          const bottom =
            document
              .querySelector('[data-testid="mobileHomeHeader"]')
              ?.getBoundingClientRect().bottom ?? 0
          const nodes = [...document.querySelectorAll('[data-skyanchor-key]')]
          const row = nodes.find(
            node => node.getBoundingClientRect().bottom > bottom + 1,
          )
          return {
            y: scrollY,
            key: row?.dataset.skyanchorKey,
            firstKey: nodes[0]?.dataset.skyanchorKey,
            offset: row?.getBoundingClientRect().top - bottom,
          }
        })
        assert.equal(topGeometry.y, 0)
        assert.equal(topGeometry.key, topGeometry.firstKey)
        assert.equal(JSON.parse(top.state).anchor, topGeometry.key)
        assert.ok(
          Math.abs(JSON.parse(top.state).offset - topGeometry.offset) <= 1,
        )
        await readingPanel(page)
        await expect(page.getByTestId('skyanchor-sharing-paused')).toHaveCount(
          0,
        )
        await expect(page.getByTestId('skyanchor-source-state')).toContainText(
          'Current local place confirmed shared',
        )
        assert.equal(await jump(), null)
        assert.deepEqual(errors, [])
        Object.assign(sample, {
          latestWithDelayedScrollAutomaticallyShared: true,
          beforeRevision: shared.revision,
          afterRevision: top.revision,
          noSaveOrKeepMineDuringReading: true,
          topGeometry,
          errors,
        })
      } finally {
        await context.close()
      }
    }),
  )
}

export async function verifyNativeTouchReading({
  desktopBrowser,
  mockUpstream,
  signIn,
  worker,
  report,
  entries,
}) {
  const did = 'did:plc:qqqqqqqqqqqqqqqqqqqqqqqq'
  const context = await desktopBrowser.newContext({
    viewport: {width: 390, height: 844},
    isMobile: true,
    hasTouch: true,
    ignoreHTTPSErrors: true,
    serviceWorkers: 'block',
  })
  const errors = []
  try {
    const controls = await mockUpstream(context, did)
    controls.setTimeline([...entries])
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    await signIn(page, 'reader.test')
    const cloud = () =>
      worker.db
        .prepare("SELECT * FROM places WHERE did = ? AND feed = 'following'")
        .bind(did)
        .first()
    await readingAction(page, 'Connect private sync')
    await readingAction(page, 'Save my place')
    await expect
      .poll(async () => (await cloud())?.revision ?? 0)
      .toBeGreaterThan(0)
    await closeReadingPanel(page)
    await page.waitForTimeout(1000)
    const before = await cloud()
    await page.evaluate(() => {
      window.fixtureNativeTouch = []
      for (const type of [
        'touchstart',
        'touchend',
        'touchcancel',
        'pointercancel',
      ])
        addEventListener(
          type,
          event => {
            if (window.fixtureNativeTouch.length < 20)
              window.fixtureNativeTouch.push({
                type,
                trusted: event.isTrusted,
                pointerType: event.pointerType,
                y: scrollY,
              })
          },
          true,
        )
    })
    const session = await context.newCDPSession(page)
    const beforeY = await page.evaluate(() => scrollY)
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{x: 195, y: 650}],
    })
    for (const y of [590, 530, 470, 410, 350]) {
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{x: 195, y}],
      })
      await page.waitForTimeout(80)
    }
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    })
    await session.detach()
    const events = await page.evaluate(() => window.fixtureNativeTouch)
    report.nativeTouchReading = {
      events,
      beforeRevision: before.revision,
      beforeY,
      afterY: await page.evaluate(() => scrollY),
    }
    assert.ok(
      events.some(
        event =>
          event.type === 'pointercancel' &&
          event.pointerType === 'touch' &&
          event.trusted,
      ),
    )
    assert.ok((await page.evaluate(() => scrollY)) > beforeY + 100)
    await expect
      .poll(
        async () => {
          const row = await cloud()
          const place = await page.evaluate(
            did =>
              JSON.parse(localStorage.getItem('skyanchor:following:v1:' + did))
                ?.place,
            did,
          )
          return (
            row.revision > before.revision &&
            row.state === JSON.stringify(place)
          )
        },
        {timeout: 10000},
      )
      .toBe(true)
    const after = await cloud()
    assert.equal(after.device, before.device)
    const visible = await page.evaluate(() => {
      const bottom =
        document
          .querySelector('[data-testid="mobileHomeHeader"]')
          ?.getBoundingClientRect().bottom ?? 0
      const row = [...document.querySelectorAll('[data-skyanchor-key]')].find(
        node => node.getBoundingClientRect().bottom > bottom + 1,
      )
      return {
        anchor: row?.dataset.skyanchorKey,
        offset: row?.getBoundingClientRect().top - bottom,
      }
    })
    assert.equal(JSON.parse(after.state).anchor, visible.anchor)
    assert.ok(Math.abs(JSON.parse(after.state).offset - visible.offset) <= 1)
    await readingPanel(page)
    await expect(page.getByTestId('skyanchor-source-state')).toContainText(
      'Current local place confirmed shared',
    )
    await expect(page.getByTestId('skyanchor-sharing-paused')).toHaveCount(0)
    assert.deepEqual(errors, [])
    Object.assign(report.nativeTouchReading, {
      afterRevision: after.revision,
      realBrowserPanningCancelledTouchPointer: true,
      exactReadingSharedWithoutAnotherSave: true,
      errors,
    })
  } finally {
    await context.close()
  }
}

export async function verifyReadingContinuity({
  desktopBrowser,
  phoneBrowser,
  mockUpstream,
  signIn,
  worker,
  report,
  entries,
}) {
  const did = 'did:plc:pppppppppppppppppppppppp'
  const contexts = []
  const build = JSON.parse(fs.readFileSync('dist/skyanchor-build.json'))
  const errors = []
  const expectedFailures = []
  const failedRequests = new Set()
  const puts = []
  let origin
  const cloud = () =>
    worker.db
      .prepare("SELECT * FROM places WHERE did = ? AND feed = 'following'")
      .bind(did)
      .first()
  const local = page =>
    page.evaluate(
      did =>
        JSON.parse(localStorage.getItem('skyanchor:following:v1:' + did))
          ?.place,
      did,
    )
  async function fresh(storageState) {
    const context = await phoneBrowser.newContext({
      ...devices['iPhone 13'],
      ignoreHTTPSErrors: true,
      serviceWorkers: 'block',
      ...(storageState ? {storageState} : {}),
    })
    contexts.push(context)
    const controls = await mockUpstream(context, did)
    controls.setTimeline([...entries])
    const page = await context.newPage()
    page.on('request', request => {
      if (
        request.method() === 'PUT' &&
        new URL(request.url()).pathname === '/api/skyanchor/place'
      )
        puts.push(request.url())
    })
    page.on('pageerror', error => errors.push(error.message))
    page.on('response', response => {
      if (failedRequests.has(response.request())) {
        assert.equal(response.status(), 503)
      } else if (
        response.status() >= 400 &&
        !response.url().includes('com.atproto.repo.getRecord')
      ) {
        errors.push(`${response.status()} ${new URL(response.url()).pathname}`)
      }
    })
    if (storageState) {
      await page.goto(origin)
      await page.getByTestId('skyanchor-reading-button').waitFor()
    } else {
      await signIn(page)
      origin = new URL(page.url()).origin
    }
    return {context, page}
  }
  async function confirmed(page, previous) {
    await expect
      .poll(
        async () => {
          const row = await cloud()
          return (
            row?.revision > previous &&
            row.state === JSON.stringify(await local(page))
          )
        },
        {timeout: 20000},
      )
      .toBe(true)
    return cloud()
  }
  async function pending(source) {
    const before = await cloud()
    let failed = false
    await source.context.route('**/api/skyanchor/place', async route => {
      if (route.request().method() !== 'PUT') return route.fallback()
      failedRequests.add(route.request())
      failed = true
      expectedFailures.push({method: 'PUT', status: 503})
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({error: 'Controlled temporary save outage'}),
      })
    })
    await closeReadingPanel(source.page)
    await source.page.waitForTimeout(300)
    await source.page.evaluate(() => {
      const bottom =
        document
          .querySelector('[data-testid="mobileHomeHeader"]')
          ?.getBoundingClientRect().bottom ?? 0
      const row = [...document.querySelectorAll('[data-skyanchor-key]')].find(
        node => node.getBoundingClientRect().bottom > bottom + 1,
      )
      const link = row?.querySelector('a[href*="/post/"]')
      if (!link)
        throw new Error(
          'Pending reading requires an actual visible feed-card link',
        )
      link.dispatchEvent(new Event('touchstart', {bubbles: true}))
      scrollBy(0, 193)
      link.dispatchEvent(new Event('touchend', {bubbles: true}))
    })
    await expect
      .poll(async () => JSON.stringify(await local(source.page)))
      .not.toBe(before.state)
    await expect.poll(() => failed).toBe(true)
    await readingPanel(source.page)
    await expect(source.page.getByTestId('skyanchor-toolbar')).toContainText(
      'Private sync failed',
    )
    await closeReadingPanel(source.page)
    assert.deepEqual(await cloud(), before)
    return {
      before,
      place: await local(source.page),
      state: await source.context.storageState(),
    }
  }
  async function continuedScrolling(source, previous) {
    let confirmedPlace = previous
    const samples = []
    for (const height of [790, 844, 810]) {
      await closeReadingPanel(source.page)
      await source.page.evaluate(() => {
        const row = [...document.querySelectorAll('[data-skyanchor-key]')].find(
          node => node.getBoundingClientRect().bottom > 200,
        )
        const link = row?.querySelector('a[href*="/post/"]')
        if (!link)
          throw new Error('Actual feed link required for touch reading')
        window.fixtureReadingContact = link
        link.dispatchEvent(new Event('touchstart', {bubbles: true}))
        link.dispatchEvent(
          new PointerEvent('pointercancel', {
            bubbles: true,
            pointerType: 'touch',
            pointerId: 19,
          }),
        )
        scrollBy(0, 43)
      })
      const before = await source.page.evaluate(() => ({
        width: innerWidth,
        height: innerHeight,
        y: scrollY,
      }))
      await source.page.setViewportSize({width: 390, height})
      await source.page.evaluate(async () => {
        await new Promise(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        )
        const before = scrollY
        scrollBy(0, 151)
        window.fixtureAutosaveMovement = {before, after: scrollY}
        window.fixtureReadingContact.dispatchEvent(
          new Event('touchend', {bubbles: true}),
        )
      })
      const after = await source.page.evaluate(async () => {
        await new Promise(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        )
        const bottom =
          document
            .querySelector('[data-testid="mobileHomeHeader"]')
            ?.getBoundingClientRect().bottom ?? 0
        const row = [...document.querySelectorAll('[data-skyanchor-key]')].find(
          node => node.getBoundingClientRect().bottom > bottom + 1,
        )
        return {
          width: innerWidth,
          height: innerHeight,
          y: scrollY,
          anchor: row?.dataset.skyanchorKey,
          offset: row?.getBoundingClientRect().top - bottom,
          movement: window.fixtureAutosaveMovement,
        }
      })
      report.continuousScrolling ??= {}
      report.continuousScrolling.latestViewportCase = {before, after}
      assert.equal(after.width, before.width)
      assert.notEqual(after.height, before.height)
      assert.ok(after.y > before.y)
      assert.equal(after.movement.after - after.movement.before, 151)
      assert.equal(after.y, after.movement.after)
      samples.push({before, after})
      report.continuousScrolling.inProgress = {
        samples,
        pendingConfirmation: true,
      }
      await expect.poll(() => source.page.evaluate(() => scrollY)).toBe(after.y)
      const next = await confirmed(source.page, confirmedPlace.revision)
      const actual = await source.page.evaluate(() => {
        const bottom =
          document
            .querySelector('[data-testid="mobileHomeHeader"]')
            ?.getBoundingClientRect().bottom ?? 0
        const row = [...document.querySelectorAll('[data-skyanchor-key]')].find(
          node => node.getBoundingClientRect().bottom > bottom + 1,
        )
        return {
          anchor: row?.dataset.skyanchorKey,
          offset: row?.getBoundingClientRect().top - bottom,
        }
      })
      assert.equal(actual.anchor, JSON.parse(next.state).anchor)
      assert.ok(Math.abs(actual.offset - JSON.parse(next.state).offset) <= 1)
      assert.equal(actual.anchor, after.anchor)
      assert.ok(Math.abs(actual.offset - after.offset) <= 2)
      assert.notEqual(next.state, confirmedPlace.state)
      await readingPanel(source.page)
      await expect(
        source.page.getByTestId('skyanchor-sharing-paused'),
      ).toHaveCount(0)
      await expect(
        source.page.getByTestId('skyanchor-source-state'),
      ).toContainText('Current local place confirmed shared')
      confirmedPlace = next
    }
    return {row: confirmedPlace, samples}
  }
  try {
    await verifyForegroundReading({
      desktopBrowser,
      phoneBrowser,
      mockUpstream,
      signIn,
      worker,
      report,
      entries,
    })
    await verifyReadingBoundaries({
      desktopBrowser,
      phoneBrowser,
      mockUpstream,
      signIn,
      worker,
      report,
      entries,
    })
    await verifyNativeTouchReading({
      desktopBrowser,
      mockUpstream,
      signIn,
      worker,
      report,
      entries,
    })
    assert.equal(await cloud(), null)
    const source = await fresh()
    await scrollReading(source.page, 1100)
    await expect.poll(() => local(source.page)).toBeTruthy()
    await readingAction(source.page, 'Connect private sync')
    let first = await confirmed(source.page, 0)
    await readingAction(source.page, 'Save my place')
    first = await confirmed(source.page, first.revision)
    const continuous = await continuedScrolling(source, first)
    first = continuous.row
    report.continuousScrolling = {
      samples: continuous.samples,
      everyGestureConfirmedWithoutAnotherSave: true,
    }
    await closeReadingPanel(source.page)
    await source.page.waitForTimeout(300)
    const putsBeforePassiveSource = puts.length
    await source.page.evaluate(() => scrollBy(0, 37))
    await readingPanel(source.page)
    await expect(
      source.page.getByTestId('skyanchor-sharing-paused'),
    ).toHaveCount(0)
    await expect(
      source.page.getByTestId('skyanchor-source-state'),
    ).toContainText('not yet confirmed shared')
    await source.page.waitForTimeout(1100)
    assert.deepEqual(await cloud(), first)
    assert.equal(
      puts.length,
      putsBeforePassiveSource,
      'Passive movement on an active source neither shares nor creates a false pause',
    )
    const restarted = await continuedScrolling(source, first)
    first = restarted.row
    report.continuousScrolling.afterPassiveSourceMovement = {
      samples: restarted.samples,
      noFalseSharingPause: true,
      passivePrivateWrites: 0,
      continuedByReadingWithoutSaveOrKeepMine: true,
    }
    await closeReadingPanel(source.page)
    const missed = await pending(source)
    await source.context.close()
    const reopened = await fresh(missed.state)
    let recovered = await confirmed(reopened.page, first.revision)
    assert.deepEqual(JSON.parse(recovered.state), missed.place)
    assert.equal(recovered.device, first.device)
    assert.ok(recovered.updated >= first.updated)
    await readingPanel(reopened.page)
    await expect(
      reopened.page.getByTestId('skyanchor-running-build'),
    ).toContainText(build.head.slice(0, 7))
    await expect(
      reopened.page.getByTestId('skyanchor-source-state'),
    ).toContainText('Current local place confirmed shared')
    await expect(
      reopened.page.getByTestId('skyanchor-reading-button'),
    ).not.toContainText('Not syncing')
    await closeReadingPanel(reopened.page)
    const coldReading = await continuedScrolling(reopened, recovered)
    recovered = coldReading.row
    report.continuousScrolling.afterColdReopen = {
      samples: coldReading.samples,
      everyGestureConfirmedWithoutSaveOrKeepMine: true,
    }
    delete report.continuousScrolling.inProgress

    const conflict = await pending(reopened)
    await reopened.context.close()
    const other = await fresh()
    await readingAction(other.page, 'Connect private sync')
    await expect(
      other.page.getByRole('button', {name: 'Keep mine', exact: true}),
    ).toBeEnabled()
    await readingAction(other.page, 'Keep mine')
    const newer = await confirmed(other.page, recovered.revision)
    await other.context.close()
    const blocked = await fresh(conflict.state)
    await readingPanel(blocked.page)
    await expect(
      blocked.page.getByRole('button', {name: 'Save my place', exact: true}),
    ).toBeEnabled()
    await expect(
      blocked.page.getByTestId('skyanchor-sharing-paused'),
    ).toBeVisible()
    await closeReadingPanel(blocked.page)
    await expect(
      blocked.page.getByTestId('skyanchor-reading-button'),
    ).toContainText('Not syncing')
    const pausedButton = await blocked.page
      .getByTestId('skyanchor-reading-button')
      .boundingBox()
    assert.ok(pausedButton.width >= 44 && pausedButton.height >= 44)
    assert.ok(pausedButton.x >= 0 && pausedButton.x + pausedButton.width <= 391)
    await scrollReading(blocked.page, 83)
    await blocked.page.waitForTimeout(1200)
    assert.deepEqual(
      await cloud(),
      newer,
      'Restarted pending reading cannot overwrite a newer writer',
    )
    assert.deepEqual(errors, [])
    assert.equal(expectedFailures.length, 2)
    report.readingContinuity = {
      initialRevision: first.revision,
      resumedRevision: recovered.revision,
      unchangedDevice: recovered.device === first.device,
      exactPendingPlaceSharedAfterColdProcess: true,
      noAdditionalInputSaveOrKeepMineDuringRecovery: true,
      newerWriterRevision: newer.revision,
      newerWriterPreservedAfterRestartAndReading: true,
      visiblePausedLabelOutsidePanel: true,
      controlledSaveFailures: expectedFailures.length,
      errors,
    }
    report.checks.push(
      'Phone WebKit: actual deliberate unsent reading survives complete browser-context loss and shares against its exact unchanged acknowledged CAS baseline without more input; a newer writer instead remains byte-identical and Not syncing is visible outside the panel.',
    )
  } finally {
    for (const context of contexts) await context.close()
  }
}
