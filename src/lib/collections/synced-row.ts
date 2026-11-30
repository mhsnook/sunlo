export type SyncedCollection<T extends object, TKey extends string | number> = {
	isReady: () => boolean
	base: { get: (key: TKey) => T | undefined }
	getKeyFromItem: (item: T) => TKey
	utils: {
		writeUpsert: (data: T | Array<T>) => Promise<void>
	}
}

/**
 * Write the rows a mutation's handler got back from the server into the
 * collection's synced layer. See docs/mutations.md.
 */
export async function writeSyncedRows<
	T extends object,
	TKey extends string | number,
>(collection: SyncedCollection<T, TKey>, rows: Array<T>): Promise<void> {
	if (rows.length === 0) return
	// No "do we hold this row already?" check: the handler's row is the
	// server's answer and must land. During the handler, get() shows the
	// optimistic row and `base` hides accepted writes still queued, so either
	// comparison can skip a write the screen needs. A first fetch still in
	// flight keeps this row for its key.
	await collection.utils.writeUpsert(rows)
}

/** One row's worth of {@link writeSyncedRows}. */
export function writeSyncedRow<T extends object, TKey extends string | number>(
	collection: SyncedCollection<T, TKey>,
	row: T
): Promise<void> {
	return writeSyncedRows(collection, [row])
}

/**
 * Write a realtime frame's row into the collection's synced layer.
 *
 * Fire and forget: a realtime callback has nowhere to put a rejection.
 */
export function writeRealtimeRow<
	T extends object,
	TKey extends string | number,
>(collection: SyncedCollection<T, TKey>, row: T): void {
	// A raw write would start the fetch of a collection this route never
	// loaded; that fetch reads the committed row anyway.
	if (!collection.isReady()) return
	// Most frames echo a write this client made and already holds, and a
	// commit re-runs every live query over the collection.
	const current = collection.base.get(collection.getKeyFromItem(row))
	if (current && sameRow(row, current)) return
	collection.utils.writeUpsert(row).catch((error: unknown) => {
		console.error('Could not apply a realtime row', error)
	})
}

/**
 * Does the server's row carry every field we submitted? `created_at` and
 * `updated_at` are the server's to set, and a missing row passes — a soft
 * delete may not be selectable back under RLS.
 */
export function rowMatches(
	submitted: object,
	row: object | undefined
): boolean {
	if (!row) return true
	return fields(submitted).every(
		([field, value]) =>
			field === 'created_at' ||
			field === 'updated_at' ||
			sameValue(value, read(row, field))
	)
}

/** Did the server return a matching row for every row we submitted? */
export function allRowsMatch(
	submitted: Array<object>,
	returned: Array<object>
): boolean {
	return (
		submitted.length === returned.length &&
		submitted.every((row) => returned.some((r) => rowMatches(row, r)))
	)
}

const fields = (value: object) => Object.entries(value)
const read = (value: object, field: string) =>
	(value as Record<string, unknown>)[field]

/** Every field of `row`, timestamps included, against the row we hold. */
const sameRow = (row: object, current: object) =>
	fields(row).every(([field, value]) => sameValue(value, read(current, field)))

/** Deep equality: a jsonb column matches whatever key order it arrives in. */
function sameValue(a: unknown, b: unknown): boolean {
	if (a === b) return true
	if (
		typeof a !== 'object' ||
		typeof b !== 'object' ||
		!a ||
		!b ||
		Array.isArray(a) !== Array.isArray(b)
	)
		return false
	const keys = Object.keys(a)
	return (
		keys.length === Object.keys(b).length &&
		keys.every((key) => sameValue(read(a, key), read(b, key)))
	)
}
