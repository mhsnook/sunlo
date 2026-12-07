// Sunlo decks: A's deck in one language, whether A has any card in it, and
// whether meta_language.learners counts A for that language.
// meta_language is a materialized view that counts every deck, archived
// or not. Triggers refresh it after an insert or delete on user_deck or on
// phrase, by anyone, in the writer's own transaction; not after an update.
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

	// Every value deck can take. The actions that fire from any state name it
	// as their condition, because atlas check needs each action to have one.
	pure val Decks = Set("none", "active", "archived")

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

	// The add-deck page, useCreateDeck. The insert refreshes meta_language.
	action CreateA = all {
		Db(s.deck == "none"), // The unique index uid_deck allows one deck per person and language.
		Untested(s.deck == "none"), // The add-deck page disables the languages the learner has a deck in, archived or not.
		s' = { ...s, deck: "active", counted: "yes" },
	}

	action ArchiveA = all {
		s.deck != "none",
		Untested(s.deck == "active"), // Deck settings disables the archive button on an archived deck. The database accepts the update and nothing changes.
		s' = { ...s, deck: "archived" },
	}

	// Deck settings and the archived-deck tile.
	action UnarchiveA = all {
		s.deck != "none",
		Untested(s.deck == "archived"), // Deck settings disables the restore button on an active deck. The database accepts the update and nothing changes.
		s' = { ...s, deck: "active" },
	}

	// ensureDeck and its callers that add an existing phrase (StartLearningDialog
	// from the card dropdown or heart, addPhrasesToDeck, the coach): create or
	// unarchive the deck, then insert the cards. The deck write commits before
	// the card insert is sent.
	action AddCardA = all {
		Decks.contains(s.deck), // Any deck, or none: ensureDeck makes it active.
		s' = {
			deck: "active",
			card: "some",
			counted: if (s.deck == "none") "yes" else s.counted,
		},
	}

	// The new-phrase page and bulk add: create or unarchive the deck, insert the
	// phrase, then the cards. The phrase insert refreshes meta_language while
	// A's deck exists.
	action AddPhraseWithCardA = all {
		Decks.contains(s.deck), // Any deck, or none: ensureDeck makes it active.
		s' = { deck: "active", card: "some", counted: "yes" },
	}

	// The inline phrase creator inserts the phrase, and its cards only when the
	// learner has a deck, archived or not; it leaves the deck as it is. The
	// phrase and the cards are separate statements, so with no deck the phrase
	// still goes in and the card insert alone is refused.
	action AddPhraseInlineA = all {
		Untested(s.deck != "none"), // The inline creator sends cards only when the learner has a deck; without one it sends the phrase alone. A card insert there would fail the foreign key after the phrase went in.
		commit({
			...s,
			card: if (s.deck != "none" or Off.contains("db")) "some" else s.card,
			counted: if (s.deck == "none") "no" else "yes",
		}),
	}

	// Anyone inserting or deleting a phrase or a deck refreshes the view: B adding
	// a phrase in any language, or A adding one with no deck.
	action OtherRefreshB = all {
		Decks.contains(s.deck), // Whatever A's deck is.
		s' = { ...s, counted: if (s.deck == "none") "no" else "yes" },
	}

	action Next = any {
		CreateA,
		ArchiveA,
		UnarchiveA,
		AddCardA,
		AddPhraseWithCardA,
		AddPhraseInlineA,
		OtherRefreshB,
	}

	// What we want to be true.

	// meta_language.learners counts only active decks (docs/state-machines.md,
	// section 5). The view's definition counts every deck, so this breaks however
	// often the view is refreshed.
	val CountsActiveDecks = (s.counted == "yes") iff (s.deck == "active")
}
