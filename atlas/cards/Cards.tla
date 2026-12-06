------------------------------- MODULE Cards -------------------------------
(* Sunlo card status: one phrase and A's two cards of it, one per          *)
(* direction. The phrase is either a normal one (both directions) or       *)
(* only_reverse (reverse only). A's deck in the phrase's language exists   *)
(* and is active throughout; atlas/decks covers the deck.                  *)
(* "null" is a card whose status column is null.                           *)
(* Db guards are enforced by Postgres: row-level security and constraints. *)
(* Untested guards exist only in the app's screens.                        *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES ph, fwd, rev
vars == <<ph, fwd, rev>>

Status == {"none", "active", "learned", "skipped", "null"}
Chosen == {"active", "learned", "skipped"}

TypeOK ==
    /\ ph \in {"none", "both", "onlyrev"}
    /\ fwd \in Status
    /\ rev \in Status

\* user_card_phrase_id_fkey: a card needs its phrase.
CardNeedsPhrase == ph = "none" => (fwd = "none" /\ rev = "none")

DBOk ==
    /\ CardNeedsPhrase

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

\* Must be the last conjunct of an action: it reads every primed variable.
Commit == "db" \in Off \/ DBOk'

Init ==
    /\ ph = "none"
    /\ fwd = "none"
    /\ rev = "none"

\* Someone adds the phrase. Who adds it reads no guard here.
AddPhrase ==
    /\ ph = "none"
    /\ ph' = "both"
    /\ UNCHANGED <<fwd, rev>>

AddPhraseOnlyReverse ==
    /\ ph = "none"
    /\ ph' = "onlyrev"
    /\ UNCHANGED <<fwd, rev>>

\* The card dropdown and heart, the new-phrase page, bulk add and the review
\* start insert directionsForPhrase(only_reverse), all active.
AddA ==
    /\ Untested(fwd = "none" /\ rev = "none")  \* The dropdown offers "Add to deck" and the heart inserts only when the phrase has no card.
    /\ Db(rev = "none" /\ (ph = "onlyrev" \/ fwd = "none"))  \* user_card_uid_phrase_id_direction_key refuses a second card of a direction.
    /\ rev' = "active"
    /\ fwd' = IF ph = "both" THEN "active" ELSE fwd
    /\ UNCHANGED <<ph>>
    /\ Commit

\* addPhrasesToDeck (playlists, the coach): inserts the missing directions of
\* directionsForPhrase as active, sets skipped ones active, leaves the rest.
AddMissingA ==
    /\ fwd' = IF ph = "both" /\ fwd \in {"none", "skipped"} THEN "active" ELSE fwd
    /\ rev' = IF rev \in {"none", "skipped"} THEN "active" ELSE rev
    /\ UNCHANGED <<ph>>
    /\ Commit

\* The dropdown, the heart, the review menu and manage deck write one status
\* to every card of the phrase.
SetActiveA ==
    /\ fwd # "none" \/ rev # "none"
    /\ fwd' = IF fwd = "none" THEN "none" ELSE "active"
    /\ rev' = IF rev = "none" THEN "none" ELSE "active"
    /\ UNCHANGED <<ph>>

SetLearnedA ==
    /\ fwd # "none" \/ rev # "none"
    /\ fwd' = IF fwd = "none" THEN "none" ELSE "learned"
    /\ rev' = IF rev = "none" THEN "none" ELSE "learned"
    /\ UNCHANGED <<ph>>

SetSkippedA ==
    /\ fwd # "none" \/ rev # "none"
    /\ fwd' = IF fwd = "none" THEN "none" ELSE "skipped"
    /\ rev' = IF rev = "none" THEN "none" ELSE "skipped"
    /\ UNCHANGED <<ph>>

Next ==
    \/ AddPhrase \/ AddPhraseOnlyReverse
    \/ AddA \/ AddMissingA
    \/ SetActiveA \/ SetLearnedA \/ SetSkippedA

----------------------------------------------------------------------------
(* What we want to be true. Each is an unchecked Ideal item in             *)
(* docs/state-machines.md, section 4.                                       *)

\* Every card has a defined status.
DefinedStatus == fwd # "null" /\ rev # "null"

\* The two directions of a phrase share one status.
SameStatus == (fwd # "none" /\ rev # "none") => fwd = rev

\* A card's direction matches the phrase: an only_reverse phrase has no
\* forward card.
DirectionMatchesPhrase == ph = "onlyrev" => fwd = "none"

=============================================================================
