import { describe, it, expect, vi } from 'vitest'
import { QueryClient } from '@tanstack/query-core'
import { createCollection } from '@tanstack/db'
import { queryCollectionOptions } from '@tanstack/query-db-collection'
import { writeRealtimeRow, writeSyncedRows, rowMatches } from './synced-row'

type Row = { id: string; name: string; flags?: Record<string, boolean> }

const makeCollection = (rows: Array<Row> = []) =>
	createCollection(
		queryCollectionOptions({
			id: `synced-row-test-${Math.random()}`,
			queryKey: ['synced-row-test', Math.random()],
			queryFn: () => Promise.resolve(rows),
			getKey: (item: Row) => item.id,
			queryClient: new QueryClient(),
			startSync: false,
		})
	)

describe('writeRealtimeRow', () => {
	it('drops the frame when nothing has loaded the collection', async () => {
		const collection = makeCollection()
		writeRealtimeRow(collection, { id: 'a', name: 'Anya' })
		expect(collection.status).toBe('idle')
		expect(collection.size).toBe(0)
		// The raw write is what it protects against: it starts the fetch.
		await collection.utils.writeUpsert({ id: 'a', name: 'Anya' })
		expect(collection.status).not.toBe('idle')
	})

	it('writes a new or changed row', async () => {
		const collection = makeCollection([{ id: 'a', name: 'Anya' }])
		await collection.preload()

		writeRealtimeRow(collection, { id: 'a', name: 'Anya Petrov' })
		await vi.waitFor(() =>
			expect(collection.get('a')?.name).toBe('Anya Petrov')
		)

		writeRealtimeRow(collection, { id: 'b', name: 'Bo' })
		await vi.waitFor(() => expect(collection.get('b')?.name).toBe('Bo'))
	})

	// The helper writes every frame, and most frames echo a row the
	// collection already holds. This pins the TanStack DB behaviour that makes
	// that cheap: an identical row publishes no change, so no live query
	// re-runs.
	it('publishes no change for a frame identical to the row held', async () => {
		const collection = makeCollection([
			{ id: 'a', name: 'Anya', flags: { beta: true } },
		])
		await collection.preload()
		const changes = vi.fn()
		collection.subscribeChanges(changes)

		writeRealtimeRow(collection, {
			id: 'a',
			name: 'Anya',
			flags: { beta: true },
		})
		writeRealtimeRow(collection, {
			id: 'a',
			name: 'Anya',
			flags: { beta: false },
		})
		await vi.waitFor(() =>
			expect(collection.get('a')?.flags).toEqual({ beta: false })
		)
		expect(changes).toHaveBeenCalledTimes(1)
	})
})

describe('writeSyncedRows', () => {
	it("keeps a handler's write-back that matches the optimistic row", async () => {
		let collection: ReturnType<typeof makeCollection>
		collection = createCollection(
			queryCollectionOptions({
				id: `synced-row-test-${Math.random()}`,
				queryKey: ['synced-row-test', Math.random()],
				queryFn: () => Promise.resolve([{ id: 'a', name: 'Anya' }]),
				getKey: (item: Row) => item.id,
				queryClient: new QueryClient(),
				startSync: false,
				onUpdate: async ({ transaction }) => {
					await writeSyncedRows(
						collection,
						transaction.mutations.map((m) => m.modified)
					)
				},
			})
		)
		await collection.preload()
		const tx = collection.update('a', (draft) => {
			draft.name = 'Anya Petrov'
		})
		await tx.when('settled')
		expect(collection.get('a')?.name).toBe('Anya Petrov')
	})

	it('commits every row in one write', async () => {
		const collection = makeCollection([{ id: 'a', name: 'Anya' }])
		await collection.preload()

		const upsert = vi.spyOn(collection.utils, 'writeUpsert')
		const rows = [
			{ id: 'a', name: 'Anya' },
			{ id: 'b', name: 'Bo' },
			{ id: 'c', name: 'Cy' },
		]
		await writeSyncedRows(collection, rows)
		expect(upsert).toHaveBeenCalledTimes(1)
		expect(upsert).toHaveBeenCalledWith(rows)
		expect(collection.get('b')?.name).toBe('Bo')
		expect(collection.get('c')?.name).toBe('Cy')
	})
})

