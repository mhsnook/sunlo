// Sunlo playlists: one playlist by A, one phrase link on it, and the two
// people's upvotes. A link value names who added it: "liveB" is a link B
// added to A's playlist.
// This is the intended design, from the owner's answers of 7, 9 and 10 Dec
// on #914. Every guard is the database's to enforce. Anyone may add a phrase
// to a playlist. Its owner may remove or restore any phrase on it, and
// whoever added a phrase may remove or restore that one. A removed playlist
// is closed to new phrases and upvotes, and nobody restores it. A removed
// phrase link comes back by being restored, not added again as a new row.
module PlaylistsRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		pl: str, // "none", "live" or "deleted"
		link: str, // "none", "liveA", "deletedA", "liveB" or "deletedB"
		upA: str, // "none", "on" or "off"
		upB: str, // "none", "on" or "off"
		count: str, // "right" or "wrong"
		kindB: str, // "guest" or "member"
	}
	var s: State

	// Foreign keys.
	pure def upvoteNeedsPlaylist(t: State): bool =
		t.pl == "none" implies (t.upA == "none" and t.upB == "none")
	pure def linkNeedsPlaylist(t: State): bool = t.pl == "none" implies t.link == "none"
	pure def countNeedsPlaylist(t: State): bool = t.pl == "none" implies t.count == "right"
	val UpvoteNeedsPlaylist = upvoteNeedsPlaylist(s)
	val LinkNeedsPlaylist = linkNeedsPlaylist(s)
	val CountNeedsPlaylist = countNeedsPlaylist(s)

	pure def dbOk(t: State): bool = and {
		upvoteNeedsPlaylist(t),
		linkNeedsPlaylist(t),
		countNeedsPlaylist(t),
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

	action Init = s' = {
		pl: "none",
		link: "none",
		upA: "none",
		upB: "none",
		count: "right",
		kindB: "guest",
	}

	action SignUpB = all {
		s.kindB == "guest",
		s' = { ...s, kindB: "member" },
	}

	// create_playlist_with_links gives the creator the first upvote.
	action CreateA = all {
		s.pl == "none",
		s' = { ...s, pl: "live", upA: "on" },
	}

	action CreateWithPhraseA = all {
		s.pl == "none",
		s' = { ...s, pl: "live", upA: "on", link: "liveA" },
	}

	action DeleteA = all {
		s.pl != "none",
		Db(s.pl == "live"), // A removed playlist stays removed.
		s' = { ...s, pl: "deleted" },
	}

	action LinkA = all {
		s.link == "none",
		Db(s.pl != "deleted"), // A removed playlist takes no new phrases.
		commit({ ...s, link: "liveA" }),
	}

	action LinkB = all {
		s.link == "none",
		Db(s.kindB == "member"), // Guests cannot add public content.
		Db(s.pl != "deleted"), // A removed playlist takes no new phrases.
		commit({ ...s, link: "liveB" }),
	}

	// The owner removes any phrase on their playlist, whoever added it.
	action UnlinkA = all {
		Set("liveA", "liveB").contains(s.link),
		s' = { ...s, link: if (s.link == "liveA") "deletedA" else "deletedB" },
	}

	action UnlinkB = all {
		s.link == "liveB",
		s' = { ...s, link: "deletedB" },
	}

	// Adding a phrase whose link was removed restores that link.
	action RestoreLinkA = all {
		Set("deletedA", "deletedB").contains(s.link),
		Db(s.pl != "deleted"), // A removed playlist takes no new phrases.
		s' = { ...s, link: if (s.link == "deletedA") "liveA" else "liveB" },
	}

	// The person who added a phrase can restore it too, even after the owner removed it.
	action RestoreLinkB = all {
		s.link == "deletedB",
		Db(s.pl != "deleted"), // A removed playlist takes no new phrases.
		s' = { ...s, link: "liveB" },
	}

	action UpvoteA = all {
		Db(s.pl != "deleted"), // A removed playlist takes no new upvotes.
		commit({ ...s, upA: "on" }),
	}

	action UpvoteB = all {
		Db(s.kindB == "member"), // Guests cannot add public content.
		Db(s.pl != "deleted"), // A removed playlist takes no new upvotes.
		commit({ ...s, upB: "on" }),
	}

	action UnvoteA = all {
		s.upA == "on",
		s' = { ...s, upA: "off" },
	}

	action UnvoteB = all {
		s.upB == "on",
		s' = { ...s, upB: "off" },
	}

	action Next = any {
		SignUpB,
		CreateA,
		CreateWithPhraseA,
		DeleteA,
		LinkA,
		LinkB,
		UnlinkA,
		UnlinkB,
		RestoreLinkA,
		RestoreLinkB,
		UpvoteA,
		UpvoteB,
		UnvoteA,
		UnvoteB,
	}

	// What we want to be true.

	// The number shown on a playlist is the number of people upvoting it.
	val CountIsRight = s.count == "right"

	// A guest has never voted or added a phrase.
	val GuestsStaySilent =
		s.kindB == "guest" implies (s.upB == "none" and not(Set("liveB", "deletedB").contains(s.link)))
}
