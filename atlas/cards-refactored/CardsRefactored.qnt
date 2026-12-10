// Sunlo card status, as it should work: one phrase and A's two cards of it,
// one per direction. The phrase is a normal one (both directions) or
// only_reverse (reverse only), and an admin can archive it. A's deck in the
// phrase's language exists and is active throughout; decks-refactored covers
// the deck. "null" is a card whose status column is null.
// The heart is the main control: it adds a phrase's cards, and brings back a
// card that was buried or learned. Burying a card is the rare case and
// carries a reason. Nobody marks a card learned any more; a learned card
// stays until the learner hearts it. A card of an archived phrase keeps its
// status, and no new card points at an archived phrase.
// Db guards are the database's to enforce. Untested guards are the app's.
module CardsRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		ph: str, // "none", "both", "onlyrev", "bothArchived" or "onlyrevArchived"
		fwd: str, // "none", "active", "learned", "skipped" or "null"
		rev: str, // the same values as fwd
	}
	var s: State

	pure def live(ph: str): bool = Set("both", "onlyrev").contains(ph)
	pure def archived(ph: str): bool = Set("bothArchived", "onlyrevArchived").contains(ph)
	pure def onlyReverse(ph: str): bool = Set("onlyrev", "onlyrevArchived").contains(ph)

	// user_card_phrase_id_fkey: a card needs its phrase.
	pure def cardNeedsPhrase(t: State): bool =
		t.ph == "none" implies (t.fwd == "none" and t.rev == "none")
	val CardNeedsPhrase = cardNeedsPhrase(s)

	pure def dbOk(t: State): bool = cardNeedsPhrase(t)
	val DBOk = dbOk(s)

	pure def Db(p: bool): bool = Off.contains("db") or p
	pure def Tested(p: bool): bool = Off.contains("tested") or p
	pure def Untested(p: bool): bool = Off.contains("untested") or p

	// Store the next state, unless it breaks a constraint the tables enforce.
	action commit(t: State): bool = all {
		Off.contains("db") or dbOk(t),
		s' = t,
	}

	action Init = s' = { ph: "none", fwd: "none", rev: "none" }

	// Someone adds the phrase. Who adds it reads no guard here.
	action AddPhrase = all {
		s.ph == "none",
		s' = { ...s, ph: "both" },
	}

	action AddPhraseOnlyReverse = all {
		s.ph == "none",
		s' = { ...s, ph: "onlyrev" },
	}

	// The admin phrase page. The cards stay, with their status.
	action ArchivePhraseAdmin = all {
		live(s.ph),
		s' = { ...s, ph: if (s.ph == "both") "bothArchived" else "onlyrevArchived" },
	}

	action UnarchivePhraseAdmin = all {
		archived(s.ph),
		s' = { ...s, ph: if (s.ph == "bothArchived") "both" else "onlyrev" },
	}

	// The heart on a phrase with no card, and the other ways to start learning
	// a phrase, insert directionsForPhrase(only_reverse), all active.
	action AddA = all {
		Untested(s.fwd == "none" and s.rev == "none"), // The heart adds cards only when the phrase has none.
		Db(not(archived(s.ph))), // No new row references an archived phrase.
		Db(s.rev == "none" and (onlyReverse(s.ph) or s.fwd == "none")), // user_card_uid_phrase_id_direction_key refuses a second card of a direction.
		commit({
			...s,
			rev: "active",
			fwd: if (onlyReverse(s.ph)) s.fwd else "active",
		}),
	}

	// The status a missing direction gets: the other card's, so the two agree.
	pure def sibling(other: str): str = if (other == "none") "active" else other

	// addPhrasesToDeck (playlists, the coach): inserts the missing directions,
	// with the status of the card the learner already has, and changes no
	// existing card. A buried card stays buried.
	action AddMissingA = all {
		Db(not(archived(s.ph)) or ((onlyReverse(s.ph) or s.fwd != "none") and s.rev != "none")), // No new row references an archived phrase.
		commit({
			...s,
			fwd: if (not(onlyReverse(s.ph)) and s.fwd == "none") sibling(s.rev) else s.fwd,
			rev: if (s.rev == "none") sibling(s.fwd) else s.rev,
		}),
	}

	// The status one write gives a card: a card that does not exist stays so.
	pure def setTo(card: str, status: str): str = if (card == "none") "none" else status

	// The heart on a buried or learned card. It writes both cards.
	action HeartA = all {
		s.fwd != "none" or s.rev != "none",
		Untested(not(archived(s.ph))), // A card of an archived phrase shows "archived" and no controls.
		s' = { ...s, fwd: setTo(s.fwd, "active"), rev: setTo(s.rev, "active") },
	}

	// Bury, from the card's menu: the app asks for a reason. It writes both cards.
	action BuryA = all {
		s.fwd != "none" or s.rev != "none",
		Untested(not(archived(s.ph))), // A card of an archived phrase shows "archived" and no controls.
		s' = { ...s, fwd: setTo(s.fwd, "skipped"), rev: setTo(s.rev, "skipped") },
	}

	action Next = any {
		AddPhrase,
		AddPhraseOnlyReverse,
		ArchivePhraseAdmin,
		UnarchivePhraseAdmin,
		AddA,
		AddMissingA,
		HeartA,
		BuryA,
	}

	// What we want to be true.

	// Every card has a defined status (docs/state-machines.md, section 4).
	val DefinedStatus = s.fwd != "null" and s.rev != "null"

	// The two directions of a phrase share one status (section 4).
	val SameStatus = (s.fwd != "none" and s.rev != "none") implies s.fwd == s.rev

	// A card's direction matches the phrase: an only_reverse phrase has no
	// forward card (section 4).
	val DirectionMatchesPhrase = onlyReverse(s.ph) implies s.fwd == "none"
}