describe('rowMatches', () => {
	it('passes when every submitted field comes back unchanged', () => {
		expect(
			rowMatches({ status: 'active' }, { id: 'a', status: 'active' })
		).toBe(true)
	})

	it('fails when the server stored a different value, or dropped the field', () => {
		expect(rowMatches({ status: 'active' }, { status: 'skipped' })).toBe(false)
		expect(rowMatches({ status: 'active' }, { id: 'a' })).toBe(false)
	})

	it('passes when there is no row to compare', () => {
		expect(rowMatches({ deleted: true }, undefined)).toBe(true)
	})

	it('ignores the timestamps the server sets', () => {
		expect(
			rowMatches(
				{ created_at: '2026-01-01', updated_at: '2026-01-01' },
				{ created_at: '2026-08-26', updated_at: '2026-08-26' }
			)
		).toBe(true)
	})

	it('compares an array in order', () => {
		expect(rowMatches({ manifest: ['a', 'b'] }, { manifest: ['a', 'b'] })).toBe(
			true
		)
		expect(rowMatches({ manifest: ['a', 'b'] }, { manifest: ['b', 'a'] })).toBe(
			false
		)
	})

	it('compares an object whatever key order it comes back in', () => {
		expect(
			rowMatches(
				{ flags: { intro_seen: true, beta: false } },
				{ flags: { beta: false, intro_seen: true } }
			)
		).toBe(true)
		expect(rowMatches({ flags: { beta: false } }, { flags: {} })).toBe(false)
	})

	it('does not treat null as an object', () => {
		expect(rowMatches({ stability: null }, { stability: null })).toBe(true)
		expect(rowMatches({ stability: null }, { stability: 3 })).toBe(false)
	})
})

const deferred = <T>() => {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((r) => (resolve = r))
	return { promise, resolve }
}

describe('writeSyncedRows in a mutation handler', () => {
	it('keeps the newer server row when two updates to one row overlap', async () => {
		const replies: Array<ReturnType<typeof deferred<Row>>> = []
		let collection: ReturnType<typeof makeCollection>
		collection = createCollection(
			queryCollectionOptions({
				id: `synced-row-test-${Math.random()}`,
				queryKey: ['synced-row-test', Math.random()],
				queryFn: () => Promise.resolve([{ id: 'a', name: 'Anya' }]),
				getKey: (item: Row) => item.id,
				queryClient: new QueryClient(),
				startSync: false,
				onUpdate: async () => {
					const reply = deferred<Row>()
					replies.push(reply)
					await writeSyncedRows(collection, [await reply.promise])
				},
			})
		)
		await collection.preload()
		const first = collection.update('a', (draft) => {
			draft.name = 'Anya Petrov'
		})
		const second = collection.update('a', (draft) => {
			draft.name = 'Anya'
		})
		await vi.waitFor(() => expect(replies).toHaveLength(2))
		replies[0]!.resolve({ id: 'a', name: 'Anya Petrov' })
		replies[1]!.resolve({ id: 'a', name: 'Anya' })
		await Promise.all([first.when('settled'), second.when('settled')])
		expect(collection.get('a')?.name).toBe('Anya')
	})

	it('keeps a write-back that lands while the first fetch is in flight', async () => {
		const firstFetch = deferred<Array<Row>>()
		let collection: ReturnType<typeof makeCollection>
		collection = createCollection(
			queryCollectionOptions({
				id: `synced-row-test-${Math.random()}`,
				queryKey: ['synced-row-test', Math.random()],
				queryFn: () => firstFetch.promise,
				getKey: (item: Row) => item.id,
				queryClient: new QueryClient(),
				startSync: false,
				onInsert: async ({ transaction }) => {
					await writeSyncedRows(
						collection,
						transaction.mutations.map((m) => m.modified)
					)
				},
			})
		)
		const loading = collection.preload()
		const tx = collection.insert({ id: 'b', name: 'Bo' })
		await tx.when('settled')
		// The fetch read the table before the insert committed.
		firstFetch.resolve([{ id: 'a', name: 'Anya' }])
		await loading
		expect(collection.get('b')?.name).toBe('Bo')
	})
})

