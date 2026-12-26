import { defineConfig, type ViteUserConfig } from 'vitest/config';
import { WxtVitest } from 'wxt/testing/vitest-plugin';

// WXT 0.20 bundles Vite 7 types while Vitest 3.2 uses Vite 6 types; runtime plugin API is compatible.
type VitestPlugin = NonNullable<ViteUserConfig['plugins']>[number];

export default defineConfig({
  plugins: [WxtVitest() as unknown as VitestPlugin],
});
