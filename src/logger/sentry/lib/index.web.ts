import {
  type addBreadcrumb,
  type captureException,
  type captureFeedback,
  type captureMessage,
  type featureFlagsIntegration,
  type getClient,
  type setUser,
  type startInactiveSpan,
  type withActiveSpan,
  type withScope,
} from '@sentry/browser'

const noopScope = {
  setContext() {},
  setExtra() {},
  setExtras() {},
  setFingerprint() {},
  setLevel() {},
  setTag() {},
  setTags() {},
  setUser() {},
}

const noopSpan = {
  end() {},
  setAttribute() {},
  setAttributes() {},
  setStatus() {},
  updateName() {},
}

/**
 * Web counterpart of ./index.ts. SkyAnchor intentionally does not initialize
 * upstream error collection on web (see ../setup/index.web.ts), so we expose
 * type-compatible no-op stubs instead of bundling `@sentry/browser`.
 */
export const Sentry = {
  addBreadcrumb: (() => undefined) as typeof addBreadcrumb,
  captureException: (() => '') as typeof captureException,
  captureFeedback: (() => '') as typeof captureFeedback,
  captureMessage: (() => '') as typeof captureMessage,
  featureFlagsIntegration: (() => ({
    name: 'FeatureFlags',
  })) as unknown as typeof featureFlagsIntegration,
  getClient: (() => undefined) as typeof getClient,
  setUser: (() => undefined) as typeof setUser,
  startInactiveSpan: (() => noopSpan) as unknown as typeof startInactiveSpan,
  withActiveSpan: ((_span, callback) =>
    callback(noopScope as never)) satisfies typeof withActiveSpan,
  withScope: ((...args: unknown[]) => {
    const callback = args.find(
      (arg): arg is (scope: unknown) => unknown => typeof arg === 'function',
    )
    return callback?.(noopScope)
  }) as typeof withScope,
  /**
   * `wrap` does not exist in `@sentry/browser`. On web, pass the root
   * component through unchanged.
   */
  wrap: <P extends Record<string, unknown>>(
    component: React.ComponentType<P>,
  ): React.ComponentType<P> => component,
}