describe('rows that arrive out of order', () => {
	type Stamped = { id: string; name: string; updated_at?: string | null }
	const first = '2026-11-26T10:00:01.000000+00:00'
	const second = '2026-11-26T10:00:02.000000+00:00'

	const makeStamped = (rows: Array<Stamped>, onUpdate?: () => Promise<void>) =>
		createCollection(
			queryCollectionOptions({
				id: `synced-row-test-${Math.random()}`,
				queryKey: ['synced-row-test', Math.random()],
				queryFn: () => Promise.resolve(rows),
				getKey: (item: Stamped) => item.id,
				queryClient: new QueryClient(),
				startSync: false,
				onUpdate,
			})
		)

	it('skips a frame older than the row a later write left', async () => {
		const collection = makeStamped([
			{ id: 'a', name: 'active', updated_at: '2026-11-26T10:00:00+00:00' },
		])
		await collection.preload()

		await writeSyncedRows(collection, [
			{ id: 'a', name: 'learned', updated_at: second },
		])
		writeRealtimeRow(collection, {
			id: 'a',
			name: 'skipped',
			updated_at: first,
		})
		await writeSyncedRows(collection, [
			{ id: 'a', name: 'skipped', updated_at: first },
		])
		expect(collection.get('a')).toMatchObject({
			name: 'learned',
			updated_at: second,
		})
	})

	it('writes a row with the same timestamp, or a newer one', async () => {
		const collection = makeStamped([
			{ id: 'a', name: 'Anya', updated_at: first },
		])
		await collection.preload()

		await writeSyncedRows(collection, [
			{ id: 'a', name: 'Anya P', updated_at: first },
		])
		expect(collection.get('a')?.name).toBe('Anya P')

		writeRealtimeRow(collection, {
			id: 'a',
			name: 'Anya Q',
			updated_at: second,
		})
		await vi.waitFor(() => expect(collection.get('a')?.name).toBe('Anya Q'))
	})

	it('orders two writes inside the same millisecond', async () => {
		const collection = makeStamped([
			{
				id: 'a',
				name: 'later',
				updated_at: '2026-11-26T10:00:00.123457+00:00',
			},
		])
		await collection.preload()

		await writeSyncedRows(collection, [
			{
				id: 'a',
				name: 'earlier',
				updated_at: '2026-11-26T10:00:00.123456+00:00',
			},
		])
		expect(collection.get('a')?.name).toBe('later')
	})

	it('writes when either row has no timestamp', async () => {
		const collection = makeStamped([
			{ id: 'a', name: 'Anya', updated_at: null },
			{ id: 'b', name: 'Bo', updated_at: second },
		])
		await collection.preload()

		await writeSyncedRows(collection, [
			{ id: 'a', name: 'Anya P', updated_at: first },
			{ id: 'b', name: 'Bo Z' },
		])
		expect(collection.get('a')?.name).toBe('Anya P')
		expect(collection.get('b')?.name).toBe('Bo Z')
	})

	it('writes the ack even when the optimistic row has a later clock', async () => {
		const clientClock = '2026-11-26T10:05:00.000Z'
		const collection = makeStamped(
			[{ id: 'a', name: 'active', updated_at: first }],
			async () => {
				expect(collection.get('a')?.updated_at).toBe(clientClock)
				await writeSyncedRows(collection, [
					{ id: 'a', name: 'learned', updated_at: second },
				])
			}
		)
		await collection.preload()

		const tx = collection.update('a', (draft) => {
			draft.name = 'learned'
			draft.updated_at = clientClock
		})
		await tx.when('settled')
		expect(collection.get('a')).toMatchObject({
			name: 'learned',
			updated_at: second,
		})
	})

	// While a transaction persists, TanStack DB accepts a sync write but holds
	// it until the transaction settles. The check must see the held row.
	describe('while another write is held', () => {
		const holdingCollection = async () => {
			const persisting = deferred<void>()
			const collection = makeStamped(
				[{ id: 'a', name: 'active', updated_at: first }],
				() => persisting.promise
			)
			await collection.preload()
			const tx = collection.update('a', (draft) => {
				draft.name = 'optimistic'
			})
			await writeSyncedRows(collection, [
				{ id: 'a', name: 'learned', updated_at: second },
			])
			const settle = async () => {
				persisting.resolve()
				await tx.when('settled')
			}
			return { collection, settle }
		}

		it('skips a late realtime frame older than the held row', async () => {
			const { collection, settle } = await holdingCollection()
			writeRealtimeRow(collection, {
				id: 'a',
				name: 'stale frame',
				updated_at: '2026-11-26T10:00:01.500000+00:00',
			})
			await settle()
			expect(collection.get('a')?.name).toBe('learned')
		})

		it('skips a late ack older than the held row', async () => {
			const { collection, settle } = await holdingCollection()
			await writeSyncedRows(collection, [
				{
					id: 'a',
					name: 'stale ack',
					updated_at: '2026-11-26T10:00:01.500000+00:00',
				},
			])
			await settle()
			expect(collection.get('a')?.name).toBe('learned')
		})

		// The frame for the write that produced the base row is identical to
		// it. TanStack DB's own no-op check compares against the held row, so
		// without the ordering check this frame lands after the held write.
		it('skips a late frame identical to the base row', async () => {
			const { collection, settle } = await holdingCollection()
			writeRealtimeRow(collection, {
				id: 'a',
				name: 'active',
				updated_at: first,
			})
			await settle()
			expect(collection.get('a')?.name).toBe('learned')
		})
	})
})
