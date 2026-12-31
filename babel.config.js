/**
 * React Compiler tags generated nodes with loc = Symbol(GeneratedSource),
 * which breaks the structuredClone Metro performs on the AST when
 * EXPO_UNSTABLE_TREE_SHAKING is enabled. Strip them after all other
 * transforms have run.
 *
 * @returns {import('@babel/core').PluginObj}
 */
const stripSymbolLocs = () => ({
  post(file) {
    const stack = [file.ast.program]
    while (stack.length > 0) {
      const node = stack.pop()
      if (!node || typeof node !== 'object') {
        continue
      }
      if (typeof node.loc === 'symbol') {
        node.loc = undefined
      }
      for (const key in node) {
        if (key === 'loc' || key === 'start' || key === 'end') {
          continue
        }
        const value = node[key]
        if (Array.isArray(value)) {
          for (let i = 0; i < value.length; i++) {
            const item = value[i]
            if (item && typeof item === 'object') {
              stack.push(item)
            }
          }
        } else if (
          value &&
          typeof value === 'object' &&
          typeof value.type === 'string'
        ) {
          stack.push(value)
        }
      }
    }
  },
})

/**
 * Inline Sentry's debug flags before Metro tree shaking. Replacing only the
 * global is insufficient because Metro cannot propagate DEBUG_BUILD's value
 * across module boundaries to remove the guarded logging code.
 *
 * @param {{types: typeof import('@babel/types')}} api
 * @returns {import('@babel/core').PluginObj}
 */
const stripSentryDebug = ({types}) => ({
  visitor: {
    ImportDeclaration(path, state) {
      if (
        !/[/\\]node_modules[/\\]@sentry[/\\]/.test(state.filename ?? '') ||
        !/^(?:\.\.?\/)+debug-build(?:\.js)?$/.test(path.node.source.value)
      ) {
        return
      }

      for (const specifier of path.get('specifiers')) {
        if (
          !specifier.isImportSpecifier() ||
          !types.isIdentifier(specifier.node.imported, {name: 'DEBUG_BUILD'})
        ) {
          continue
        }
        const binding = path.scope.getBinding(specifier.node.local.name)
        for (const reference of binding?.referencePaths ?? []) {
          // Preserve re-exports; only replace expressions using this binding.
          if (!reference.parentPath.isExportSpecifier()) {
            reference.replaceWith(types.booleanLiteral(false))
          }
        }
      }
    },
    ReferencedIdentifier(path) {
      if (
        path.node.name === '__SENTRY_DEBUG__' &&
        !path.scope.hasBinding('__SENTRY_DEBUG__')
      ) {
        path.replaceWith(types.booleanLiteral(false))
      }
    },
  },
})

const isNodeModules = filename =>
  typeof filename === 'string' && /[/\\]node_modules[/\\]/.test(filename)

const isCompiledLocale = filename =>
  typeof filename === 'string' &&
  /[/\\]src[/\\]locale[/\\]locales[/\\][^/\\]+[/\\]messages\.ts$/.test(filename)

const isGeneratedLexicon = filename =>
  typeof filename === 'string' && /[/\\]src[/\\]lexicons[/\\]/.test(filename)

const isStaticIcon = filename =>
  typeof filename === 'string' &&
  /[/\\]src[/\\]components[/\\]icons[/\\]/.test(filename) &&
  !/[/\\]nano(?:\.test)?\.tsx$/.test(filename)

const isWorkletsNodeModule = filename =>
  /[/\\]node_modules[/\\](?:react-native-reanimated|react-native-worklets|react-native-gesture-handler|react-native-keyboard-controller|react-native-drawer-layout|react-native-screens|sonner-native|@expo[/\\]ui)[/\\]/.test(
    filename,
  )

const isWebBuild = process.env.EAS_BUILD_PLATFORM === 'web'

const workletsPluginOptions = {
  bundleMode: !isWebBuild,
  strictGlobal: true, // optional, but recommended
  ...(isWebBuild
    ? {
        omitNativeOnlyData: true,
        disableSourceMaps: true,
        substituteWebPlatformChecks: true,
      }
    : {}),
}

/**
 * @param {import("@babel/core").ConfigAPI} api
 * @returns {import("@babel/core").InputOptions}
 */
module.exports = function (api) {
  const isTest = api.env('test')

  return {
    presets: [
      [
        'babel-preset-expo',
        {
          lazyImports: true,
          native: {
            // Disable ESM -> CJS compilation because Metro takes care of it.
            // However, we need it in Jest tests since those run without Metro.
            disableImportExportTransform: !isTest,
          },
        },
      ],
    ],
    plugins: [
      // cannot use `env` field because it will put them after
      // the `react-native-worklets/plugin` plugin
      ...(isTest
        ? [
            [
              'module-resolver',
              {
                alias: {
                  // This needs to be mirrored in tsconfig.json
                  '#': './src',
                  crypto: './src/platform/crypto.ts',
                },
              },
            ],
            '@babel/plugin-transform-class-static-block',
            // Compile `import()` to require so jest (which runs without
            // `--experimental-vm-modules`) can execute lazily-loaded modules
            // like `@ipld/dag-cbor` via its moduleNameMapper.
            '@babel/plugin-transform-dynamic-import',
          ]
        : []),
    ],
    overrides: [
      {
        exclude: filename =>
          isNodeModules(filename) ||
          isCompiledLocale(filename) ||
          isGeneratedLexicon(filename) ||
          isStaticIcon(filename),
        plugins: [
          ['@lingui/babel-plugin-lingui-macro', {stripMessageField: false}],
          ['babel-plugin-react-compiler', {target: '19'}],
          ...(api.env('production') ? ['transform-remove-console'] : []),
          ...(!isTest ? [stripSymbolLocs] : []),
        ],
      },
      ...(api.env('production')
        ? [
            {
              test: filename =>
                typeof filename !== 'string' ||
                /[/\\]node_modules[/\\]@sentry[/\\]/.test(filename),
              plugins: [stripSentryDebug],
            },
          ]
        : []),
      ...(!isTest
        ? [
            {
              exclude: filename =>
                isCompiledLocale(filename) ||
                isGeneratedLexicon(filename) ||
                isStaticIcon(filename) ||
                (isNodeModules(filename) && !isWorkletsNodeModule(filename)),
              plugins: [
                ['react-native-worklets/plugin', workletsPluginOptions],
              ], // NOTE: this plugin MUST be last
            },
          ]
        : []),
    ],
  }
}
