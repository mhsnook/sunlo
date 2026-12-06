------------------------------ MODULE Phrases ------------------------------
(* Sunlo phrases: one phrase added by A, with its draft and archived flags, *)
(* and A and B, each of whom can confirm a draft once they have declared    *)
(* the phrase's language at fluent. An admin is a third person who is       *)
(* always an admin, so the admin has no variable of their own.              *)
(* "final" is a phrase whose draft flag is false: one added as final and    *)
(* one confirmed look the same in the row.                                  *)
(* Db guards are enforced by Postgres: row-level security and the RPC.      *)
(* Untested guards exist only in the app's screens.                         *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES ph, arch, fluentA, kindB, fluentB
vars == <<ph, arch, fluentA, kindB, fluentB>>

TypeOK ==
    /\ ph \in {"none", "draft", "final"}
    /\ arch \in {"no", "yes"}
    /\ fluentA \in {"no", "yes"}
    /\ kindB \in {"guest", "member"}
    /\ fluentB \in {"no", "yes"}

\* archived is a column of the phrase row.
ArchivedNeedsPhrase == ph = "none" => arch = "no"

DBOk ==
    /\ ArchivedNeedsPhrase

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

\* Must be the last conjunct of an action: it reads every primed variable.
Commit == "db" \in Off \/ DBOk'

Init ==
    /\ ph = "none"
    /\ arch = "no"
    /\ fluentA = "no"
    /\ kindB = "guest"
    /\ fluentB = "no"

SignUpB ==
    /\ kindB = "guest"
    /\ kindB' = "member"
    /\ UNCHANGED <<ph, arch, fluentA, fluentB>>

\* The new-phrase page sends draft = true for text read from a photo that the
\* creator did not mark as correct.
AddDraftA ==
    /\ ph = "none"
    /\ ph' = "draft"
    /\ UNCHANGED <<arch, fluentA, kindB, fluentB>>

\* The same page sends draft = false for typed text, and for photo text only
\* when the creator ticks "confirmed correct". The row does not record where
\* the text came from, so that app guard cannot be written over these
\* variables, and the Ideal item "a phrase cannot skip confirmation" is not
\* modelled.
AddFinalA ==
    /\ ph = "none"
    /\ ph' = "final"
    /\ UNCHANGED <<arch, fluentA, kindB, fluentB>>

ConfirmA ==
    /\ ph # "none"
    /\ Untested(ph = "draft")  \* The confirm button is in the draft notice, which the phrase card shows only on a draft.
    /\ Db(fluentA = "yes")  \* confirm_draft_phrase needs a caller who declared the language at fluent, or an admin.
    /\ Db(arch = "no")  \* confirm_draft_phrase looks only among phrases that are not archived.
    /\ ph' = "final"
    /\ UNCHANGED <<arch, fluentA, kindB, fluentB>>

ConfirmB ==
    /\ ph # "none"
    /\ Untested(ph = "draft")  \* The confirm button is in the draft notice, which the phrase card shows only on a draft.
    /\ Db(kindB = "member")  \* confirm_draft_phrase raises for an anonymous caller.
    /\ Db(fluentB = "yes")  \* confirm_draft_phrase needs a caller who declared the language at fluent, or an admin.
    /\ Db(arch = "no")  \* confirm_draft_phrase looks only among phrases that are not archived.
    /\ ph' = "final"
    /\ UNCHANGED <<arch, fluentA, kindB, fluentB>>

ConfirmAdmin ==
    /\ ph # "none"
    /\ Untested(ph = "draft")  \* The confirm button is in the draft notice, which the phrase card shows only on a draft.
    /\ Db(arch = "no")  \* confirm_draft_phrase looks only among phrases that are not archived.
    /\ ph' = "final"
    /\ UNCHANGED <<arch, fluentA, kindB, fluentB>>

ArchiveAdmin ==
    /\ ph # "none"
    /\ arch = "no"
    /\ arch' = "yes"
    /\ UNCHANGED <<ph, fluentA, kindB, fluentB>>

UnarchiveAdmin ==
    /\ arch = "yes"
    /\ arch' = "no"
    /\ UNCHANGED <<ph, fluentA, kindB, fluentB>>

SetFluentA ==
    /\ fluentA = "no"
    /\ fluentA' = "yes"
    /\ UNCHANGED <<ph, arch, kindB, fluentB>>

UnsetFluentA ==
    /\ fluentA = "yes"
    /\ fluentA' = "no"
    /\ UNCHANGED <<ph, arch, kindB, fluentB>>

SetFluentB ==
    /\ fluentB = "no"
    /\ Untested(kindB = "member")  \* Only a member gets the languages field, on the profile page and getting-started. Both forms also send username, which guard_anonymous_profile refuses from a guest, so a guest gets through only with an update of languages_known alone.
    /\ fluentB' = "yes"
    /\ UNCHANGED <<ph, arch, fluentA, kindB>>

UnsetFluentB ==
    /\ fluentB = "yes"
    /\ Untested(kindB = "member")  \* Only a member gets the languages field, on the profile page and getting-started. Both forms also send username, which guard_anonymous_profile refuses from a guest, so a guest gets through only with an update of languages_known alone.
    /\ fluentB' = "no"
    /\ UNCHANGED <<ph, arch, fluentA, kindB>>

Next ==
    \/ SignUpB
    \/ AddDraftA \/ AddFinalA
    \/ ConfirmA \/ ConfirmB \/ ConfirmAdmin
    \/ ArchiveAdmin \/ UnarchiveAdmin
    \/ SetFluentA \/ UnsetFluentA
    \/ SetFluentB \/ UnsetFluentB

----------------------------------------------------------------------------
(* What we want to be true.                                                 *)

\* A guest has declared no fluency. Inferred from the screens; see meta.json.
GuestDeclaresNoFluency == kindB = "guest" => fluentB = "no"

=============================================================================
