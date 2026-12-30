import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'

function command(root, args, encoding = 'utf8', input) {
  const result = spawnSync('git', ['--no-replace-objects', ...args], {
    cwd: root,
    encoding,
    input,
    maxBuffer: 256 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Publication Git ${args[0]} failed`)
  return result.stdout
}
const hash = data => createHash('sha256').update(data).digest('hex')

function readObjects(root, ids, expectedType) {
  const objects = new Map()
  for (let start = 0; start < ids.length; start += 512) {
    const batch = ids.slice(start, start + 512)
    const bytes = command(
      root,
      ['cat-file', '--batch'],
      null,
      batch.join('\n') + '\n',
    )
    let offset = 0
    for (const oid of batch) {
      const end = bytes.indexOf(10, offset)
      const header = /^([0-9a-f]{40}) (blob|tree) (\d+)$/.exec(
        bytes.subarray(offset, end).toString('ascii'),
      )
      if (!header || header[1] !== oid || header[2] !== expectedType)
        throw new Error(`Invalid publication ${expectedType} stream`)
      offset = end + 1
      const length = Number(header[3])
      if (!Number.isSafeInteger(length) || bytes[offset + length] !== 10)
        throw new Error(`Truncated publication ${expectedType} stream`)
      objects.set(oid, bytes.subarray(offset, offset + length))
      offset += length + 1
    }
    if (offset !== bytes.length)
      throw new Error(`Unexpected publication ${expectedType} stream suffix`)
  }
  return objects
}

function parseTree(bytes) {
  const entries = []
  let offset = 0
  while (offset < bytes.length) {
    const space = bytes.indexOf(32, offset)
    const nul = bytes.indexOf(0, space + 1)
    if (space < 0 || nul < 0 || nul + 21 > bytes.length)
      throw new Error('Invalid publication tree entry')
    const mode = bytes.subarray(offset, space).toString('ascii')
    if (mode !== '100644' && mode !== '100755' && mode !== '40000')
      throw new Error('Symlinks/submodules/unknown Git modes are excluded')
    const name = bytes.subarray(space + 1, nul).toString('utf8')
    const oid = bytes.subarray(nul + 1, nul + 21).toString('hex')
    entries.push({mode, name, oid})
    offset = nul + 21
  }
  return entries
}
const privateContent = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[A-Z0-9]{16})\b/,
  /\b(?:accessJwt|refreshJwt|access_token|refresh_token|client_secret)\s*["']?\s*:\s*["'][A-Za-z0-9_.-]{32,}["']/,
  /[A-Za-z]:[\\/]+Users[\\/]+(?!<|example(?:[\\/]|$))[^\\/\s"'<>]+/i,
  /(?:^|[\s"'`=(])\/(?:Users|home)\/(?!<|example(?:\/|$))[^/\s"'<>]+/,
  /https:\/\/(?!app-cms-production\.bsky\.workers\.dev(?:[\/\s]|$))[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\b/i,
  /https:\/\/github\.com\/MichaelEns\/skyanchor(?:[\/#?"'\s]|$)/,
  /["']account_id["']\s*:\s*["'][0-9a-f]{32}["']/i,
]
export function inspectFile(file, bytes) {
  if (
    !/^[A-Za-z0-9_./@+()[\] -]+$/.test(file) ||
    file.split('/').some(part => !part || part === '.' || part === '..') ||
    /(?:^|\/)(?:\.git|\.wrangler|node_modules|dist|tooling)(?:\/|$)/i.test(
      file,
    ) ||
    /^(?:sessions?|backups?|captures?)(?:\/|$)/i.test(file) ||
    /(?:^|\/)\.pre-pr-sweep-state$/.test(file) ||
    /(?:^|\/)(?:default\.enc|wrangler\.local\.jsonc|proof-[^/]+\.(?:json|png|txt)|.*\.(?:bundle|zip|tgz|tar|gz|enc|log|bak|sqlite|sqlite3|db|p12|p8|key))$/i.test(
      file,
    ) ||
    (/\.pem$/i.test(file) && file !== 'code-signing/certificate.pem') ||
    (/\.sql$/i.test(file) &&
      file !== 'worker/schema.sql' &&
      !/^worker\/migrations\/\d{4}_[a-z_]+\.sql$/.test(file)) ||
    (/(?:^|\/)\.env(?:\.|$)/.test(file) &&
      !['.env.e2e', '.env.example'].includes(file))
  )
    throw new Error(`Excluded publication path: ${file}`)
  const text = bytes.toString('utf8')
  if (privateContent.some(pattern => pattern.test(text)))
    throw new Error(`Potential private metadata in ${file}; review locally`)
  if (bytes.includes(0)) return
  if (
    file === 'code-signing/certificate.pem' &&
    !/^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n?$/.test(
      text,
    )
  )
    throw new Error('Only the upstream public certificate is allowed here')
  if (file === 'public/skyanchor.html' && /mailto:/i.test(text))
    throw new Error(
      'Public support must use repository issues, not a private mailbox',
    )
  if (text.includes('\r')) throw new Error(`Tracked text must use LF: ${file}`)
  if (
    /["']database_id["']\s*:\s*["']([^"']+)["']/.test(text) &&
    !text.includes('"database_id": "00000000-0000-4000-8000-000000000000"')
  )
    throw new Error(`Non-placeholder deployment identifier in ${file}`)
}

export function inspectWorkflow(file, text, historical = false) {
  const requiredCandidate =
    file === '.github/workflows/skyanchor-candidate.yml' &&
    (!historical ||
      text.includes('name: Require owner activation before checkout'))
  const ownerMerge = file === '.github/workflows/skyanchor-owner-merge.yml'
  const requiredActivation = requiredCandidate || ownerMerge
  const publicGuard =
    "github.repository == 'MichaelEns/skyanchor-public' && github.event.repository.private == false"
  const guard =
    "github.repository == 'MichaelEns/skyanchor-public' && github.event.repository.private == false && vars.SKYANCHOR_ZERO_SPEND_VERIFIED == 'true' && vars.SKYANCHOR_AUTOMATION_ENABLED == 'true'"
  const jobs = text.split(/^jobs:\s*$/m)
  if (jobs.length !== 2)
    throw new Error(`Unknown workflow job structure in ${file}`)
  const blocks = jobs[1]
    .split(/(?=^ {2}[a-z][a-z0-9_-]*:\s*$)/m)
    .filter(block => block.trim())
  if (!blocks.length) throw new Error(`Missing guarded jobs in ${file}`)
  for (const block of blocks) {
    const conditional = /^ {4}if: (.+)$/m.exec(block)?.[1]
    if (
      !conditional ||
      !(requiredActivation
        ? conditional === publicGuard
        : conditional.replace(/^always\(\) && /, '').startsWith(guard)) ||
      [...block.matchAll(/^ {4}runs-on: (.+)$/gm)].length !== 1 ||
      !/^ {4}timeout-minutes: [1-9]\d*$/m.test(block)
    )
      throw new Error(`Missing per-job public/cost/time guard in ${file}`)
  }
  if (requiredActivation) {
    const firstStep = blocks[0].split(/^ {6}- /m)[1]
    if (
      blocks.length !== 1 ||
      /continue-on-error:/.test(blocks[0]) ||
      (requiredCandidate &&
        !/^ {4}name: SkyAnchor exact candidate$/m.test(blocks[0])) ||
      !firstStep?.startsWith(
        'name: Require owner activation before checkout\n',
      ) ||
      !firstStep.includes(
        "throw 'Owner activation and verified setup evidence required; required check must fail, not skip'",
      ) ||
      !firstStep.includes(
        "if ($env:ENABLED -ne 'true' -or $env:ZERO_SPEND -ne 'true' -or $env:FORK_APPROVAL -ne 'true' -or [string]::IsNullOrWhiteSpace($env:ADMIN_POLICY) -or $env:BUDGET_EVIDENCE -notmatch '^https://github\\.com/MichaelEns/skyanchor-public/issues/[1-9]\\d*$') {",
      ) ||
      firstStep.includes('continue-on-error:') ||
      /^ {8}if:/m.test(firstStep) ||
      !firstStep.includes('shell: pwsh') ||
      ![
        'ENABLED: ${{ vars.SKYANCHOR_AUTOMATION_ENABLED }}',
        'ZERO_SPEND: ${{ vars.SKYANCHOR_ZERO_SPEND_VERIFIED }}',
        'FORK_APPROVAL: ${{ vars.SKYANCHOR_FORK_APPROVAL_VERIFIED }}',
        'ADMIN_POLICY: ${{ vars.SKYANCHOR_ADMIN_POLICY_ATTESTATION }}',
        'BUDGET_EVIDENCE: ${{ vars.SKYANCHOR_ZERO_SPEND_EVIDENCE }}',
      ].every(value => firstStep.includes(value))
    )
      throw new Error(
        'Required candidate must fail before checkout when owner activation is unavailable',
      )
  }
  for (const required of [
    "github.repository == 'MichaelEns/skyanchor-public'",
    'github.event.repository.private == false',
    "vars.SKYANCHOR_ZERO_SPEND_VERIFIED == 'true'",
    "vars.SKYANCHOR_AUTOMATION_ENABLED == 'true'",
    'timeout-minutes:',
  ])
    if (
      !text.includes(required) &&
      !(requiredActivation && required.startsWith('vars.'))
    )
      throw new Error(`Missing public/cost/time guard in ${file}`)
  if (
    /upload-artifact|download-artifact|actions\/cache|cache:\s*(?:true|npm|pnpm|yarn)|pull_request_target|workflow_run|secrets\.|self-hosted|ubuntu-\w+-\d+x|packages:\s*write|id-token:\s*write/i.test(
      text,
    ) ||
    [...text.matchAll(/runs-on:\s*([^\r\n]+)/g)].some(
      match =>
        !['windows-latest', 'ubuntu-latest', 'ubuntu-24.04'].includes(match[1]),
    ) ||
    !text.includes('persist-credentials: false')
  )
    throw new Error(`Unapproved workflow capability in ${file}`)
}

function inspectSurfaces(files, read) {
  const fileSet =
    files instanceof Map || files instanceof Set ? files : new Set(files)
  for (const file of [
    'LICENSE',
    'NOTICE.md',
    'ASSETS.md',
    'package.json',
    '.gitattributes',
  ])
    if (!fileSet.has(file))
      throw new Error(`Required publication surface missing: ${file}`)
  if (JSON.parse(read('package.json').toString('utf8')).private !== true)
    throw new Error(
      'Application packages must remain private to prevent registry publishing',
    )
  const attributes = read('.gitattributes').toString('utf8')
  if (
    /\bexport-(?:ignore|subst)\b/.test(attributes) ||
    !attributes.includes('* text=auto eol=lf')
  )
    throw new Error(
      'Archive must preserve reviewed LF source and legal notices without substitutions',
    )
}

export function verifyCurrent(root = process.cwd()) {
  const deleted = new Set(
    command(root, ['ls-files', '--deleted', '-z']).split('\0').filter(Boolean),
  )
  const files = command(root, [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '-z',
  ])
    .split('\0')
    .filter(file => file && !deleted.has(file))
  const errors = []
  const inventory = [...new Set(files)].sort().map(file => {
    const absolute = path.join(root, ...file.split('/'))
    if (!fs.lstatSync(absolute).isFile())
      throw new Error(`Non-regular publication file: ${file}`)
    const raw = fs.readFileSync(absolute)
    const bytes = raw.includes(0)
      ? raw
      : Buffer.from(raw.toString('latin1').replaceAll('\r\n', '\n'), 'latin1')
    try {
      inspectFile(file, bytes)
      if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(file))
        inspectWorkflow(file, bytes.toString('utf8'))
    } catch (error) {
      errors.push(error.message)
    }
    return {file, bytes: bytes.length, sha256: hash(bytes)}
  })
  if (errors.length)
    throw new Error(`Publication review failed:\n${errors.join('\n')}`)
  inspectSurfaces(
    inventory.map(entry => entry.file),
    file => fs.readFileSync(path.join(root, ...file.split('/'))),
  )
  return {
    prospectiveLfNormalized: true,
    files: inventory.length,
    inventorySha256: hash(JSON.stringify(inventory)),
    inventory,
  }
}

export function verifyPublication(root = process.cwd(), ref = 'HEAD') {
  const commits = command(root, ['rev-list', '--parents', ref])
    .trim()
    .split('\n')
  const roots = commits.filter(line => line.split(' ').length === 1)
  if (roots.length !== 1)
    throw new Error(
      'Exactly one independent sanitized publication root required',
    )
  const rootHeader = command(root, ['cat-file', 'commit', roots[0]]).split(
    '\n\n',
  )[0]
  if (/^parent /m.test(rootHeader))
    throw new Error(
      'Publication root must be genuinely parentless, not a shallow boundary',
    )
  const rootAuthor = command(root, [
    'show',
    '-s',
    '--format=%ae%n%ce',
    roots[0],
  ])
    .trim()
    .split('\n')
  if (
    rootAuthor.some(
      email => email !== '44419611+MichaelEns@users.noreply.github.com',
    )
  )
    throw new Error('Publication root must have the owning no-reply identity')
  const identities = command(root, ['log', '--format=%ae%n%ce', ref])
    .trim()
    .split('\n')
  if (
    identities.some(
      email =>
        !/^(?:[^@\s]+@users\.noreply\.github\.com|noreply@github\.com)$/.test(
          email,
        ),
    )
  )
    throw new Error('Non-public author or committer identity')
  const trees = [
    ...new Set(command(root, ['log', '--format=%T', ref]).trim().split('\n')),
  ]
  const parsedTrees = new Map()
  let pendingTrees = trees
  while (pendingTrees.length) {
    const loaded = readObjects(root, pendingTrees, 'tree')
    const nextTrees = new Set()
    for (const [oid, raw] of loaded) {
      const parsed = parseTree(raw)
      parsedTrees.set(oid, parsed)
      for (const entry of parsed) {
        if (entry.mode === '40000' && !parsedTrees.has(entry.oid))
          nextTrees.add(entry.oid)
      }
    }
    pendingTrees = [...nextTrees]
  }
  const visitedSubtrees = new Set()
  const headEntries = []
  const collectHead = (treeOid, prefix) => {
    visitedSubtrees.add(`${prefix}:${treeOid}`)
    for (const {mode, name, oid} of parsedTrees.get(treeOid)) {
      const file = prefix ? `${prefix}/${name}` : name
      if (mode === '40000') collectHead(oid, file)
      else headEntries.push({mode, oid, file})
    }
  }
  collectHead(trees[0], '')
  const historicalEntries = []
  const surfaceOids = new Set()
  const surfaceFiles = new Set([
    'LICENSE',
    'NOTICE.md',
    'ASSETS.md',
    'package.json',
    '.gitattributes',
  ])
  const collectHistorical = (treeOid, prefix) => {
    const visitKey = `${prefix}:${treeOid}`
    if (visitedSubtrees.has(visitKey)) return
    visitedSubtrees.add(visitKey)
    for (const {mode, name, oid} of parsedTrees.get(treeOid)) {
      const file = prefix ? `${prefix}/${name}` : name
      if (mode === '40000') collectHistorical(oid, file)
      else historicalEntries.push({oid, file})
    }
  }
  for (let i = 1; i < trees.length; i++) {
    const rootTree = parsedTrees.get(trees[i])
    for (const entry of rootTree) {
      if (entry.mode !== '40000' && surfaceFiles.has(entry.name))
        surfaceOids.add(entry.oid)
    }
    collectHistorical(trees[i], '')
  }
  const blobIds = new Set(surfaceOids)
  for (const entry of headEntries) blobIds.add(entry.oid)
  for (const entry of historicalEntries) blobIds.add(entry.oid)
  const blobs = readObjects(root, [...blobIds], 'blob')
  for (const treeOid of trees) {
    const byFile = new Map()
    for (const entry of parsedTrees.get(treeOid)) {
      if (entry.mode !== '40000') byFile.set(entry.name, entry.oid)
    }
    inspectSurfaces(byFile, file => blobs.get(byFile.get(file)))
  }
  const checked = new Set()
  const inventory = headEntries.map(({mode, oid, file}) => {
    const bytes = blobs.get(oid)
    const key = `${file}:${oid}`
    if (!checked.has(key)) {
      inspectFile(file, bytes)
      if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(file))
        inspectWorkflow(file, bytes.toString('utf8'), false)
      checked.add(key)
    }
    return {file, mode, bytes: bytes.length, sha256: hash(bytes)}
  })
  for (const {oid, file} of historicalEntries) {
    const key = `${file}:${oid}`
    if (checked.has(key)) continue
    const bytes = blobs.get(oid)
    inspectFile(file, bytes)
    if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(file))
      inspectWorkflow(file, bytes.toString('utf8'), true)
    checked.add(key)
  }
  return {
    head: command(root, ['rev-parse', ref]).trim(),
    root: roots[0],
    commits: commits.length,
    trees: trees.length,
    files: inventory.length,
    inventorySha256: hash(JSON.stringify(inventory)),
    inventory,
    limitation:
      'Generic scanning requires independent owner review of all reachable objects and export/package surfaces.',
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const report =
    process.argv[2] === '--current' ? verifyCurrent() : verifyPublication()
  fs.writeFileSync(
    'proof-publication-report.json',
    JSON.stringify(report, null, 2) + '\n',
  )
  console.log(JSON.stringify({...report, inventory: undefined}))
}
