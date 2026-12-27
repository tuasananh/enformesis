import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  imports: {
    eslintrc: {
      enabled: 9,
    },
  },
  manifest: {
    name: 'Enformesis — Smart Vocabulary Companion',
    short_name: 'Enformesis',
    description:
      'Look up and save vocabulary in one click from any webpage for smart daily review.',
    permissions: ['storage', 'activeTab', 'contextMenus', 'alarms'],
    host_permissions: [
      'https://enformesis-api.iamkilkuwu.workers.dev/*',
      'http://localhost:8787/*',
      'http://127.0.0.1:8787/*',
      'https://*.youtube.com/*',
    ],
    optional_host_permissions: ['https://*/*'],
  },
});
