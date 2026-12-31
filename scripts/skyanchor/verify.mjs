import fs from 'node:fs'
import os from 'node:os'
import {spawn, spawnSync} from 'node:child_process'
import {buildInputs} from './inputs.mjs'
import {pnpmCommand, spawnPnpm, spawnPnpmAsync} from './pnpm-cli.mjs'
import {releaseCommands} from './release-commands.mjs'
import {createHash} from 'node:crypto'

const fastOnly = process.argv.includes('--fast')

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
const preparation = spawnPnpm(pnpm, ['skyanchor:prepare'], {stdio: 'inherit'})
if (preparation.error) throw preparation.error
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
  if (fastOnly) return
  report.commands = results.filter(Boolean)
  fs.writeFileSync(
    'proof-release-report.json',
    JSON.stringify(report, null, 2) + '\n',
  )
}

const lowPriorityPnpm =
  process.platform === 'linux'
    ? {command: 'nice', args: ['-n', '10', pnpm.command, ...pnpm.args]}
    : pnpm

async function runCommand(
  command,
  extraEnv,
  {lowPriority = false, signal} = {},
) {
  if (signal?.aborted) throw new Error(`Release gate aborted: ${command[0]}`)
  const started = Date.now()
  console.log(`[verify] start: ${command[0]}`)
  const result = await spawnPnpmAsync(
    lowPriority ? lowPriorityPnpm : pnpm,
    command,
    {
      stdio: 'inherit',
      signal,
      ...(extraEnv ? {env: {...process.env, ...extraEnv}} : {}),
    },
  )
  const elapsed = ((Date.now() - started) / 1000).toFixed(1)
  console.log(`[verify] done (${result.status}) in ${elapsed}s: ${command[0]}`)
  if (signal?.aborted) throw new Error(`Release gate aborted: ${command[0]}`)
  results[commandIndex.get(command)] = {command, exit: result.status}
  writeReport()
  if (result.status !== 0)
    throw new Error(`Release gate failed: ${command.join(' ')}`)
}

