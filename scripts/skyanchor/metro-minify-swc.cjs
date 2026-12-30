'use strict'

const swc = require('@swc/core')

/**
 * Fast SWC-based Metro minifier for web exports.
 *
 * build-web.mjs only reads `map.sources` and `map.sourcesContent` (which Metro
 * populates from `module.path` and `module.getSource()` regardless of token
 * mappings) and then deletes the `.map` files. Omitting per-token source maps
 * here avoids SWC VLQ generation and `@jridgewell/remapping` across every
 * module without altering bundle output or source evidence.
 */
function minify({code, reserved}) {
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
    sourceMap: false,
  })

  return {code: result.code}
}

module.exports = minify
