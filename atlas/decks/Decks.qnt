// Sunlo decks: A's deck in one language, whether A has any card in it, and
// whether language.learners counts A for that language.
// language.learners and language.phrases_to_learn are columns that triggers
// recount for one language, in the writer's own transaction, when a deck is
// added, deleted, archived or restored, or a phrase is added or deleted.
// learners counts active decks. A write that changes none of these leaves the
// count as it was, so each action recounts only when the database would.
// Db guards are enforced by Postgres: row-level security, constraints and
// triggers. Untested guards exist only in the app's screens.
module Decks {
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

	// The add-deck page, useCreateDeck. The insert recounts the language.
	action CreateA = all {
		Db(s.deck == "none"), // The unique index uid_deck allows one deck per person and language.
		Untested(s.deck == "none"), // The add-deck page disables the languages the learner has a deck in, archived or not.
		s' = { ...s, deck: "active", counted: "yes" },
	}

	// Archiving recounts the language.
	action ArchiveA = all {
		s.deck != "none",
		Untested(s.deck == "active"), // Deck settings disables the archive button on an archived deck. The database accepts the update and nothing changes.
		s' = { ...s, deck: "archived", counted: if (s.deck == "active") "no" else s.counted },
	}

	// Deck settings and the archived-deck tile. Restoring recounts the language.
	action UnarchiveA = all {
		s.deck != "none",
		Untested(s.deck == "archived"), // Deck settings disables the restore button on an active deck. The database accepts the update and nothing changes.
		s' = { ...s, deck: "active", counted: if (s.deck == "archived") "yes" else s.counted },
	}

	// ensureDeck and its callers that add an existing phrase (StartLearningDialog
	// from the card dropdown or heart, addPhrasesToDeck, the coach): create or
	// unarchive the deck, then insert the cards. The deck write commits before
	// the card insert is sent. Any deck, or none: ensureDeck makes it active,
	// and leaves an active deck alone.
	action AddCardA = s' = { deck: "active", card: "some", counted: if (s.deck == "active") s.counted else "yes" }

	// The new-phrase page and bulk add: create or unarchive the deck, insert the
	// phrase, then the cards. Any deck, or none: ensureDeck makes it active.
	// The phrase insert recounts the language.
	action AddPhraseWithCardA = s' = { deck: "active", card: "some", counted: "yes" }

	// The inline phrase creator inserts the phrase, and its cards only when the
	// learner has a deck, archived or not; it leaves the deck as it is. The
	// phrase and the cards are separate statements, so with no deck the phrase
	// still goes in and the card insert alone is refused. The phrase insert
	// recounts the language.
	action AddPhraseInlineA = all {
		Untested(s.deck != "none"), // The inline creator sends cards only when the learner has a deck; without one it sends the phrase alone. A card insert there would fail the foreign key after the phrase went in.
		commit({
			...s,
			card: if (s.deck != "none" or Off.contains("db")) "some" else s.card,
			counted: if (s.deck == "active") "yes" else "no",
		}),
	}

	action Next = any {
		CreateA,
		ArchiveA,
		UnarchiveA,
		AddCardA,
		AddPhraseWithCardA,
		AddPhraseInlineA,
	}

	// What we want to be true.

	// language.learners counts only active decks (docs/state-machines.md,
	// section 5).
	val CountsActiveDecks = (s.counted == "yes") iff (s.deck == "active")
}
