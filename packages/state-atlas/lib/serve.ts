import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { packageRoot } from './root.ts'

const viewer = join(packageRoot, 'viewer')
const TYPES: Record<string, string> = {
	'.html': 'text/html',
	'.js': 'text/javascript',
	'.json': 'application/json',
}

/** The explorer's own two files come from the package; every .json comes from the project's results. */
export async function serve(dir: string, outDir: string, port: number) {
	if (!existsSync(join(outDir, 'index.json')))
		throw new Error(`nothing to show yet in ${dir}: run "atlas check" first`)
	createServer(async (req, res) => {
		const path = normalize(
			decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
		).replace(/^(\.\.[/\\])+/, '')
		const file = path === '/' ? 'index.html' : path.slice(1)
		const full = join(extname(file) === '.json' ? outDir : viewer, file)
		let body: Buffer
		try {
			body = await readFile(full)
		} catch {
			res.writeHead(404).end('not found')
			return
		}
		res
			.writeHead(200, {
				'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
			})
			.end(body)
	}).listen(port, '127.0.0.1', () =>
		console.log(`atlas explorer: http://127.0.0.1:${port}`)
	)
}
