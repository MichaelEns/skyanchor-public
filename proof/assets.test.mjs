import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'
import {applyNanoFonts} from '../scripts/icons/lib.mts'

const sourceFiles = directory =>
  fs.readdirSync(directory, {withFileTypes: true}).flatMap(entry => {
    const file = path.join(directory, entry.name)
    return entry.isDirectory() ? sourceFiles(file) : [file]
  })

test('native font binaries and glyph maps match fresh permitted SVG inputs', async () => {
  assert.deepEqual(
    await applyNanoFonts({check: true, repoRoot: process.cwd()}),
    [],
  )
})

test('native and shared source asset references resolve without retired iPad video or vendor glyph assignments', () => {
  for (const file of sourceFiles('src').filter(file =>
    /\.(ts|tsx)$/.test(file),
  )) {
    const text = fs.readFileSync(file, 'utf8')
    for (const [, relative] of text.matchAll(
      /require\(['"]([^'"]*assets\/[^'"]+)['"]\)/g,
    )) {
      assert.ok(
        fs.existsSync(path.resolve(path.dirname(file), relative)),
        `${file}: missing source asset ${relative}`,
      )
    }
    assert.ok(!text.includes('ipad_beta_nux'), file)
    if (
      file.includes(path.join('components', 'icons')) &&
      !/nano|TEMPLATE|glyphMaps|\.test\./.test(file)
    ) {
      assert.ok(!/\bglyph\s*:/.test(text), `${file}: vendor glyph assignment`)
    }
  }
})

test('Generated Lucide exports preserve independent supplier paths, primitive layout and stroked metadata', () => {
  const inventory = JSON.parse(
    fs.readFileSync(
      path.join('scripts', 'skyanchor', 'asset-mappings.json'),
      'utf8',
    ),
  )
  for (const entry of inventory.filter(
    entry => entry.source !== 'skyanchor-original',
  )) {
    const supplier = fs.readFileSync(
      path.join(
        'node_modules',
        'lucide-static',
        'icons',
        entry.source + '.svg',
      ),
      'utf8',
    )
    const output = {}
    const iconFile = path.join(...entry.file.split(/[/\\]/))
    runInNewContext(
      ts.transpileModule(fs.readFileSync(iconFile, 'utf8'), {
        compilerOptions: {module: ts.ModuleKind.CommonJS},
      }).outputText,
      {
        exports: output,
        require: name => {
          assert.equal(name, '#/components/icons/TEMPLATE')
          return {
            createSVG: options => ({
              ...options,
              svgPaths: options.elements.map(element => element.d),
              svgViewBox: options.viewBox,
            }),
          }
        },
      },
    )
    const icon = output[entry.export]
    const supplierPaths = [
      ...supplier.matchAll(/<path\b[^>]*\bd="([^"]*)"/g),
    ].map(match => match[1])
    const supplierElements = [
      ...supplier.matchAll(/<(path|circle|rect|line|polyline|polygon)\b/g),
    ]
    assert.equal(icon.elements.length, supplierElements.length, entry.export)
    assert.deepEqual(
      Array.from(icon.svgPaths).filter(d => supplierPaths.includes(d)),
      supplierPaths,
      entry.export + ': original path strings must remain independent',
    )
    assert.equal(icon.svgViewBox, '0 0 24 24', entry.export)
    assert.equal(icon.svgStrokeWidth, 2, entry.export)
    for (const element of icon.elements) {
      assert.equal(element.type, 'path')
      assert.ok(element.d)
      assert.equal(element.fill, 'none')
      assert.equal(element.stroke, 'currentColor')
      assert.equal(element.strokeWidth, 2)
      assert.equal(element.strokeLinecap, 'round')
      assert.equal(element.strokeLinejoin, 'round')
    }
    if (entry.source === 'x') {
      assert.deepEqual(Array.from(icon.svgPaths), ['M18 6 6 18', 'm6 6 12 12'])
    }
    if (entry.source === 'circle') {
      assert.deepEqual(Array.from(icon.svgPaths), [
        'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0',
      ])
    }
  }
})
