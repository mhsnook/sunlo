#!/usr/bin/env node
// Decides whether the scenetest job in .github/workflows/test.yaml runs for
// this pull request, and writes `scenetest=run` or `scenetest=skip` to stdout
// in GITHUB_OUTPUT's format.
//
// The workflow is a thin caller on purpose. A Claude session cannot push
// .github/workflows/, but it can push this file, so the rule for what counts
// as an inert change lives here and stays editable.
//
// Run it by hand against any list of paths:
//   node .github/ci/should-run-scenetest.mjs --files-from /tmp/paths.txt

import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// Paths that cannot change what the app does at runtime. Markdown is NOT
// inert by extension: scenetest/scenes/*.spec.md ARE the tests, so this names
// directories, and matches markdown only at the repository root.
export const INERT = [
	/^docs\//,
	/^readme\//,
	/^\.claude\//,
	/^[^/]+\.md$/,
	/^LICENSE$/,
	// The state atlas reads the database and the app imports none of it. Its
	// own workflows (atlas-hammer, atlas-cross-check) test it.
	/^atlas\//,
	/^packages\/state-atlas\//,
]

export function isInert(path) {
	return INERT.some((pattern) => pattern.test(path))
}

/**
 * @param {Array<string>} files Paths the pull request changed.
 * @returns {{ decision: 'run' | 'skip', reason: string }}
 */
export function decide(files) {
	if (files.length === 0)
		return { decision: 'run', reason: 'no file list to judge' }

	const live = files.filter((path) => !isInert(path))
	if (live.length === 0)
		return {
			decision: 'skip',
			reason: `none of the ${files.length} changed paths reach the app`,
		}

	return {
		decision: 'run',
		reason: `${live.length} of ${files.length} changed paths reach the app, starting with ${live[0]}`,
	}
}

// Everything below is the CLI, and the network.

function changedFiles(repo, pr) {
	const pull = JSON.parse(
		execFileSync('gh', ['api', `repos/${repo}/pulls/${pr}`], {
			encoding: 'utf8',
		})
	)
	const files = []
	// `--paginate` can stop after the first page without saying so, so page by
	// hand and compare the total against what the PR itself reports.
	for (let page = 1; page <= 30; page++) {
		const batch = JSON.parse(
			execFileSync(
				'gh',
				['api', `repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`],
				{ encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }
			)
		)
		files.push(...batch.map((file) => file.filename))
		if (batch.length < 100) break
	}
	if (files.length !== pull.changed_files)
		throw new Error(
			`read ${files.length} of ${pull.changed_files} changed files`
		)
	return files
}

function main() {
	const fromIndex = process.argv.indexOf('--files-from')
	let files
	if (fromIndex !== -1) {
		files = readFileSync(process.argv[fromIndex + 1], 'utf8')
			.split('\n')
			.filter((line) => line.trim() !== '')
	} else if (process.env.GITHUB_EVENT_NAME !== 'pull_request') {
		console.log('scenetest=run')
		console.error(`run: ${process.env.GITHUB_EVENT_NAME} is not a pull request`)
		return
	} else {
		// A read that fails tells us nothing about the diff, so run the tests.
		try {
			const event = JSON.parse(
				readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')
			)
			files = changedFiles(
				process.env.GITHUB_REPOSITORY,
				event.pull_request.number
			)
		} catch (error) {
			console.log('scenetest=run')
			console.error(`run: could not read the diff — ${error.message}`)
			return
		}
	}

	const { decision, reason } = decide(files)
	console.log(`scenetest=${decision}`)
	console.error(`${decision}: ${reason}`)
}

// Run main() only as a CLI, so the test can import `decide` without the
// network.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
	main()
