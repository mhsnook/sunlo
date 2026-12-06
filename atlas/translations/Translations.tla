---------------------------- MODULE Translations ----------------------------
(* Sunlo translations: one phrase by a third person, A's translation of it, *)
(* and B's. An admin is a fourth person who is always an admin, so the      *)
(* admin has no variable of their own.                                      *)
(* Db guards are enforced by Postgres: row-level security.                  *)
(* Untested guards exist only in the app's screens.                         *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES ph, trA, trB, kindB
vars == <<ph, trA, trB, kindB>>

Rows == {"none", "live", "archived"}

TypeOK ==
    /\ ph \in {"live", "archived"}
    /\ trA \in Rows
    /\ trB \in Rows
    /\ kindB \in {"guest", "member"}

\* No constraint of the tables reads these variables. The unique index
\* unique_text_phrase_lang on (text, lang, phrase_id) covers archived rows
\* too, but A's and B's translations here have different texts, so it never
\* applies to them; a probe tests it.
DBOk == TRUE

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

\* Must be the last conjunct of an action: it reads every primed variable.
Commit == "db" \in Off \/ DBOk'

Init ==
    /\ ph = "live"
    /\ trA = "none"
    /\ trB = "none"
    /\ kindB = "guest"

SignUpB ==
    /\ kindB = "guest"
    /\ kindB' = "member"
    /\ UNCHANGED <<ph, trA, trB>>

AddA ==
    /\ trA = "none"
    /\ Untested(ph = "live")  \* The read policy hides an archived phrase from all but admins, so A's client drops it on its next fetch. phrase is not on realtime, so a copy A already loaded still shows the dialog.
    /\ trA' = "live"
    /\ UNCHANGED <<ph, trB, kindB>>

AddB ==
    /\ trB = "none"
    /\ Db(kindB = "member")  \* Guests cannot add public content.
    /\ Untested(ph = "live")  \* The read policy hides an archived phrase from all but admins, so B's client drops it on its next fetch. phrase is not on realtime, so a copy B already loaded still shows the dialog.
    /\ trB' = "live"
    /\ UNCHANGED <<ph, trA, kindB>>

ArchiveA ==
    /\ trA = "live"
    /\ Untested(ph = "live")  \* The archive button is in the same dialog, on the phrase's page.
    /\ trA' = "archived"
    /\ UNCHANGED <<ph, trB, kindB>>

UnarchiveA ==
    /\ trA = "archived"
    /\ Untested(ph = "live")  \* The restore button is in the same dialog, on the phrase's page.
    /\ trA' = "live"
    /\ UNCHANGED <<ph, trB, kindB>>

ArchiveB ==
    /\ trB = "live"
    /\ Untested(ph = "live")  \* The archive button is in the same dialog, on the phrase's page.
    /\ trB' = "archived"
    /\ UNCHANGED <<ph, trA, kindB>>

UnarchiveB ==
    /\ trB = "archived"
    /\ Untested(ph = "live")  \* The restore button is in the same dialog, on the phrase's page.
    /\ trB' = "live"
    /\ UNCHANGED <<ph, trA, kindB>>

\* The admin's phrase page lists archived phrases too, so the admin's
\* actions have no app guard on ph.
AdminArchiveA ==
    /\ trA = "live"
    /\ trA' = "archived"
    /\ UNCHANGED <<ph, trB, kindB>>

AdminUnarchiveA ==
    /\ trA = "archived"
    /\ trA' = "live"
    /\ UNCHANGED <<ph, trB, kindB>>

ArchivePhraseAdmin ==
    /\ ph = "live"
    /\ ph' = "archived"
    /\ UNCHANGED <<trA, trB, kindB>>

UnarchivePhraseAdmin ==
    /\ ph = "archived"
    /\ ph' = "live"
    /\ UNCHANGED <<trA, trB, kindB>>

Next ==
    \/ SignUpB
    \/ AddA \/ AddB
    \/ ArchiveA \/ UnarchiveA \/ ArchiveB \/ UnarchiveB
    \/ AdminArchiveA \/ AdminUnarchiveA
    \/ ArchivePhraseAdmin \/ UnarchivePhraseAdmin

----------------------------------------------------------------------------
(* What we want to be true.                                                 *)

\* A guest has never added a translation.
GuestsStaySilent == kindB = "guest" => trB = "none"

=============================================================================
