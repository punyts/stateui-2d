import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    // The linked package is not pre-bundled by default; bundled again on each run so a rebuilt stateui-app is never stale
    optimizeDeps: { include: ['@punyts/stateui-app/core'], force: true },
    test: {
        globals: true,
        include: ['src/**/*.browser.test.ts', 'test/**/*.browser.test.ts'],
        passWithNoTests: false,
        browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }]
        }
    }
});
