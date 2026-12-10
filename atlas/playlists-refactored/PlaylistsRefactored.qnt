// Sunlo playlists: one playlist by A, one phrase link on it, and the two
// people's upvotes. A link value names who added it: "liveB" is a link B
// added to A's playlist.
// This is the intended design, from the owner's answers of 7, 9 and 10 Dec
// on #914. Every guard is the database's to enforce. Anyone may add a phrase
// to a playlist. Its owner may remove any phrase on it, and whoever added a
// phrase may remove that one. A removed playlist is closed to new phrases
// and upvotes, and nobody restores it.
//
// Removing a phrase link or taking back an upvote deletes the row, so a
// re-added phrase loses its place and its link and goes to the end. There
// is no removed state and nothing to restore. Adding either again is an
// ordinary insert, under the same rules as any new row.
module PlaylistsRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		pl: str, // "none", "live" or "deleted"
		link: str, // "none", "liveA" or "liveB": removing a link deletes it
		upA: str, // "none" or "on": taking an upvote back deletes it
		upB: str, // "none" or "on"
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
		s' = { ...s, link: "none" },
	}

	action UnlinkB = all {
		s.link == "liveB",
		s' = { ...s, link: "none" },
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
		s' = { ...s, upA: "none" },
	}

	action UnvoteB = all {
		s.upB == "on",
		s' = { ...s, upB: "none" },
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
		UpvoteA,
		UpvoteB,
		UnvoteA,
		UnvoteB,
	}

	// What we want to be true.

	// The number shown on a playlist is the number of people upvoting it. The
	// count is kept on the playlist because other people's upvote rows are private.
	val CountIsRight = s.count == "right"

	// A guest has never voted or added a phrase.
	val GuestsStaySilent =
		s.kindB == "guest" implies (s.upB == "none" and s.link != "liveB")
}
