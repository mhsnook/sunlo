------------------------------ MODULE Friends ------------------------------
(* Sunlo friend requests between two people, A and B.                       *)
(* The state is what the database can show: the two most recent rows of     *)
(* friend_request_action for the pair, and whether each person is a guest.  *)
(* Every guard here is enforced by Postgres: the validate trigger and RLS.  *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES prev, last, kindA, kindB
vars == <<prev, last, kindA, kindB>>

Rows == {"inviteA", "inviteB", "acceptA", "acceptB", "declineA", "declineB", "cancelA", "cancelB", "removeA", "removeB"}
ByA == {"inviteA", "acceptA", "declineA", "cancelA", "removeA"}
ByB == {"inviteB", "acceptB", "declineB", "cancelB", "removeB"}
Kinds == {"guest", "member"}

TypeOK ==
    /\ prev \in Rows \cup {"none"}
    /\ last \in Rows \cup {"none"}
    /\ kindA \in Kinds
    /\ kindB \in Kinds

\* friend_summary.status, derived from the most recent row
Status ==
    IF last \in {"acceptA", "acceptB"} THEN "friends"
    ELSE IF last \in {"inviteA", "inviteB"} THEN "pending"
    ELSE "unconnected"

\* A table cannot hold a second-newest row without a newest one.
NoGaps == last = "none" => prev = "none"

DBOk == NoGaps

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

Write(row) ==
    /\ prev' = last
    /\ last' = row
    /\ UNCHANGED <<kindA, kindB>>

Init ==
    /\ prev = "none"
    /\ last = "none"
    /\ kindA = "guest"
    /\ kindB = "guest"

SignUpA ==
    /\ kindA = "guest"
    /\ kindA' = "member"
    /\ UNCHANGED <<prev, last, kindB>>

SignUpB ==
    /\ kindB = "guest"
    /\ kindB' = "member"
    /\ UNCHANGED <<prev, last, kindA>>

InviteA ==
    /\ Db(kindA = "member")  \* Guests cannot send friend actions.
    /\ Db(Status # "friends")  \* Already friends.
    /\ Db(~(Status = "pending" /\ last \in ByA))  \* Friend request already sent.
    /\ Write(IF Status = "pending" THEN "acceptA" ELSE "inviteA")

InviteB ==
    /\ Db(kindB = "member")  \* Guests cannot send friend actions.
    /\ Db(Status # "friends")  \* Already friends.
    /\ Db(~(Status = "pending" /\ last \in ByB))  \* Friend request already sent.
    /\ Write(IF Status = "pending" THEN "acceptB" ELSE "inviteB")

AcceptA ==
    /\ Db(kindA = "member")  \* Guests cannot send friend actions.
    /\ Db(Status = "pending")  \* Cannot accept: no pending friend request.
    /\ Db(last \in ByB)  \* Cannot accept your own friend request.
    /\ Write("acceptA")

AcceptB ==
    /\ Db(kindB = "member")  \* Guests cannot send friend actions.
    /\ Db(Status = "pending")  \* Cannot accept: no pending friend request.
    /\ Db(last \in ByA)  \* Cannot accept your own friend request.
    /\ Write("acceptB")

DeclineA ==
    /\ Db(kindA = "member")  \* Guests cannot send friend actions.
    /\ Db(Status = "pending")  \* Cannot decline: no pending friend request.
    /\ Db(last \in ByB)  \* Cannot decline your own friend request.
    /\ Write("declineA")

DeclineB ==
    /\ Db(kindB = "member")  \* Guests cannot send friend actions.
    /\ Db(Status = "pending")  \* Cannot decline: no pending friend request.
    /\ Db(last \in ByA)  \* Cannot decline your own friend request.
    /\ Write("declineB")

CancelA ==
    /\ Db(kindA = "member")  \* Guests cannot send friend actions.
    /\ Db(Status = "pending")  \* Cannot cancel: no pending friend request.
    /\ Db(last \in ByA)  \* Cannot cancel a request you did not send.
    /\ Write("cancelA")

CancelB ==
    /\ Db(kindB = "member")  \* Guests cannot send friend actions.
    /\ Db(Status = "pending")  \* Cannot cancel: no pending friend request.
    /\ Db(last \in ByB)  \* Cannot cancel a request you did not send.
    /\ Write("cancelB")

RemoveA ==
    /\ Db(kindA = "member")  \* Guests cannot send friend actions.
    /\ Db(Status = "friends")  \* Cannot remove: not currently friends.
    /\ Write("removeA")

RemoveB ==
    /\ Db(kindB = "member")  \* Guests cannot send friend actions.
    /\ Db(Status = "friends")  \* Cannot remove: not currently friends.
    /\ Write("removeB")

Next ==
    \/ SignUpA \/ SignUpB
    \/ InviteA \/ InviteB
    \/ AcceptA \/ AcceptB
    \/ DeclineA \/ DeclineB
    \/ CancelA \/ CancelB
    \/ RemoveA \/ RemoveB

----------------------------------------------------------------------------
(* What we want to be true.                                                 *)

\* Two people are friends only if one invited and the other said yes.
FriendsByConsent ==
    /\ last = "acceptA" => prev = "inviteB"
    /\ last = "acceptB" => prev = "inviteA"

\* A guest has never sent a friend action.
GuestsStaySilent ==
    /\ kindA = "guest" => (prev \notin ByA /\ last \notin ByA)
    /\ kindB = "guest" => (prev \notin ByB /\ last \notin ByB)

=============================================================================
