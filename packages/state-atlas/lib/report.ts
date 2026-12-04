import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const plain = (html: string) =>
	html
		.replace(/<[^>]+>/g, '')
		.replace(/&lt;/g, '<')
		.replace(/&amp;/g, '&')
const wrap = (text: string, indent: string, width = 96) => {
	const lines: string[] = []
	let line = ''
	for (const word of text.split(/\s+/)) {
		if (line && (line + ' ' + word).length > width - indent.length) {
			lines.push(indent + line)
			line = word
		} else line = line ? line + ' ' + word : word
	}
	if (line) lines.push(indent + line)
	return lines.join('\n')
}

export async function report(name: string, featureDir: string, outDir: string) {
	const atlas = JSON.parse(await readFile(join(outDir, `${name}.json`), 'utf8'))
	const summary = JSON.parse(
		await readFile(join(featureDir, 'results.json'), 'utf8')
	)
	const out: string[] = ['', `━━ ${atlas.title} ━━`, '']
	const c = atlas.counts
	out.push(
		`${atlas.total} states. ${c.ok + c.bad} reachable by the spec${c.bad ? `, ${c.bad} of them breaking an invariant` : ''}.`
	)
	out.push(
		'Kept out by: ' +
			[
				[c.db, 'cannot exist in the tables'],
				[c.dbwall, 'the database refuses the step'],
				[c.tested, 'a tested app guard'],
				[c.untested, 'an untested app guard'],
				[c.nopath, 'no action leads there'],
			]
				.filter(([n]) => n)
				.map(([n, why]) => `${n} ${why}`)
				.join(' · ')
	)
	if (c.breach) out.push(`Reached on the real database anyway: ${c.breach}`)
	out.push('')
	for (const i of summary.invariants) {
		if (!i.holds) out.push(`  BROKEN in the spec       ${i.name}`)
		else if (i.brokenOnDatabase)
			out.push(
				`  BROKEN on the database   ${i.name} (the spec says it holds, relying on ${i.reliesOn}; ${i.brokenOnDatabase} states the database really reaches break it)`
			)
		else
			out.push(`  holds                    ${i.name} (relies on ${i.reliesOn})`)
	}
	const cards: { c: string; title: string; body: string }[] = atlas.cards ?? []
	const section = (title: string, kinds: string[]) => {
		const list = cards.filter((x) => kinds.includes(x.c))
		if (!list.length) return
		out.push('', title)
		for (const card of list)
			out.push(`  • ${card.title}`, wrap(plain(card.body), '    '))
	}
	section('FINDINGS', ['breach'])
	section('ONLY THE APP STOPS THESE', ['untested'])
	section('HELD', ['ok', 'dbwall'])
	if (!summary.database)
		out.push(
			'',
			'Nothing was run against a database: this feature has no adapter.ts.'
		)
	return out.join('\n')
}
