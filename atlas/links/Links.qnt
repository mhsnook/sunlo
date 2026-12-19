// How links are removed: a phrase on a comment, a phrase on a playlist, a tag
// on a phrase, a tag on a request's message, and an upvote on a request, a
// playlist or a comment. Each joins two rows and carries nothing of its own,
// so removing one deletes it, and it can be added again later. The rule is
// the same for every one of these tables, so the model follows one link in
// one table: A added it, B owns the row it hangs on, and an admin is a third
// person who is always an admin. On a message, the admin is the one who adds
// the link, so A stands for the admin there.
//
// Every guard here is the database's to enforce.
module Links {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		table: str, // "none" until a table is picked, then "commentPhrase", "playlistPhrase", "phraseTag", "messageTag", "requestVote", "playlistVote" or "commentVote"
		parent: str, // the row the link hangs on: "live" or "removed"
		link: str, // A's link: "none" or "there"
	}
	var s: State

	pure def dbOk(t: State): bool = true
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

	action Init = s' = { table: "none", parent: "live", link: "none" }

	// Which table the link is in. The rules do not depend on it.
	pure def pick(t: State, table: str): State = { ...t, table: table }
	action OnCommentPhrases = all { s.table == "none", s' = pick(s, "commentPhrase") }
	action OnPlaylistPhrases = all { s.table == "none", s' = pick(s, "playlistPhrase") }
	action OnPhraseTags = all { s.table == "none", s' = pick(s, "phraseTag") }
	action OnMessageTags = all { s.table == "none", s' = pick(s, "messageTag") }
	action OnRequestVotes = all { s.table == "none", s' = pick(s, "requestVote") }
	action OnPlaylistVotes = all { s.table == "none", s' = pick(s, "playlistVote") }
	action OnCommentVotes = all { s.table == "none", s' = pick(s, "commentVote") }

	// The row the link hangs on is removed, or an admin undoes that. These are
	// the public-content model's actions (an admin's, for a message tag), so
	// the adapter does not send them; here they only set the scene.
	action ParentRemoved = all {
		s.table != "none",
		s.parent == "live",
		s' = { ...s, parent: "removed" },
	}

	action ParentRestored = all {
		s.parent == "removed",
		s' = { ...s, parent: "live" },
	}

	action AddA = all {
		s.table != "none",
		s.link == "none",
		Db(s.parent == "live"), // Nothing new goes under a removed row.
		commit({ ...s, link: "there" }),
	}

	// Removing a link deletes it, and leaves no record that it was there.
	action RemoveA = all {
		s.link == "there",
		s' = { ...s, link: "none" },
	}

	action RemoveAdmin = all {
		s.link == "there",
		s' = { ...s, link: "none" },
	}

	// B owns the playlist, so B may take a phrase off it.
	action RemoveB = all {
		s.link == "there",
		Db(s.table == "playlistPhrase"), // Only who added a link, the playlist's owner or an admin removes it.
		s' = { ...s, link: "none" },
	}

	action Next = any {
		OnCommentPhrases,
		OnPlaylistPhrases,
		OnPhraseTags,
		OnMessageTags,
		OnRequestVotes,
		OnPlaylistVotes,
		OnCommentVotes,
		ParentRemoved,
		ParentRestored,
		AddA,
		RemoveA,
		RemoveAdmin,
		RemoveB,
	}
}
