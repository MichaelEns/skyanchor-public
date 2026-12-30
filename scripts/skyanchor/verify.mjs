import fs from 'node:fs'
import os from 'node:os'
import {spawnSync} from 'node:child_process'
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
  report.commands = results.filter(Boolean)
  fs.writeFileSync(
    'proof-release-report.json',
    JSON.stringify(report, null, 2) + '\n',
  )
}

async function runCommand(command, extraEnv) {
  const started = Date.now()
  console.log(`[verify] start: ${command[0]}`)
  const result = await spawnPnpmAsync(pnpm, command, {
    stdio: 'inherit',
    ...(extraEnv ? {env: {...process.env, ...extraEnv}} : {}),
  })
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

const wave1Tasks = []
if (miniflareChain.length) {
  wave1Tasks.push(async () => {
    for (const step of miniflareChain) await runCommand(step)
  })
}
const publicationCmd = byName('skyanchor:publication')
if (publicationCmd) wave1Tasks.push(() => runCommand(publicationCmd))

const deferredTasks = []
for (const command of commands) {
  const name = command[0]
  if (
    name === 'build-web' ||
    name === 'skyanchor:publication' ||
    wave2Names.has(name) ||
    wave3Names.has(name) ||
    chainedMiniflareNames.has(name)
  )
    continue
  if (name === 'test') deferredTasks.push(() => runCommand(command))
  else wave1Tasks.push(() => runCommand(command))
}
wave1Tasks.push(...deferredTasks)

/*
 * Wave 1: run the web export concurrently with verification tasks (and optional
 * CI WebKit installation) so all non-export checks and browser binaries finish
 * ahead of Wave 2.
 */
const metroWorkers = String(Math.max(2, Math.min(4, os.availableParallelism())))
const installWebkit =
  process.env.SKYANCHOR_INSTALL_WEBKIT === '1'
    ? (async () => {
        const started = Date.now()
        console.log('[verify] start: playwright install --with-deps webkit')
        const result = await spawnPnpmAsync(
          pnpm,
          ['exec', 'playwright', 'install', '--with-deps', 'webkit'],
          {stdio: 'inherit'},
        )
        const elapsed = ((Date.now() - started) / 1000).toFixed(1)
        console.log(
          `[verify] done (${result.status}) in ${elapsed}s: playwright install --with-deps webkit`,
        )
        if (result.status !== 0)
          throw new Error('Playwright WebKit installation failed')
      })()
    : Promise.resolve()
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
