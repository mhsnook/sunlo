// Apalache, pinned: the Quint compiler talks to it, and its jar carries the
// TLC that checks every spec.

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export const APALACHE = {
	version: '0.62.4',
	sha256: '8ac8488422c30d552735bae11b92a2d014d8e02e8608702acc08f9a2d8a9abb2',
}

const home = () =>
	join(process.cwd(), 'node_modules', '.cache', 'apalache', APALACHE.version)

async function sha256(file: string) {
	const hash = createHash('sha256')
	for await (const chunk of createReadStream(file)) hash.update(chunk)
	return hash.digest('hex')
}

let fetching: Promise<string> | null = null

/** The unpacked distribution, downloaded once into node_modules/.cache and checked against a pinned hash. */
export function apalacheHome() {
	fetching ??= (async () => {
		const dir = home()
		if (existsSync(join(dir, 'apalache', 'lib', 'apalache.jar'))) return dir
		const tgz = `${dir}.tgz`
		await mkdir(join(dir, '..'), { recursive: true })
		// curl, not fetch: it follows the proxy settings a CI box or sandbox already has
		await run('curl', [
			'-fsSL',
			'-o',
			`${tgz}.part`,
			`https://github.com/apalache-mc/apalache/releases/download/v${APALACHE.version}/apalache.tgz`,
		])
		if ((await sha256(`${tgz}.part`)) !== APALACHE.sha256) {
			await rm(`${tgz}.part`, { force: true })
			throw new Error(
				`the Apalache ${APALACHE.version} download does not match its pinned hash`
			)
		}
		await rm(`${dir}.unpack`, { recursive: true, force: true })
		await mkdir(`${dir}.unpack`, { recursive: true })
		await run('tar', ['-xzf', `${tgz}.part`, '-C', `${dir}.unpack`])
		await rename(`${dir}.unpack`, dir)
		await rm(`${tgz}.part`, { force: true })
		return dir
	})()
	return fetching
}

/** The jar that holds TLC and the Apalache modules a compiled Quint spec extends. */
export async function apalacheJar() {
	return join(await apalacheHome(), 'apalache', 'lib', 'apalache.jar')
}

async function freePort() {
	return new Promise<number>((resolve, reject) => {
		const probe = createServer()
		probe.once('error', reject)
		probe.listen(0, '127.0.0.1', () => {
			const address = probe.address()
			probe.close(() =>
				typeof address === 'object' && address
					? resolve(address.port)
					: reject(new Error('no free port'))
			)
		})
	})
}

type Server = { endpoint: string; child: ChildProcess; dir: string }
let server: Promise<Server> | null = null

/** Starts `apalache-mc server` on a free port, once per process, and waits until it answers. */
export function apalacheServer(workDir: string) {
	server ??= (async () => {
		const bin = join(await apalacheHome(), 'apalache', 'bin', 'apalache-mc')
		let lastError = ''
		for (let attempt = 0; attempt < 3; attempt++) {
			const port = await freePort()
			const dir = join(workDir, `apalache-server-${process.pid}`)
			await rm(dir, { recursive: true, force: true })
			await mkdir(dir, { recursive: true })
			// It writes _apalache-out/ and tmp/ into its working directory.
			const child = spawn(bin, ['server', `--port=${port}`], {
				cwd: dir,
				stdio: ['ignore', 'pipe', 'pipe'],
			})
			const ready = await new Promise<boolean>((resolve) => {
				let output = ''
				const listen = (chunk: Buffer) => {
					output += chunk.toString()
					if (output.includes(`running on port ${port}`)) resolve(true)
				}
				child.stdout!.on('data', listen)
				child.stderr!.on('data', listen)
				child.once('exit', () => {
					lastError = output.slice(-2000)
					resolve(false)
				})
				setTimeout(() => {
					lastError = `no answer within 120 seconds\n${output.slice(-2000)}`
					resolve(false)
				}, 120_000).unref()
			})
			if (ready) {
				child.stdout!.resume()
				child.stderr!.resume()
				process.once('exit', () => child.kill())
				return { endpoint: `127.0.0.1:${port}`, child, dir }
			}
			child.kill()
		}
		throw new Error(`the Apalache server did not start:\n${lastError}`)
	})()
	return server.then((s) => {
		if (s.child.exitCode !== null || s.child.signalCode !== null)
			throw new Error('the Apalache server has stopped')
		return s.endpoint
	})
}

/** Stops the server if this process started one. */
export async function stopApalache() {
	if (!server) return
	const s = await server.catch(() => null)
	server = null
	if (!s) return
	if (s.child.exitCode === null) {
		const exited = new Promise((resolve) => s.child.once('exit', resolve))
		s.child.kill()
		await exited
	}
	await rm(s.dir, { recursive: true, force: true })
}
