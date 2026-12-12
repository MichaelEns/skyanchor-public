import fs from 'node:fs'
import path from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {advisoryIdentity, digest} from './dependency-evidence.mjs'

export const spawnPatch = JSON.parse(
  fs.readFileSync(path.join('patches', 'cross-spawn-security.json'), 'utf8'),
)

export function isReviewedSpawnAdvisory(advisory) {
  return isDeepStrictEqual(advisoryIdentity(advisory), spawnPatch.advisory)
}

export function verifySpawnBackport(root) {
  if (digest(fs.readFileSync(spawnPatch.patch)) !== spawnPatch.patchSha256)
    throw new Error('Command parser patch drift')
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json')))
  if (
    manifest.name !== spawnPatch.package ||
    manifest.version !== spawnPatch.version
  )
    throw new Error('Command parser supplier identity drift')
  const walk = directory =>
    fs.readdirSync(directory, {withFileTypes: true}).flatMap(entry => {
      if (directory === root && entry.name === 'node_modules') return []
      const file = path.join(directory, entry.name)
      return entry.isDirectory() ? walk(file) : [file]
    })
  const files = walk(root).map(file =>
    path.relative(root, file).split(path.sep).join('/'),
  )
  if (!isDeepStrictEqual(files.sort(), Object.keys(spawnPatch.files).sort()))
    throw new Error(
      'Command parser supplier file-set drift: ' +
        JSON.stringify({
          unexpected: files
            .filter(file => !Object.hasOwn(spawnPatch.files, file))
            .slice(0, 10),
          missing: Object.keys(spawnPatch.files).filter(
            file => !files.includes(file),
          ),
        }),
    )
  for (const [file, hash] of Object.entries(spawnPatch.files))
    if (digest(fs.readFileSync(path.join(root, ...file.split('/')))) !== hash)
      throw new Error(`Command parser backport mismatch: ${file}`)
  return true
}
