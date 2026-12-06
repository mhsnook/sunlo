---------------------------- MODULE ReviewSession ----------------------------
EXTENDS Naturals

(* Sunlo review session: A's session for one day in one language, with a   *)
(* manifest of one card, the milestone log, and A's reviews of that card    *)
(* that day. stage is what useReviewStage returns: the stage of the newest  *)
(* milestone by created_at, or none when there is no milestone or the       *)
(* newest has a null stage, and the client falls back to the inferred       *)
(* stage. created_at on milestones and reviews is the client's clock, and   *)
(* the spec assumes every write is stamped after every earlier row: one     *)
(* device with a true clock. rev is the score of A's newest review of the   *)
(* card that day. opens, order, swept and late are read from the milestone  *)
(* log in created_at order; see meta.json.                                  *)
(* Db guards are enforced by Postgres: row-level security, constraints and  *)
(* triggers. Tested guards are in the app and checked by a scene. Untested  *)
(* guards exist only in the app's screens.                                  *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES manifest, stage, rev, opens, order, swept, late
vars == <<manifest, stage, rev, opens, order, swept, late>>

Stages == {"none", "s1", "s2", "s3", "s4", "s5"}

TypeOK ==
    /\ manifest \in {"none", "set", "changed"}
    /\ stage \in Stages
    /\ rev \in {"none", "good", "again"}
    /\ opens \in {"yes", "no"}
    /\ order \in {"ok", "back"}
    /\ swept \in {"no", "yes"}
    /\ late \in {"no", "yes"}

Rank(s) == CASE s = "s1" -> 1 [] s = "s2" -> 2 [] s = "s3" -> 3
             [] s = "s4" -> 4 [] s = "s5" -> 5 [] OTHER -> 0

\* The stage the client acts on: the newest milestone's, or mapToStats'
\* inferred stage for a one-card manifest.
Eff == IF stage # "none" THEN Rank(stage)
       ELSE IF rev = "none" THEN 1
       ELSE IF rev = "good" THEN 5
       ELSE 4

\* No milestone yet. A newest milestone with a null stage also reads as
\* stage none, but only with order back.
Empty == stage = "none" /\ order = "ok"

\* The log after appending a milestone at stage t, stamped after every
\* earlier row. first says whether it is session_started.
Append(t, first) ==
    /\ stage' = t
    /\ order' = IF order = "ok" /\ (Empty \/ Rank(t) >= Rank(stage))
                THEN "ok" ELSE "back"
    /\ opens' = IF Empty THEN (IF first THEN "yes" ELSE "no") ELSE opens
    /\ swept' = IF t = "s5" /\ stage = "s2" THEN "yes" ELSE swept
    /\ late' = "no"

\* A review inserted now, stamped after every milestone.
Inserted == late' = IF stage = "s5" THEN "yes" ELSE "no"

\* user_review_milestone_session_fkey: a milestone needs its session.
MilestoneNeedsSession ==
    manifest = "none" => (Empty /\ opens = "yes" /\ swept = "no")

\* user_card_review_uid_lang_day_session_fkey: a review needs its session.
ReviewNeedsSession == manifest = "none" => rev = "none"

\* Not a database rule: what the variables can describe. An empty log
\* opens with nothing and has no completion; a completion after stage 2
\* is newest unless the stage went back; a late review is newer than a
\* stage-5 milestone that is still the newest.
LogShape ==
    /\ Empty => (opens = "yes" /\ swept = "no")
    /\ (swept = "yes" /\ order = "ok") => stage = "s5"
    /\ late = "yes" => (stage = "s5" /\ rev # "none")

DBOk ==
    /\ MilestoneNeedsSession
    /\ ReviewNeedsSession
    /\ LogShape

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

\* Must be the last conjunct of an action: it reads every primed variable.
Commit == "db" \in Off \/ DBOk'

Init ==
    /\ manifest = "none"
    /\ stage = "none"
    /\ rev = "none"
    /\ opens = "yes"
    /\ order = "ok"
    /\ swept = "no"
    /\ late = "no"

\* The Start button on the review index route inserts the session row.
StartA ==
    /\ Db(manifest = "none")  \* The primary key allows one session per person, language and day.
    /\ manifest' = "set"
    /\ UNCHANGED <<stage, rev, opens, order, swept, late>>

\* The same mutation's onSettled then inserts session_started, fire and
\* forget. Until it lands, or if it fails, the client infers the stage.
LogStartA ==
    /\ Untested(stage = "none" /\ rev = "none")  \* Only the Start mutation sends session_started, once, right after the session insert.
    /\ Append("s1", TRUE)
    /\ UNCHANGED <<manifest, rev>>
    /\ Commit

\* useReviewMutation below stage 3: the first review of the card today.
ScoreGoodA ==
    /\ Tested(rev = "none")  \* A card already reviewed today is corrected in place (reviews.spec.ts, learner re-scores a card and the review row is corrected in place).
    /\ Untested(Eff < 3)  \* From stage 3 every review is an again-round row.
    /\ rev' = "good"
    /\ Inserted
    /\ UNCHANGED <<manifest, stage, opens, order, swept>>
    /\ Commit

ScoreAgainA ==
    /\ Tested(rev = "none")  \* A card already reviewed today is corrected in place (reviews.spec.ts, learner re-scores a card and the review row is corrected in place).
    /\ Untested(Eff < 3)  \* From stage 3 every review is an again-round row.
    /\ rev' = "again"
    /\ Inserted
    /\ UNCHANGED <<manifest, stage, opens, order, swept>>
    /\ Commit

\* useReviewMutation in stage 1, after the previous-card button: the
\* score of the existing row is updated. The same score sends nothing.
CorrectToGoodA ==
    /\ rev = "again"
    /\ Untested(Eff = 1)  \* The previous-card button shows only in stage 1.
    /\ rev' = "good"
    /\ UNCHANGED <<manifest, stage, opens, order, swept, late>>

CorrectToAgainA ==
    /\ rev = "good"
    /\ Untested(Eff = 1)  \* The previous-card button shows only in stage 1.
    /\ rev' = "again"
    /\ UNCHANGED <<manifest, stage, opens, order, swept, late>>

\* useReviewMutation from stage 3: every tap inserts a row with stage 3.
ReReviewGoodA ==
    /\ Untested(rev = "again")  \* The again round shows only cards whose newest review is Again.
    /\ Untested(Eff = 4)  \* Re-reviews are posted only in stage 4.
    /\ rev' = "good"
    /\ Inserted
    /\ UNCHANGED <<manifest, stage, opens, order, swept>>
    /\ Commit

ReReviewAgainA ==
    /\ Untested(rev = "again")  \* The again round shows only cards whose newest review is Again.
    /\ Untested(Eff = 4)  \* Re-reviews are posted only in stage 4.
    /\ rev' = "again"
    /\ Inserted
    /\ UNCHANGED <<manifest, stage, opens, order, swept>>
    /\ Commit

\* The complete screen, variant a: "Review skipped cards".
GoBackA ==
    /\ Untested(rev = "none" /\ Eff < 2)  \* Variant a shows only with unreviewed cards below stage 2.
    /\ Append("s2", FALSE)
    /\ UNCHANGED <<manifest, rev>>
    /\ Commit

\* Variant a: "Skip step 2".
SkipGoBackA ==
    /\ Untested(rev = "none" /\ Eff < 2)  \* Variant a shows only with unreviewed cards below stage 2.
    /\ Append("s3", FALSE)
    /\ UNCHANGED <<manifest, rev>>
    /\ Commit

\* Variant b: "Review cards".
AgainRoundA ==
    /\ Tested(rev = "again")  \* Variant b shows only with Again cards (reviews.spec.ts, learner completes stage 1 then clears the again-cards round).
    /\ Untested(Eff < 5)  \* Variant b shows only below stage 5.
    /\ Append("s4", FALSE)
    /\ UNCHANGED <<manifest, rev>>
    /\ Commit

\* Variant b: "Skip step 3", or "Skip for today" in the again round.
SkipAgainRoundA ==
    /\ Tested(rev = "again")  \* Variant b shows only with Again cards (reviews.spec.ts, learner completes stage 1 then clears the again-cards round).
    /\ Untested(Eff < 5)  \* Both buttons show only below stage 5.
    /\ Append("s5", FALSE)
    /\ UNCHANGED <<manifest, rev>>
    /\ Commit

\* The complete screen's effect writes stage 5 when it shows variant c. In
\* stage 2 this follows "Skip for today", which walks to the end.
FinishA ==
    /\ Tested(rev # "again")  \* With Again cards the screen shows variant b, not c (reviews.spec.ts, learner completes stage 1 then clears the again-cards round).
    /\ Untested(Eff < 5 /\ ~(rev = "none" /\ Eff < 2))  \* Variant c below stage 5: variant a does not apply.
    /\ Append("s5", FALSE)
    /\ UNCHANGED <<manifest, rev>>
    /\ Commit

Next ==
    \/ StartA \/ LogStartA
    \/ ScoreGoodA \/ ScoreAgainA \/ CorrectToGoodA \/ CorrectToAgainA
    \/ ReReviewGoodA \/ ReReviewAgainA
    \/ GoBackA \/ SkipGoBackA \/ AgainRoundA \/ SkipAgainRoundA \/ FinishA

----------------------------------------------------------------------------
(* What we want to be true. Each is an unchecked Ideal item in             *)
(* docs/state-machines.md, section 2, or one clause of one.                 *)

\* "session_completed can come first": the log opens with session_started.
StartsWithStart == opens = "yes"

\* "the stage can go backwards".
StageNeverBack == order = "ok"

\* "reviews can be inserted into a completed session".
NoReviewAfterDone == late = "no"

\* A session completes only when no card is left unreviewed or due again,
\* except by the skips the section 2 diagram draws. The gap the Ideal
\* names: in stage 2 the effect completes the session with the card
\* unreviewed.
CompletesWhenDone == swept = "yes" => rev # "none"

\* The manifest is written once.
ManifestWrittenOnce == manifest # "changed"

=============================================================================
