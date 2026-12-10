// Sunlo review session, as it should work: A's session for one day in one
// language, with a manifest of one card, A's review of that card that day,
// the card's again-round taps, and A's deck in that language.
//
// The stage is a column on the session row. Start writes it at 0 (the
// preview of new cards), and it only moves forward. Milestones stay as a
// log of when each stage began; nothing reads the stage from them.
//
// A card has one review per session, corrected in place. Taps in the again
// round are kept apart from it and do not change its score. A review takes
// its language from its card and a session from its deck.
//
// The review page shows a wall for an archived deck, offering to reactivate
// it; after reactivating, the session carries on where it was. The wall is
// one guard, reviewPage, that every action on the page calls. The session
// moves between devices one at a time, so the model is one device.
//
// The database holds the keys, the forward-only stage and the rows' parents.
// Everything else here is the app's.
//
// Db guards are enforced by Postgres. Tested guards are in the app and
// checked by a scene. Untested guards are in the app's screens.
module ReviewSessionRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		manifest: str, // "none" or "set"
		deck: str, // "active" or "archived"
		stage: str, // "none" with no session, or "s0" to "s5"
		rev: str, // "none", "good" or "again": the card's review
		cleared: str, // "yes" once an again-round tap scored it Good
		order: str, // "ok", or "back" once the stage went down or was null
		late: str, // "yes" while a review is newer than the session's completion
	}
	var s: State

	// ---- Reading the state ----

	pure def rank(stage: str): int =
		if (stage == "s1") 1
		else if (stage == "s2") 2
		else if (stage == "s3") 3
		else if (stage == "s4") 4
		else if (stage == "s5") 5
		else 0

	pure val scoring = Set("s1", "s2")
	pure val underway = Set("s1", "s2", "s3", "s4")

	// The wall: every action on the review page calls this.
	pure def reviewPage(t: State): bool = Untested(t.deck == "active") // The review page shows a wall for an archived deck, offering to reactivate it.

	// The card still waits in the again round.
	pure def due(t: State): bool = t.rev == "again" and t.cleared == "no"

	// ---- Writing rows ----

	pure def setStage(t: State, stage: str): State = {
		...t,
		stage: stage,
		order: if (t.order == "ok" and rank(stage) >= rank(t.stage)) "ok" else "back",
		late: "no",
	}

	// A review or a tap written now, after the session's last change.
	pure def written(t: State): State = { ...t, late: if (t.stage == "s5") "yes" else "no" }

	// ---- What the tables can hold ----

	// The session row holds the stage: there is a stage exactly when there is
	// a session, and the stage's history needs a session too.
	pure def stageNeedsSession(t: State): bool = and {
		(t.manifest == "none") == (t.stage == "none"),
		t.manifest == "none" implies (t.order == "ok" and t.late == "no"),
	}
	val StageNeedsSession = stageNeedsSession(s)

	// user_card_review_uid_lang_day_session_fkey: a review needs its session.
	pure def reviewNeedsSession(t: State): bool =
		t.manifest == "none" implies (t.rev == "none" and t.cleared == "no")
	val ReviewNeedsSession = reviewNeedsSession(s)

	// Not a database rule: what the variables can describe. A late review or
	// tap is newer than a completion.
	pure def shape(t: State): bool = t.late == "yes" implies t.stage == "s5"
	val Shape = shape(s)

	pure def dbOk(t: State): bool = and {
		stageNeedsSession(t),
		reviewNeedsSession(t),
		shape(t),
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

	// ---- Actions ----

	action Init = s' = {
		manifest: "none",
		deck: "active",
		stage: "none",
		rev: "none",
		cleared: "no",
		order: "ok",
		late: "no",
	}

	// The decks page. Nothing in the session reacts to it.
	action ArchiveDeckA = all {
		s.deck == "active",
		s' = { ...s, deck: "archived" },
	}

	action ReactivateDeckA = all {
		s.deck == "archived",
		s' = { ...s, deck: "active" },
	}

	// The Start button inserts the session row at stage 0, and the preview of
	// new cards opens.
	action StartA = all {
		reviewPage(s),
		Db(s.manifest == "none"), // The primary key allows one session per person, language and day.
		s' = { ...s, manifest: "set", stage: "s0" },
	}

	// The preview's button starts the first pass.
	action BeginA = all {
		reviewPage(s),
		Db(rank(s.stage) <= 1), // The stage only moves forward.
		Untested(s.stage == "s0"), // The preview's start button shows only at stage 0.
		commit(setStage(s, "s1")),
	}

	// The card's review, in stage 1 or 2.
	action ScoreGoodA = all {
		reviewPage(s),
		Db(s.rev == "none"), // A unique key allows one review per card per session.
		Untested(scoring.contains(s.stage)), // Reviews are posted in stages 1 and 2.
		commit(written({ ...s, rev: "good" })),
	}

	action ScoreAgainA = all {
		reviewPage(s),
		Db(s.rev == "none"), // A unique key allows one review per card per session.
		Untested(scoring.contains(s.stage)), // Reviews are posted in stages 1 and 2.
		commit(written({ ...s, rev: "again" })),
	}

	// A correction updates the review's score and recalculates its FSRS
	// values with the original review's timing.
	action CorrectToGoodA = all {
		s.rev == "again",
		reviewPage(s),
		Untested(s.stage == "s1"), // The previous-card button shows only in stage 1.
		s' = { ...s, rev: "good" },
	}

	action CorrectToAgainA = all {
		s.rev == "good",
		reviewPage(s),
		Untested(s.stage == "s1"), // The previous-card button shows only in stage 1.
		s' = { ...s, rev: "again" },
	}

	// A tap in the again round. Good clears the card; Again shows it again.
	// Neither changes its review.
	action ReReviewGoodA = all {
		reviewPage(s),
		Untested(due(s)), // The again round shows only cards still due.
		Untested(s.stage == "s4"), // The again round is stage 4.
		commit(written({ ...s, cleared: "yes" })),
	}

	action ReReviewAgainA = all {
		reviewPage(s),
		Untested(due(s)), // The again round shows only cards still due.
		Untested(s.stage == "s4"), // The again round is stage 4.
		commit(written({ ...s, cleared: "no" })),
	}

	// The complete screen, variant a: "Review skipped cards". It shows at the
	// end of stage 1 or 2 while a card is unreviewed.
	action GoBackA = all {
		reviewPage(s),
		Db(rank(s.stage) <= 2), // The stage only moves forward.
		Untested(s.rev == "none" and scoring.contains(s.stage)), // Variant a shows with unreviewed cards in stages 1 and 2.
		commit(setStage(s, "s2")),
	}

	// Variant a: "Skip step 2".
	action SkipGoBackA = all {
		reviewPage(s),
		Db(rank(s.stage) <= 3), // The stage only moves forward.
		Untested(s.rev == "none" and scoring.contains(s.stage)), // Variant a shows with unreviewed cards in stages 1 and 2.
		commit(setStage(s, "s3")),
	}

	// Variant b: "Review cards".
	action AgainRoundA = all {
		reviewPage(s),
		Db(rank(s.stage) <= 4), // The stage only moves forward.
		Tested(due(s)), // Variant b shows only with cards due again (reviews.spec.ts, learner completes stage 1 then clears the again-cards round).
		Untested(underway.contains(s.stage)), // Variant b shows only from stage 1 to stage 4.
		commit(setStage(s, "s4")),
	}

	// Variant b: "Skip step 3", or "Skip for today" in the again round.
	action SkipAgainRoundA = all {
		reviewPage(s),
		Tested(due(s)), // Variant b shows only with cards due again (reviews.spec.ts, learner completes stage 1 then clears the again-cards round).
		Untested(underway.contains(s.stage)), // Both buttons show only from stage 1 to stage 4.
		commit(setStage(s, "s5")),
	}

	// The complete screen's effect completes the session when it shows
	// variant c.
	action FinishA = all {
		reviewPage(s),
		Tested(not(due(s))), // With cards due again the screen shows variant b, not c (reviews.spec.ts, learner completes stage 1 then clears the again-cards round).
		Untested(underway.contains(s.stage) and not(s.rev == "none" and scoring.contains(s.stage))), // Variant c from stage 1 to stage 4, when variant a does not apply.
		commit(setStage(s, "s5")),
	}

	action Next = any {
		ArchiveDeckA,
		ReactivateDeckA,
		StartA,
		BeginA,
		ScoreGoodA,
		ScoreAgainA,
		CorrectToGoodA,
		CorrectToAgainA,
		ReReviewGoodA,
		ReReviewAgainA,
		GoBackA,
		SkipGoBackA,
		AgainRoundA,
		SkipAgainRoundA,
		FinishA,
	}

	// ---- What we want to be true ----

	// The stage never goes backwards.
	val StageNeverBack = s.order == "ok"

	// No review is written into a completed session. The app holds this.
	val NoReviewAfterDone = s.late == "no"

}
