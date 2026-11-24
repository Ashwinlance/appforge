// Lint: ESLint's recommended correctness rules. Server code is Node (CommonJS); browser code shares globals between
// files (the page's own functions), so undefined-variable checks are left to the browser tests there.
import js from '@eslint/js';
import globals from 'globals';
const relaxed = { 'no-empty': 'off', 'no-control-regex': 'off', 'no-useless-escape': 'off', 'no-cond-assign': 'off' };
export default [
  { linterOptions: { reportUnusedDisableDirectives: 'off' } },   // public/formula.js keeps a note on an intentional ==
  { ignores: ['node_modules/**', 'mobile/**', 'public/vendor/**', 'data/**'] },
  { files: ['server.js', 'generator.js', 'lib/**/*.js', 'tests/**/*.js', 'deploy/**/*.js'], languageOptions: { ecmaVersion: 2024, sourceType: 'commonjs', globals: { ...globals.node } },
    rules: { ...js.configs.recommended.rules, ...relaxed, 'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }] } },
  { files: ['public/**/*.js'], languageOptions: { ecmaVersion: 2024, sourceType: 'script', globals: { ...globals.browser, ...globals.serviceworker } },
    rules: { ...js.configs.recommended.rules, ...relaxed, 'no-undef': 'off', 'no-unused-vars': 'off', 'no-redeclare': 'off' } },
];
