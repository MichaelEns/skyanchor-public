import assert from 'node:assert/strict'
import {devices, expect} from '@playwright/test'

import {
  closeReadingPanel,
  readingPanel,
  scrollReading,
} from './reading-panel.mjs'

export async function verifyJumpUndo({
  desktopBrowser,
  phoneBrowser,
  mockUpstream,
  signIn,
  worker,
  report,
  entries,
  installViewportFixture,
}) {
  for (const [index, browser] of [desktopBrowser, phoneBrowser].entries()) {
    const did = index
      ? 'did:plc:iiiiiiiiiiiiiiiiiiiiiiii'
      : 'did:plc:hhhhhhhhhhhhhhhhhhhhhhhh'
    const context = await browser.newContext({
      viewport: index ? {width: 390, height: 844} : {width: 1280, height: 900},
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
    const errors = []
    const writes = []
    try {
      if (index) await context.addInitScript(installViewportFixture)
      const controls = await mockUpstream(context, did)
      controls.setTimeline([...entries])
      const page = await context.newPage()
      page.on('pageerror', error => errors.push(error.message))
      page.on('request', request => {
        const url = new URL(request.url())
        if (
          url.pathname.startsWith('/api/skyanchor/') &&
          request.method() !== 'GET'
        )
          writes.push({path: url.pathname, method: request.method()})
      })
      await signIn(page)
      await page.getByTestId('skyanchor-reading-button').waitFor()
      const measure = () =>
        page.evaluate(did => {
          const bottom =
            document
              .querySelector('[data-testid="mobileHomeHeader"]')
              ?.getBoundingClientRect().bottom ?? 0
          const rows = [...document.querySelectorAll('[data-skyanchor-key]')]
          const row = rows.find(
            node => node.getBoundingClientRect().bottom > bottom + 1,
          )
          const snapshot = JSON.parse(
            localStorage.getItem('skyanchor:following:v1:' + did),
          )
          return {
            key: row?.dataset.skyanchorKey,
            offset: row ? row.getBoundingClientRect().top - bottom : null,
            y: scrollY,
            place: snapshot?.place,
            previousReturn: localStorage.getItem('skyanchor:return:v1:' + did),
            jump: localStorage.getItem('skyanchor:jump-return:v1:' + did),
            lateUndoLayout: window.fixtureUndoLateLayout,
          }
        }, did)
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
        clock: await worker.db
          .prepare('SELECT revision, nonce FROM clock WHERE id = 1')
          .first(),
      })
      await scrollReading(page, 1800)
      await expect
        .poll(async () => {
          const current = await measure()
          return (
            current.key === current.place?.anchor &&
            Math.abs(current.offset - current.place.offset) <= 1
          )
        })
        .toBe(true)
      /*
       * Seed an independently retained legacy Return from an actual saved
       * window, then move elsewhere before the browser-owned jump.
       */
      await page.evaluate(did => {
        const snapshot = JSON.parse(
          localStorage.getItem('skyanchor:following:v1:' + did),
        )
        localStorage.setItem(
          'skyanchor:return:v1:' + did,
          JSON.stringify({version: 1, snapshot}),
        )
      }, did)
      const protectedCloud = await cloud()
      for (const behavior of ['instant', 'smooth', 'elastic', 'resized']) {
        await scrollReading(page, 1800)
        await expect
          .poll(async () => {
            const current = await measure()
            return (
              current.y > innerHeightFor(index) &&
              current.key === current.place?.anchor &&
              Math.abs(current.offset - current.place.offset) <= 1
            )
          })
          .toBe(true)
        await page.waitForTimeout(300)
        const before = await measure()
        if (behavior === 'elastic') {
          await page.evaluate(() => {
            scrollTo({top: 0, behavior: 'instant'})
            const descriptor = Object.getOwnPropertyDescriptor(
              window,
              'scrollY',
            )
            Object.defineProperty(window, 'scrollY', {
              configurable: true,
              get: () => -40,
            })
            try {
              dispatchEvent(new Event('scroll'))
            } finally {
              if (descriptor)
                Object.defineProperty(window, 'scrollY', descriptor)
              else delete window.scrollY
            }
            dispatchEvent(new Event('scroll'))
          })
        } else if (behavior === 'resized') {
          await page.evaluate(() => {
            const start = scrollY
            scrollTo({top: 500, behavior: 'instant'})
            const intermediate = scrollY
            if (intermediate <= 1 || intermediate >= start)
              throw new Error(
                'Resize fixture requires real intermediate upward travel',
              )
            dispatchEvent(new Event('scroll'))
            dispatchEvent(new Event('resize'))
            window.fixtureJumpResizeMeasurements = {
              start,
              intermediate,
              afterResize: scrollY,
            }
            scrollTo({top: 0, behavior: 'instant'})
          })
        } else {
          await page.evaluate(
            behavior => window.scrollTo({top: 0, behavior}),
            behavior,
          )
        }
        await expect
          .poll(() => page.evaluate(() => scrollY), {
            timeout: 15000,
            message: `${index ? 'phone' : 'desktop'} ${behavior} jump from y=${before.y}`,
          })
          .toBeLessThanOrEqual(1)
        const resize =
          behavior === 'resized'
            ? await page.evaluate(() => window.fixtureJumpResizeMeasurements)
            : undefined
        if (behavior === 'resized') {
          assert.ok(resize, 'Resize sequence must actually execute')
          assert.ok(resize.start > innerHeightFor(index))
          assert.equal(resize.intermediate, 500)
          assert.equal(resize.afterResize, resize.intermediate)
        }
        const undo = page.getByTestId('skyanchor-undo-jump')
        await expect(undo).toBeVisible({timeout: 15000})
        const clearance = index
          ? await page.evaluate(() => {
              const notice = document
                .querySelector('[data-testid="skyanchor-resume-result"]')
                .getBoundingClientRect()
              const fab = document
                .querySelector('[data-testid="composeFAB"]')
                .getBoundingClientRect()
              return {
                horizontalOverlap:
                  notice.left < fab.right && notice.right > fab.left,
                gap: fab.top - notice.bottom,
                composeHitTarget: !!document
                  .elementFromPoint(
                    fab.left + fab.width / 2,
                    fab.top + fab.height / 2,
                  )
                  ?.closest('[data-testid="composeFAB"]'),
              }
            })
          : undefined
        report.jumpUndoMeasurements ??= []
        report.jumpUndoMeasurements.push({
          browser: index,
          behavior,
          clearance,
          resize,
        })
        if (index) {
          assert.ok(
            !clearance.horizontalOverlap || clearance.gap >= 14,
            `Undo notice must remain16px above floating actions within2px: ${JSON.stringify(clearance)}`,
          )
          assert.equal(clearance.composeHitTarget, true)
        }
        const jumped = await measure()
        assert.deepEqual(JSON.parse(jumped.jump).snapshot.place, before.place)
        assert.equal(jumped.previousReturn, before.previousReturn)
        assert.deepEqual(await cloud(), protectedCloud)
        if (behavior === 'instant') {
          await page.reload()
          await page.getByTestId('skyanchor-reading-button').waitFor()
          await expect(undo).toBeVisible()
        } else {
          await page
            .getByRole('button', {
              name: 'Dismiss reading-place result',
              exact: true,
            })
            .click()
          await expect(undo).toHaveCount(0)
          const panel = await readingPanel(page)
          const panelUndo = panel.getByRole('button', {
            name: 'Undo jump to top',
            exact: true,
          })
          await expect(panelUndo).toBeInViewport()
          if (behavior === 'resized')
            await page.evaluate(
              ({place, did}) => {
                const started = Date.now()
                window.fixtureUndoLateLayout = undefined
                const observe = () => {
                  if (Date.now() - started > 5000) {
                    window.fixtureUndoLateLayout = {timedOut: true}
                    return
                  }
                  const bottom =
                    document
                      .querySelector('[data-testid="mobileHomeHeader"]')
                      ?.getBoundingClientRect().bottom ?? 0
                  const row = [
                    ...document.querySelectorAll('[data-skyanchor-key]'),
                  ].find(node => node.dataset.skyanchorKey === place.anchor)
                  if (
                    row &&
                    Math.abs(
                      row.getBoundingClientRect().top - bottom - place.offset,
                    ) <= 2
                  ) {
                    requestAnimationFrame(() => {
                      const before = scrollY
                      const checkpointPresent =
                        localStorage.getItem(
                          'skyanchor:jump-return:v1:' + did,
                        ) !== null
                      scrollBy(0, 3)
                      dispatchEvent(new Event('scroll'))
                      window.fixtureUndoLateLayout = {
                        before,
                        after: scrollY,
                        checkpointPresent,
                      }
                    })
                    return
                  }
                  requestAnimationFrame(observe)
                }
                requestAnimationFrame(observe)
              },
              {place: before.place, did},
            )
          await panelUndo.click()
          await expect(page.getByTestId('skyanchor-toolbar')).toHaveCount(0)
        }
        if (behavior === 'instant') {
          if (index) await undo.tap()
          else await undo.click()
        }
        await expect
          .poll(async () => {
            const restored = await measure()
            return (
              restored.key === before.key &&
              Math.abs(restored.offset - before.offset) <= 2 &&
              (behavior !== 'resized' ||
                (restored.lateUndoLayout?.after -
                  restored.lateUndoLayout?.before ===
                  3 &&
                  restored.lateUndoLayout?.checkpointPresent))
            )
          })
          .toBe(true)
        if (behavior === 'resized') {
          const lateLayout = await page.evaluate(
            () => window.fixtureUndoLateLayout,
          )
          assert.ok(lateLayout, 'Late Undo layout sequence must execute')
          assert.equal(lateLayout.after - lateLayout.before, 3)
          report.jumpUndoMeasurements.at(-1).lateUndoLayout = lateLayout
        }
        await expect.poll(async () => (await measure()).jump).toBeNull()
        const restored = await measure()
        assert.equal(restored.previousReturn, before.previousReturn)
        assert.equal(restored.place.anchor, before.place.anchor)
        assert.ok(Math.abs(restored.place.offset - before.place.offset) <= 1)
        await page.waitForTimeout(1200)
        const settled = await measure()
        assert.equal(settled.key, before.key)
        assert.ok(Math.abs(settled.offset - before.offset) <= 2)
        assert.deepEqual(await cloud(), protectedCloud)
        report.checks.push(
          `${index ? 'Phone WebKit' : 'Chromium'} ${behavior} browser-owned top jump: exact durable pre-jump place, visible Undo, ${behavior === 'instant' ? 'cold reopen' : 'dismiss then Reading place recovery'}, <=2px return and unchanged independent Return/cloud/history/clock${index ? ', notice leaves16px action clearance and native Compose hit target' : ', desktop has no floating Compose control'}`,
        )
        await closeReadingPanel(page)
      }
      assert.deepEqual(writes, [])
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  }
}

function innerHeightFor(index) {
  return index ? 844 : 900
}
