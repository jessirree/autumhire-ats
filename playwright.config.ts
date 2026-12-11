import { defineConfig } from '@playwright/test';

// Requirements flow suite (docs/traceability-v2.md's BUILT UNVERIFIED rows).
// Emulator only — run via `pnpm test:flows`, never against production.
// See tests/flows/helpers.ts for the shared login/seed helpers and
// tests/flows/jsonl-reporter.ts for how results reach
// tests/flows/results.jsonl (appended per test, not buffered to the end).
export default defineConfig({
  testDir: './tests/flows',
  testMatch: /.*\.spec\.ts/,
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['./tests/flows/jsonl-reporter.ts'],
  ],
  use: {
    baseURL: 'http://localhost:4173',
    trace: 'retain-on-failure',
  },
  // A production preview, not `vite dev` — this was the dev server before
  // and three runs in this session got OOM-reaped holding the Firestore
  // emulator, a dev server (with its own file-watcher/HMR overhead) and
  // Chromium all at once. `vite build && vite preview` trades a slower
  // start (the build) for a much lighter-weight static server underneath
  // the browser for the rest of the run.
  // Video interviews (Wave 5, 2026-12-11; was tests/flows-vi with its own
  // test-mode build): the same preview build, the real routes. The video
  // project adds Chromium's fake camera and microphone and auto-accepts the
  // permission prompt; recording takes longer than the default 30 s. :4173
  // is in the functions' VI_ALLOWED_ORIGINS (functions/.env.local).
  projects: [
    { name: 'flows', testIgnore: /video-interviews\.spec\.ts/ },
    {
      name: 'video',
      testMatch: /video-interviews\.spec\.ts/,
      timeout: 120_000,
      use: {
        permissions: ['camera', 'microphone'],
        launchOptions: {
          args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
        },
      },
    },
  ],
  webServer: {
    command: 'pnpm build && pnpm exec vite preview --port 4173 --strictPort',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
