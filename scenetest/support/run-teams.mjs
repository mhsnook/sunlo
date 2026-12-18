#!/usr/bin/env node
// Runs the scenes in one scenetest process per team, all at once, and merges
// their reports into one. A team owns its users and its languages, so two
// teams can use the database at the same time without seeing each other's
// rows. scenetest itself runs scenes one after another.
//
//   node scenetest/support/run-teams.mjs [options] [files...]
//
//   --serve           If the app is not running, build it (`pnpm build:scenes`)
//                     and serve the build for the run.
//   --no-build        With --serve, serve the build that dist/ already holds.
//   --shard <i>/<n>   Run only the i-th of n equal shares of the files, for a
//                     CI matrix where each job has its own database.
//   --workers <n>     Use at most n teams.
//   --report <dir>    Where the merged report goes (scenetest/.reports).
//   --merge <dir>     Run nothing: merge every report under <dir> into one.
//   --expect <n>      With --merge, fail unless <dir> holds n reports.
//
// With no files it runs every spec under scenetest/scenes.

import { spawn, execFileSync } from 'node:child_process'
import {
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCENES_DIR = 'scenetest/scenes'
const APP_URL = 'http://localhost:5173'
// Resolved on first use, so `--merge` runs in a checkout with no node_modules.
const scenetestCli = () =>
	fileURLToPath(new URL('./cli.js', import.meta.resolve('@scenetest/scenes')))

/** A spec file's scenes, counted from its source without loading it. */
export function countScenes(file, source) {
	const pattern = file.endsWith('.md') ? /^# /gm : /^(?:test|scene)\(/gm
	return Math.max(1, (source.match(pattern) ?? []).length)
}

/**
 * Shares files between workers so each gets about the same number of scenes:
 * heaviest file first, each to the worker with the least so far.
 *
 * @param {Array<{ file: string, weight: number }>} files
 * @param {number} workerCount
 * @returns {Array<Array<string>>} One sorted file list per worker.
 */
export function partition(files, workerCount) {
	const workers = Array.from({ length: workerCount }, () => ({
		weight: 0,
		files: [],
	}))
	const heaviestFirst = files.toSorted(
		(a, b) => b.weight - a.weight || a.file.localeCompare(b.file)
	)
	for (const { file, weight } of heaviestFirst) {
		const lightest = workers.reduce((min, worker) =>
			worker.weight < min.weight ? worker : min
		)
		lightest.files.push(file)
		lightest.weight += weight
	}
	return workers.map((worker) => worker.files.toSorted())
}

/**
 * The files of one shard out of `shardCount`, shared out by scene count so
 * that every runner of a CI matrix picks a different, equal share.
 */
export function shardFiles(files, shardIndex, shardCount) {
	return partition(files, shardCount)[shardIndex - 1]
}

/** True when a scenetest report holds any failure. Mirrors the scenetest CLI. */
export function reportFailed(report) {
	return (
		report.summary.failed > 0 ||
		report.summary.completed < report.summary.scenes ||
		report.summary.assertions.failed > 0
	)
}

/** Joins per-team reports into one report of the same shape. */
export function mergeReports(reports, { timestamp, duration }) {
	const sum = (pick) => reports.reduce((total, r) => total + pick(r.summary), 0)
	return {
		timestamp,
		duration,
		scenes: reports.flatMap((report) => report.scenes),
		summary: {
			scenes: sum((s) => s.scenes),
			completed: sum((s) => s.completed),
			failed: sum((s) => s.failed),
			assertions: {
				total: sum((s) => s.assertions.total),
				passed: sum((s) => s.assertions.passed),
				failed: sum((s) => s.assertions.failed),
			},
			warnings: sum((s) => s.warnings),
			consoleErrors: sum((s) => s.consoleErrors),
		},
	}
}

/**
 * Stands in for the report of a scenetest process that wrote none, so the
 * merged report shows a failure where a reader looks for one.
 */
export function missingReport(label, files) {
	return {
		scenes: [
			{
				name: `${label}: scenetest wrote no report`,
				file: files[0] ?? '',
				status: 'failed',
				error:
					'The scenetest process ended before it wrote a report. Its output is in the log.',
				assertions: [],
				warnings: [],
				consoleErrors: [],
				timeline: [],
				duration: 0,
			},
		],
		summary: {
			scenes: 1,
			completed: 0,
			failed: 1,
			assertions: { total: 0, passed: 0, failed: 0 },
			warnings: 0,
			consoleErrors: 0,
		},
	}
}

function wholeNumber(flag, value) {
	const number = Number(value)
	if (!(Number.isInteger(number) && number >= 1))
		throw new Error(`${flag} takes a whole number, 1 or more`)
	return number
}

function directory(flag, value) {
	if (!value || value.startsWith('-'))
		throw new Error(`${flag} takes a directory`)
	return value
}

export function parseArgs(argv) {
	const options = {
		report: 'scenetest/.reports',
		workers: Infinity,
		serve: false,
		build: true,
		shard: null,
		merge: null,
		expect: null,
		files: [],
	}
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === '--report')
			options.report = directory('--report', argv[++i])
		else if (argv[i] === '--workers')
			options.workers = wholeNumber('--workers', argv[++i])
		else if (argv[i] === '--serve') options.serve = true
		else if (argv[i] === '--no-build') options.build = false
		else if (argv[i] === '--merge')
			options.merge = directory('--merge', argv[++i])
		else if (argv[i] === '--expect')
			options.expect = wholeNumber('--expect', argv[++i])
		else if (argv[i] === '--shard') {
			const [index, total] = String(argv[++i])
				.split('/')
				.map((part) => wholeNumber('--shard <i>/<n>', part))
			if (!(index <= total))
				throw new Error('--shard takes <i>/<n> with 1 <= i <= n')
			options.shard = { index, count: total }
		} else if (argv[i].startsWith('-'))
			throw new Error(
				`unknown option ${argv[i]}; for scenetest's own options, run \`pnpm scene\``
			)
		else options.files.push(argv[i])
	}
	if (options.expect !== null && options.merge === null)
		throw new Error('--expect goes with --merge')
	return options
}

