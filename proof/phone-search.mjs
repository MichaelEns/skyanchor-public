import assert from 'node:assert/strict'
import {devices, expect} from '@playwright/test'

export async function verifyPhoneSearch({
  phoneBrowser,
  mockUpstream,
  signIn,
  origin,
  report,
}) {
  for (const scale of ['0', '-1', '1']) {
    const context = await phoneBrowser.newContext({
      ...devices['iPhone 13'],
      ignoreHTTPSErrors: true,
      serviceWorkers: 'block',
    })
    let page
    const activations = []
    try {
      await context.addInitScript(scale => {
        localStorage.setItem(
          'bsky_device\\fontScale',
          JSON.stringify({data: scale}),
        )
      }, scale)
      await mockUpstream(context, 'did:plc:' + 'search'.repeat(4))
      page = await context.newPage()
      page.on('framenavigated', frame => {
        if (frame === page.mainFrame())
          activations.push({event: 'navigation', url: frame.url()})
      })
      await signIn(page, 'reader.test')
      await page.goto(origin + '/search')
      const input = page.getByTestId('searchScreenInput')
      await expect(input).toBeVisible()
      const fontSize = await input.evaluate(node =>
        parseFloat(getComputedStyle(node).fontSize),
      )
      assert.ok(
        fontSize >= 16,
        `iPhone search font ${fontSize}px at text scale ${scale} must avoid focus auto-zoom`,
      )
      const viewport = await page
        .locator('meta[name="viewport"]')
        .getAttribute('content')
      assert.ok(
        !/user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?:\D|$)/i.test(viewport),
        'Pinch zoom must remain permitted',
      )
      await input.tap()
      assert.equal(
        await page.locator('meta[name="viewport"]').getAttribute('content'),
        viewport,
        'Focusing Search must not replace the viewport or disable pinch zoom',
      )
      await input.fill('reader')
      const option = page
        .getByRole('option')
        .filter({hasText: 'Fixture Reader'})
        .first()
      await expect(option).toBeVisible()
      await option.evaluate(node => {
        window.fixtureSearchActivation = []
        for (const name of ['touchstart', 'touchend', 'click'])
          node.addEventListener(name, event =>
            window.fixtureSearchActivation.push({
              name,
              trusted: event.isTrusted,
              prevented: event.defaultPrevented,
              connected: node.isConnected,
            }),
          )
      })
      await option.tap()
      await page.waitForURL(/\/profile\//)
      assert.equal(
        await input
          .evaluate(node => node === document.activeElement)
          .catch(() => false),
        false,
      )
      assert.ok(
        await page.evaluate(
          () => !(document.activeElement instanceof HTMLInputElement),
        ),
        'Search must release focus and keyboard before opening a profile',
      )
      report.measurements.push({
        name: 'Phone WebKit search input',
        scale,
        fontSizeCSSPx: fontSize,
        focusedViewportUnchanged: true,
      })
    } catch (error) {
      report.phoneSearchFailure = {
        scale,
        url: page?.url(),
        activations,
        geometry: page
          ? await page.evaluate(() => ({
              documentState: document.readyState,
              activeTag: document.activeElement?.tagName,
              selected: window.fixtureSearchActivation,
              optionRects: [...document.querySelectorAll('[role="option"]')]
                .slice(0, 3)
                .map(node => node.getBoundingClientRect().toJSON()),
              footer: document
                .querySelector('[data-testid="mobileBottomBar"]')
                ?.getBoundingClientRect()
                .toJSON(),
              viewport: {
                height: visualViewport?.height,
                top: visualViewport?.offsetTop,
                y: scrollY,
              },
            }))
          : undefined,
      }
      throw error
    } finally {
      await context.close()
    }
  }
  report.checks.push(
    'Phone WebKit search uses at least 16px after small/default/large text scaling, blurs before profile selection and keeps pinch zoom allowed. Headless WebKit does not reproduce physical iOS keyboard zoom.',
  )
}
