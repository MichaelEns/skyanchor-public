import {pnpmCommand, spawnPnpmAsync} from './pnpm-cli.mjs'

const pnpm = pnpmCommand()
const tasks = ['typecheck:ios', 'typecheck:android', 'typecheck:web']

const results = await Promise.all(
  tasks.map(task => spawnPnpmAsync(pnpm, ['run', task], {stdio: 'inherit'})),
)
const failed = results.find(result => result.status !== 0)
if (failed) {
  process.exitCode = failed.status
}
