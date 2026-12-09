// Sunlo decks: A's deck in one language, whether A has any card in it,
// whether meta_language.learners counts A for that language, and whether a
// change is waiting for the next rebuild of meta_language.
// meta_language is a materialized view that counts active decks. A deck or
// phrase insert or delete, and a deck's archive or restore, only marks it
// dirty by adding a row to meta_language_change. A pg_cron job rebuilds the
// view every five minutes when it is dirty, and clears the mark.
// Db guards are enforced by Postgres: row-level security, constraints and
// triggers. Untested guards exist only in the app's screens.
module Decks {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		deck: str, // "none", "active" or "archived"
		card: str, // "none" or "some"
		counted: str, // "no" or "yes"
		dirty: str, // "no" or "yes"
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

	action Init = s' = { deck: "none", card: "none", counted: "no", dirty: "no" }

	// The add-deck page, useCreateDeck. The insert marks meta_language dirty.
	action CreateA = all {
		Db(s.deck == "none"), // The unique index uid_deck allows one deck per person and language.
		Untested(s.deck == "none"), // The add-deck page disables the languages the learner has a deck in, archived or not.
		s' = { ...s, deck: "active", dirty: "yes" },
	}

	// Archiving an active deck marks meta_language dirty.
	action ArchiveA = all {
		s.deck != "none",
		Untested(s.deck == "active"), // Deck settings disables the archive button on an archived deck. The database accepts the update and nothing changes.
		s' = { ...s, deck: "archived", dirty: if (s.deck == "active") "yes" else s.dirty },
	}

	// Deck settings and the archived-deck tile. Restoring an archived deck marks
	// meta_language dirty.
	action UnarchiveA = all {
		s.deck != "none",
		Untested(s.deck == "archived"), // Deck settings disables the restore button on an active deck. The database accepts the update and nothing changes.
		s' = { ...s, deck: "active", dirty: if (s.deck == "archived") "yes" else s.dirty },
	}

	// ensureDeck and its callers that add an existing phrase (StartLearningDialog
	// from the card dropdown or heart, addPhrasesToDeck, the coach): create or
	// unarchive the deck, then insert the cards. The deck write commits before
	// the card insert is sent. Any deck, or none: ensureDeck makes it active.
	action AddCardA = s' = {
		...s,
		deck: "active",
		card: "some",
		dirty: if (s.deck == "active") s.dirty else "yes",
	}

	// The new-phrase page and bulk add: create or unarchive the deck, insert the
	// phrase, then the cards. The phrase insert marks meta_language dirty.
	action AddPhraseWithCardA = s' = { ...s, deck: "active", card: "some", dirty: "yes" }

	// The inline phrase creator inserts the phrase, and its cards only when the
	// learner has a deck, archived or not; it leaves the deck as it is. The
	// phrase and the cards are separate statements, so with no deck the phrase
	// still goes in and the card insert alone is refused.
	action AddPhraseInlineA = all {
		Untested(s.deck != "none"), // The inline creator sends cards only when the learner has a deck; without one it sends the phrase alone. A card insert there would fail the foreign key after the phrase went in.
		commit({
			...s,
			card: if (s.deck != "none" or Off.contains("db")) "some" else s.card,
			dirty: "yes",
		}),
	}

	// Anyone inserting or deleting a phrase or a deck marks the view dirty: B
	// adding a phrase in any language, or A adding one with no deck.
	action OtherChangeB = s' = { ...s, dirty: "yes" }

	// The pg_cron job refresh-meta-language, every five minutes, as the database
	// owner: when the view is dirty, clear the mark and rebuild the view. The
	// adapter cannot send it, because the atlas acts only as a signed-in person
	// or a guest; probes and races run it on the owner's connection.
	action RebuildTimer = all {
		s.dirty == "yes",
		s' = { ...s, counted: if (s.deck == "active") "yes" else "no", dirty: "no" },
	}

	action Next = any {
		CreateA,
		ArchiveA,
		UnarchiveA,
		AddCardA,
		AddPhraseWithCardA,
		AddPhraseInlineA,
		OtherChangeB,
		RebuildTimer,
	}

	// What we want to be true.

	// meta_language.learners counts only active decks (docs/state-machines.md,
	// section 5). It may lag a change by up to five minutes, while the change is
	// marked and waiting for the timer.
	val CountsActiveDecks = s.dirty == "no" implies ((s.counted == "yes") iff (s.deck == "active"))
}
