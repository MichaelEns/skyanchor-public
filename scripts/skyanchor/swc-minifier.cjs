'use strict'

const swc = require('@swc/core')

/**
 * Drop-in Metro minifier backed by @swc/core's native Rust minifier.
 * Keeps output ES5-compatible for check-web-browser-support and preserves
 * Metro's source map shape for bundle evidence.
 */
async function minifier(options) {
  const {code, map, reserved, config = {}, filename} = options
  const wantSourceMap = Boolean(map) && config.sourceMap !== false
  const result = swc.minifySync(code, {
    compress: {
      ecma: 5,
    },
    mangle:
      config.mangle === false
        ? false
        : {
            reserved: reserved ?? [],
          },
    format: {
      comments: false,
    },
    module: 'unknown',
    sourceMap: wantSourceMap,
    inlineSourcesContent: false,
  })
  if (!wantSourceMap || result.map == null) {
    return {code: result.code}
  }
  const parsedMap = JSON.parse(result.map)
  return {
    code: result.code,
    map: {
      ...parsedMap,
      sources: [filename],
    },
  }
}

module.exports = minifier
