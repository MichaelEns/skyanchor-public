import assert from 'node:assert/strict'
import fs from 'node:fs'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'

function fixture({
  web = false,
  external = false,
  warning = false,
  modified = false,
  defer = true,
  cancel = false,
} = {}) {
  const source = fs.readFileSync(
    process.env.SKYANCHOR_LINK_SOURCE ?? 'src/components/Link.tsx',
    'utf8',
  )
  const tree = ts.createSourceFile(
    'Link.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  const declaration = tree.statements.find(
    node => ts.isFunctionDeclaration(node) && node.name?.text === 'useLink',
  )
  assert.ok(declaration)
  const exports = {}
  const calls = []
  const pending = []
  const preventDefault = () => calls.push('preventDefault')
  runInNewContext(
    ts.transpileModule(declaration.getText(tree), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    {
      exports,
      useCallback: callback => callback,
      useMemo: callback => callback(),
      useNavigationDeduped: () => ({
        getState: () => ({routeNames: ['Profile']}),
        dispatch: action => calls.push(action),
        navigate: (...args) => calls.push(args),
      }),
      sanitizeUrl: value => value,
      convertBskyAppUrlIfNeeded: value => value,
      isExternalUrl: () => external,
      useGlobalDialogsControlContext: () => ({
        linkWarningDialogControl: {open: value => calls.push({warning: value})},
      }),
      useOpenLink:
        () =>
        (...args) =>
          calls.push({openLink: args}),
      useGroupChatJoinIntent:
        () =>
        (...args) =>
          calls.push({chat: args}),
      linkRequiresWarning: () => warning,
      getChatInviteCodeFromUrl: () => undefined,
      IS_WEB: web,
      IS_NATIVE: !web,
      shouldClickOpenNewTab: () => modified,
      isBskyDownloadUrl: () => false,
      captureReadingDeparture: target => calls.push({departure: target}),
      router: {matchPath: () => ['Profile', {name: 'synthetic.test'}]},
      StackActions: {push: (screen, params) => ({push: screen, params})},
    },
  )
  const to = external
    ? 'https://external.example.invalid/post'
    : '/profile/synthetic.test'
  const link = exports.useLink({
    to,
    displayText: 'Displayed link',
    onPress: () => (cancel ? false : undefined),
    beforeNavigate: defer ? action => pending.push(action) : undefined,
    shouldProxy: true,
  })
  link.onPress({target: 'synthetic-target', preventDefault})
  return {calls, pending, to}
}

test('dialog-hosted internal links wait for close without losing normal navigation', () => {
  const result = fixture()
  assert.deepEqual(result.calls, [])
  assert.equal(result.pending.length, 1)
  result.pending[0]()
  assert.equal(result.calls.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(result.calls[0])), {
    push: 'Profile',
    params: {name: 'synthetic.test'},
  })
})

test('web browser default is prevented before a deferred modified-click action', () => {
  const result = fixture({web: true, modified: true})
  assert.deepEqual(result.calls, ['preventDefault'])
  assert.equal(result.pending.length, 1)
  result.pending[0]()
  assert.deepEqual(JSON.parse(JSON.stringify(result.calls[1])), {
    openLink: [result.to],
  })
})

test('deferred normal web links capture reading departure before host geometry changes', () => {
  const result = fixture({web: true})
  assert.deepEqual(JSON.parse(JSON.stringify(result.calls)), [
    'preventDefault',
    {departure: 'synthetic-target'},
  ])
  assert.equal(result.pending.length, 1)
  result.pending[0]()
  assert.equal(result.calls.length, 3)
  assert.deepEqual(JSON.parse(JSON.stringify(result.calls[2])), {
    push: 'Profile',
    params: {name: 'synthetic.test'},
  })
})

test('deferred links preserve external proxy and warning decisions', () => {
  for (const warning of [false, true]) {
    const result = fixture({external: true, warning})
    assert.deepEqual(result.calls, [])
    assert.equal(result.pending.length, 1)
    result.pending[0]()
    assert.equal(result.calls.length, 1)
    assert.deepEqual(
      JSON.parse(JSON.stringify(result.calls[0])),
      warning
        ? {warning: {displayText: 'Displayed link', href: result.to}}
        : {openLink: [result.to, null, true]},
    )
  }
})

test('unhosted and explicitly cancelled links keep existing behavior', () => {
  const immediate = fixture({defer: false})
  assert.equal(immediate.pending.length, 0)
  assert.equal(immediate.calls.length, 1)
  const cancelled = fixture({cancel: true})
  assert.deepEqual(cancelled.calls, [])
  assert.deepEqual(cancelled.pending, [])
})
