import { describe, it, expect, beforeAll, vi } from 'vitest'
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

describe('togglePlaylistUpvote', () => {
	it('holds a second toggle until the first toggle persists', async () => {
		const playlistId = crypto.randomUUID()
		const first = togglePlaylistUpvote(playlistId)
		const second = togglePlaylistUpvote(playlistId)

		expect(phrasePlaylistUpvotesCollection.get(playlistId)?.deleted).toBe(true)
		await vi.waitFor(() => expect(server.state.calls).toEqual(['upsert']))
		await new Promise((resolve) => setTimeout(resolve, 20))
		expect(server.state.calls).toEqual(['upsert'])

		server.state.releaseUpsert()
		await first.when('settled')
		await second.when('settled')

		expect(server.state.calls).toEqual(['upsert', 'update'])
		expect(server.state.rows).toEqual([
			{ playlist_id: playlistId, deleted: true },
		])
		expect(phrasePlaylistUpvotesCollection.get(playlistId)?.deleted).toBe(true)
	})
})
