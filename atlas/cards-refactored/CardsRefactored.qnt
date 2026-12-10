// Sunlo card status, as it should work: one phrase, A's status for it, which
// of its two cards A holds, one per direction, and whether A has reviewed
// either. The status is held once per person and phrase, not once per card,
// so the two directions cannot disagree. The phrase is a normal one (both
// directions) or only_reverse (reverse only), and an admin can archive it.
// A's deck in the phrase's language exists and is active throughout;
// decks-refactored covers the deck.
// The heart is the main control. On a phrase with no card it adds the cards;
// on a skipped or learned phrase it brings it back. Un-hearting removes the
// phrase from the deck: with no reviews its cards are deleted, and with
// reviews they are kept, and the learner chooses "not interested" (skipped)
// or "already know it" (learned). A card's direction and phrase never change,
// and no new card points at an archived phrase.
// Db guards are the database's to enforce. Untested guards are the app's.
module CardsRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		ph: str, // "none", "both", "onlyrev", "bothArchived" or "onlyrevArchived"
		status: str, // "none", "active", "learned", "skipped", "null" or "split"
		fwd: str, // "no" or "yes": does A hold the forward card
		rev: str, // "no" or "yes": does A hold the reverse card
		reviewed: str, // "no" or "yes": has A reviewed either card
	}
	var s: State

	pure def live(ph: str): bool = Set("both", "onlyrev").contains(ph)
	pure def archived(ph: str): bool = Set("bothArchived", "onlyrevArchived").contains(ph)
	pure def onlyReverse(ph: str): bool = Set("onlyrev", "onlyrevArchived").contains(ph)
	pure def hasCard(t: State): bool = t.fwd == "yes" or t.rev == "yes"

	// A status and its cards need their phrase.
	pure def cardNeedsPhrase(t: State): bool = t.ph == "none" implies t.status == "none"
	val CardNeedsPhrase = cardNeedsPhrase(s)

	// A card needs A's status for its phrase, and the status is added and
	// removed with the cards.
	pure def statusWithCards(t: State): bool = (t.status != "none") iff hasCard(t)
	val StatusWithCards = statusWithCards(s)

	// One status per person and phrase. "split" is two cards that disagree,
	// which today's per-card column allows.
	pure def oneStatus(t: State): bool = t.status != "split"
	val OneStatus = oneStatus(s)

	// user_card_review_phrase_id_uid_fkey: a review needs its card, so a card
	// with reviews cannot be deleted.
	pure def reviewNeedsCard(t: State): bool = t.reviewed == "yes" implies hasCard(t)
	val ReviewNeedsCard = reviewNeedsCard(s)

	pure def dbOk(t: State): bool =
		cardNeedsPhrase(t) and statusWithCards(t) and oneStatus(t) and reviewNeedsCard(t)
	val DBOk = dbOk(s)

	pure def Db(p: bool): bool = Off.contains("db") or p
	pure def Tested(p: bool): bool = Off.contains("tested") or p
	pure def Untested(p: bool): bool = Off.contains("untested") or p

	// Store the next state, unless it breaks a constraint the tables enforce.
	action commit(t: State): bool = all {
		Off.contains("db") or dbOk(t),
		s' = t,
	}

	action Init = s' = { ph: "none", status: "none", fwd: "no", rev: "no", reviewed: "no" }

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
	// a phrase, insert directionsForPhrase(only_reverse), active.
	action AddA = all {
		Untested(not(hasCard(s))), // The heart adds cards only when the phrase has none.
		Db(not(archived(s.ph))), // No new row references an archived phrase.
		Db(s.status == "none"), // A person has one status row per phrase.
		Db(s.rev == "no" and (onlyReverse(s.ph) or s.fwd == "no")), // user_card_uid_phrase_id_direction_key refuses a second card of a direction.
		commit({
			...s,
			status: "active",
			rev: "yes",
			fwd: if (onlyReverse(s.ph)) s.fwd else "yes",
		}),
	}

	// addPhrasesToDeck brings a skipped phrase back and leaves any other status.
	pure def bump(status: str): str =
		if (status == "skipped" or status == "none") "active" else status

	// addPhrasesToDeck (playlists, the coach): inserts the missing directions
	// and brings back a skipped phrase.
	action AddMissingA = all {
		Db(not(archived(s.ph)) or ((onlyReverse(s.ph) or s.fwd == "yes") and s.rev == "yes")), // No new row references an archived phrase.
		commit({
			...s,
			status: bump(s.status),
			fwd: if (onlyReverse(s.ph)) s.fwd else "yes",
			rev: "yes",
		}),
	}

	// The heart on a skipped or learned phrase brings it back.
	action HeartA = all {
		hasCard(s),
		Untested(not(archived(s.ph))), // A card of an archived phrase shows "archived" and no controls.
		s' = { ...s, status: "active" },
	}

	// Un-hearting a phrase with no reviews deletes its cards and its status.
	action UnheartDeleteA = all {
		hasCard(s),
		Untested(s.reviewed == "no"), // The app deletes only a card with no reviews; with reviews it asks.
		Untested(not(archived(s.ph))), // A card of an archived phrase shows "archived" and no controls.
		commit({ ...s, status: "none", fwd: "no", rev: "no" }),
	}

	// Un-hearting a phrase with reviews: "I'm not interested in this phrase".
	action UnheartSkipA = all {
		hasCard(s),
		Untested(s.reviewed == "yes"), // The app asks only when the card has reviews.
		Untested(not(archived(s.ph))), // A card of an archived phrase shows "archived" and no controls.
		s' = { ...s, status: "skipped" },
	}

	// Un-hearting a phrase with reviews: "I already know this phrase".
	action UnheartLearnedA = all {
		hasCard(s),
		Untested(s.reviewed == "yes"), // The app asks only when the card has reviews.
		Untested(not(archived(s.ph))), // A card of an archived phrase shows "archived" and no controls.
		s' = { ...s, status: "learned" },
	}

	// A review of a card of an active phrase.
	action ReviewA = all {
		Untested(s.status == "active"), // Review shows only active cards.
		commit({ ...s, reviewed: "yes" }),
	}

	action Next = any {
		AddPhrase,
		AddPhraseOnlyReverse,
		ArchivePhraseAdmin,
		UnarchivePhraseAdmin,
		AddA,
		AddMissingA,
		HeartA,
		UnheartDeleteA,
		UnheartSkipA,
		UnheartLearnedA,
		ReviewA,
	}

	// What we want to be true.

	// Every status is defined (docs/state-machines.md, section 4).
	val DefinedStatus = s.status != "null"

	// A card's direction matches the phrase: an only_reverse phrase has no
	// forward card (section 4).
	val DirectionMatchesPhrase = onlyReverse(s.ph) implies s.fwd == "no"
}
