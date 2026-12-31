import fs from 'node:fs'
import os from 'node:os'
import {spawn, spawnSync} from 'node:child_process'
import {buildInputs} from './inputs.mjs'
import {pnpmCommand, spawnPnpm, spawnPnpmAsync} from './pnpm-cli.mjs'
import {releaseCommands} from './release-commands.mjs'
import {createHash} from 'node:crypto'

if (process.env.SKYANCHOR_ZOD_CANDIDATE)
  throw new Error('Candidate Zod tests cannot establish an installed release')
if (
  [
    'SKYANCHOR_SIFT_SOURCE',
    'SKYANCHOR_EMBED_SOURCE',
    'SKYANCHOR_LANDING_ENTRY_SOURCE',
    'SKYANCHOR_TAG_COPY_SOURCE',
  ].some(name => process.env[name])
)
  throw new Error(
    'Candidate source overrides cannot establish an installed release',
  )
const clean = spawnSync(
  'git',
  ['status', '--porcelain', '--untracked-files=normal'],
  {encoding: 'utf8'},
)
if (clean.error) throw clean.error
if (clean.status !== 0 || clean.stdout.trim())
  throw new Error(
    'Full release verification requires exact committed clean source',
  )
const pnpm = pnpmCommand()
const lowPriorityPnpm =
  process.platform === 'linux'
    ? {command: 'nice', args: ['-n', '10', pnpm.command, ...pnpm.args]}
    : pnpm

function runShellAsync(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {stdio: 'inherit'})
    child.on('error', reject)
    child.on('close', status => resolve({status: status ?? 1}))
  })
}

