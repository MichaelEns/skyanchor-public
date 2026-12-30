import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {parse} from 'yaml'
import {gitAt} from '../scripts/skyanchor/upstream.mjs'
import {
  inspectFile,
  inspectWorkflow,
  verifyCurrent,
  verifyPublication,
} from '../scripts/skyanchor/publication.mjs'

test('Publication checks real root ancestry and every retained historical tree', t => {
  fs.mkdirSync('.publication-local', {recursive: true})
  const root = fs.mkdtempSync(
    path.resolve('.publication-local', 'publication-test-'),
  )
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const git = (...args) => gitAt(root, args)
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'MichaelEns')
  git('config', 'user.email', '44419611+MichaelEns@users.noreply.github.com')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  fs.writeFileSync(path.join(root, 'README.md'), '# Synthetic public root\n')
  for (const file of ['LICENSE', 'NOTICE.md', 'ASSETS.md'])
    fs.writeFileSync(path.join(root, file), 'Synthetic fixture notice.\n')
  fs.writeFileSync(path.join(root, 'package.json'), '{"private":true}\n')
  fs.writeFileSync(path.join(root, '.gitattributes'), '* text=auto eol=lf\n')
  git('add', '.')
  git('commit', '-qm', 'Public root')
  const base = git('rev-parse', 'HEAD')
  assert.equal(git('show', '-s', '--format=%P', base), '')
  assert.equal(verifyPublication(root).commits, 1)
  const shallow = gitAt(root, ['commit-tree', `${base}^{tree}`, '-p', base], {
    input: 'Synthetic shallow boundary\n',
  })
  fs.writeFileSync(path.join(root, '.git', 'shallow'), shallow + '\n')
  assert.throws(() => verifyPublication(root, shallow), /parentless/)
  fs.unlinkSync(path.join(root, '.git', 'shallow'))
  const foreign = gitAt(root, ['commit-tree', `${base}^{tree}`], {
    input: 'Synthetic foreign parent\n',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Synthetic',
      GIT_AUTHOR_EMAIL: 'synthetic@example.invalid',
      GIT_COMMITTER_NAME: 'Synthetic',
      GIT_COMMITTER_EMAIL: 'synthetic@example.invalid',
    },
  })
  const merge = gitAt(
    root,
    ['commit-tree', `${base}^{tree}`, '-p', base, '-p', foreign],
    {input: 'Synthetic imported parent\n'},
  )
  assert.throws(() => verifyPublication(root, merge), /independent/)
  const raw = gitAt(root, ['hash-object', '-w', '--stdin'], {input: 'bad\r\n'})
  git('update-index', '--cacheinfo', `100644,${raw},README.md`)
  git('commit', '-qm', 'Historical unsafe bytes')
  fs.writeFileSync(path.join(root, 'README.md'), '# Restored\n')
  git('add', '.')
  git('commit', '-qm', 'Current bytes safe')
  assert.throws(() => verifyPublication(root), /LF/)
})