function discoverScenes() {
	return readdirSync(SCENES_DIR, { recursive: true })
		.filter((name) => /\.spec\.(ts|md)$/.test(name))
		.map((name) => path.join(SCENES_DIR, name))
		.toSorted()
}

function newestReport(dir) {
	if (!existsSync(dir)) return null
	const reports = readdirSync(dir)
		.filter((name) => name.endsWith('.json'))
		.toSorted()
	if (reports.length === 0) return null
	return JSON.parse(readFileSync(path.join(dir, reports.at(-1)), 'utf8'))
}

function reportsUnder(dir) {
	return readdirSync(dir, { recursive: true })
		.filter((name) => /(^|[\\/])report-[^\\/]*\.json$/.test(name))
		.map((name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8')))
}

const appIsUp = () =>
	fetch(APP_URL).then(
		(response) => response.ok,
		() => false
	)

let builtAppServer = null

function stopBuiltApp() {
	if (!builtAppServer) return
	try {
		// The server leads its own process group, which holds vite and workerd.
		process.kill(-builtAppServer.pid, 'SIGTERM')
	} catch {
		// already gone
	}
	builtAppServer = null
}

/**
 * Builds the app and serves the build. A built page loads in about half the
 * time of a dev-server page and takes far less CPU, which is what lets two
 * teams share a 4-core runner.
 */
async function serveBuiltApp(logFile, { build }) {
	if (build) execFileSync('pnpm', ['build:scenes'], { stdio: 'inherit' })
	const log = openSync(logFile, 'w')
	builtAppServer = spawn('pnpm', ['preview:scenes'], {
		stdio: ['ignore', log, log],
		detached: true,
	})
	const deadline = Date.now() + 60_000
	// Sequential by design: each try waits for the one before it.
	/* oxlint-disable no-await-in-loop */
	while (Date.now() < deadline && builtAppServer.exitCode === null) {
		if (await appIsUp()) return
		await new Promise((resolve) => setTimeout(resolve, 250))
	}
	/* oxlint-enable no-await-in-loop */
	throw new Error(`the built app did not start; see ${logFile}`)
}

/**
 * Runs one scenetest process and resolves with its report, or with a failed
 * report in its place when it wrote none.
 */
const scenetestProcesses = new Set()

function runScenetest({ label, team, files, reportDir }) {
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[
				scenetestCli(),
				'--no-panel',
				'--team',
				team,
				'--report',
				reportDir,
				...files,
			],
			{ stdio: ['ignore', 'pipe', 'pipe'] }
		)
		let unfinishedLine = ''
		const print = (chunk) => {
			const lines = (unfinishedLine + chunk).split('\n')
			unfinishedLine = lines.pop()
			for (const line of lines) {
				console.log(`[${label}] ${line}`)
				// scenetest 0.17 never clears a passed scene's timeout timer, so a
				// green run stays alive for up to `timeout` after this line.
				if (line.includes('Report written to:'))
					setTimeout(() => child.kill('SIGKILL'), 1500).unref()
			}
		}
		child.stdout.on('data', (chunk) => print(String(chunk)))
		child.stderr.on('data', (chunk) => print(String(chunk)))
		scenetestProcesses.add(child)
		child.on('close', () => {
			scenetestProcesses.delete(child)
			if (unfinishedLine) console.log(`[${label}] ${unfinishedLine}`)
			resolve(newestReport(reportDir) ?? missingReport(label, files))
		})
	})
}