async function installWebkitDeps() {
  /*
   * On Ubuntu 24.04 runners, playwright install-deps webkit passes libatomic1
   * to apt-get install without --no-upgrade, which upgrades the entire gcc-14
   * toolchain (~150s of CPU and disk contention). Installing the dry-run
   * package list with --no-upgrade installs only missing WebKit libraries and
   * falls back to playwright install-deps webkit if any package needs an
   * upgrade.
   */
  if (process.platform === 'linux') {
    const dryRun = spawnPnpm(
      pnpm,
      ['exec', 'playwright', 'install-deps', '--dry-run', 'webkit'],
      {encoding: 'utf8'},
    )
    const match =
      dryRun.status === 0
        ? dryRun.stdout.match(
            /apt-get install -y --no-install-recommends ([^\r\n"'&|;]+)/,
          )
        : null
    const packages = match?.[1]?.trim().split(/\s+/).filter(Boolean) ?? []
    if (packages.length > 0) {
      const update = await runShellAsync('sudo', [
        'nice',
        '-n',
        '10',
        'apt-get',
        'update',
      ])
      if (update.status === 0) {
        const install = await runShellAsync('sudo', [
          'nice',
          '-n',
          '10',
          'apt-get',
          'install',
          '-y',
          '--no-install-recommends',
          '--no-upgrade',
          ...packages,
        ])
        if (install.status === 0) return {status: 0}
      }
      console.log(
        '[verify] apt-get --no-upgrade failed; falling back to playwright install-deps webkit',
      )
    }
  }
  return spawnPnpmAsync(
    lowPriorityPnpm,
    ['exec', 'playwright', 'install-deps', 'webkit'],
    {
      stdio: 'inherit',
    },
  )
}

/*
 * Start CI WebKit installation before skyanchor:prepare so browser downloads
 * and apt-get overlap with lexicon generation and catalog compilation.
 */
const installWebkit =
  process.env.SKYANCHOR_INSTALL_WEBKIT === '1'
    ? (async () => {
        const started = Date.now()
        console.log('[verify] start: playwright install webkit + deps')
        const [browserResult, depsResult] = await Promise.all([
          spawnPnpmAsync(
            lowPriorityPnpm,
            ['exec', 'playwright', 'install', 'webkit'],
            {
              stdio: 'inherit',
            },
          ),
          installWebkitDeps(),
        ])
        const elapsed = ((Date.now() - started) / 1000).toFixed(1)
        const status =
          browserResult.status !== 0 ? browserResult.status : depsResult.status
        console.log(
          `[verify] done (${status}) in ${elapsed}s: playwright install webkit + deps`,
        )
        if (status !== 0)
          throw new Error('Playwright WebKit installation failed')
      })()
    : Promise.resolve()
installWebkit.catch(() => {})

const preparation = await spawnPnpmAsync(pnpm, ['skyanchor:prepare'], {
  stdio: 'inherit',
})
if (preparation.status !== 0)
  throw new Error('Release build-dependency preparation failed')
const commands = releaseCommands
const report = {
  head: spawnSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).stdout.trim(),
  inputs: buildInputs().sha256,
  tree: spawnSync('git', ['rev-parse', 'HEAD^{tree}'], {
    encoding: 'utf8',
  }).stdout.trim(),
  commands: [],
  passed: false,
}

const commandIndex = new Map(commands.map((command, index) => [command, index]))
const results = new Array(commands.length)

function writeReport() {
  report.commands = results.filter(Boolean)
  fs.writeFileSync(
    'proof-release-report.json',
    JSON.stringify(report, null, 2) + '\n',
  )
}

async function runCommand(command, extraEnv, {lowPriority = false} = {}) {
  const started = Date.now()
  console.log(`[verify] start: ${command[0]}`)
  const result = await spawnPnpmAsync(
    lowPriority ? lowPriorityPnpm : pnpm,
    command,
    {
      stdio: 'inherit',
      ...(extraEnv ? {env: {...process.env, ...extraEnv}} : {}),
    },
  )
  const elapsed = ((Date.now() - started) / 1000).toFixed(1)
  console.log(`[verify] done (${result.status}) in ${elapsed}s: ${command[0]}`)
  results[commandIndex.get(command)] = {command, exit: result.status}
  writeReport()
  if (result.status !== 0)
    throw new Error(`Release gate failed: ${command.join(' ')}`)
}

async function runPool(tasks, concurrency) {
  let cursor = 0
  let failure
  const workers = Array.from(
    {length: Math.min(concurrency, tasks.length)},
    async () => {
      while (!failure) {
        const index = cursor++
        if (index >= tasks.length) return
        try {
          await tasks[index]()
        } catch (error) {
          failure ??= error
        }
      }
    },
  )
  await Promise.all(workers)
  if (failure) throw failure
}

const byName = name => commands.find(command => command[0] === name)
const wave2Names = new Set([
  'check-web-browser-support',
  'skyanchor:worker:dry-run',
  'skyanchor:e2e',
])
const wave3Names = new Set(['skyanchor:security'])
const chainedMiniflareNames = new Set([
  'skyanchor:worker:build',
  'skyanchor:worker:bench',
  'skyanchor:test',
  'skyanchor:zod:compat',
])
const buildWeb = byName('build-web')

const miniflareChain = [
  'skyanchor:worker:build',
  'skyanchor:worker:bench',
  'skyanchor:test',
  'skyanchor:zod:compat',
]
  .map(byName)
  .filter(Boolean)

/*
 * Order Wave 1 tasks longest-first (LPT) so the pool finishes close to the
 * critical path alongside build-web instead of leaving workers idle behind
 * test or typecheck.
 */
const wave1Tasks = []
const testCmd = byName('test')
const typecheckCmd = byName('typecheck')
const lintCmd = byName('lint')
const publicationCmd = byName('skyanchor:publication')
const runWave1 = command => runCommand(command, undefined, {lowPriority: true})
if (testCmd) wave1Tasks.push(() => runWave1(testCmd))
if (typecheckCmd) wave1Tasks.push(() => runWave1(typecheckCmd))
if (lintCmd) wave1Tasks.push(() => runWave1(lintCmd))
if (miniflareChain.length) {
  wave1Tasks.push(async () => {
    for (const step of miniflareChain) await runWave1(step)
  })
}
if (publicationCmd) wave1Tasks.push(() => runWave1(publicationCmd))

const scheduledWave1Names = new Set([
  'build-web',
  'test',
  'typecheck',
  'lint',
  'skyanchor:publication',
])
for (const command of commands) {
  const name = command[0]
  if (
    scheduledWave1Names.has(name) ||
    wave2Names.has(name) ||
    wave3Names.has(name) ||
    chainedMiniflareNames.has(name)
  )
    continue
  wave1Tasks.push(() => runWave1(command))
}

/*
 * Wave 1: run the web export concurrently with verification tasks (and optional
 * CI WebKit installation) so all non-export checks and browser binaries finish
 * ahead of Wave 2.
 */
const metroWorkers = String(Math.max(2, Math.min(4, os.availableParallelism())))
await Promise.all([
  buildWeb
    ? runCommand(buildWeb, {
        SKYANCHOR_PREPARED: '1',
        SKYANCHOR_METRO_WORKERS: metroWorkers,
      })
    : Promise.resolve(),
  runPool(wave1Tasks, 2),
  installWebkit,
])

/*
 * Wave 2: post-export checks and sharded browser E2E run concurrently.
 */
const wave2Tasks = commands
  .filter(command => wave2Names.has(command[0]))
  .map(command => () => runCommand(command))
await runPool(wave2Tasks, 3)

/*
 * Wave 3: final security gate after all build and E2E artifacts are sealed.
 */
for (const command of commands.filter(command => wave3Names.has(command[0]))) {
  await runCommand(command)
}

if (report.inputs !== buildInputs().sha256)
  throw new Error('Release inputs changed during verification')
const finalHead = spawnSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'})
const finalStatus = spawnSync(
  'git',
  ['status', '--porcelain', '--untracked-files=normal'],
  {encoding: 'utf8'},
)
if (
  finalHead.error ||
  finalStatus.error ||
  finalHead.status !== 0 ||
  finalStatus.status !== 0 ||
  finalHead.stdout.trim() !== report.head ||
  finalStatus.stdout.trim()
)
  throw new Error('Exact committed release source changed during verification')
report.passed = true
report.artifacts = createHash('sha256')
  .update(fs.readFileSync('proof-browser-artifacts.json'))
  .digest('hex')
writeReport()
if (process.env.GITHUB_OUTPUT)
  fs.appendFileSync(
    process.env.GITHUB_OUTPUT,
    `receipt=${JSON.stringify(report)}\n`,
  )