test('Prospective inventory handles versioned patch deletions without stripping required notices or history', t => {
  fs.mkdirSync('.publication-local', {recursive: true})
  const root = fs.mkdtempSync(
    path.resolve('.publication-local', 'prospective-test-'),
  )
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const git = (...args) => gitAt(root, args)
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'MichaelEns')
  git('config', 'user.email', '44419611+MichaelEns@users.noreply.github.com')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  for (const file of ['LICENSE', 'NOTICE.md', 'ASSETS.md'])
    fs.writeFileSync(path.join(root, file), 'Synthetic fixture notice.\n')
  fs.writeFileSync(path.join(root, 'package.json'), '{"private":true}\n')
  fs.writeFileSync(path.join(root, '.gitattributes'), '* text=auto eol=lf\n')
  fs.mkdirSync(path.join(root, 'patches'))
  fs.writeFileSync(
    path.join(root, 'patches', 'vendor@1.patch'),
    'Synthetic old patch.\n',
  )
  git('add', '.')
  git(
    'commit',
    '-qm',
    'Synthetic public root\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
  )
  fs.unlinkSync(path.join(root, 'patches', 'vendor@1.patch'))
  fs.writeFileSync(
    path.join(root, 'patches', 'vendor@2.patch'),
    'Synthetic new patch.\n',
  )

  const current = verifyCurrent(root)
  assert.ok(
    !current.inventory.some(item => item.file === 'patches/vendor@1.patch'),
  )
  assert.ok(
    current.inventory.some(item => item.file === 'patches/vendor@2.patch'),
  )
  assert.ok(
    verifyPublication(root).inventory.some(
      item => item.file === 'patches/vendor@1.patch',
    ),
  )

  git('add', '.')
  assert.equal(verifyCurrent(root).inventorySha256, current.inventorySha256)
  fs.unlinkSync(path.join(root, 'LICENSE'))
  assert.throws(
    () => verifyCurrent(root),
    /Required publication surface missing: LICENSE/,
  )
})

test('Publication inventory excludes dumps, credentials, outputs and non-LF text without stripping notices', () => {
  for (const file of [
    'saved.db',
    'backup.sql',
    'private.bundle',
    'worker/.wrangler/default.enc',
    'proof/tooling/package.json',
    'dist/index.html',
    'sessions/account.json',
    'worker/wrangler.local.jsonc',
    '.claude/.pre-pr-sweep-state',
  ])
    assert.throws(() => inspectFile(file, Buffer.from('{}\n')), /Excluded/)
  assert.throws(() => inspectFile('README.md', Buffer.from('line\r\n')), /LF/)
  assert.throws(
    () =>
      inspectFile('README.md', Buffer.from('-----BEGIN ' + 'PRIVATE KEY-----')),
    /private metadata/,
  )
  assert.throws(
    () =>
      inspectFile(
        'README.md',
        Buffer.from('https://' + 'synthetic.account.workers.dev'),
      ),
    /private metadata/,
  )
  inspectFile(
    'licenses/NOTICE.txt',
    Buffer.from('Copyright public author <author@example.org>\n'),
  )
  inspectFile(
    'worker/migrations/0001_init.sql',
    Buffer.from('CREATE TABLE synthetic (id TEXT);\n'),
  )
})

test('Every actual workflow is public-bound, zero-storage and uses only standard runners', () => {
  for (const file of fs.readdirSync('.github/workflows')) {
    const name = `.github/workflows/${file}`
    const text = fs.readFileSync(name, 'utf8')
    inspectWorkflow(name, text)
    for (const capability of [
      'actions/' + 'upload-artifact@v4',
      'actions/' + 'cache@v4',
      'pull_request' + '_target:',
      'secrets.' + 'CLOUD_TOKEN',
    ])
      assert.throws(
        () => inspectWorkflow(name, text + '\n' + capability),
        /capability/,
      )
    assert.throws(
      () =>
        inspectWorkflow(
          name,
          text
            .replace('windows-latest', 'self-hosted')
            .replace('ubuntu-latest', 'self-hosted')
            .replace('ubuntu-24.04', 'self-hosted'),
        ),
      /capability/,
    )
    assert.throws(
      () =>
        inspectWorkflow(
          name,
          text +
            '\n  unguarded:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n',
        ),
      /per-job/,
    )
  }
})

