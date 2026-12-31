import { readdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const viewerPage = fileURLToPath(
	new URL('../viewer/index.html', import.meta.url)
)

// The page, the list of graphs, and each graph file from the output folder.
export async function serve(out: string, port: number) {
	const graphFiles = async () =>
		(await readdir(out).catch(() => [])).filter((f) =>
			f.endsWith('.graph.json')
		)
	if (!(await graphFiles()).length)
		throw new Error(`no graphs in ${out}: run "atlas-spock graph" first`)
	createServer(async (req, res) => {
		const path = new URL(req.url ?? '/', 'http://x').pathname
		const send = (type: string, body: string | Buffer) =>
			res.writeHead(200, { 'content-type': type }).end(body)
		if (path === '/') return send('text/html', await readFile(viewerPage))
		if (path === '/graphs')
			return send(
				'application/json',
				JSON.stringify(
					(await graphFiles()).map((f) => basename(f, '.graph.json'))
				)
			)
		const feature = /^\/graphs\/([\w-]+)$/.exec(path)?.[1]
		if (feature && (await graphFiles()).includes(`${feature}.graph.json`))
			return send(
				'application/json',
				await readFile(join(out, `${feature}.graph.json`))
			)
		res.writeHead(404).end('not found')
	}).listen(port, '127.0.0.1', () =>
		console.log(`atlas-spock viewer: http://127.0.0.1:${port}`)
	)
}