async function runPool(tasks, concurrency, abortController) {
  let cursor = 0
  let failure
  const workers = Array.from(
    {length: Math.min(concurrency, tasks.length)},
    async () => {
      while (!failure && !abortController?.signal.aborted) {
        const index = cursor++
        if (index >= tasks.length) return
        try {
          await tasks[index]()
        } catch (error) {
          failure ??= error
          abortController?.abort()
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
  'skyanchor:security',
  'skyanchor:e2e',
])
const wave3Names = new Set()
const chainedMiniflareNames = new Set([
  'skyanchor:worker:build',
  'skyanchor:worker:bench',
  'skyanchor:test',
  'skyanchor:zod:compat',
  'skyanchor:zod:patch:typecheck',
])
const buildWeb = byName('build-web')

const miniflareChain = [
  'skyanchor:worker:build',
  'skyanchor:worker:bench',
  'skyanchor:test',
  'skyanchor:zod:compat',
  'skyanchor:zod:patch:typecheck',
]
  .map(byName)
  .filter(Boolean)

/*
 * Order Wave 1 tasks so slot 1 runs the long Jest suite while slot 2 runs
 * fast, high-signal SkyAnchor checks first (format, notices, worker typecheck,
 * lint, miniflare/unit tests) before full app typecheck. Combined with
 * fail-fast sibling cancellation, common regressions fail in <80s instead of
 * waiting for build-web (~225s) while green runs still finish ahead of build-web.
 */
const wave1Abort = new AbortController()
const wave1Tasks = []
const testCmd = byName('test')
const fastWave1Names = [
  'skyanchor:format:check',
  'skyanchor:asset:notices',
  'typecheck:worker',
  'skyanchor:publication',
  'lint',
]
const typecheckCmd = byName('typecheck')
const runWave1 = command =>
  runCommand(command, undefined, {
    lowPriority: !fastOnly,
    signal: wave1Abort.signal,
  })
if (testCmd) wave1Tasks.push(() => runWave1(testCmd))
if (fastOnly && typecheckCmd) wave1Tasks.push(() => runWave1(typecheckCmd))
for (const name of fastWave1Names) {
  const cmd = byName(name)
  if (cmd) wave1Tasks.push(() => runWave1(cmd))
}
if (miniflareChain.length) {
  wave1Tasks.push(async () => {
    for (const step of miniflareChain) await runWave1(step)
  })
}
if (!fastOnly && typecheckCmd) wave1Tasks.push(() => runWave1(typecheckCmd))

const scheduledWave1Names = new Set([
  'build-web',
  'test',
  'typecheck',
  ...fastWave1Names,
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

function runShellAsync(command, args, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      resolve({status: 1})
      return
    }
    const child = spawn(command, args, {stdio: 'inherit'})
    const onAbort = () => {
      try {
        child.kill('SIGTERM')
      } catch {}
    }
    signal?.addEventListener('abort', onAbort, {once: true})
    child.on('error', error => {
      signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    child.on('close', status => {
      signal?.removeEventListener('abort', onAbort)
      resolve({status: status ?? 1})
    })
  })
}

async function installWebkitDeps(signal) {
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
      const update = await runShellAsync(
        'sudo',
        ['nice', '-n', '10', 'apt-get', 'update'],
        signal,
      )
      if (update.status === 0) {
        const install = await runShellAsync(
          'sudo',
          [
            'nice',
            '-n',
            '10',
            'apt-get',
            'install',
            '-y',
            '--no-install-recommends',
            '--no-upgrade',
            ...packages,
          ],
          signal,
        )
        if (install.status === 0) return {status: 0}
      }
      if (signal?.aborted) return {status: 1}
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
      signal,
    },
  )
}

/*
 * Wave 1: run the web export concurrently with verification tasks (and optional
 * CI WebKit installation) so all non-export checks and browser binaries finish
 * ahead of Wave 2. Abort all running siblings immediately on first failure.
 */
const metroWorkers = String(Math.max(2, Math.min(4, os.availableParallelism())))
const installWebkit =
  !fastOnly && process.env.SKYANCHOR_INSTALL_WEBKIT === '1'
    ? (async () => {
        const started = Date.now()
        console.log('[verify] start: playwright install webkit + deps')
        const [browserResult, depsResult] = await Promise.all([
          spawnPnpmAsync(
            lowPriorityPnpm,
            ['exec', 'playwright', 'install', 'webkit'],
            {
              stdio: 'inherit',
              signal: wave1Abort.signal,
            },
          ),
          installWebkitDeps(wave1Abort.signal),
        ])
        const elapsed = ((Date.now() - started) / 1000).toFixed(1)
        const status =
          browserResult.status !== 0 ? browserResult.status : depsResult.status
        console.log(
          `[verify] done (${status}) in ${elapsed}s: playwright install webkit + deps`,
        )
        if (status !== 0) {
          wave1Abort.abort()
          throw new Error('Playwright WebKit installation failed')
        }
      })()
    : Promise.resolve()
let firstWave1Error = null
const recordWave1Failure = error => {
  if (!firstWave1Error) firstWave1Error = error
  wave1Abort.abort()
  throw error
}
const wave1Branches = [
  !fastOnly && buildWeb
    ? runCommand(
        buildWeb,
        {
          SKYANCHOR_PREPARED: '1',
          SKYANCHOR_METRO_WORKERS: metroWorkers,
        },
        {signal: wave1Abort.signal},
      ).catch(recordWave1Failure)
    : Promise.resolve(),
  runPool(wave1Tasks, fastOnly ? 3 : 2, wave1Abort).catch(recordWave1Failure),
  installWebkit.catch(recordWave1Failure),
]
const wave1Settled = await Promise.allSettled(wave1Branches)
if (firstWave1Error) throw firstWave1Error
const wave1Failure = wave1Settled.find(entry => entry.status === 'rejected')
if (wave1Failure) throw wave1Failure.reason

if (fastOnly) {
  console.log('[verify:fast] all fast static and unit checks passed')
  process.exit(0)
}

/*
 * Wave 2: post-export checks, security gate, and sharded browser E2E run
 * concurrently, aborting siblings immediately on first failure so security or
 * boundary regressions fail fast in ~4s instead of waiting for E2E.
 */
const wave2Abort = new AbortController()
const wave2Tasks = commands
  .filter(command => wave2Names.has(command[0]))
  .map(
    command => () =>
      runCommand(command, undefined, {signal: wave2Abort.signal}),
  )
await runPool(wave2Tasks, 4, wave2Abort)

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
