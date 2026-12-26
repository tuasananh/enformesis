import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  imports: {
    eslintrc: {
      enabled: 9,
    },
  },
  manifest: {
    name: 'Enformesis — IELTS FSRS Companion',
    short_name: 'Enformesis',
    description:
      '1-click IELTS Listening & Reading vocabulary, paraphrase pair, and Study4 mistake capture synced to unlimited FSRS.',
    permissions: ['storage', 'activeTab', 'contextMenus', 'alarms'],
    host_permissions: [
      'https://enformesis-api.iamkilkuwu.workers.dev/*',
      'http://localhost:8787/*',
      'http://127.0.0.1:8787/*',
      'https://study4.com/*',
      'https://*.youtube.com/*',
    ],
    optional_host_permissions: ['https://*/*'],
  },
});
