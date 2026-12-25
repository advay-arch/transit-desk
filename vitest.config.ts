import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: { env: { TD_DB: 'transit_desk_test', DATABASE_URL: `postgres://td_app:td_app_local@localhost:${process.env.TD_PG_PORT ?? 54329}/transit_desk_test`, STORAGE_DIR: '.storage-test', APP_SECRET: 'test-secret-test-secret-test-secret-123', BANK_ENC_KEY: '11'.repeat(32) }, include: ['tests/**/*.test.ts'], fileParallelism: false, testTimeout: 30000, hookTimeout: 60000, globalSetup: ['tests/global-setup.ts'] },
});
