------------------------------ MODULE Phrases ------------------------------
(* Sunlo phrases: one phrase added by A, with its draft and archived flags, *)
(* and B, who can confirm a draft once B has declared the phrase's language *)
(* at fluent. An admin is a third person who is always an admin, so the     *)
(* admin has no variable of their own.                                      *)
(* "final" is a phrase whose draft flag is false: one added as final and    *)
(* one confirmed look the same in the row.                                  *)
(* Db guards are enforced by Postgres: row-level security and the RPC.      *)
(* Untested guards exist only in the app's screens.                         *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES ph, arch, kindB, fluentB
vars == <<ph, arch, kindB, fluentB>>

TypeOK ==
    /\ ph \in {"none", "draft", "final"}
    /\ arch \in {"no", "yes"}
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
    /\ kindB = "guest"
    /\ fluentB = "no"

SignUpB ==
    /\ kindB = "guest"
    /\ kindB' = "member"
    /\ UNCHANGED <<ph, arch, fluentB>>

\* The new-phrase page sends draft = true for text read from a photo that the
\* creator did not mark as correct.
AddDraftA ==
    /\ ph = "none"
    /\ ph' = "draft"
    /\ UNCHANGED <<arch, kindB, fluentB>>

AddFinalA ==
    /\ ph = "none"
    /\ ph' = "final"
    /\ UNCHANGED <<arch, kindB, fluentB>>

ConfirmB ==
    /\ ph = "draft"
    /\ Db(kindB = "member")  \* confirm_draft_phrase raises for an anonymous caller.
    /\ Db(fluentB = "yes")  \* confirm_draft_phrase needs a caller who declared the language at fluent, or an admin.
    /\ Db(arch = "no")  \* confirm_draft_phrase looks only among phrases that are not archived.
    /\ ph' = "final"
    /\ UNCHANGED <<arch, kindB, fluentB>>

ConfirmAdmin ==
    /\ ph = "draft"
    /\ Db(arch = "no")  \* confirm_draft_phrase looks only among phrases that are not archived.
    /\ ph' = "final"
    /\ UNCHANGED <<arch, kindB, fluentB>>

ArchiveAdmin ==
    /\ ph # "none"
    /\ arch = "no"
    /\ arch' = "yes"
    /\ UNCHANGED <<ph, kindB, fluentB>>

UnarchiveAdmin ==
    /\ arch = "yes"
    /\ arch' = "no"
    /\ UNCHANGED <<ph, kindB, fluentB>>

SetFluentB ==
    /\ fluentB = "no"
    /\ Untested(kindB = "member")  \* The profile form and getting-started offer the languages field only to a member.
    /\ fluentB' = "yes"
    /\ UNCHANGED <<ph, arch, kindB>>

UnsetFluentB ==
    /\ fluentB = "yes"
    /\ Untested(kindB = "member")  \* The profile form and getting-started offer the languages field only to a member.
    /\ fluentB' = "no"
    /\ UNCHANGED <<ph, arch, kindB>>

Next ==
    \/ SignUpB
    \/ AddDraftA \/ AddFinalA
    \/ ConfirmB \/ ConfirmAdmin
    \/ ArchiveAdmin \/ UnarchiveAdmin
    \/ SetFluentB \/ UnsetFluentB

----------------------------------------------------------------------------
(* What we want to be true.                                                 *)

\* A guest has declared no fluency. Inferred from the screens; see meta.json.
GuestDeclaresNoFluency == kindB = "guest" => fluentB = "no"

=============================================================================