test('Every active candidate-policy caller receives the complete trusted policy environment', () => {
  const required = {
    GH_TOKEN: '${{ github.token }}',
    ...Object.fromEntries(
      [
        'SKYANCHOR_AUTOMATION_ENABLED',
        'SKYANCHOR_ZERO_SPEND_VERIFIED',
        'SKYANCHOR_ZERO_SPEND_EVIDENCE',
        'SKYANCHOR_FORK_APPROVAL_VERIFIED',
        'SKYANCHOR_ADMIN_POLICY_ATTESTATION',
      ].map(key => [key, '${{ vars.' + key + ' }}']),
    ),
  }
  function callers(workflow) {
    return Object.entries(workflow.jobs).flatMap(([jobName, job]) =>
      (job.steps ?? []).flatMap((step, index) =>
        /(?:^|[\s\\/])upstream\.mjs\s+candidate-policy(?:\s|$)/.test(
          step.run ?? '',
        )
          ? [{jobName, index, env: {...workflow.env, ...job.env, ...step.env}}]
          : [],
      ),
    )
  }
  function verify(caller, file) {
    for (const [key, value] of Object.entries(required))
      assert.equal(
        caller.env[key],
        value,
        `${file}/${caller.jobName}/${caller.index}: ${key}`,
      )
  }
  let count = 0
  const callerFiles = []
  for (const file of fs
    .readdirSync('.github/workflows')
    .filter(file => /\.ya?ml$/.test(file))) {
    const workflow = parse(
      fs.readFileSync(path.join('.github/workflows', file), 'utf8'),
    )
    for (const caller of callers(workflow)) {
      count++
      callerFiles.push(file)
      verify(caller, file)
      for (const key of Object.keys(required)) {
        const changed = structuredClone(workflow)
        delete changed.env?.[key]
        delete changed.jobs[caller.jobName].env?.[key]
        delete changed.jobs[caller.jobName].steps[caller.index].env?.[key]
        const missing = callers(changed).find(
          entry =>
            entry.jobName === caller.jobName && entry.index === caller.index,
        )
        assert.throws(() => verify(missing, file), {code: 'ERR_ASSERTION'})
        changed.jobs[caller.jobName].steps[caller.index].env = {
          ...changed.jobs[caller.jobName].steps[caller.index].env,
          [key]: '',
        }
        assert.throws(
          () =>
            verify(
              callers(changed).find(
                entry =>
                  entry.jobName === caller.jobName &&
                  entry.index === caller.index,
              ),
              file,
            ),
          {code: 'ERR_ASSERTION'},
        )
      }
    }
  }
  assert.ok(
    count > 0,
    'At least one actual trusted policy caller must be checked',
  )
  assert.ok(callerFiles.includes('skyanchor-owner-merge.yml'))
  const inherited = {
    env: {GH_TOKEN: required.GH_TOKEN},
    jobs: {
      synthetic: {
        env: Object.fromEntries(
          Object.entries(required).filter(([key]) => key !== 'GH_TOKEN'),
        ),
        steps: [{run: 'node scripts/skyanchor/upstream.mjs candidate-policy'}],
      },
    },
  }
  verify(callers(inherited)[0], 'synthetic-inheritance')
})

