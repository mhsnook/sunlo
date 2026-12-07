----------------------------- MODULE PhraseTags -----------------------------
(* Sunlo phrase tags: one tag in a language, one phrase by a third person,  *)
(* and the phrase_tag rows that link the two. At most one link of the pair  *)
(* is live, so live names who added it. goneA and goneB say whether A or B  *)
(* has a removed link of the pair. An admin is a fourth person who is       *)
(* always an admin, so the admin has no variable.                           *)
(* Db guards are enforced by Postgres: row-level security, constraints and  *)
(* triggers. Untested guards exist only in the app's screens.               *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES tag, live, goneA, goneB, kindB
vars == <<tag, live, goneA, goneB, kindB>>

TypeOK ==
    /\ tag \in {"none", "made"}
    /\ live \in {"none", "A", "B"}
    /\ goneA \in {"no", "yes"}
    /\ goneB \in {"no", "yes"}
    /\ kindB \in {"guest", "member"}

\* phrase_tag_tag_id_fkey: a link needs its tag.
LinkNeedsTag == tag = "none" => (live = "none" /\ goneA = "no" /\ goneB = "no")

DBOk ==
    /\ LinkNeedsTag

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

\* Must be the last conjunct of an action: it reads every primed variable.
Commit == "db" \in Off \/ DBOk'

Init ==
    /\ tag = "none"
    /\ live = "none"
    /\ goneA = "no"
    /\ goneB = "no"
    /\ kindB = "guest"

SignUpB ==
    /\ kindB = "guest"
    /\ kindB' = "member"
    /\ UNCHANGED <<tag, live, goneA, goneB>>

\* The tags dialog: a name the client does not know is inserted as a new tag,
\* then linked. If the tag insert fails, the client sends no link.
AddNewTagA ==
    /\ Db(tag = "none")  \* tag_name_lang_key allows one tag of a name per language.
    /\ tag' = "made"
    /\ live' = "A"
    /\ UNCHANGED <<goneA, goneB, kindB>>

AddNewTagB ==
    /\ Db(kindB = "member")  \* Guests cannot add public content.
    /\ Db(tag = "none")  \* tag_name_lang_key allows one tag of a name per language.
    /\ tag' = "made"
    /\ live' = "B"
    /\ UNCHANGED <<goneA, goneB, kindB>>

\* The tags dialog offers an existing tag only when the phrase lacks a live
\* link to it; the database refuses a second live link as well.
AddA ==
    /\ Db(live = "none")  \* phrase_tag_phrase_id_tag_id_live_idx allows one live link per phrase and tag.
    /\ live' = "A"
    /\ UNCHANGED <<tag, goneA, goneB, kindB>>
    /\ Commit

AddB ==
    /\ Db(kindB = "member")  \* Guests cannot add public content.
    /\ Db(live = "none")  \* phrase_tag_phrase_id_tag_id_live_idx allows one live link per phrase and tag.
    /\ live' = "B"
    /\ UNCHANGED <<tag, goneA, goneB, kindB>>
    /\ Commit

\* The admin phrase page is the only screen with a remove button.
RemoveAdmin ==
    /\ live # "none"
    /\ live' = "none"
    /\ goneA' = IF live = "A" THEN "yes" ELSE goneA
    /\ goneB' = IF live = "B" THEN "yes" ELSE goneB
    /\ UNCHANGED <<tag, kindB>>

Next ==
    \/ SignUpB
    \/ AddNewTagA \/ AddNewTagB
    \/ AddA \/ AddB
    \/ RemoveAdmin

----------------------------------------------------------------------------
(* What we want to be true.                                                 *)

\* A guest has never tagged a phrase.
GuestsStaySilent == kindB = "guest" => (live # "B" /\ goneB = "no")

=============================================================================