function writeMerged(reports, options, duration) {
	const merged = mergeReports(reports, {
		timestamp: new Date().toISOString(),
		duration,
	})
	const reportPath = path.join(
		options.report,
		`report-${merged.timestamp.replace(/[:.]/g, '-')}.json`
	)
	mkdirSync(options.report, { recursive: true })
	writeFileSync(reportPath, JSON.stringify(merged, null, 2))
	const { summary } = merged
	console.log(
		`\nscenes ${summary.completed}/${summary.scenes} completed · ` +
			`assertions ${summary.assertions.passed}/${summary.assertions.total} passed · ` +
			`${(merged.duration / 1000).toFixed(1)}s`
	)
	console.log(`Report written to: ${reportPath}`)
	return merged
}

function mergeShards(options) {
	const reports = reportsUnder(options.merge)
	if (reports.length === 0)
		throw new Error(`no report-*.json under ${options.merge}`)
	if (options.expect !== null && reports.length !== options.expect)
		throw new Error(
			`expected ${options.expect} reports under ${options.merge}, found ${reports.length}`
		)
	// Shards run at the same time, so the longest one is the wall-clock time.
	const longest = Math.max(...reports.map((report) => report.duration ?? 0))
	return writeMerged(reports, options, longest)
}

const isPreparation = ({ file }) => path.basename(file).startsWith('00-')

async function runTeams(options) {
	const start = Date.now()
	const { teams } = JSON.parse(
		execFileSync(process.execPath, [scenetestCli(), 'teams', '--json'], {
			encoding: 'utf8',
		})
	)
	// Reads every file now, so a wrong path fails before the build starts.
	const weighed = (
		options.files.length > 0 ? options.files : discoverScenes()
	).map((file) => ({
		file,
		weight: countScenes(file, readFileSync(file, 'utf8')),
	}))

	mkdirSync(options.report, { recursive: true })
	const servesBuild = options.serve && !(await appIsUp())
	if (servesBuild)
		await serveBuiltApp(path.join(options.report, 'preview.log'), options)

	// A `00-` file prepares a dev server for every team (00-warmup compiles
	// Vite's module graph), so it runs alone before the others start. A build
	// that this script serves needs no preparing.
	const firstFiles = servesBuild
		? []
		: weighed.filter(isPreparation).map(({ file }) => file)
	let rest = weighed.filter((entry) => !isPreparation(entry))
	if (options.shard) {
		const { index, count } = options.shard
		const mine = new Set(shardFiles(rest, index, count))
		rest = rest.filter(({ file }) => mine.has(file))
	}
	// scenetest runs every scene when it gets no file, so a team with an empty
	// list must not start.
	const workerCount = Math.min(teams.length, options.workers, rest.length)
	const fileLists = workerCount > 0 ? partition(rest, workerCount) : []

	const teamsDir = path.join(options.report, 'teams')
	rmSync(teamsDir, { recursive: true, force: true })
	const reports = []
	if (firstFiles.length > 0)
		reports.push(
			await runScenetest({
				label: 'first',
				team: teams[0].name,
				files: firstFiles,
				reportDir: path.join(teamsDir, 'first'),
			})
		)
	reports.push(
		...(await Promise.all(
			fileLists.map((list, index) =>
				runScenetest({
					label: `team ${index + 1}`,
					team: teams[index].name,
					files: list,
					reportDir: path.join(teamsDir, String(index + 1)),
				})
			)
		))
	)
	rmSync(teamsDir, { recursive: true, force: true })
	// A shard can hold no file. Any other run with nothing in it is a mistake,
	// and must not pass.
	if (reports.length === 0 && !options.shard)
		throw new Error('no scene ran: check the files and the teams')
	return writeMerged(reports, options, Date.now() - start)
}

async function main() {
	const signalNumbers = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }
	for (const [signal, number] of Object.entries(signalNumbers))
		process.on(signal, () => {
			for (const child of scenetestProcesses) child.kill('SIGKILL')
			stopBuiltApp()
			process.exit(128 + number)
		})
	try {
		const options = parseArgs(process.argv.slice(2))
		const merged = options.merge
			? mergeShards(options)
			: await runTeams(options)
		process.exitCode = reportFailed(merged) ? 1 : 0
	} finally {
		stopBuiltApp()
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
	await main().catch((error) => {
		console.error(`run-teams: ${error.message}`)
		process.exitCode = 1
	})
