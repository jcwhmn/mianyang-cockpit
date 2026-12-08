import { defineConfig } from '@playwright/test';

/** e2e:后端 8090 + 前端 3100 由 test:e2e 脚本前置启动(见 README)。 */
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  use: { baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3100', trace: 'off' },
  reporter: [['list']],
});
