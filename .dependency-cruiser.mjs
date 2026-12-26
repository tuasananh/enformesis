/** @type {import('dependency-cruiser').IConfiguration} */
export default {
  forbidden: [
    {
      name: 'no-circular',
      comment: 'Disallow circular dependencies across the monorepo.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-cross-app-imports',
      comment: 'Apps must never import each other internals; share code via @enformesis/shared.',
      severity: 'error',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/([^/]+)/', pathNot: '^apps/$1/' },
    },
    {
      name: 'shared-cannot-import-apps',
      comment: 'packages/shared must stay strictly runtime-agnostic and never depend on apps/*.',
      severity: 'error',
      from: { path: '^packages/shared/' },
      to: { path: '^apps/' },
    },
    {
      name: 'shared-no-node-builtins',
      comment: 'packages/shared runs in Workers, browsers, and extensions; forbid Node built-ins.',
      severity: 'error',
      from: { path: '^packages/shared/src/', pathNot: '__tests__' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'isolate-ts-fsrs',
      comment: 'Encapsulate ts-fsrs strictly behind packages/shared/src/fsrs.ts.',
      severity: 'error',
      from: { pathNot: '^packages/shared/src/fsrs\\.ts$' },
      to: { path: 'node_modules/ts-fsrs' },
    },
    {
      name: 'isolate-dexie-in-pwa-db',
      comment: 'Keep raw Dexie database access encapsulated inside apps/pwa/src/db/.',
      severity: 'error',
      from: { path: '^apps/pwa/src/', pathNot: '^apps/pwa/src/db/' },
      to: { path: 'node_modules/dexie($|/)' },
    },
    {
      name: 'extension-background-no-react',
      comment: 'Chrome MV3 background service worker must never import React or DOM UI.',
      severity: 'error',
      from: { path: '^apps/extension/entrypoints/background\\.ts$' },
      to: { path: 'node_modules/(react|react-dom)($|/)' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(node_modules|dist|\\.wxt|\\.output|\\.wrangler|\\.turbo)/' },
    combinedDependencies: true,
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'node', 'default'],
      extensions: ['.ts', '.tsx', '.js', '.json'],
    },
  },
};
