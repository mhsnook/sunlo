// Sunlo review session, as it should work: A's session for one day in one
// language, with a manifest of one card, the milestone log, A's reviews of
// that card that day, and A's deck in that language.
//
// The session moves between devices one at a time, so the model is one
// device. stage is the stage of the newest milestone, or none when there is
// no milestone yet. There is no inferred stage: the preview writes
// session_started at stage 0 before any card is shown, and every later step
// reads the log. rev is the score of A's newest review of the card that day.
// opens, order, swept and late are read from the milestone log; see
// meta.json.
//
// Db guards are enforced by Postgres. Tested guards are in the app and
// checked by a scene. Untested guards are in the app's screens.
module ReviewSessionRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		manifest: str, // "none", "set", or "changed" once rewritten
		deck: str, // "active" or "archived"
		stage: str, // "none", or "s0" to "s5"
		rev: str, // "none", "good" or "again"
		opens: str, // "yes" while the log opens with session_started
		order: str, // "ok", or "back" once a stage goes down or is null
		swept: str, // "yes" once a stage-5 milestone directly follows a stage-2 one
		late: str, // "yes" while a review is newer than a newest stage-5 milestone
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

	// No milestone yet. A newest milestone with a null stage, from before the
	// stage was required, also reads as stage none, but only with order back.
	pure def empty(t: State): bool = t.stage == "none" and t.order == "ok"

	pure val scoring = Set("s1", "s2")
	pure val underway = Set("s1", "s2", "s3", "s4")

	// ---- Writing rows ----

	// The log after appending a milestone at a stage, stamped after every
	// earlier row. first says whether it is session_started.
	pure def appendMilestone(t: State, stage: str, first: bool): State = {
		...t,
		stage: stage,
		order:
			if (t.order == "ok" and (empty(t) or rank(stage) >= rank(t.stage))) "ok"
			else "back",
		opens:
			if (not(empty(t))) t.opens
			else if (first) "yes"
			else "no",
		swept: if (stage == "s5" and t.stage == "s2") "yes" else t.swept,
		late: "no",
	}

	// A review inserted now, stamped after every milestone.
	pure def insertReview(t: State, score: str): State = {
		...t,
		rev: score,
		late: if (t.stage == "s5") "yes" else "no",
	}

	// ---- What the tables can hold ----

	// user_review_milestone_session_fkey: a milestone needs its session.
	pure def milestoneNeedsSession(t: State): bool =
		t.manifest == "none" implies (empty(t) and t.opens == "yes" and t.swept == "no")
	val MilestoneNeedsSession = milestoneNeedsSession(s)

	// user_card_review_uid_lang_day_session_fkey: a review needs its session.
	pure def reviewNeedsSession(t: State): bool =
		t.manifest == "none" implies t.rev == "none"
	val ReviewNeedsSession = reviewNeedsSession(s)

	// Not a database rule: what the variables can describe. An empty log
	// opens with nothing and has no completion; a completion after stage 2
	// is newest unless the stage went back; a late review is newer than a
	// stage-5 milestone that is still the newest.
	pure def logShape(t: State): bool = and {
		empty(t) implies (t.opens == "yes" and t.swept == "no"),
		(t.swept == "yes" and t.order == "ok") implies t.stage == "s5",
		t.late == "yes" implies (t.stage == "s5" and t.rev != "none"),
	}
	val LogShape = logShape(s)

	pure def dbOk(t: State): bool = and {
		milestoneNeedsSession(t),
		reviewNeedsSession(t),
		logShape(t),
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
		opens: "yes",
		order: "ok",
		swept: "no",
		late: "no",
	}

	// The decks page archives the deck; the wall on the review page offers to
	// reactivate it.
	action ArchiveDeckA = all {
		s.deck == "active",
		s' = { ...s, deck: "archived" },
	}

	action ReactivateDeckA = all {
		s.deck == "archived",
		s' = { ...s, deck: "active" },
	}

	// The Start button on the review index route inserts the session row.
	action StartA = all {
		Untested(s.deck == "active"), // The review page shows a wall for an archived deck, offering to reactivate it.
		Db(s.manifest == "none"), // The primary key allows one session per person, language and day.
		s' = { ...s, manifest: "set" },
	}

	// The preview of new cards writes session_started at stage 0, and the
	// app waits for it before showing a card.
	action LogStartA = all {
		Untested(s.deck == "active"), // The review page shows a wall for an archived deck, offering to reactivate it.
		Untested(empty(s)), // The preview writes session_started once, when it opens.
		commit(appendMilestone(s, "s0", true)),
	}

	// The preview's button starts the first pass.
	action BeginA = all {
		Untested(s.deck == "active"), // The review page shows a wall for an archived deck, offering to reactivate it.
		Untested(s.stage == "s0"), // The preview's start button shows only at stage 0.
		commit(appendMilestone(s, "s1", false)),
	}

	// The first review of the card today, in stage 1 or 2.
	action ScoreGoodA = all {
		Untested(s.deck == "active"), // The review page shows a wall for an archived deck, offering to reactivate it.
		Tested(s.rev == "none"), // A card already reviewed today is corrected in place (reviews.spec.ts, learner re-scores a card and the review row is corrected in place).
		Untested(scoring.contains(s.stage)), // Scoring reviews are posted in stages 1 and 2.
		commit(insertReview(s, "good")),
	}

	action ScoreAgainA = all {
		Untested(s.deck == "active"), // The review page shows a wall for an archived deck, offering to reactivate it.
		Tested(s.rev == "none"), // A card already reviewed today is corrected in place (reviews.spec.ts, learner re-scores a card and the review row is corrected in place).
		Untested(scoring.contains(s.stage)), // Scoring reviews are posted in stages 1 and 2.
		commit(insertReview(s, "again")),
	}

	// A correction updates the review's score and recalculates its FSRS
	// values with the original review's timing. It is not a new review.
	action CorrectToGoodA = all {
		s.rev == "again",
		Untested(s.deck == "active"), // The review page shows a wall for an archived deck, offering to reactivate it.
		Untested(s.stage == "s1"), // The previous-card button shows only in stage 1.
		s' = { ...s, rev: "good" },
	}

	action CorrectToAgainA = all {
		s.rev == "good",
		Untested(s.deck == "active"), // The review page shows a wall for an archived deck, offering to reactivate it.
		Untested(s.stage == "s1"), // The previous-card button shows only in stage 1.
		s' = { ...s, rev: "again" },
	}

	// The again round: every tap inserts a row with stage 3, and only the
	// first review of a card that day affects its score.
	action ReReviewGoodA = all {
		Untested(s.deck == "active"), // The review page shows a wall for an archived deck, offering to reactivate it.
		Untested(s.rev == "again"), // The again round shows only cards whose newest review is Again.
		Untested(s.stage == "s4"), // Re-reviews are posted only in stage 4.
		commit(insertReview(s, "good")),
	}

	action ReReviewAgainA = all {
		Untested(s.deck == "active"), // The review page shows a wall for an archived deck, offering to reactivate it.
		Untested(s.rev == "again"), // The again round shows only cards whose newest review is Again.
		Untested(s.stage == "s4"), // Re-reviews are posted only in stage 4.
		commit(insertReview(s, "again")),
	}

	// The complete screen, variant a: "Review skipped cards". It also shows
	// at the end of stage 2 while a card is unreviewed, so the session is
	// not completed with cards left.
	action GoBackA = all {
		Untested(s.deck == "active"), // The review page shows a wall for an archived deck, offering to reactivate it.
		Untested(s.rev == "none" and scoring.contains(s.stage)), // Variant a shows with unreviewed cards in stages 1 and 2.
		commit(appendMilestone(s, "s2", false)),
	}

	// Variant a: "Skip step 2".
	action SkipGoBackA = all {
		Untested(s.deck == "active"), // The review page shows a wall for an archived deck, offering to reactivate it.
		Untested(s.rev == "none" and scoring.contains(s.stage)), // Variant a shows with unreviewed cards in stages 1 and 2.
		commit(appendMilestone(s, "s3", false)),
	}

	// Variant b: "Review cards".
	action AgainRoundA = all {
		Untested(s.deck == "active"), // The review page shows a wall for an archived deck, offering to reactivate it.
		Tested(s.rev == "again"), // Variant b shows only with Again cards (reviews.spec.ts, learner completes stage 1 then clears the again-cards round).
		Untested(underway.contains(s.stage)), // Variant b shows only from stage 1 to stage 4.
		commit(appendMilestone(s, "s4", false)),
	}

	// Variant b: "Skip step 3", or "Skip for today" in the again round.
	action SkipAgainRoundA = all {
		Untested(s.deck == "active"), // The review page shows a wall for an archived deck, offering to reactivate it.
		Tested(s.rev == "again"), // Variant b shows only with Again cards (reviews.spec.ts, learner completes stage 1 then clears the again-cards round).
		Untested(underway.contains(s.stage)), // Both buttons show only from stage 1 to stage 4.
		commit(appendMilestone(s, "s5", false)),
	}

	// The complete screen's effect writes stage 5 when it shows variant c.
	action FinishA = all {
		Untested(s.deck == "active"), // The review page shows a wall for an archived deck, offering to reactivate it.
		Tested(s.rev != "again"), // With Again cards the screen shows variant b, not c (reviews.spec.ts, learner completes stage 1 then clears the again-cards round).
		Untested(underway.contains(s.stage) and not(s.rev == "none" and scoring.contains(s.stage))), // Variant c from stage 1 to stage 4, when variant a does not apply.
		commit(appendMilestone(s, "s5", false)),
	}

	action Next = any {
		ArchiveDeckA,
		ReactivateDeckA,
		StartA,
		LogStartA,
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
	// Each is an unchecked Ideal item in docs/state-machines.md, section 2,
	// or one clause of one.

	// "session_completed can come first": the log opens with session_started.
	val StartsWithStart = s.opens == "yes"

	// "the stage can go backwards".
	val StageNeverBack = s.order == "ok"

	// "reviews can be inserted into a completed session".
	val NoReviewAfterDone = s.late == "no"

	// A session completes only when no card is left unreviewed or due again,
	// except by the skips the section 2 diagram draws.
	val CompletesWhenDone = s.swept == "yes" implies s.rev != "none"

	// The manifest is written once.
	val ManifestWrittenOnce = s.manifest != "changed"
}
