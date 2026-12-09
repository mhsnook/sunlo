import type pg from 'pg'

export type Meta = {
	module: string
	title: string
	source?: string
	note?: string
	/** A short name for the viewer's navigation. Defaults to the folder name. */
	label?: string
	/** The feature this one is a redesign of, for a side-by-side count. */
	replaces?: string
	view?: Record<string, string>
	init: Record<string, string>
	dims: { name: string; values: string[]; about: string }[]
	constraints: { name: string; sql: string; says: string }[]
	invariants: { name: string; says: string }[]
	guards: Record<string, { says: string; evidence: string }>
}

export type State = Record<string, string>

export type Outcome =
	| { ok: true; rows: number; returned?: Record<string, unknown> }
	| { ok: false; code: string; message: string }

/** Who an attempt is made as. Becomes the JWT claims row-level security reads. */
export type Actor = { name: string; sub: string; anonymous?: boolean }

/** The database as one signed-in person sees it. A refused statement does not abort the trial. */
export type ActorDb = (sql: string, params?: unknown[]) => Promise<Outcome>

/** The database as its owner, for staging a state and reading it back. */
export type AdminDb = {
	query: pg.Client['query']
	/** Runs `fn` with triggers and foreign-key checks off, so any state can be staged. */
	withoutTriggers<T>(fn: () => Promise<T>): Promise<T>
}

export type Action = {
	as: (st: State) => Actor
	/** False where the action means nothing in this model, such as creating a row the model already tracks. */
	scope?: (st: State) => boolean
	run: (db: ActorDb, st: State) => Promise<Outcome>
}

export type OffSpecAction = Action & {
	/** The rule this attempt would break if it changed anything. */
	intent: string
}

export type Step = (
	actor: Actor,
	what: string,
	sql: string,
	params?: unknown[]
) => Promise<Outcome>

export type Probe = {
	name: string
	intent: string
	from: State
	/** Returns true if the intent held. */
	run: (step: Step, admin: AdminDb) => Promise<boolean>
	/** Shown when the probe breaks through and lands somewhere the lattice cannot show. */
	consequence?: string
}

export type TableProbe = {
	table: string
	actor: Actor
	/** A row the actor is allowed to insert. Its keys are the columns an insert is meant to send. */
	insert?: { from: State; row: Record<string, unknown> }
	/** A row the actor owns in `from`, and the columns an update is meant to change. */
	update?: { from: State; where: Record<string, unknown>; declared: string[] }
	/** Whether the app ever hard-deletes from this table. */
	deletes?: boolean
}

export type RaceResult = {
	title: string
	order: string
	outcomes: Record<string, string>
	after: State
	held: boolean
	consequence?: string
}

export type Adapter = {
	database: string
	describe: string
	stage: (db: AdminDb, st: State) => Promise<void>
	read: (db: AdminDb, before: State) => Promise<State>
	actions: Record<string, Action>
	// True only when each action's statements find the rows earlier actions
	// wrote, not just the rows stage() writes: `atlas walk` chains actions.
	walks?: boolean
	offSpec?: Record<string, OffSpecAction>
	tables?: TableProbe[]
	probes?: Probe[]
	races?: (
		connect: () => Promise<pg.Client>,
		tools: Tools
	) => Promise<RaceResult[]>
}

export type Tools = {
	become: (c: pg.Client, actor: Actor) => Promise<void>
	attempt: (c: pg.Client, sql: string, params?: unknown[]) => Promise<Outcome>
	say: (o: Outcome) => string
}
