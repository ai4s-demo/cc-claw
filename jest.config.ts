import type { Config } from 'jest';

const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  transform: {
    '^.+\\.ts$': ['ts-jest', {
      diagnostics: { ignoreCodes: [151002] },
    }],
  },
  roots: [
    '<rootDir>/packages/shared',
    '<rootDir>/packages/runtime',
    '<rootDir>/packages/gateway',
  ],
  moduleNameMapper: {
    '^@claw/shared$': '<rootDir>/packages/shared/src',
    '^@claw/runtime$': '<rootDir>/packages/runtime/src',
  },
  testMatch: ['**/__tests__/**/*.test.ts'],
  collectCoverageFrom: [
    'packages/*/src/**/*.ts',
    '!packages/*/src/index.ts',
  ],
};

export default config;
