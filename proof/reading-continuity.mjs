import assert from 'node:assert/strict'
import fs from 'node:fs'
import {devices, expect} from '@playwright/test'
import {
  closeReadingPanel,
  readingAction,
  readingPanel,
  scrollReading,
} from './reading-panel.mjs'

export async function verifyReadingContinuity({
  phoneBrowser,
  mockUpstream,
  signIn,
  worker,
  report,
}) {
  const did = 'did:plc:pppppppppppppppppppppppp'
  const contexts = []
  const build = JSON.parse(fs.readFileSync('dist/skyanchor-build.json'))
  const errors = []
  const expectedFailures = []
  const failedRequests = new Set()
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
    await mockUpstream(context, did)
    const page = await context.newPage()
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
        {timeout: 10000},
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
  try {
    assert.equal(await cloud(), null)
    const source = await fresh()
    await scrollReading(source.page, 1100)
    await readingAction(source.page, 'Connect private sync')
    const first = await confirmed(source.page, 0)
    await closeReadingPanel(source.page)
    const missed = await pending(source)
    await source.context.close()
    const reopened = await fresh(missed.state)
    const recovered = await confirmed(reopened.page, first.revision)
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
