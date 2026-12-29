import { defineConfig } from 'wxt';

const PROD_API_ORIGIN = 'https://enformesis-api.iamkilkuwu.workers.dev';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  imports: {
    eslintrc: {
      enabled: 9,
    },
  },
  manifest: ({ mode }) => ({
    name: 'Enformesis — Smart Vocabulary Companion',
    short_name: 'Enformesis',
    description:
      'Double-click any word on any webpage or YouTube caption for instant definitions, audio, and one-click spaced-repetition saving.',
    homepage_url: PROD_API_ORIGIN,
    permissions: ['storage', 'activeTab', 'contextMenus', 'alarms'],
    host_permissions:
      mode === 'development'
        ? [`${PROD_API_ORIGIN}/*`, 'http://localhost:8787/*', 'http://127.0.0.1:8787/*']
        : [`${PROD_API_ORIGIN}/*`],
  }),
});
