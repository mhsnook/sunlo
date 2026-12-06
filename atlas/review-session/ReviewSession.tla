---------------------------- MODULE ReviewSession ----------------------------
EXTENDS Naturals

(* Sunlo review session: A's session for one day in one language, with a   *)
(* manifest of one card, the milestone log, and A's reviews of that card    *)
(* that day. stage is what useReviewStage returns: the stage of the newest  *)
(* milestone by created_at, or none when there is no milestone or the       *)
(* newest has a null stage, and the client falls back to the inferred       *)
(* stage. created_at on milestones and reviews is the client's clock.       *)
(* log says whether the milestones, in created_at order, start with         *)
(* session_started at stage 1 and never go down a stage. rev is the score   *)
(* of A's newest review of the card that day.                               *)
(* Db guards are enforced by Postgres: row-level security, constraints and  *)
(* triggers. Untested guards exist only in the app's screens.               *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES manifest, stage, rev, log
vars == <<manifest, stage, rev, log>>

Stages == {"none", "s1", "s2", "s3", "s4", "s5"}

TypeOK ==
    /\ manifest \in {"none", "set", "changed"}
    /\ stage \in Stages
    /\ rev \in {"none", "good", "again"}
    /\ log \in {"ok", "bad"}

Rank(s) == CASE s = "s1" -> 1 [] s = "s2" -> 2 [] s = "s3" -> 3
             [] s = "s4" -> 4 [] s = "s5" -> 5 [] OTHER -> 0

\* The stage the client acts on: the newest milestone's, or mapToStats'
\* inferred stage for a one-card manifest.
Eff == IF stage # "none" THEN Rank(stage)
       ELSE IF rev = "none" THEN 1
       ELSE IF rev = "good" THEN 5
       ELSE 4

\* The log after appending a milestone at stage t with the client's clock
\* ahead of every earlier row.
Appended(t) == IF log = "ok" /\ stage # "none" /\ Rank(t) >= Rank(stage)
               THEN "ok" ELSE "bad"

\* user_review_milestone_session_fkey: a milestone needs its session.
MilestoneNeedsSession == manifest = "none" => (stage = "none" /\ log = "ok")

\* user_card_review_uid_lang_day_session_fkey: a review needs its session.
ReviewNeedsSession == manifest = "none" => rev = "none"

DBOk ==
    /\ MilestoneNeedsSession
    /\ ReviewNeedsSession

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

\* Must be the last conjunct of an action: it reads every primed variable.
Commit == "db" \in Off \/ DBOk'

Init ==
    /\ manifest = "none"
    /\ stage = "none"
    /\ rev = "none"
    /\ log = "ok"

\* The Start button on the review index route inserts the session row.
StartA ==
    /\ Db(manifest = "none")  \* The primary key allows one session per person, language and day.
    /\ manifest' = "set"
    /\ UNCHANGED <<stage, rev, log>>

\* The same mutation's onSettled then inserts session_started, fire and
\* forget. Until it lands, or if it fails, the client infers the stage.
LogStartA ==
    /\ Untested(stage = "none" /\ rev = "none" /\ log = "ok")  \* Only the Start mutation sends session_started, once, right after the session insert.
    /\ stage' = "s1"
    /\ log' = IF log = "ok" /\ stage = "none" THEN "ok" ELSE "bad"
    /\ UNCHANGED <<manifest, rev>>
    /\ Commit

\* useReviewMutation below stage 3: the first review of the card today.
ScoreGoodA ==
    /\ Untested(rev = "none")  \* A card already reviewed today is corrected in place, not reviewed again.
    /\ Untested(Eff < 3)  \* From stage 3 every review is an again-round row.
    /\ rev' = "good"
    /\ UNCHANGED <<manifest, stage, log>>
    /\ Commit

ScoreAgainA ==
    /\ Untested(rev = "none")  \* A card already reviewed today is corrected in place, not reviewed again.
    /\ Untested(Eff < 3)  \* From stage 3 every review is an again-round row.
    /\ rev' = "again"
    /\ UNCHANGED <<manifest, stage, log>>
    /\ Commit

\* useReviewMutation below stage 3, after going back: the score of the
\* existing row is updated. The same score sends nothing.
CorrectToGoodA ==
    /\ rev = "again"
    /\ Untested(Eff < 3)  \* Corrections happen only in stages 1 and 2.
    /\ rev' = "good"
    /\ UNCHANGED <<manifest, stage, log>>

CorrectToAgainA ==
    /\ rev = "good"
    /\ Untested(Eff < 3)  \* Corrections happen only in stages 1 and 2.
    /\ rev' = "again"
    /\ UNCHANGED <<manifest, stage, log>>

\* useReviewMutation from stage 3: every tap inserts a row with stage 3.
ReReviewGoodA ==
    /\ Untested(rev = "again")  \* The again round shows only cards whose newest review is Again.
    /\ Untested(Eff = 4)  \* Re-reviews are posted only in stage 4.
    /\ rev' = "good"
    /\ UNCHANGED <<manifest, stage, log>>
    /\ Commit

ReReviewAgainA ==
    /\ Untested(rev = "again")  \* The again round shows only cards whose newest review is Again.
    /\ Untested(Eff = 4)  \* Re-reviews are posted only in stage 4.
    /\ rev' = "again"
    /\ UNCHANGED <<manifest, stage, log>>
    /\ Commit

\* The complete screen, variant a: "Review skipped cards".
GoBackA ==
    /\ Untested(rev = "none" /\ Eff < 2)  \* Variant a shows only with unreviewed cards below stage 2.
    /\ stage' = "s2"
    /\ log' = Appended("s2")
    /\ UNCHANGED <<manifest, rev>>
    /\ Commit

\* Variant a: "Skip step 2".
SkipGoBackA ==
    /\ Untested(rev = "none" /\ Eff < 2)  \* Variant a shows only with unreviewed cards below stage 2.
    /\ stage' = "s3"
    /\ log' = Appended("s3")
    /\ UNCHANGED <<manifest, rev>>
    /\ Commit

\* Variant b: "Review cards".
AgainRoundA ==
    /\ Untested(rev = "again" /\ Eff < 5)  \* Variant b shows only with Again cards below stage 5.
    /\ stage' = "s4"
    /\ log' = Appended("s4")
    /\ UNCHANGED <<manifest, rev>>
    /\ Commit

\* Variant b: "Skip step 3", or "Skip for today" in the again round.
SkipAgainRoundA ==
    /\ Untested(rev = "again" /\ Eff < 5)  \* Both buttons show only with Again cards below stage 5.
    /\ stage' = "s5"
    /\ log' = Appended("s5")
    /\ UNCHANGED <<manifest, rev>>
    /\ Commit

\* The complete screen's effect writes stage 5 when it shows variant c.
FinishA ==
    /\ Untested(Eff < 5 /\ rev # "again" /\ ~(rev = "none" /\ Eff < 2))  \* Variant c below stage 5: neither variant a nor b applies.
    /\ stage' = "s5"
    /\ log' = Appended("s5")
    /\ UNCHANGED <<manifest, rev>>
    /\ Commit

Next ==
    \/ StartA \/ LogStartA
    \/ ScoreGoodA \/ ScoreAgainA \/ CorrectToGoodA \/ CorrectToAgainA
    \/ ReReviewGoodA \/ ReReviewAgainA
    \/ GoBackA \/ SkipGoBackA \/ AgainRoundA \/ SkipAgainRoundA \/ FinishA

----------------------------------------------------------------------------
(* What we want to be true. Each is an unchecked Ideal item in             *)
(* docs/state-machines.md, section 2.                                       *)

\* The database keeps milestones in order.
LogInOrder == log = "ok"

\* A session completes only when no card is left unreviewed or due again.
CompletesWhenDone == Eff = 5 => rev = "good"

\* The manifest is written once.
ManifestWrittenOnce == manifest # "changed"

=============================================================================
