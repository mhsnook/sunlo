------------------------------ MODULE Friends ------------------------------
(* Sunlo friend requests between two people, A and B. Each person holds one *)
(* answer about the other: yes (invite, accept) or no (cancel, decline,     *)
(* remove). The log keeps every answer, and a yes counts while it is newer  *)
(* than every no in the pair, so a no from either person clears both        *)
(* answers. They are friends when both say yes.                             *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES yesA, yesB, kindA, kindB
vars == <<yesA, yesB, kindA, kindB>>

TypeOK ==
    /\ yesA \in {"no", "yes"}
    /\ yesB \in {"no", "yes"}
    /\ kindA \in {"guest", "member"}
    /\ kindB \in {"guest", "member"}

\* What the app shows, read straight off the two answers.
Status ==
    IF yesA = "yes" /\ yesB = "yes" THEN "friends"
    ELSE IF yesA = "yes" \/ yesB = "yes" THEN "pending"
    ELSE "unconnected"

DBOk == TRUE

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

Init ==
    /\ yesA = "no"
    /\ yesB = "no"
    /\ kindA = "guest"
    /\ kindB = "guest"

SignUpA ==
    /\ kindA = "guest"
    /\ kindA' = "member"
    /\ UNCHANGED <<yesA, yesB, kindB>>

SignUpB ==
    /\ kindB = "guest"
    /\ kindB' = "member"
    /\ UNCHANGED <<yesA, yesB, kindA>>

\* Invite, or accept if the other person already said yes.
YesA ==
    /\ Db(kindA = "member")  \* Guests cannot send friend actions.
    /\ yesA' = "yes"
    /\ UNCHANGED <<yesB, kindA, kindB>>

YesB ==
    /\ Db(kindB = "member")  \* Guests cannot send friend actions.
    /\ yesB' = "yes"
    /\ UNCHANGED <<yesA, kindA, kindB>>

\* Decline, cancel or unfriend.
NoA ==
    /\ Db(kindA = "member")  \* Guests cannot send friend actions.
    /\ yesA' = "no"
    /\ yesB' = "no"
    /\ UNCHANGED <<kindA, kindB>>

NoB ==
    /\ Db(kindB = "member")  \* Guests cannot send friend actions.
    /\ yesA' = "no"
    /\ yesB' = "no"
    /\ UNCHANGED <<kindA, kindB>>

Next ==
    \/ SignUpA \/ SignUpB
    \/ YesA \/ YesB
    \/ NoA \/ NoB

----------------------------------------------------------------------------
(* What we want to be true.                                                 *)

\* A guest has never said yes to anyone.
GuestsStaySilent ==
    /\ kindA = "guest" => yesA = "no"
    /\ kindB = "guest" => yesB = "no"

=============================================================================
