import { defineConfig } from '@playwright/test';

// Video interviews Waves 3+4 flow suite (tests/flows-vi). Emulator only.
//
// Why a second config: the video pages have no real routes until Wave 5, so
// App.tsx mounts them only when import.meta.env.MODE === 'test'. This config
// builds with `--mode test` into dist-test/ and serves it on :5173, which is
// in the functions' VI_ALLOWED_ORIGINS (functions/.env.local) for the token
// endpoints, so the production build and the main suite (playwright.config.ts,
// :4173) are untouched. Wave 5 registers the real routes; these specs can then
// move into tests/flows and this config can go.
//
// Chromium's fake camera and microphone stand in for real devices
// (--use-fake-device-for-media-stream) and the permission prompt is
// auto-accepted (--use-fake-ui-for-media-stream).
export default defineConfig({
  testDir: './tests/flows-vi',
  testMatch: /.*\.spec\.ts/,
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['./tests/flows/jsonl-reporter.ts']],
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'retain-on-failure',
    permissions: ['camera', 'microphone'],
    launchOptions: {
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    },
  },
  webServer: {
    command:
      'pnpm exec vite build --mode test --outDir dist-test --emptyOutDir && pnpm exec vite preview --mode test --outDir dist-test --port 5173 --strictPort',
    url: 'http://localhost:5173',
    reuseExistingServer: false,
    timeout: 240_000,
  },
});
