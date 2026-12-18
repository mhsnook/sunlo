// Sunlo review session: A's session for one day in one language, with a
// manifest of one card, the milestone log, and A's reviews of that card
// that day.
//
// stage is what useReviewStage returns: the stage of the newest milestone
// by created_at, or none when there is no milestone or the newest has a
// null stage, and the client falls back to the inferred stage. created_at
// on milestones and reviews is the client's clock, and the spec assumes
// every write is stamped after every earlier row: one device with a true
// clock. rev is the score of A's newest review of the card that day.
// opens, order, swept and late are read from the milestone log in
// created_at order; see meta.json.
//
// Db guards are enforced by Postgres: row-level security, constraints and
// triggers. Tested guards are in the app and checked by a scene. Untested
// guards exist only in the app's screens.
module ReviewSession {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		manifest: str, // "none", "set", or "changed" once rewritten
		stage: str, // "none", or "s1" to "s5"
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

	// The stage the client acts on: the newest milestone's, or mapToStats'
	// inferred stage for a one-card manifest.
	val Eff =
		if (s.stage != "none") rank(s.stage)
		else if (s.rev == "none") 1
		else if (s.rev == "good") 5
		else 4

	// No milestone yet. A newest milestone with a null stage also reads as
	// stage none, but only with order back.
	pure def empty(t: State): bool = t.stage == "none" and t.order == "ok"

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
		stage: "none",
		rev: "none",
		opens: "yes",
		order: "ok",
		swept: "no",
		late: "no",
	}

	// The Start button on the review index route inserts the session row.
	action StartA = all {
		Db(s.manifest == "none"), // The primary key allows one session per person, language and day.
		s' = { ...s, manifest: "set" },
	}

	// The same mutation's onSettled then inserts session_started, fire and
	// forget. Until it lands, or if it fails, the client infers the stage.
	action LogStartA = all {
		Untested(s.stage == "none" and s.rev == "none"), // Only the Start mutation sends session_started, once, right after the session insert.
		commit(appendMilestone(s, "s1", true)),
	}

	// useReviewMutation below stage 3: the first review of the card today.
	action ScoreGoodA = all {
		Tested(s.rev == "none"), // A card already reviewed today is corrected in place (reviews.spec.ts, learner re-scores a card and the review row is corrected in place).
		Untested(Eff < 3), // From stage 3 every review is an again-round row.
		commit(insertReview(s, "good")),
	}

	action ScoreAgainA = all {
		Tested(s.rev == "none"), // A card already reviewed today is corrected in place (reviews.spec.ts, learner re-scores a card and the review row is corrected in place).
		Untested(Eff < 3), // From stage 3 every review is an again-round row.
		commit(insertReview(s, "again")),
	}

	// useReviewMutation in stage 1, after the previous-card button: the
	// score of the existing row is updated. The same score sends nothing.
	action CorrectToGoodA = all {
		s.rev == "again",
		Untested(Eff == 1), // The previous-card button shows only in stage 1.
		s' = { ...s, rev: "good" },
	}

	action CorrectToAgainA = all {
		s.rev == "good",
		Untested(Eff == 1), // The previous-card button shows only in stage 1.
		s' = { ...s, rev: "again" },
	}

	// useReviewMutation from stage 3: every tap inserts a row with stage 3.
	action ReReviewGoodA = all {
		Untested(s.rev == "again"), // The again round shows only cards whose newest review is Again.
		Untested(Eff == 4), // Re-reviews are posted only in stage 4.
		commit(insertReview(s, "good")),
	}

	action ReReviewAgainA = all {
		Untested(s.rev == "again"), // The again round shows only cards whose newest review is Again.
		Untested(Eff == 4), // Re-reviews are posted only in stage 4.
		commit(insertReview(s, "again")),
	}

	// The complete screen, variant a: "Review skipped cards".
	action GoBackA = all {
		Untested(s.rev == "none" and Eff < 2), // Variant a shows only with unreviewed cards below stage 2.
		commit(appendMilestone(s, "s2", false)),
	}

	// Variant a: "Skip step 2".
	action SkipGoBackA = all {
		Untested(s.rev == "none" and Eff < 2), // Variant a shows only with unreviewed cards below stage 2.
		commit(appendMilestone(s, "s3", false)),
	}

	// Variant b: "Review cards".
	action AgainRoundA = all {
		Tested(s.rev == "again"), // Variant b shows only with Again cards (reviews.spec.ts, learner completes stage 1 then clears the again-cards round).
		Untested(Eff < 5), // Variant b shows only below stage 5.
		commit(appendMilestone(s, "s4", false)),
	}

	// Variant b: "Skip step 3", or "Skip for today" in the again round.
	action SkipAgainRoundA = all {
		Tested(s.rev == "again"), // Variant b shows only with Again cards (reviews.spec.ts, learner completes stage 1 then clears the again-cards round).
		Untested(Eff < 5), // Both buttons show only below stage 5.
		commit(appendMilestone(s, "s5", false)),
	}

	// The complete screen's effect writes stage 5 when it shows variant c. In
	// stage 2 this follows "Skip for today", which walks to the end.
	action FinishA = all {
		Tested(s.rev != "again"), // With Again cards the screen shows variant b, not c (reviews.spec.ts, learner completes stage 1 then clears the again-cards round).
		Untested(Eff < 5 and not(s.rev == "none" and Eff < 2)), // Variant c below stage 5: variant a does not apply.
		commit(appendMilestone(s, "s5", false)),
	}

	action Next = any {
		StartA,
		LogStartA,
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
	// except by the skips the section 2 diagram draws. The gap the Ideal
	// names: in stage 2 the effect completes the session with the card
	// unreviewed.
	val CompletesWhenDone = s.swept == "yes" implies s.rev != "none"

	// The manifest is written once.
	val ManifestWrittenOnce = s.manifest != "changed"
}
