import assert from 'node:assert/strict'
import {devices, expect} from '@playwright/test'

export async function verifyGalleryAlt({
  desktopBrowser,
  phoneBrowser,
  mockUpstream,
  signIn,
  entries,
  report,
}) {
  report.galleryAlt = []
  await Promise.all(
    [desktopBrowser, phoneBrowser].map(async (browser, index) => {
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
      const sample = {
        engine: index ? 'phone-sized WebKit' : 'desktop Chromium',
        physicalIPhone: false,
        layouts: [],
      }
      report.galleryAlt.push(sample)
      const errors = []
      try {
        const controls = await mockUpstream(context)
        const descriptions = [1, 2].map(
          n =>
            `Gallery description ${n}. ` +
            'The complete image description must stay readable.\n'.repeat(28) +
            `Final words of description ${n}.`,
        )
        controls.setTimeline(
          entries.map((item, n) =>
            n === 0
              ? {
                  ...item,
                  post: {
                    ...item.post,
                    embed: {
                      $type: 'app.bsky.embed.images#view',
                      images: [...descriptions, ''].map(alt => ({
                        alt,
                        thumb: 'https://cdn.bsky.app/fixture/late.svg',
                        fullsize: 'https://cdn.bsky.app/fixture/late.svg',
                      })),
                    },
                  },
                }
              : item,
          ),
        )
        const page = await context.newPage()
        page.on('pageerror', error => errors.push(error.message))
        await signIn(page)
        const before = await page.evaluate(() => ({
          y: scrollY,
          saved: Object.fromEntries(
            Object.entries(localStorage).filter(
              ([key]) =>
                key.startsWith('skyanchor:following:') ||
                key.startsWith('skyanchor:return:'),
            ),
          ),
        }))
        const image = page.getByRole('button', {
          name: /^Gallery description 1\./,
        })
        await (index ? image.tap() : image.click())
        const dialog = page.getByRole('dialog', {
          name: 'Image viewer',
          exact: true,
        })
        await expect(dialog).toBeVisible()
        async function topControls(safeTop) {
          await page.evaluate(top => {
            document.documentElement.style.setProperty(
              '--skyanchor-safe-top',
              `${top}px`,
            )
          }, safeTop)
          const buttons = []
          for (const name of ['Image options', 'Close image viewer']) {
            const button = dialog.getByRole('button', {name, exact: true})
            await expect
              .poll(async () => (await button.boundingBox())?.y)
              .toBe(safeTop + 20)
            await (index
              ? button.tap({trial: true})
              : button.click({trial: true}))
            buttons.push({name, bounds: await button.boundingBox()})
          }
          ;(sample.safeAreaControls ??= []).push({
            viewport: page.viewportSize(),
            safeTop,
            buttons,
          })
        }
        for (const safeTop of [0, 47, 59]) await topControls(safeTop)
        const hide = dialog.getByTestId('lightbox-hide-controls')
        const caption = () => dialog.getByLabel(/^(Expand|Collapse) alt text$/)
        async function unobstructed(name) {
          const button = await hide.boundingBox()
          const contentText = await caption().boundingBox()
          assert.ok(button && contentText)
          const scroller = dialog.getByTestId('lightbox-alt-scroll')
          const clip = (await scroller.count())
            ? await scroller.boundingBox()
            : contentText
          const text = {
            x: Math.max(contentText.x, clip.x),
            y: Math.max(contentText.y, clip.y),
            width:
              Math.min(contentText.x + contentText.width, clip.x + clip.width) -
              Math.max(contentText.x, clip.x),
            height:
              Math.min(
                contentText.y + contentText.height,
                clip.y + clip.height,
              ) - Math.max(contentText.y, clip.y),
          }
          assert.ok(text.width > 0 && text.height > 0)
          const overlap =
            Math.max(
              0,
              Math.min(button.x + button.width, text.x + text.width) -
                Math.max(button.x, text.x),
            ) *
            Math.max(
              0,
              Math.min(button.y + button.height, text.y + text.height) -
                Math.max(button.y, text.y),
            )
          sample.layouts.push({
            name,
            button,
            text,
            contentText,
            overlapCssPxSquared: overlap,
          })
          assert.equal(
            overlap,
            0,
            'Hide controls must not cover any visible alt text',
          )
          assert.ok(
            button.y >= 0 &&
              button.y + button.height <= page.viewportSize().height,
          )
          assert.ok(
            text.y >= 0 && text.y + text.height <= page.viewportSize().height,
          )
        }
        await unobstructed('collapsed portrait')
        await expect(caption()).toHaveAttribute('aria-expanded', 'false')
        await (index ? caption().tap() : caption().click())
        await expect(dialog).toBeVisible()
        await expect(caption()).toHaveAttribute('aria-expanded', 'true')
        await unobstructed('expanded portrait')
        const scroll = () => dialog.getByTestId('lightbox-alt-scroll')
        await expect
          .poll(() =>
            scroll().evaluate(node => node.scrollHeight > node.clientHeight),
          )
          .toBe(true)
        async function readEnd(description) {
          await scroll().focus()
          await page.keyboard.press('End')
          await expect
            .poll(() =>
              scroll().evaluate(
                node => node.scrollHeight - node.clientHeight - node.scrollTop,
              ),
            )
            .toBeLessThanOrEqual(1)
          const lastWords = await scroll().evaluate((node, description) => {
            const text = [...node.querySelectorAll('*')].find(
              element =>
                element.childNodes.length === 1 &&
                element.firstChild.nodeType === Node.TEXT_NODE &&
                element.textContent === description,
            )
            if (!text)
              throw new Error(
                'Actual rendered description text node is required',
              )
            const range = document.createRange()
            range.setStart(
              text.firstChild,
              description.lastIndexOf('Final words'),
            )
            range.setEnd(text.firstChild, description.length)
            const rect = range.getBoundingClientRect()
            const viewport = node.getBoundingClientRect()
            const hit = document.elementFromPoint(
              rect.x + 2,
              rect.y + rect.height / 2,
            )
            return {
              visible:
                rect.top >= viewport.top && rect.bottom <= viewport.bottom,
              reachable: !!hit && node.contains(hit),
              rect: {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
              },
              viewport: {
                x: viewport.x,
                y: viewport.y,
                width: viewport.width,
                height: viewport.height,
              },
              scrollTop: node.scrollTop,
              scrollHeight: node.scrollHeight,
              clientHeight: node.clientHeight,
              overflowY: getComputedStyle(node).overflowY,
            }
          }, description)
          ;(sample.scrollReadings ??= []).push(lastWords)
          assert.ok(
            lastWords.visible && lastWords.reachable,
            JSON.stringify(lastWords),
          )
        }
        await readEnd(descriptions[0])
        await page.setViewportSize({width: 844, height: 390})
        await topControls(0)
        await unobstructed('expanded landscape')
        await readEnd(descriptions[0])
        await page.setViewportSize(
          index ? {width: 390, height: 844} : {width: 1280, height: 900},
        )
        await topControls(59)
        await page.keyboard.press('ArrowRight')
        await expect(caption()).toContainText(descriptions[1])
        await expect
          .poll(() => scroll().evaluate(node => node.scrollTop))
          .toBe(0)
        await readEnd(descriptions[1])
        await page.keyboard.press('ArrowRight')
        await expect(dialog.getByTestId('lightbox-alt-scroll')).toHaveCount(0)
        await page.keyboard.press('ArrowLeft')
        await expect(caption()).toContainText(descriptions[1])
        await unobstructed('changed image')
        const areaBefore = await dialog
          .getByTestId('lightbox-chrome-toggle')
          .boundingBox()
        await (index ? hide.tap() : hide.click())
        await expect(caption()).toHaveCount(0)
        await expect(hide).toHaveCount(0)
        const toggler = dialog.getByTestId('lightbox-chrome-toggle')
        await expect(toggler).toHaveAttribute(
          'aria-label',
          'Show image controls',
        )
        const areaHidden = await toggler.boundingBox()
        assert.ok(areaHidden.height >= areaBefore.height)
        await toggler.focus()
        await page.keyboard.press('Enter')
        await expect(caption()).toContainText(descriptions[1])
        await caption().focus()
        await page.keyboard.press('Enter')
        await expect(caption()).toHaveAttribute('aria-expanded', 'false')
        await page.keyboard.press('h')
        await expect(caption()).toHaveCount(0)
        await page.keyboard.press('h')
        await expect(caption()).toBeVisible()
        const close = dialog.getByRole('button', {
          name: 'Close image viewer',
          exact: true,
        })
        await (index ? close.tap() : close.click())
        await expect(dialog).toHaveCount(0)
        const after = await page.evaluate(() => ({
          y: scrollY,
          saved: Object.fromEntries(
            Object.entries(localStorage).filter(
              ([key]) =>
                key.startsWith('skyanchor:following:') ||
                key.startsWith('skyanchor:return:'),
            ),
          ),
        }))
        assert.deepEqual(
          after,
          before,
          'Gallery reading cannot change feed position or saved places',
        )
        assert.deepEqual(errors, [])
        sample.longDescriptionsReadableToFinalWords = true
        sample.imageChangesResetCaptionScroll = true
        sample.emptyDescriptionHasNoStaleCaption = true
        sample.hideAllStillGivesUnobstructedImage = true
        sample.keyboardTouchAndFeedPreservation = true
        sample.passed = true
      } catch (error) {
        sample.failure = error.message
        throw error
      } finally {
        await context.close()
      }
    }),
  )
}
