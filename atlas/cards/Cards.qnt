// Sunlo card status: one phrase and A's two cards of it, one per
// direction. The phrase is either a normal one (both directions) or
// only_reverse (reverse only). A's deck in the phrase's language exists
// and is active throughout; atlas/decks covers the deck.
// "null" is a card whose status column is null.
// Db guards are enforced by Postgres: row-level security and constraints.
// Untested guards exist only in the app's screens.
module Cards {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		ph: str, // "none", "both" or "onlyrev"
		fwd: str, // a Status
		rev: str, // a Status
	}
	var s: State

	pure val Status = Set("none", "active", "learned", "skipped", "null")
	pure val Chosen = Set("active", "learned", "skipped")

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

	// The card dropdown and heart, the new-phrase page, bulk add and the review
	// start insert directionsForPhrase(only_reverse), all active.
	action AddA = all {
		Untested(s.fwd == "none" and s.rev == "none"), // The dropdown offers "Add to deck" and the heart inserts only when the phrase has no card.
		Db(s.rev == "none" and (s.ph == "onlyrev" or s.fwd == "none")), // user_card_uid_phrase_id_direction_key refuses a second card of a direction.
		commit({
			...s,
			rev: "active",
			fwd: if (s.ph == "both") "active" else s.fwd,
		}),
	}

	// addPhrasesToDeck (playlists, the coach): inserts the missing directions of
	// directionsForPhrase as active, sets skipped ones active, leaves the rest.
	action AddMissingA = all {
		Status.contains(s.rev), // From any cards of the phrase, or none.
		commit({
			...s,
			fwd: if (s.ph == "both" and Set("none", "skipped").contains(s.fwd)) "active" else s.fwd,
			rev: if (Set("none", "skipped").contains(s.rev)) "active" else s.rev,
		}),
	}

	// The status one write gives a card: a card that does not exist stays so.
	pure def setTo(card: str, status: str): str = if (card == "none") "none" else status

	// The dropdown, the heart, the review menu and manage deck write one status
	// to every card of the phrase.
	action SetActiveA = all {
		s.fwd != "none" or s.rev != "none",
		s' = { ...s, fwd: setTo(s.fwd, "active"), rev: setTo(s.rev, "active") },
	}

	action SetLearnedA = all {
		s.fwd != "none" or s.rev != "none",
		s' = { ...s, fwd: setTo(s.fwd, "learned"), rev: setTo(s.rev, "learned") },
	}

	action SetSkippedA = all {
		s.fwd != "none" or s.rev != "none",
		s' = { ...s, fwd: setTo(s.fwd, "skipped"), rev: setTo(s.rev, "skipped") },
	}

	action Next = any {
		AddPhrase,
		AddPhraseOnlyReverse,
		AddA,
		AddMissingA,
		SetActiveA,
		SetLearnedA,
		SetSkippedA,
	}

	// What we want to be true. Each is an unchecked Ideal item in
	// docs/state-machines.md, section 4.

	// Every card has a defined status.
	val DefinedStatus = s.fwd != "null" and s.rev != "null"

	// The two directions of a phrase share one status.
	val SameStatus = (s.fwd != "none" and s.rev != "none") implies s.fwd == s.rev

	// A card's direction matches the phrase: an only_reverse phrase has no
	// forward card.
	val DirectionMatchesPhrase = s.ph == "onlyrev" implies s.fwd == "none"
}
