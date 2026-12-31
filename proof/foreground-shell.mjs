import assert from 'node:assert/strict'
import {devices, expect} from '@playwright/test'
import {scrollReading} from './reading-panel.mjs'
import {installViewportFixture} from './viewport.mjs'

export async function verifyForegroundShell({
  desktopBrowser,
  phoneBrowser,
  mockUpstream,
  signIn,
  origin,
  report,
}) {
  await Promise.all(
    [
      ['Phone-sized Chromium', desktopBrowser, 'did:plc:' + 'shella'.repeat(4)],
      ['Phone-sized WebKit', phoneBrowser, 'did:plc:' + 'shellb'.repeat(4)],
    ].map(async ([browserName, browser, ownerDid]) => {
      const context = await browser.newContext({
        ...(browser === phoneBrowser
          ? devices['iPhone 13']
          : {
              viewport: {width: 390, height: 844},
              isMobile: true,
              hasTouch: true,
            }),
        ignoreHTTPSErrors: true,
        serviceWorkers: 'block',
      })
      await context.addInitScript(installViewportFixture)
      await mockUpstream(context, ownerDid)
      const page = await context.newPage()
      try {
        await signIn(page, 'reader.test')
        const footer = page.getByTestId('mobileBottomBar')
        const compose = page.getByTestId('composeFAB')
        const arrow = page.getByTestId('loadLatestBtn')
        await expect(compose).toBeVisible()
        await expect(arrow).toBeVisible()
        await page.waitForTimeout(1800)
        const standaloneBefore = await page.evaluate(() => ({
          y: scrollY,
          places: Object.fromEntries(
            Object.entries(localStorage).filter(([key]) =>
              /^skyanchor:(following|return|revision|historic-local|sharing)/.test(
                key,
              ),
            ),
          ),
        }))
        await page.evaluate(() => {
          Object.defineProperty(navigator, 'standalone', {
            configurable: true,
            value: true,
          })
          window.fixtureViewport({height: 430, offsetTop: 25, scale: 1})
          dispatchEvent(new Event('pageshow'))
          document.dispatchEvent(new Event('visibilitychange'))
        })
        await expect
          .poll(() =>
            footer.evaluate(node =>
              Math.abs(node.getBoundingClientRect().bottom - innerHeight),
            ),
          )
          .toBeLessThanOrEqual(2)
        await page.waitForTimeout(1700)
        assert.ok(
          await footer.evaluate(
            node =>
              Math.abs(node.getBoundingClientRect().bottom - innerHeight) <= 2,
          ),
        )
        assert.deepEqual(
          await page.evaluate(() => ({
            y: scrollY,
            places: Object.fromEntries(
              Object.entries(localStorage).filter(([key]) =>
                /^skyanchor:(following|return|revision|historic-local|sharing)/.test(
                  key,
                ),
              ),
            ),
          })),
          standaloneBefore,
        )
        report.measurements.push({
          browser: browserName,
          name: 'Installed-app reopen ignores persistently stale keyboard-sized visual viewport',
          footerBottom: await footer.evaluate(
            node => node.getBoundingClientRect().bottom,
          ),
          layoutViewport: await page.evaluate(() => innerHeight),
          staleVisualHeight: 430,
        })
        await page.evaluate(() => {
          delete navigator.standalone
          window.fixtureViewport(undefined)
          dispatchEvent(new Event('pageshow'))
        })
        const saved = () =>
          page.evaluate(() => ({
            y: scrollY,
            places: Object.fromEntries(
              Object.entries(localStorage).filter(([key]) =>
                /^skyanchor:(following|return|revision|historic-local)/.test(
                  key,
                ),
              ),
            ),
          }))
        const geometry = () =>
          page.evaluate(() => {
            const rect = id =>
              document
                .querySelector(`[data-testid="${id}"]`)
                .getBoundingClientRect()
            const footer = rect('mobileBottomBar')
            const style = getComputedStyle(
              document.querySelector('[data-testid="mobileBottomBar"]'),
            )
            return {
              footerTop: footer.top,
              footerBottom: footer.bottom,
              composeBottom: rect('composeFAB').bottom,
              arrowBottom: rect('loadLatestBtn').bottom,
              visibleBottom: visualViewport.offsetTop + visualViewport.height,
              appliedBottom: style.bottom,
              transform: style.transform,
              rootHeight: document.documentElement.clientHeight,
              viewportTop: visualViewport.offsetTop,
              viewportHeight: visualViewport.height,
            }
          })
        await scrollReading(page, 180)
        await expect
          .poll(async () => Object.keys((await saved()).places).length)
          .toBeGreaterThan(0)
        await page.evaluate(
          () =>
            new Promise(resolve =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        )
        for (const drift of [244, 112, 360, 28, -70, 0]) {
          const before = await saved()
          const displaced = await page.evaluate(drift => {
            const footer = document.querySelector(
              '[data-testid="mobileBottomBar"]',
            )
            const compose = document.querySelector(
              '[data-testid="composeFAB"]',
            ).parentElement
            const arrow = document.querySelector(
              '[data-testid="loadLatestBtn"]',
            )
            for (const node of [footer, compose, arrow])
              node.style.marginBottom = `${drift}px`
            const measured = {
              bottom: footer.getBoundingClientRect().bottom,
              visibleBottom: visualViewport.offsetTop + visualViewport.height,
            }
            dispatchEvent(new Event('scroll'))
            return measured
          }, drift)
          if (drift === 244)
            assert.ok(
              Math.abs(displaced.visibleBottom - displaced.bottom - drift) <= 2,
              'The painted shell must first reproduce the screenshot-sized gap',
            )
          await expect
            .poll(async () => {
              const current = await geometry()
              return Math.max(
                Math.abs(current.footerBottom - current.visibleBottom),
                Math.abs(current.footerTop - current.composeBottom - 16),
                Math.abs(current.footerTop - current.arrowBottom - 16),
              )
            })
            .toBeLessThanOrEqual(2)
          assert.deepEqual(
            await saved(),
            before,
            'Correcting a painted fixed-layer displacement cannot scroll or save',
          )
          report.measurements.push({
            browser: browserName,
            name: 'Painted fixed shell baseline differs from inert probe',
            drift,
            displaced,
            corrected: await geometry(),
          })
        }
        await page.evaluate(() => {
          const compose = document.querySelector(
            '[data-testid="composeFAB"]',
          ).parentElement
          for (const node of [
            document.querySelector('[data-testid="mobileBottomBar"]'),
            compose,
            document.querySelector('[data-testid="loadLatestBtn"]'),
          ])
            node.style.removeProperty('margin-bottom')
          dispatchEvent(new Event('scroll'))
        })
        for (const drift of [64, 112, 28, 0]) {
          await page.evaluate(drift => {
            const root = document.documentElement
            window.fixtureOriginalClientHeight ??= root.clientHeight
            Object.defineProperty(root, 'clientHeight', {
              configurable: true,
              get: () => window.fixtureOriginalClientHeight + drift,
            })
            scrollBy(0, drift > 28 ? 100 : -100)
            dispatchEvent(new Event('scroll'))
          }, drift)
          await expect
            .poll(async () => {
              const current = await geometry()
              return Math.abs(current.footerBottom - current.visibleBottom)
            })
            .toBeLessThanOrEqual(2)
          const current = await geometry()
          assert.ok(
            Math.abs(current.footerTop - current.composeBottom - 16) <= 2,
          )
          assert.ok(Math.abs(current.footerTop - current.arrowBottom - 16) <= 2)
          report.measurements.push({
            browser: browserName,
            name: 'Phone WebKit stale root height while scrolling',
            drift,
            geometry: current,
          })
        }
        await page.evaluate(() => {
          delete document.documentElement.clientHeight
          scrollTo(0, 0)
          dispatchEvent(new Event('scroll'))
        })
        await page.waitForTimeout(400)
        const afterScrolling = await saved()
        for (const [name, height] of [
          ['collapsed footer measurement', 0],
          ['stale tall footer measurement', 360],
        ]) {
          await page.waitForTimeout(1800)
          await footer.evaluate((node, height) => {
            // Reproduce a stale native onLayout report without changing the real footer.
            node.__reactLayoutHandler({nativeEvent: {layout: {height}}})
          }, height)
          await page.waitForTimeout(100)
          const stale = await geometry()
          assert.ok(
            Math.abs(stale.footerTop - stale.composeBottom - 16) > 20,
            'The fixture must first reproduce the displaced button',
          )
          await page.evaluate(() => {
            dispatchEvent(new Event('focus'))
            dispatchEvent(new Event('pageshow'))
            document.dispatchEvent(new Event('visibilitychange'))
          })
          await expect
            .poll(
              async () => {
                const actual = await geometry()
                return Math.max(
                  Math.abs(actual.footerTop - actual.composeBottom - 16),
                  Math.abs(actual.footerTop - actual.arrowBottom - 16),
                )
              },
              {timeout: 3000},
            )
            .toBeLessThanOrEqual(2)
          assert.deepEqual(
            await saved(),
            afterScrolling,
            'Foreground geometry must not save or scroll the feed',
          )
          report.measurements.push({
            browser: browserName,
            name: `Phone WebKit ${name}`,
            stale,
            recovered: await geometry(),
          })
        }

        for (const [name, height, offsetTop] of [
          ['late keyboard-sized viewport', 430, 25],
          ['late expanded viewport', 914, 20],
        ]) {
          await page.evaluate(
            ({height, offsetTop}) => {
              window.fixtureViewport({height, offsetTop, scale: 1})
            },
            {height, offsetTop},
          )
          await page.waitForTimeout(100)
          await page.evaluate(() => {
            dispatchEvent(new Event('pageshow'))
            document.dispatchEvent(new Event('visibilitychange'))
            // iOS may update its metrics after the foreground event without another resize.
            setTimeout(() => window.fixtureViewportSilent(undefined), 180)
          })
          await expect
            .poll(
              async () => {
                const actual = await geometry()
                return Math.max(
                  Math.abs(actual.footerBottom - actual.visibleBottom),
                  Math.abs(actual.footerTop - actual.composeBottom - 16),
                  Math.abs(actual.footerTop - actual.arrowBottom - 16),
                )
              },
              {timeout: 3000},
            )
            .toBeLessThanOrEqual(2)
          await page.waitForTimeout(450)
          const actual = await geometry()
          report.measurements.push({
            browser: browserName,
            name: `${name} settled geometry`,
            actual,
          })
          assert.ok(Math.abs(actual.footerBottom - actual.visibleBottom) <= 2)
          assert.deepEqual(await saved(), afterScrolling)
          report.measurements.push({
            browser: browserName,
            name: `Phone WebKit ${name}`,
            recovered: await geometry(),
          })
        }
        await compose.click()
        const dialog = page.getByTestId('composePostView')
        await expect(dialog).toBeVisible()
        await dialog.getByRole('button', {name: 'Cancel', exact: true}).click()
        await expect(dialog).toHaveCount(0)
        await expect(arrow.getByRole('button')).toBeVisible()
        await page
          .locator('[data-skyanchor-key] a[href*="/post/"]')
          .first()
          .click()
        await expect(
          page.getByRole('button', {name: 'Compose reply', exact: true}),
        ).toBeVisible()
        await page
          .getByRole('button', {name: 'Compose reply', exact: true})
          .evaluate(node => {
            let fixed = node
            while (fixed && getComputedStyle(fixed).position !== 'fixed')
              fixed = fixed.parentElement
            if (!fixed)
              throw new Error('Thread reply prompt must have a fixed host')
            fixed.dataset.fixtureThreadCompose = 'true'
          })
        const threadGeometry = () =>
          page.evaluate(() => {
            const prompt = document.querySelector(
              '[data-fixture-thread-compose]',
            )
            const footer = document.querySelector(
              '[data-testid="mobileBottomBar"]',
            )
            const transform = getComputedStyle(footer).transform
            return {
              promptBottom: prompt.getBoundingClientRect().bottom,
              footerTop: footer.getBoundingClientRect().top,
              footerBottom: footer.getBoundingClientRect().bottom,
              footerTranslation:
                transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42,
              viewportBottom: visualViewport.offsetTop + visualViewport.height,
              y: scrollY,
            }
          })
        for (const drift of [244, 112, 0]) {
          await scrollReading(page, drift ? 83 : -83)
          const before = await saved()
          await page.evaluate(drift => {
            for (const node of [
              document.querySelector('[data-fixture-thread-compose]'),
              document.querySelector('[data-testid="mobileBottomBar"]'),
            ])
              node.style.marginBottom = `${drift}px`
            dispatchEvent(new Event('scroll'))
          }, drift)
          await expect
            .poll(async () => {
              const current = await threadGeometry()
              return Math.max(
                Math.abs(
                  current.promptBottom -
                    Math.min(current.footerTop, current.viewportBottom),
                ),
                Math.abs(
                  current.footerBottom -
                    current.footerTranslation -
                    current.viewportBottom,
                ),
              )
            })
            .toBeLessThanOrEqual(2)
          assert.deepEqual(await saved(), before)
          report.threadComposeGeometry ??= []
          report.threadComposeGeometry.push({
            browser: browserName,
            drift,
            geometry: await threadGeometry(),
          })
        }
        report.checks.push(
          `${browserName} remeasures the painted fixed baseline, stale low/high onLayout reports and late silent visual-viewport restoration; footer reaches the actual visual bottom and both buttons settle 16px above navigation within 2px without changing scroll or reading bytes. Controlled geometry/lifecycle, not physical iOS acceptance.`,
        )
      } finally {
        await context.close()
      }
    }),
  )
}
