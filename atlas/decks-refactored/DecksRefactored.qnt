// Sunlo decks, as they should work: A's deck in one language, whether A has
// any card in it, and whether language.learners counts A for that language.
// language.learners is a column that triggers recount for one language, in
// the writer's own transaction, when a deck is added, deleted, archived or
// restored. It counts active decks.
// A deck belongs to one language for good. Every way to add a card creates or
// restores the deck first. An archived deck is not reviewed: the review page
// offers to restore it, which the app does and the database does not check.
// Db guards are the database's to enforce. Untested guards are the app's.
module DecksRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		deck: str, // "none", "active" or "archived"
		card: str, // "none" or "some"
		counted: str, // "no" or "yes"
	}
	var s: State

	// user_card_lang_uid_fkey: a card needs the deck of its language.
	pure def cardNeedsDeck(t: State): bool = t.deck == "none" implies t.card == "none"
	val CardNeedsDeck = cardNeedsDeck(s)

	pure def dbOk(t: State): bool = cardNeedsDeck(t)
	val DBOk = dbOk(s)

	pure def Db(p: bool): bool = Off.contains("db") or p
	pure def Tested(p: bool): bool = Off.contains("tested") or p
	pure def Untested(p: bool): bool = Off.contains("untested") or p

	// Store the next state, unless it breaks a constraint the tables enforce.
	action commit(t: State): bool = all {
		Off.contains("db") or dbOk(t),
		s' = t,
	}

	action Init = s' = { deck: "none", card: "none", counted: "no" }

	// The add-deck page. The insert recounts the language.
	action CreateA = all {
		Db(s.deck == "none"), // The unique index uid_deck allows one deck per person and language.
		Untested(s.deck == "none"), // The add-deck page disables the languages the learner has a deck in, archived or not.
		s' = { ...s, deck: "active", counted: "yes" },
	}

	// Deck settings. Archiving recounts the language.
	action ArchiveA = all {
		s.deck != "none",
		Untested(s.deck == "active"), // Deck settings disables the archive button on an archived deck.
		s' = { ...s, deck: "archived", counted: if (s.deck == "active") "no" else s.counted },
	}

	// Deck settings, the archived-deck tile, and the wall on the review page of
	// an archived deck. Restoring recounts the language.
	action UnarchiveA = all {
		s.deck != "none",
		Untested(s.deck == "archived"), // Restore is offered only on an archived deck.
		s' = { ...s, deck: "active", counted: if (s.deck == "archived") "yes" else s.counted },
	}

	// ensureDeck, for every way to add an existing phrase's cards: create or
	// restore the deck, then insert the cards. Inserting cards alone does not
	// recount the language.
	action AddCardA = s' = {
		deck: "active",
		card: "some",
		counted: if (s.deck == "active") s.counted else "yes",
	}

	// The new-phrase page and bulk add: create or restore the deck, insert the
	// phrase, then the cards. The phrase insert recounts the language.
	action AddPhraseWithCardA = s' = { deck: "active", card: "some", counted: "yes" }

	// The inline phrase creator. A learner with no deck in the language is asked
	// whether to start one; on yes, and whenever a deck exists, ensureDeck
	// creates or restores it, then the phrase and its cards are inserted. The
	// phrase insert recounts the language.
	action AddPhraseInlineA = s' = { deck: "active", card: "some", counted: "yes" }

	// The inline phrase creator, when a learner with no deck answers "no, I'm
	// just helping": the phrase alone, and the recount it brings.
	action AddPhraseInlineHelpingA = all {
		Untested(s.deck == "none"), // The creator asks only a learner with no deck in the language.
		s' = { ...s, counted: if (s.deck == "active") "yes" else "no" },
	}

	action Next = any {
		CreateA,
		ArchiveA,
		UnarchiveA,
		AddCardA,
		AddPhraseWithCardA,
		AddPhraseInlineA,
		AddPhraseInlineHelpingA,
	}

	// What we want to be true.

	// language.learners counts only active decks (docs/state-machines.md,
	// section 5).
	val CountsActiveDecks = (s.counted == "yes") iff (s.deck == "active")
}
