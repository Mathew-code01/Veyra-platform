/**
 * Minimal ESLint 9 flat config.
 *
 * typescript-eslint is not installed in this workspace, so TypeScript files
 * are linted as JavaScript after a type-stripping transpile. This keeps the
 * built-in ESLint rules useful for syntax and obvious mistakes without adding
 * a new toolchain dependency.
 */
const ts = require('typescript');

const languageOptions = {
  ecmaVersion: 2022,
  sourceType: 'module',
  globals: {
    Buffer: 'readonly',
    URL: 'readonly',
    URLSearchParams: 'readonly',
    TextEncoder: 'readonly',
    TextDecoder: 'readonly',
    AbortController: 'readonly',
    Headers: 'readonly',
    Request: 'readonly',
    Response: 'readonly',
    console: 'readonly',
    crypto: 'readonly',
    fetch: 'readonly',
    globalThis: 'readonly',
    process: 'readonly',
    queueMicrotask: 'readonly',
    structuredClone: 'readonly',
    setTimeout: 'readonly',
    clearTimeout: 'readonly',
    setInterval: 'readonly',
    clearInterval: 'readonly',
    describe: 'readonly',
    it: 'readonly',
    expect: 'readonly',
    vi: 'readonly',
    beforeEach: 'readonly',
    afterEach: 'readonly',
    beforeAll: 'readonly',
    afterAll: 'readonly',
  },
};

const recommendedCoreRules = {
  'no-cond-assign': 'error',
  'no-constant-condition': 'error',
  'no-debugger': 'error',
  'no-dupe-args': 'error',
  'no-dupe-keys': 'error',
  'no-duplicate-case': 'error',
  'no-empty-character-class': 'error',
  'no-ex-assign': 'error',
  'no-func-assign': 'error',
  'no-irregular-whitespace': 'warn',
  'no-obj-calls': 'error',
  'no-sparse-arrays': 'error',
  'no-unexpected-multiline': 'error',
  'no-unreachable': 'error',
  'no-unsafe-finally': 'error',
  'use-isnan': 'error',
  'valid-typeof': 'error',
};

const typescriptProcessor = {
  preprocess(text, filename) {
    return [
      ts.transpileModule(text, {
        fileName: filename,
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          verbatimModuleSyntax: true,
          removeComments: false,
          isolatedModules: true,
        },
      }).outputText,
    ];
  },
  postprocess(messages) {
    return messages[0] ?? [];
  },
};

module.exports = [
  {
    ignores: ['**/node_modules/**', '**/dist/**', '**/coverage/**', '**/.tsbuildinfo'],
  },
  {
    files: ['**/*.ts', '**/*.tsx'],
    processor: typescriptProcessor,
    languageOptions,
    rules: recommendedCoreRules,
  },
  {
    files: ['**/*.js', '**/*.cjs', '**/*.mjs'],
    languageOptions,
    rules: recommendedCoreRules,
  },
];
