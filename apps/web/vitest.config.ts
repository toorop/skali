import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

export default defineWorkersConfig({
  test: {
    poolOptions: {
      workers: {
        wrangler: { configPath: './wrangler.test.jsonc' },
        miniflare: {
          bindings: {
            PLAYBACK_HMAC_SECRET: 'test-hmac-secret-at-least-32-bytes-long-1234',
            APP_URL: 'http://localhost:5173',
            SITE_NAME: 'Skali Test',
            EMAIL_FROM: 'noreply@test.local',
            ADMIN_EMAIL: 'admin@test.local',
            R2_BUCKET_NAME: 'skali-media',
          },
        },
      },
    },
  },
});
