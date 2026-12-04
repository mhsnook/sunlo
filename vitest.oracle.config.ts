// Oracle files only. They need the private Postgres that ORACLE_DB_URL names,
// so they stay out of `pnpm test:unit` (whose include is `src/**/*.test.ts`).
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
	resolve: {
		alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
	},
	test: {
		include: ['src/**/*.oracle.ts'],
		// Each history commits to a real database, one transaction per request.
		testTimeout: 120_000,
	},
})