test('Owner merge dispatch is main-pinned, native-token-only and executes no candidate or dependency code', () => {
  const file = '.github/workflows/skyanchor-owner-merge.yml'
  const text = fs.readFileSync(file, 'utf8')
  const workflow = parse(text)
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch'])
  assert.deepEqual(Object.keys(workflow.on.workflow_dispatch.inputs).sort(), [
    'expected_head',
    'pr_number',
  ])
  assert.deepEqual(workflow.permissions, {contents: 'read'})
  assert.deepEqual(Object.keys(workflow.jobs), ['merge'])
  const job = workflow.jobs.merge
  assert.deepEqual(job.permissions, {
    contents: 'write',
    'pull-requests': 'write',
    actions: 'read',
    checks: 'read',
  })
  assert.equal(job['runs-on'], 'ubuntu-latest')
  assert.equal(job['timeout-minutes'], 5)
  const checkout = job.steps.filter(step =>
    step.uses?.startsWith('actions/checkout@'),
  )
  assert.equal(checkout.length, 1)
  assert.equal(
    checkout[0].uses,
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
  )
  assert.deepEqual(checkout[0].with, {
    ref: '${{ github.sha }}',
    'persist-credentials': false,
  })
  const run = job.steps.at(-1)
  assert.equal(run.run, 'node scripts/skyanchor/owner-merge.mjs')
  assert.deepEqual(run.env, {
    GH_TOKEN: '${{ github.token }}',
    REVIEWED_PR: '${{ inputs.pr_number }}',
    EXPECTED_HEAD: '${{ inputs.expected_head }}',
  })
  assert.ok(
    job.steps.every(
      step =>
        !step.run?.includes('${{') && !step['continue-on-error'] && !step.if,
    ),
  )
  const setup = job.steps.find(step =>
    step.uses?.startsWith('actions/setup-node@'),
  )
  assert.equal(
    setup.uses,
    'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
  )
  assert.deepEqual(setup.with, {
    'node-version': '24.22.1',
    'package-manager-cache': false,
  })
  assert.ok(
    !/npm install|pnpm|actions\/cache|cache:\s*(true|npm|pnpm)|artifact|secrets\.|deploy|approve|--admin/.test(
      text,
    ),
  )
  assert.equal(job.steps[1].name, 'Require fresh owner dispatch on main')
  assert.ok(job.steps[1].run.includes('test "$GITHUB_REF" = refs/heads/main'))
  assert.ok(job.steps[1].run.includes('test "$DISPATCH_ID" = 44419611'))
  assert.ok(job.steps[1].run.includes('test "$GITHUB_RUN_ATTEMPT" = 1'))
  for (const changed of [
    text.replace("$env:ZERO_SPEND -ne 'true'", '$false'),
    text.replace('shell: pwsh', 'continue-on-error: true\n        shell: pwsh'),
  ])
    assert.throws(() => inspectWorkflow(file, changed))
})

test('Required candidate cannot skip disabled activation or continue after a failed trusted guard', () => {
  const file = '.github/workflows/skyanchor-candidate.yml'
  const text = fs.readFileSync(file, 'utf8')
  inspectWorkflow(file, text)
  for (const changed of [
    text.replace(
      'github.event.repository.private == false',
      "github.event.repository.private == false && vars.SKYANCHOR_AUTOMATION_ENABLED == 'true'",
    ),
    text.replace("$env:ENABLED -ne 'true'", '$false'),
    text.replace(
      'name: Require owner activation before checkout',
      'name: Bypass',
    ),
    text.replace('shell: pwsh', 'continue-on-error: true\n        shell: pwsh'),
    text.replace('shell: pwsh', 'if: false\n        shell: pwsh'),
    text.replace('vars.SKYANCHOR_ADMIN_POLICY_ATTESTATION', 'vars.UNRELATED'),
  ])
    assert.throws(
      () => inspectWorkflow(file, changed),
      /per-job|Required candidate/,
    )
})

test(
  'Actual first candidate PowerShell guard fails for every missing owner prerequisite',
  {skip: process.platform !== 'win32'},
  () => {
    const text = fs.readFileSync(
      '.github/workflows/skyanchor-candidate.yml',
      'utf8',
    )
    const script = text
      .split('        run: |\n')[1]
      .split('      - uses:')[0]
      .replace(/^ {10}/gm, '')
    const valid = {
      ENABLED: 'true',
      ZERO_SPEND: 'true',
      FORK_APPROVAL: 'true',
      ADMIN_POLICY:
        '{"synthetic":"owner-attestation-validated-later-by-trusted-policy"}',
      BUDGET_EVIDENCE:
        'https://github.com/MichaelEns/skyanchor-public/issues/1',
    }
    const run = env => {
      const result = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        {
          env: {...process.env, ...env},
          encoding: 'utf8',
        },
      )
      if (result.error) throw result.error
      return result.status
    }
    assert.equal(run(valid), 0)
    for (const key of Object.keys(valid))
      assert.notEqual(run({...valid, [key]: ''}), 0, key)
    assert.notEqual(run({...valid, ENABLED: 'false'}), 0)
  },
)
