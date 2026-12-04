import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { phrasePlaylistUpvotesCollection } from './collections'
import { togglePlaylistUpvote } from './mutations'

const server = vi.hoisted(() => {
	type Row = { playlist_id: string; deleted: boolean }
	const state = {
		rows: [] as Array<Row>,
		calls: [] as Array<string>,
		releaseUpsert: () => {},
	}
	const from = (table: string) => {
		if (table !== 'phrase_playlist_upvote')
			throw new Error(`unexpected table ${table}`)
		return {
			select: () => ({
				throwOnError: () =>
					Promise.resolve({
						data: state.rows.map((row) => structuredClone(row)),
					}),
			}),
			upsert: (payload: Array<Row>) => ({
				select: () => ({
					throwOnError: () => {
						state.calls.push('upsert')
						return new Promise((resolve) => {
							state.releaseUpsert = () => {
								for (const { playlist_id, deleted } of payload)
									state.rows.push({ playlist_id, deleted })
								resolve({
									data: payload.map(({ playlist_id, deleted }) => ({
										playlist_id,
										deleted,
									})),
								})
							}
						})
					},
				}),
			}),
			update: (changes: Partial<Row>) => ({
				in: (_column: string, keys: Array<string>) => ({
					select: () => ({
						throwOnError: () => {
							state.calls.push('update')
							const matched = state.rows.filter((row) =>
								keys.includes(row.playlist_id)
							)
							for (const row of matched) Object.assign(row, changes)
							return Promise.resolve({
								data: matched.map((row) => structuredClone(row)),
							})
						},
					}),
				}),
			}),
		}
	}
	const client = {
		from,
		auth: {
			getSession: () =>
				Promise.resolve({ data: { session: { user: { id: 'learner' } } } }),
		},
	}
	return { state, client }
})

vi.mock('@/lib/supabase-client', () => ({ default: server.client }))

beforeAll(async () => {
	await phrasePlaylistUpvotesCollection.preload()
})

beforeEach(() => {
	server.state.calls = []
})

const serverRow = (playlistId: string) =>
	server.state.rows.find((row) => row.playlist_id === playlistId)

const upsertStarted = () =>
	vi.waitFor(() => expect(server.state.calls).toEqual(['upsert']))

describe('togglePlaylistUpvote', () => {
	it('sends one upsert for one toggle', async () => {
		const playlistId = crypto.randomUUID()
		const tx = togglePlaylistUpvote(playlistId)
		expect(phrasePlaylistUpvotesCollection.get(playlistId)?.deleted).toBe(false)

		await upsertStarted()
		server.state.releaseUpsert()
		await tx.when('settled')

		expect(server.state.calls).toEqual(['upsert'])
		expect(serverRow(playlistId)?.deleted).toBe(false)
		expect(phrasePlaylistUpvotesCollection.get(playlistId)?.deleted).toBe(false)
	})

	it('sends nothing when two quick toggles cancel out', async () => {
		const playlistId = crypto.randomUUID()
		const first = togglePlaylistUpvote(playlistId)
		const second = togglePlaylistUpvote(playlistId)
		expect(second).toBe(first)
		expect(phrasePlaylistUpvotesCollection.get(playlistId)?.deleted).toBe(true)

		await first.when('settled')

		expect(server.state.calls).toEqual([])
		expect(serverRow(playlistId)).toBeUndefined()
		expect(phrasePlaylistUpvotesCollection.has(playlistId)).toBe(false)
	})

	it('holds a later toggle until the toggle in flight persists', async () => {
		const playlistId = crypto.randomUUID()
		const first = togglePlaylistUpvote(playlistId)
		await upsertStarted()

		const second = togglePlaylistUpvote(playlistId)
		expect(second).not.toBe(first)
		// Longer than the debounce wait: the second toggle is now eligible, and
		// only the upsert in flight holds it back.
		await new Promise((resolve) => setTimeout(resolve, 450))
		expect(server.state.calls).toEqual(['upsert'])

		server.state.releaseUpsert()
		await first.when('settled')
		await second.when('settled')

		expect(server.state.calls).toEqual(['upsert', 'update'])
		expect(serverRow(playlistId)?.deleted).toBe(true)
		expect(phrasePlaylistUpvotesCollection.get(playlistId)?.deleted).toBe(true)
	})
})
