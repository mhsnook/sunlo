export type SyncedCollection<T extends object, TKey extends string | number> = {
	isReady: () => boolean
	getKeyFromItem: (item: T) => TKey
	_state: { getAcceptedSyncedRow: (key: TKey) => T | undefined }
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
	// The handler's rows are the server's answer, so they land unless a
	// newer version of the same row got here first. No "do we hold this row
	// already?" check: get() shows the optimistic row, so it would skip a
	// write the screen needs. A first fetch still in flight keeps the row for
	// its key.
	const current = rows.filter((row) => !isStale(collection, row))
	if (current.length === 0) return
	await collection.utils.writeUpsert(current)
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
	void applyRealtimeRow(collection, row)
}

/**
 * `writeRealtimeRow` for a caller that reads the collection after the write.
 * It resolves once the row is in the synced layer, or at once when the row is
 * skipped, and it never rejects.
 */
export function applyRealtimeRow<
	T extends object,
	TKey extends string | number,
>(collection: SyncedCollection<T, TKey>, row: T): Promise<void> {
	// A raw write would start the fetch of a collection this route never
	// loaded; that fetch reads the committed row anyway.
	if (!collection.isReady()) return Promise.resolve()
	if (isStale(collection, row)) return Promise.resolve()
	return collection.utils.writeUpsert(row).catch((error: unknown) => {
		console.error('Could not apply a realtime row', error)
	})
}

/**
 * Is `row` an earlier version than the one the collection holds? A realtime
 * frame can arrive after the HTTP response of a later write, and a slow
 * response after a later write's frame. Only rows that both carry
 * `updated_at` can say; any other row writes.
 */
function isStale<T extends object, TKey extends string | number>(
	collection: SyncedCollection<T, TKey>,
	row: T
): boolean {
	const incoming = read(row, 'updated_at')
	if (typeof incoming !== 'string') return false
	const held = acceptedRow(collection, collection.getKeyFromItem(row))
	const current = held && read(held, 'updated_at')
	if (typeof current !== 'string') return false
	return compareTimestamps(incoming, current) < 0
}

/**
 * The synced row once every write TanStack DB has accepted applies. Not
 * get(), which shows the optimistic row and its client clock, and not
 * `base` or `_state.syncedData`: while a transaction persists, an accepted
 * write is held, and those still show the row from before it.
 */
function acceptedRow<T extends object, TKey extends string | number>(
	collection: SyncedCollection<T, TKey>,
	key: TKey
): T | undefined {
	// oxlint-disable-next-line no-underscore-dangle -- no public read of this
	return collection._state.getAcceptedSyncedRow(key)
}

/** An unparseable timestamp compares equal, so its row still writes. */
function compareTimestamps(a: string, b: string): number {
	const millis = Date.parse(a) - Date.parse(b)
	if (Number.isNaN(millis)) return 0
	return millis || microseconds(a) - microseconds(b)
}

/** Postgres keeps the microseconds that `Date.parse` drops. */
const microseconds = (timestamp: string) =>
	Number(/\.\d{3}(\d{0,3})/.exec(timestamp)?.[1]?.padEnd(3, '0') ?? 0)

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
