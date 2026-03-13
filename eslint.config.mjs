import tsParser from '@typescript-eslint/parser';
import tsPlugin from '@typescript-eslint/eslint-plugin';

/**
 * Architecture constraint: enforce unidirectional dependency flow.
 *
 *   shared (foundation) -> runtime -> gateway
 *
 * If you see a violation, do NOT bypass the rule.
 * Instead, restructure your code:
 *   - Move shared logic down into @claw/shared
 *   - Use dependency injection to avoid upward imports
 *   - Extract interfaces into @claw/shared/types.ts
 */

export default [
  {
    ignores: ['**/dist/**', '**/node_modules/**', '**/__tests__/**', 'packages/admin/**'],
  },
  {
    files: ['packages/shared/src/**/*.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
    },
    rules: {
      // shared must NEVER import from runtime, gateway, or admin
      'no-restricted-imports': ['error', {
        patterns: [
          {
            group: ['@claw/runtime', '@claw/runtime/*', '@claw/gateway', '@claw/gateway/*', '@claw/admin', '@claw/admin/*'],
            message: 'ARCHITECTURE VIOLATION: @claw/shared is the foundation layer and must not import from upstream packages. Move the needed code into @claw/shared instead.',
          },
          {
            group: ['../runtime/*', '../gateway/*', '../admin/*', '../../runtime/*', '../../gateway/*', '../../admin/*'],
            message: 'ARCHITECTURE VIOLATION: Do not use relative imports to reach upstream packages. Keep @claw/shared independent.',
          },
        ],
      }],
    },
  },
  {
    files: ['packages/runtime/src/**/*.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
    },
    rules: {
      // runtime must NEVER import from gateway or admin
      'no-restricted-imports': ['error', {
        patterns: [
          {
            group: ['@claw/gateway', '@claw/gateway/*', '@claw/admin', '@claw/admin/*'],
            message: 'ARCHITECTURE VIOLATION: @claw/runtime must not import from @claw/gateway or @claw/admin. Extract shared logic into @claw/shared, or use dependency injection.',
          },
          {
            group: ['../gateway/*', '../admin/*', '../../gateway/*', '../../admin/*'],
            message: 'ARCHITECTURE VIOLATION: Do not use relative imports to reach upstream packages.',
          },
        ],
      }],
    },
  },
  {
    files: ['packages/gateway/src/**/*.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
    },
    rules: {
      // gateway must NEVER import from admin
      'no-restricted-imports': ['error', {
        patterns: [
          {
            group: ['@claw/admin', '@claw/admin/*'],
            message: 'ARCHITECTURE VIOLATION: @claw/gateway must not import from @claw/admin. Admin communicates with gateway via HTTP API only.',
          },
          {
            group: ['../admin/*', '../../admin/*'],
            message: 'ARCHITECTURE VIOLATION: Do not use relative imports to reach the admin package.',
          },
        ],
      }],
    },
  },
];
