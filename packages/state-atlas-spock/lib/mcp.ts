// A small client for `spock mcp`: JSON-RPC over stdio, many calls in flight.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

type RpcReply = {
	id?: number
	error?: unknown
	result?: { content: Array<{ text: string }>; isError?: boolean }
}

export type SpockMcp = Awaited<ReturnType<typeof startMcp>>

// spock mcp serves only specs under its working directory.
export async function startMcp(bin: string, root: string) {
	const child = spawn(bin, ['mcp'], {
		cwd: root,
		stdio: ['pipe', 'pipe', 'inherit'],
	})
	const waiting = new Map<number, (reply: RpcReply) => void>()
	createInterface({ input: child.stdout }).on('line', (line) => {
		const reply = JSON.parse(line) as RpcReply
		if (reply.id === undefined) return
		waiting.get(reply.id)?.(reply)
		waiting.delete(reply.id)
	})
	let lastId = 0
	const rpc = (method: string, params: object) =>
		new Promise<RpcReply>((resolve) => {
			const id = ++lastId
			waiting.set(id, resolve)
			child.stdin.write(
				JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
			)
		})

	await rpc('initialize', {
		protocolVersion: '2025-06-18',
		capabilities: {},
		clientInfo: { name: 'state-atlas-spock', version: '0' },
	})
	child.stdin.write(
		JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) +
			'\n'
	)

	let calls = 0
	return {
		async call<T>(tool: string, args: object): Promise<T> {
			calls++
			const reply = await rpc('tools/call', { name: tool, arguments: args })
			if (reply.error)
				throw new Error(`${tool}: ${JSON.stringify(reply.error)}`)
			const text = reply.result?.content.map((c) => c.text).join('') ?? ''
			if (reply.result?.isError) throw new Error(`${tool}: ${text}`)
			return JSON.parse(text) as T
		},
		calls: () => calls,
		close: () => child.kill(),
	}
}

export async function inBatches<T>(
	items: Array<T>,
	batchSize: number,
	run: (item: T) => Promise<void>
) {
	for (let start = 0; start < items.length; start += batchSize)
		await Promise.all(items.slice(start, start + batchSize).map(run))
}
