import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  imports: {
    eslintrc: {
      enabled: 9,
    },
  },
  manifest: {
    name: 'Enformesis — IELTS Vocabulary Companion',
    short_name: 'Enformesis',
    description:
      'Look up and save IELTS vocabulary, paraphrase pairs, and Study4 mistakes in one click for smart daily review.',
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
