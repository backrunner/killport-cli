import antfu from '@antfu/eslint-config'

export default antfu({
  type: 'lib',
  typescript: {
    tsconfigPath: 'tsconfig.json',
  },
  formatters: {
    markdown: 'prettier',
  },
  ignores: [
    'node_modules/',
    'bin/',
    '.history/',
    '**/*.min.js',
    '**/*-min.js',
    '**/*.bundle.js',
  ],
  // This is a CLI tool; writing to stdout/stderr is its primary job.
  rules: {
    'no-console': 'off',
    'node/prefer-global/process': 'off',
  },
  isInEditor: true,
})
