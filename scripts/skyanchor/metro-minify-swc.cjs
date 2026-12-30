'use strict'

const swc = require('@swc/core')
const remapping = require('@jridgewell/remapping')

/**
 * Fast SWC-based Metro minifier for web exports. Preserves composed source maps
 * so build-web.mjs can extract exact runtime package and dependency evidence.
 */
function minify({code, filename, map, reserved}) {
  const result = swc.minifySync(code, {
    ecma: 2020,
    module: 'unknown',
    compress: {
      reduce_funcs: false,
    },
    mangle: {
      toplevel: false,
      reserved: Array.isArray(reserved) ? reserved : [],
    },
    format: {
      asciiOnly: true,
      wrapIife: true,
    },
    sourceMap: Boolean(map),
  })

  if (!map || !result.map) {
    return {code: result.code}
  }

  const swcMap = JSON.parse(result.map)
  swcMap.sources = [filename]
  const composed = remapping([swcMap, map], () => null, {
    excludeContent: true,
  })

  return {
    code: result.code,
    map: {
      ...composed,
      sources: composed.sources.map(source => source ?? filename),
    },
  }
}

module.exports = minify
