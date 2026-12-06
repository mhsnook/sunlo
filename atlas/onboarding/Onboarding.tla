------------------------------ MODULE Onboarding ------------------------------
(* Sunlo profile onboarding: A's user_profile row and the needs-onboarding *)
(* flag in its flags column, and whether A is a guest or has an account.    *)
(* handle_new_user creates the row with the flag set when the auth user is  *)
(* created, guest or not.                                                   *)
(* Db guards are enforced by Postgres: row-level security and triggers.     *)
(* Tested guards are in the app and checked by a scene. Untested guards     *)
(* exist only in the app's screens.                                         *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES profile, kindA
vars == <<profile, kindA>>

TypeOK ==
    /\ profile \in {"none", "needs", "done"}
    /\ kindA \in {"guest", "member"}

DBOk == TRUE

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

\* Must be the last conjunct of an action: it reads every primed variable.
Commit == "db" \in Off \/ DBOk'

Init ==
    /\ profile = "needs"
    /\ kindA = "guest"

\* The guest converts by email; the uid and the profile row stay.
SignUpA ==
    /\ kindA = "guest"
    /\ kindA' = "member"
    /\ UNCHANGED <<profile>>

\* /getting-started: username, languages and the flag in one update.
FinishA ==
    /\ profile # "none"
    /\ Db(kindA = "member")  \* guard_anonymous_profile refuses a guest's new username, on update only.
    /\ Tested(profile = "needs")  \* The page redirects away once the flag is false (onboarding.spec.md, new user follows the nudge).
    /\ profile' = "done"
    /\ UNCHANGED <<kindA>>

\* The sidebar nudge's dismiss button: the flag only.
DismissA ==
    /\ profile # "none"
    /\ Untested(kindA = "member")  \* The nudge shows only to someone with an account.
    /\ Tested(profile = "needs")  \* The nudge shows only while the flag is true (onboarding.spec.md and auth.spec.md, new user follows the nudge).
    /\ profile' = "done"
    /\ UNCHANGED <<kindA>>

Next ==
    \/ SignUpA
    \/ FinishA \/ DismissA

----------------------------------------------------------------------------

=============================================================================
