import assert from 'node:assert/strict'
import fs from 'node:fs'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'

function tagCopyFixture(result) {
  const tree = ts.createSourceFile(
    'RichTextTag.tsx',
    fs.readFileSync(
      process.env.SKYANCHOR_TAG_COPY_SOURCE ?? 'src/components/RichTextTag.tsx',
      'utf8',
    ),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  let handler
  function visit(node) {
    if (
      ts.isJsxOpeningElement(node) &&
      node.tagName.getText(tree) === 'Menu.Item' &&
      node.attributes.properties.some(
        prop =>
          ts.isJsxAttribute(prop) &&
          prop.name.text === 'label' &&
          prop.initializer?.expression?.getText(tree) === 'copyTagLabel',
      )
    ) {
      handler = node.attributes.properties.find(
        prop => ts.isJsxAttribute(prop) && prop.name.text === 'onPress',
      )?.initializer?.expression
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  assert.ok(handler)
  const notices = []
  const writes = []
  const exports = {}
  let notify
  const notified = new Promise(resolve => (notify = resolve))
  runInNewContext(
    ts.transpileModule(`exports.copy = ${handler.getText(tree)}`, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    {
      exports,
      display: '#synthetic',
      l: strings => strings.join(''),
      logger: {error() {}},
      Clipboard: {
        setStringAsync(value) {
          writes.push(value)
          return result
        },
      },
      Toast: {
        show(message, options) {
          notices.push({message, type: options.type})
          notify()
        },
      },
    },
  )
  return {copy: exports.copy, writes, notices, notified}
}

test('tag copy waits for clipboard completion and reports its actual success or refusal', async () => {
  for (const success of [true, false]) {
    let resolve
    const pending = new Promise(done => (resolve = done))
    const fixture = tagCopyFixture(pending)
    fixture.copy()
    try {
      assert.deepEqual(fixture.writes, ['#synthetic'])
      assert.deepEqual(fixture.notices, [])
    } finally {
      resolve(success)
    }
    await fixture.notified
    assert.deepEqual(fixture.notices, [
      {
        message: success
          ? 'Copied to clipboard'
          : 'Failed to copy to clipboard',
        type: success ? 'success' : 'error',
      },
    ])
  }
})

test('tag copy surfaces a rejected clipboard write instead of a success toast or unhandled rejection', async () => {
  const pending = Promise.reject(new Error('Synthetic clipboard refusal'))
  void pending.catch(() => {})
  const fixture = tagCopyFixture(pending)
  fixture.copy()
  await fixture.notified
  assert.deepEqual(fixture.notices, [
    {message: 'Failed to copy to clipboard', type: 'error'},
  ])
})
