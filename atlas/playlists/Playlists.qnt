// Sunlo playlists: one playlist by A, one phrase link on it, and the two
// people's upvotes. A link value names who added it: "liveB" is a link B
// added to A's playlist.
// Db guards are enforced by Postgres: row-level security and triggers.
// Untested guards exist only in the app's screens.
module Playlists {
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
		Db(s.pl == "live"), // The update policy matches only a live playlist, so a removed one stays as it is.
		s' = { ...s, pl: "deleted" },
	}

	// The owner's page still offers "Add phrase" on a removed playlist.
	action LinkA = all {
		s.link == "none",
		commit({ ...s, link: "liveA" }),
	}

	action UnlinkA = all {
		Set("liveA", "liveB").contains(s.link),
		Db(s.link == "liveA"), // The update policy lets only the person who added a link change it.
		s' = { ...s, link: if (s.link == "liveA") "deletedA" else "deletedB" },
	}

	// commit written out: atlas check needs an action to have a condition of its own.
	action UpvoteA = all {
		Off.contains("db") or dbOk({ ...s, upA: "on" }),
		s' = { ...s, upA: "on" },
	}

	action UpvoteB = all {
		Db(s.kindB == "member"), // Guests cannot add public content.
		Untested(s.pl != "deleted"), // B's client drops a removed playlist on its next fetch, since the read policy hides it from all but its owner. phrase_playlist is not on realtime, so a copy B already loaded still shows the button.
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
		UnlinkA,
		UpvoteA,
		UpvoteB,
		UnvoteA,
		UnvoteB,
	}

	// What we want to be true.

	// The number shown on a playlist is the number of people upvoting it.
	val CountIsRight = s.count == "right"

	// Only a playlist's owner chooses its phrases.
	val OwnerChoosesPhrases = not(Set("liveB", "deletedB").contains(s.link))

	// A guest has never voted or added a phrase.
	val GuestsStaySilent =
		s.kindB == "guest" implies (s.upB == "none" and not(Set("liveB", "deletedB").contains(s.link)))
}
