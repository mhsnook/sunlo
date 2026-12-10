import { describe, expect, it } from 'vitest'
import { decide, isInert } from './should-run-scenetest.mjs'

const run = (files) => decide(files).decision

describe('isInert', () => {
	it('treats docs, readme, .claude and root markdown as prose', () => {
		expect(isInert('docs/database.md')).toBe(true)
		expect(isInert('readme/future/gdpr-compliance.md')).toBe(true)
		expect(isInert('.claude/skills/sunlo-ship/SKILL.md')).toBe(true)
		expect(isInert('CLAUDE.md')).toBe(true)
		expect(isInert('LICENSE')).toBe(true)
	})

	it('treats the state atlas and its package as inert', () => {
		expect(isInert('atlas/friends/friends.qnt')).toBe(true)
		expect(isInert('atlas/README.md')).toBe(true)
		expect(isInert('packages/state-atlas/lib/hammer.ts')).toBe(true)
	})

	it('does not treat the shared package as inert', () => {
		expect(isInert('packages/shared/index.ts')).toBe(false)
	})

	it('does not treat a scene spec as prose, though it is markdown', () => {
		expect(isInert('scenetest/scenes/review.spec.md')).toBe(false)
		expect(isInert('scenetest/TEST_IDS.md')).toBe(false)
	})

	it('does not treat a nested markdown file as prose', () => {
		expect(isInert('src/features/review/docs.md')).toBe(false)
	})
})

describe('decide', () => {
	it('skips a pull request that changes only prose', () => {
		expect(run(['docs/testing.md', 'README.md', '.claude/settings.json'])).toBe(
			'skip'
		)
	})

	it('runs when one live path rides along with the prose', () => {
		expect(run(['docs/database.md', 'src/lib/utils.ts'])).toBe('run')
	})

	it('skips a pull request that changes only the state atlas', () => {
		expect(
			run(['atlas/cards/results.json', 'packages/state-atlas/lib/fold.ts'])
		).toBe('skip')
	})

	it('runs when an atlas change brings a migration with it', () => {
		expect(
			run(['atlas/cards/cards.qnt', 'supabase/migrations/20261204120000_x.sql'])
		).toBe('run')
	})

	it('runs for code, migrations, lockfiles and workflows', () => {
		expect(run(['src/routes/_user/learn/index.tsx'])).toBe('run')
		expect(run(['supabase/migrations/20261204120000_x.sql'])).toBe('run')
		expect(run(['pnpm-lock.yaml'])).toBe('run')
		expect(run(['.github/workflows/test.yaml'])).toBe('run')
	})

	it('runs on an empty list, because it judged nothing', () => {
		expect(run([])).toBe('run')
	})

	it('names a live path in its reason, so the log says why', () => {
		expect(decide(['docs/x.md', 'src/main.tsx']).reason).toContain(
			'src/main.tsx'
		)
	})
})
