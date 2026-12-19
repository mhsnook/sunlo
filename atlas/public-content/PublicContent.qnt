// How public content is removed: phrase requests, playlists, comments,
// phrases and translations, one row at a time. The rule is the same for every
// one of these tables, so the model follows one row of one table: A owns it,
// B is another member, and an admin is a third person who is always an admin.
//
// The owner removes their own row and cannot bring it back, so an admin's
// removal sticks. An admin removes any row and can undo a removal. A row is
// removed, never erased. Nothing new goes under a removed row.
//
// Every guard here is the database's to enforce.
module PublicContent {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		table: str, // "none" until a table is picked, then "request", "playlist", "comment", "phrase" or "translation"
		row: str, // A's row: "none", "live" or "removed"
		child: str, // a row under A's row, added by B: "none" or "live"
	}
	var s: State

	// ---- What the tables can hold ----

	// Every child row has a foreign key to its parent.
	pure def childNeedsRow(t: State): bool = t.row == "none" implies t.child == "none"
	val ChildNeedsRow = childNeedsRow(s)

	// No table here has a translation as its parent.
	pure def translationsHaveNoChildren(t: State): bool =
		t.table == "translation" implies t.child == "none"
	val TranslationsHaveNoChildren = translationsHaveNoChildren(s)

	pure def dbOk(t: State): bool = and {
		childNeedsRow(t),
		translationsHaveNoChildren(t),
	}
	val DBOk = dbOk(s)

	pure def Db(p: bool): bool = Off.contains("db") or p
	pure def Tested(p: bool): bool = Off.contains("tested") or p
	pure def Untested(p: bool): bool = Off.contains("untested") or p

	// Store the next state, unless it breaks a constraint the tables enforce.
	action commit(t: State): bool = all {
		Off.contains("db") or dbOk(t),
		s' = t,
	}

	// ---- Actions ----

	action Init = s' = { table: "none", row: "none", child: "none" }

	// Which table the row is in. The rules do not depend on it.
	pure def pick(t: State, table: str): State = { ...t, table: table }
	action OnRequests = all { s.table == "none", s' = pick(s, "request") }
	action OnPlaylists = all { s.table == "none", s' = pick(s, "playlist") }
	action OnComments = all { s.table == "none", s' = pick(s, "comment") }
	action OnPhrases = all { s.table == "none", s' = pick(s, "phrase") }
	action OnTranslations = all { s.table == "none", s' = pick(s, "translation") }

	action CreateA = all {
		s.table != "none",
		s.row == "none",
		s' = { ...s, row: "live" },
	}

	action RemoveA = all {
		s.row == "live",
		s' = { ...s, row: "removed" },
	}

	action RemoveAdmin = all {
		s.row == "live",
		s' = { ...s, row: "removed" },
	}

	action RestoreAdmin = all {
		s.row == "removed",
		s' = { ...s, row: "live" },
	}

	// A comment on a request, a phrase on a playlist, a reply to a comment, a
	// translation of a phrase.
	action AddChildB = all {
		s.row != "none",
		s.child == "none",
		Db(s.row == "live"), // Nothing new goes under a removed row.
		commit({ ...s, child: "live" }),
	}

	action Next = any {
		OnRequests,
		OnPlaylists,
		OnComments,
		OnPhrases,
		OnTranslations,
		CreateA,
		RemoveA,
		RemoveAdmin,
		RestoreAdmin,
		AddChildB,
	}
}
