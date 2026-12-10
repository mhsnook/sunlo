// Sunlo card status, as it should work: one phrase and A's two cards of it,
// one per direction, and whether A has reviewed either. The phrase is a
// normal one (both directions) or only_reverse (reverse only), and an admin
// can archive it. A's deck in the phrase's language exists and is active
// throughout; decks-refactored covers the deck. "null" is a card whose
// status column is null.
// The heart is the main control. On a phrase with no card it adds the cards;
// on a skipped or learned card it brings the card back. Un-hearting removes
// the card from the deck: a card with no reviews is deleted, and a card with
// reviews is kept, and the learner chooses "not interested" (skipped) or
// "already know it" (learned). The two cards of a phrase always share one
// status, a card's direction and phrase never change, and no new card points
// at an archived phrase.
// Db guards are the database's to enforce. Untested guards are the app's.
module CardsRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		ph: str, // "none", "both", "onlyrev", "bothArchived" or "onlyrevArchived"
		fwd: str, // "none", "active", "learned", "skipped" or "null"
		rev: str, // the same values as fwd
		reviewed: str, // "no" or "yes": has A reviewed either card
	}
	var s: State

	pure def live(ph: str): bool = Set("both", "onlyrev").contains(ph)
	pure def archived(ph: str): bool = Set("bothArchived", "onlyrevArchived").contains(ph)
	pure def onlyReverse(ph: str): bool = Set("onlyrev", "onlyrevArchived").contains(ph)
	pure def hasCard(t: State): bool = t.fwd != "none" or t.rev != "none"

	// user_card_phrase_id_fkey: a card needs its phrase.
	pure def cardNeedsPhrase(t: State): bool =
		t.ph == "none" implies (t.fwd == "none" and t.rev == "none")
	val CardNeedsPhrase = cardNeedsPhrase(s)

	// user_card_review_phrase_id_uid_fkey: a review needs its card, so a card
	// with reviews cannot be deleted.
	pure def reviewNeedsCard(t: State): bool = t.reviewed == "yes" implies hasCard(t)
	val ReviewNeedsCard = reviewNeedsCard(s)

	pure def dbOk(t: State): bool = cardNeedsPhrase(t) and reviewNeedsCard(t)
	val DBOk = dbOk(s)

	pure def Db(p: bool): bool = Off.contains("db") or p
	pure def Tested(p: bool): bool = Off.contains("tested") or p
	pure def Untested(p: bool): bool = Off.contains("untested") or p

	// Store the next state, unless it breaks a constraint the tables enforce.
	action commit(t: State): bool = all {
		Off.contains("db") or dbOk(t),
		s' = t,
	}

	action Init = s' = { ph: "none", fwd: "none", rev: "none", reviewed: "no" }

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
		Untested(not(hasCard(s))), // The heart adds cards only when the phrase has none.
		Db(not(archived(s.ph))), // No new row references an archived phrase.
		Db(s.rev == "none" and (onlyReverse(s.ph) or s.fwd == "none")), // user_card_uid_phrase_id_direction_key refuses a second card of a direction.
		commit({
			...s,
			rev: "active",
			fwd: if (onlyReverse(s.ph)) s.fwd else "active",
		}),
	}

	// addPhrasesToDeck brings a skipped card back and leaves any other status.
	pure def bump(card: str): str = if (card == "skipped") "active" else card

	// The status a missing direction is added with: the other card's, after
	// the bump, so the two agree.
	pure def added(t: State): str =
		if (t.fwd != "none") bump(t.fwd) else if (t.rev != "none") bump(t.rev) else "active"

	// addPhrasesToDeck (playlists, the coach): inserts the missing directions
	// and brings back skipped cards.
	action AddMissingA = all {
		Db(not(archived(s.ph)) or ((onlyReverse(s.ph) or s.fwd != "none") and s.rev != "none")), // No new row references an archived phrase.
		commit({
			...s,
			fwd: if (s.fwd != "none") bump(s.fwd) else if (onlyReverse(s.ph)) "none" else added(s),
			rev: if (s.rev != "none") bump(s.rev) else added(s),
		}),
	}

	// The status one write gives a card: a card that does not exist stays so.
	pure def setTo(card: str, status: str): str = if (card == "none") "none" else status

	// The heart on a skipped or learned card brings it back.
	action HeartA = all {
		hasCard(s),
		Untested(not(archived(s.ph))), // A card of an archived phrase shows "archived" and no controls.
		s' = { ...s, fwd: setTo(s.fwd, "active"), rev: setTo(s.rev, "active") },
	}

	// Un-hearting a card with no reviews deletes both cards.
	action UnheartDeleteA = all {
		hasCard(s),
		Untested(s.reviewed == "no"), // The app deletes only a card with no reviews; with reviews it asks.
		Untested(not(archived(s.ph))), // A card of an archived phrase shows "archived" and no controls.
		commit({ ...s, fwd: "none", rev: "none" }),
	}

	// Un-hearting a card with reviews: "I'm not interested in this phrase".
	action UnheartSkipA = all {
		hasCard(s),
		Untested(s.reviewed == "yes"), // The app asks only when the card has reviews.
		Untested(not(archived(s.ph))), // A card of an archived phrase shows "archived" and no controls.
		s' = { ...s, fwd: setTo(s.fwd, "skipped"), rev: setTo(s.rev, "skipped") },
	}

	// Un-hearting a card with reviews: "I already know this phrase".
	action UnheartLearnedA = all {
		hasCard(s),
		Untested(s.reviewed == "yes"), // The app asks only when the card has reviews.
		Untested(not(archived(s.ph))), // A card of an archived phrase shows "archived" and no controls.
		s' = { ...s, fwd: setTo(s.fwd, "learned"), rev: setTo(s.rev, "learned") },
	}

	// A review of an active card.
	action ReviewA = all {
		Untested(s.fwd == "active" or s.rev == "active"), // Review shows only active cards.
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

	// Every card has a defined status (docs/state-machines.md, section 4).
	val DefinedStatus = s.fwd != "null" and s.rev != "null"

	// The two directions of a phrase share one status (section 4). The
	// database holds it.
	val SameStatus = (s.fwd != "none" and s.rev != "none") implies s.fwd == s.rev

	// A card's direction matches the phrase: an only_reverse phrase has no
	// forward card (section 4).
	val DirectionMatchesPhrase = onlyReverse(s.ph) implies s.fwd == "none"
}
