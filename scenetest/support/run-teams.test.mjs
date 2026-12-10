import { describe, expect, it } from 'vitest'
import {
	countScenes,
	mergeReports,
	missingReport,
	parseArgs,
	partition,
	reportFailed,
	shardFiles,
} from './run-teams.mjs'

describe('countScenes', () => {
	it('counts top-level headings in a markdown spec', () => {
		const source = '# one\n\nlearner:\n\n- login\n\n# two\n\n## not a scene\n'
		expect(countScenes('a.spec.md', source)).toBe(2)
	})

	it('counts test() and scene() calls in a TypeScript spec', () => {
		const source =
			"test('a', async () => {})\nscene('b', () => {})\n\ttest('nested')\n"
		expect(countScenes('a.spec.ts', source)).toBe(2)
	})

	it('gives a file with no match a weight of one', () => {
		expect(countScenes('a.spec.ts', 'export {}')).toBe(1)
	})
})

describe('partition', () => {
	it('gives each worker about the same number of scenes', () => {
		const files = [
			{ file: 'a', weight: 11 },
			{ file: 'b', weight: 9 },
			{ file: 'c', weight: 6 },
			{ file: 'd', weight: 5 },
			{ file: 'e', weight: 1 },
		]
		expect(partition(files, 2)).toEqual([
			['a', 'd'],
			['b', 'c', 'e'],
		])
	})

	it('puts every file in exactly one list', () => {
		const files = Array.from({ length: 23 }, (_, i) => ({
			file: `f${i}`,
			weight: (i % 5) + 1,
		}))
		const lists = partition(files, 4)
		expect(lists).toHaveLength(4)
		expect(lists.flat().toSorted()).toEqual(
			files.map((entry) => entry.file).toSorted()
		)
	})

	it('gives the same lists whatever order the files arrive in', () => {
		const files = [
			{ file: 'a', weight: 2 },
			{ file: 'b', weight: 2 },
			{ file: 'c', weight: 2 },
		]
		expect(partition(files.toReversed(), 2)).toEqual(partition(files, 2))
	})
})

describe('shardFiles', () => {
	const files = Array.from({ length: 10 }, (_, i) => ({
		file: `f${i}`,
		weight: i + 1,
	}))

	it('gives the shards of one count every file once between them', () => {
		const shards = [1, 2, 3].map((index) => shardFiles(files, index, 3))
		expect(shards.flat().toSorted()).toEqual(
			files.map((entry) => entry.file).toSorted()
		)
	})

	it('gives one shard everything', () => {
		expect(shardFiles(files, 1, 1)).toHaveLength(10)
	})
})

describe('parseArgs', () => {
	it('reads options and keeps the rest as files', () => {
		const options = parseArgs([
			'--serve',
			'--shard',
			'2/3',
			'--workers',
			'1',
			'a.spec.md',
			'--report',
			'out',
			'b.spec.ts',
		])
		expect(options).toMatchObject({
			serve: true,
			build: true,
			shard: { index: 2, count: 3 },
			workers: 1,
			report: 'out',
			files: ['a.spec.md', 'b.spec.ts'],
		})
	})

	it('refuses --merge or --report with no directory after it', () => {
		expect(() => parseArgs(['--merge'])).toThrow('--merge')
		expect(() => parseArgs(['--merge', '--expect', '3'])).toThrow('--merge')
		expect(() => parseArgs(['--report'])).toThrow('--report')
	})

	it('refuses --expect without --merge', () => {
		expect(() => parseArgs(['--expect', '3'])).toThrow('--expect')
	})

	it('skips the build when asked', () => {
		expect(parseArgs(['--serve', '--no-build']).build).toBe(false)
	})

	it('refuses a shard outside its count', () => {
		expect(() => parseArgs(['--shard', '4/3'])).toThrow('--shard')
		expect(() => parseArgs(['--shard', '0/3'])).toThrow('--shard')
		expect(() => parseArgs(['--shard', 'two'])).toThrow('--shard')
		expect(() => parseArgs(['--shard', '1.5/2'])).toThrow('--shard')
	})

	it('refuses a worker count that is not a whole number', () => {
		expect(() => parseArgs(['--workers', 'abc'])).toThrow('--workers')
		expect(() => parseArgs(['--workers', '0'])).toThrow('--workers')
	})

	it('refuses an option it does not know, so it is not read as a file', () => {
		expect(() => parseArgs(['--headed'])).toThrow('--headed')
	})
})

const report = (overrides = {}) => ({
	scenes: [{ name: 'a scene' }],
	summary: {
		scenes: 1,
		completed: 1,
		failed: 0,
		assertions: { total: 4, passed: 4, failed: 0 },
		warnings: 0,
		consoleErrors: 1,
		...overrides,
	},
})

describe('mergeReports', () => {
	it('adds the summaries and joins the scenes', () => {
		const merged = mergeReports([report(), report({ warnings: 2 })], {
			timestamp: '2026-01-01T00:00:00.000Z',
			duration: 1234,
		})
		expect(merged.scenes).toHaveLength(2)
		expect(merged.duration).toBe(1234)
		expect(merged.summary).toEqual({
			scenes: 2,
			completed: 2,
			failed: 0,
			assertions: { total: 8, passed: 8, failed: 0 },
			warnings: 2,
			consoleErrors: 2,
		})
	})
})

describe('missingReport', () => {
	it('fails the merged report it joins', () => {
		const merged = mergeReports(
			[report(), missingReport('team 2', ['a.spec.md'])],
			{ timestamp: '2026-01-01T00:00:00.000Z', duration: 1 }
		)
		expect(reportFailed(merged)).toBe(true)
		expect(merged.scenes.at(-1)).toMatchObject({
			status: 'failed',
			file: 'a.spec.md',
		})
	})
})

describe('reportFailed', () => {
	it('passes a report where every scene completed', () => {
		expect(reportFailed(report())).toBe(false)
	})

	it('fails on a failed scene, an unfinished scene or a failed assertion', () => {
		expect(reportFailed(report({ failed: 1, completed: 0 }))).toBe(true)
		expect(reportFailed(report({ completed: 0 }))).toBe(true)
		expect(
			reportFailed(report({ assertions: { total: 4, passed: 3, failed: 1 } }))
		).toBe(true)
	})
})
