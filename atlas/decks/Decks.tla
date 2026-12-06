------------------------------- MODULE Decks -------------------------------
(* Sunlo decks: A's deck in one language, whether A has any card in it, and *)
(* whether meta_language.learners counts A for that language.               *)
(* meta_language is a materialized view that counts every deck, archived   *)
(* or not. Triggers refresh it after an insert or delete on user_deck or on *)
(* phrase, by anyone, in the writer's own transaction; not after an update. *)
(* Db guards are enforced by Postgres: row-level security, constraints and  *)
(* triggers. Untested guards exist only in the app's screens.               *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES deck, card, counted
vars == <<deck, card, counted>>

TypeOK ==
    /\ deck \in {"none", "active", "archived"}
    /\ card \in {"none", "some"}
    /\ counted \in {"no", "yes"}

\* user_card_lang_uid_fkey: a card needs the deck of its language.
CardNeedsDeck == deck = "none" => card = "none"

DBOk ==
    /\ CardNeedsDeck

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

\* Must be the last conjunct of an action: it reads every primed variable.
Commit == "db" \in Off \/ DBOk'

Init ==
    /\ deck = "none"
    /\ card = "none"
    /\ counted = "no"

\* The add-deck page, useCreateDeck. The insert refreshes meta_language.
CreateA ==
    /\ Db(deck = "none")  \* The unique index uid_deck allows one deck per person and language.
    /\ Untested(deck = "none")  \* The add-deck page disables the languages the learner has a deck in, archived or not.
    /\ deck' = "active"
    /\ counted' = "yes"
    /\ UNCHANGED <<card>>

ArchiveA ==
    /\ deck # "none"
    /\ Untested(deck = "active")  \* Deck settings disables the archive button on an archived deck. The database accepts the update and nothing changes.
    /\ deck' = "archived"
    /\ UNCHANGED <<card, counted>>

\* Deck settings and the archived-deck tile.
UnarchiveA ==
    /\ deck # "none"
    /\ Untested(deck = "archived")  \* Deck settings disables the restore button on an active deck. The database accepts the update and nothing changes.
    /\ deck' = "active"
    /\ UNCHANGED <<card, counted>>

\* ensureDeck and its callers that add an existing phrase (StartLearningDialog
\* from the card dropdown or heart, addPhrasesToDeck, the coach): create or
\* unarchive the deck, then insert the cards. The deck write commits before
\* the card insert is sent.
AddCardA ==
    /\ deck' = "active"
    /\ card' = "some"
    /\ counted' = IF deck = "none" THEN "yes" ELSE counted

\* The new-phrase page and bulk add: create or unarchive the deck, insert the
\* phrase, then the cards. The phrase insert refreshes meta_language while
\* A's deck exists.
AddPhraseWithCardA ==
    /\ deck' = "active"
    /\ card' = "some"
    /\ counted' = "yes"

\* The inline phrase creator inserts the phrase, and its cards only when the
\* learner has a deck, archived or not; it leaves the deck as it is. The
\* phrase and the cards are separate statements, so with no deck the phrase
\* still goes in and the card insert alone is refused.
AddPhraseInlineA ==
    /\ Untested(deck # "none")  \* The inline creator sends cards only when the learner has a deck; without one it sends the phrase alone. A card insert there would fail the foreign key after the phrase went in.
    /\ card' = IF deck # "none" \/ "db" \in Off THEN "some" ELSE card
    /\ counted' = IF deck = "none" THEN "no" ELSE "yes"
    /\ UNCHANGED <<deck>>
    /\ Commit

\* Anyone inserting or deleting a phrase or a deck refreshes the view: B adding
\* a phrase in any language, or A adding one with no deck.
OtherRefreshB ==
    /\ counted' = IF deck = "none" THEN "no" ELSE "yes"
    /\ UNCHANGED <<deck, card>>

Next ==
    \/ CreateA
    \/ ArchiveA \/ UnarchiveA
    \/ AddCardA \/ AddPhraseWithCardA \/ AddPhraseInlineA
    \/ OtherRefreshB

----------------------------------------------------------------------------
(* What we want to be true.                                                 *)

\* meta_language.learners counts only active decks (docs/state-machines.md,
\* section 5). The view's definition counts every deck, so this breaks however
\* often the view is refreshed.
CountsActiveDecks == counted = "yes" <=> deck = "active"

=============================================================================
