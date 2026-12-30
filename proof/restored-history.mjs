import assert from 'node:assert/strict'
import {devices, expect} from '@playwright/test'
import {
  closeReadingPanel,
  readingAction,
  readingPanel,
  scrollReading,
} from './reading-panel.mjs'

export async function verifyRestoredHistory({
  desktopBrowser,
  phoneBrowser,
  mockUpstream,
  signIn,
  origin,
  worker,
  report,
  post,
  installViewportFixture,
}) {
  for (const [name, browser, options, did] of [
    [
      'Phone WebKit',
      phoneBrowser,
      devices['iPhone 13'],
      'did:plc:' + 'oldphone'.repeat(3),
    ],
    [
      'Chromium',
      desktopBrowser,
      {viewport: {width: 1280, height: 900}},
      'did:plc:' + 'olddeskt'.repeat(3),
    ],
  ]) {
    const contexts = []
    const pages = []
    const controls = []
    const failures = []
    const progressWrites = []
    let receiving = false
    const now = Date.now()
    const timedPost = (number, age) => {
      const value = post(number)
      const time = new Date(now - age * 60_000).toISOString()
      return {
        ...value,
        indexedAt: time,
        record: {...value.record, createdAt: time},
      }
    }
    const history = Array.from({length: 120}, (_, i) => ({
      post: timedPost(8000 + i, 1440 + i),
    }))
    const newer = Array.from({length: 330}, (_, i) => ({
      post: timedPost(9000 + i, i * 4),
    }))
    const target = history[29].post.uri
    const measure = page =>
      page.evaluate(() => {
        const header = document.querySelector(
          '[data-testid="mobileHomeHeader"]',
        )
        const bottom = header?.getBoundingClientRect().bottom ?? 0
        const nodes = [
          ...document.querySelectorAll('[data-skyanchor-key]'),
        ].filter(node => node.getClientRects().length)
        const node = nodes.find(
          node => node.getBoundingClientRect().bottom > bottom + 1,
        )
        return {
          anchor: node?.dataset.skyanchorKey,
          offset: node ? node.getBoundingClientRect().top - bottom : null,
          rows: nodes.map(node => node.dataset.skyanchorKey),
        }
      })
    const local = page =>
      page.evaluate(
        did =>
          JSON.parse(localStorage.getItem('skyanchor:following:v1:' + did))
            ?.place,
        did,
      )
    const cloud = async () => ({
      place: await worker.db
        .prepare("SELECT * FROM places WHERE did = ? AND feed = 'following'")
        .bind(did)
        .first(),
      clock: await worker.db
        .prepare('SELECT revision, nonce FROM clock WHERE id = 1')
        .first(),
      history: await worker.db
        .prepare(
          'SELECT * FROM reading_history WHERE did = ? ORDER BY revision',
        )
        .bind(did)
        .all()
        .then(result => result.results),
    })
    const assertPlace = async (page, place) => {
      await expect
        .poll(async () => (await measure(page)).anchor)
        .toBe(place.anchor)
      await expect
        .poll(async () => Math.abs((await measure(page)).offset - place.offset))
        .toBeLessThanOrEqual(2)
    }
    try {
      for (let i = 0; i < 2; i++) {
        const context = await browser.newContext({
          ...options,
          ignoreHTTPSErrors: true,
          serviceWorkers: 'block',
        })
        contexts.push(context)
        if (name === 'Phone WebKit') {
          await context.addInitScript(installViewportFixture)
          await context.addInitScript(() =>
            Object.defineProperty(navigator, 'platform', {get: () => 'iPhone'}),
          )
        }
        controls.push(await mockUpstream(context, did))
        controls[i].setTimeline(history)
        const page = await context.newPage()
        pages.push(page)
        page.on('pageerror', error => failures.push(error.message))
        if (i === 1)
          page.on('request', request => {
            if (
              receiving &&
              request.method() === 'PUT' &&
              new URL(request.url()).pathname === '/api/skyanchor/place'
            )
              progressWrites.push(request.url())
          })
      }
      const [source, destination] = pages
      await source.bringToFront()
      await signIn(source)
      const targetPrefix = history[31].post.uri + '|'
      const historyIndex = new Map(
        history.map((item, idx) => [item.post.uri, idx]),
      )
      await expect
        .poll(
          async () => {
            const {rows} = await measure(source)
            if (rows.some(key => key.startsWith(targetPrefix))) return true
            const indices = rows
              .map(key => historyIndex.get(key.split('|')[0]))
              .filter(idx => idx !== undefined)
            const direction =
              indices.length && Math.min(...indices) > 31 ? -600 : 600
            await source.evaluate(step => scrollBy(0, step), direction)
            return false
          },
          {timeout: 20000, intervals: [300]},
        )
        .toBe(true)
      const delta = await source.evaluate(uri => {
        const row = [...document.querySelectorAll('[data-skyanchor-key]')].find(
          node => node.dataset.skyanchorKey.startsWith(uri + '|'),
        )
        if (!row)
          throw new Error(
            'The saved target must be loaded through the real feed',
          )
        return (
          row.getBoundingClientRect().top -
          (document
            .querySelector('[data-testid="mobileHomeHeader"]')
            ?.getBoundingClientRect().bottom ?? 0) +
          25
        )
      }, target)
      await scrollReading(source, delta)
      await expect
        .poll(async () =>
          (await local(source))?.anchor.startsWith(target + '|'),
        )
        .toBe(true)
      const saved = await local(source)
      await readingAction(source, 'Connect private sync')
      await readingAction(source, 'Save my place')
      await expect(await readingPanel(source)).toContainText(
        'Current local place confirmed shared',
      )
      await closeReadingPanel(source)
      const before = await cloud()
      assert.equal(before.place.state, JSON.stringify(saved))
      for (const control of controls)
        control.setTimeline([...newer, ...history])
      await destination.bringToFront()
      await signIn(destination)
      const destinationURL = destination.url()
      receiving = true
      await readingAction(destination, 'Connect private sync')
      await readingAction(destination, 'Resume other device')
      await assertPlace(destination, saved)
      await expect
        .poll(async () =>
          (await measure(destination)).rows.some(key =>
            key.startsWith(history[30].post.uri + '|'),
          ),
        )
        .toBe(true)
      await expect
        .poll(async () => JSON.stringify(await local(destination)))
        .toBe(JSON.stringify(saved))
      assert.deepEqual(await local(destination), saved)
      assert.deepEqual(await cloud(), before)
      await destination
        .locator('[data-skyanchor-key]')
        .filter({visible: true})
        .evaluateAll(nodes => {
          const header =
            document
              .querySelector('[data-testid="mobileHomeHeader"]')
              ?.getBoundingClientRect().bottom ?? 0
          const row = nodes.find(node => {
            const box = node.getBoundingClientRect()
            return box.top >= header && box.bottom < innerHeight - 100
          })
          const link = row?.querySelector('a[href*="/post/"]')
          if (!link) throw new Error('A real visible post link is required')
          link.click()
        })
      await destination.waitForURL(/\/post\//)
      await destination.goBack()
      await destination.waitForURL(destinationURL)
      await assertPlace(destination, saved)
      const reloaded = destination.waitForResponse(
        response =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/skyanchor/session',
      )
      await destination.reload()
      await assertPlace(destination, saved)
      assert.equal((await reloaded).status(), 200)
      const durable = await local(destination)
      assert.equal(durable.anchor, saved.anchor)
      assert.ok(Math.abs(durable.offset - saved.offset) <= 1)
      const last = await destination
        .locator('[data-skyanchor-key]')
        .last()
        .getAttribute('data-skyanchor-key')
      await destination.waitForTimeout(350)
      for (let attempt = 0; attempt < 16; attempt++) {
        if (
          (await measure(destination)).rows.some(key =>
            key.startsWith(history[60].post.uri + '|'),
          )
        )
          break
        await destination.evaluate(() => scrollBy(0, 1500))
        await destination.waitForTimeout(300)
      }
      await expect
        .poll(
          async () =>
            (await measure(destination)).rows.some(key =>
              key.startsWith(history[60].post.uri + '|'),
            ),
          {timeout: 15000},
        )
        .toBe(true)
      const rows = (await measure(destination)).rows
      const start = history.findIndex(item =>
        rows[0].startsWith(item.post.uri + '|'),
      )
      assert.ok(start >= 0)
      assert.deepEqual(
        rows.map(key => key.split('|')[0]),
        history.slice(start, start + rows.length).map(item => item.post.uri),
      )
      assert.ok(
        controls[1].timelineRequests.some(request => request.index > 120),
      )
      assert.deepEqual(await cloud(), before)
      assert.deepEqual(
        progressWrites,
        [],
        'Receiving and passive pagination do not grant sharing authority',
      )
      assert.deepEqual(failures, [])
      report.measurements.push({
        name: `${name} day-old saved history`,
        saved,
        cachedTailBeforeOlderFetch: last,
        loadedRows: rows.length,
        currentHistoryRequests: controls[1].timelineRequests.length,
        contiguousOlderHistory: true,
      })
      report.checks.push(
        `${name}: real shared page-end occurrence receives an older neighbor; item/Back and cold reopen retain exact placement, and an aged cache beyond four head pages continues older history without skipped occurrences or cloud progress writes.`,
      )
      receiving = false
      for (const page of pages) {
        await page.bringToFront()
        await page.goto(origin + '/settings')
        await page
          .getByRole('button', {name: 'Sign out', exact: true})
          .first()
          .click()
        await page.getByText('Sign out?', {exact: true}).waitFor()
        await page
          .getByRole('button', {name: 'Sign out', exact: true})
          .last()
          .click()
      }
      await expect
        .poll(
          async () =>
            (
              await worker.db
                .prepare('SELECT COUNT(*) AS count FROM sessions WHERE did = ?')
                .bind(did)
                .first()
            ).count,
        )
        .toBe(0)
    } finally {
      for (const context of contexts) await context.close()
    }
  }
}
